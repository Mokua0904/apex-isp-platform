"""
Apex ISP Platform - Report Generation Tasks
Daily / weekly / monthly / custom business & operational reports.
Reads from the shared schema:
  invoices      (UPPERCASE status: UNPAID / PARTIAL / PAID / OVERDUE / VOID, balance_due, period_start/period_end, due_date)
  customers     (status: PENDING / ACTIVE / SUSPENDED / EXPIRED)
  subscriptions (status, expiry_date, plan_id, data_used_mb)
  service_plans (monthly_fee, validity_days, data_limit_gb)
  tickets       (status: OPEN / IN_PROGRESS / RESOLVED / CLOSED, priority, category, resolved_at, sla_due_at)
  radacct       (FreeRADIUS accounting — daily usage source)
  radpostauth   (FreeRADIUS auth log — optional)
"""

import json
import logging
import os
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional

from celery import Task
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.celery import celery
from app.database import get_app_db, get_radius_db
from app.config import settings

logger = logging.getLogger(__name__)


# =========================================================
# HELPERS
# =========================================================

def _now() -> datetime:
    return datetime.utcnow()


def _today() -> date:
    return datetime.utcnow().date()


def _cfg(name: str, default=None):
    return getattr(settings, name, os.getenv(name, default))


def _row_to_dict(row) -> Dict[str, Any]:
    """SQLAlchemy 1.4/2.x safe conversion (works for Row and RowProxy)."""
    if row is None:
        return {}
    mapping = getattr(row, "_mapping", None)
    if mapping is not None:
        return dict(mapping)
    try:
        return dict(row)
    except Exception:
        return {}


def _rows_to_dicts(rows) -> List[Dict[str, Any]]:
    return [_row_to_dict(r) for r in (rows or [])]


def _json_safe(obj: Any) -> Any:
    """Recursively convert Decimal/date/datetime to JSON-safe primitives."""
    if obj is None:
        return None
    if isinstance(obj, Decimal):
        return float(obj)
    if isinstance(obj, datetime):
        return obj.isoformat()
    if isinstance(obj, date):
        return obj.isoformat()
    if isinstance(obj, dict):
        return {str(k): _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, set)):
        return [_json_safe(v) for v in obj]
    return obj


def _num(v, default: float = 0.0) -> float:
    if v is None:
        return default
    try:
        return float(v)
    except Exception:
        return default


def _int(v, default: int = 0) -> int:
    if v is None:
        return default
    try:
        return int(v)
    except Exception:
        return default


def _format_bytes(b) -> str:
    try:
        b = float(b or 0)
    except Exception:
        b = 0.0
    for unit in ["B", "KB", "MB", "GB", "TB"]:
        if b < 1024.0:
            return f"{b:.1f} {unit}"
        b /= 1024.0
    return f"{b:.1f} PB"


def _format_money(v, currency: str = "KES") -> str:
    return f"{currency} {_num(v):,.2f}"


def _company_info(db: Session) -> Dict[str, Any]:
    info = {
        "company_name": _cfg("COMPANY_NAME", "Apex ISP"),
        "company_email": _cfg("COMPANY_EMAIL", os.getenv("REPORT_EMAIL", "")),
        "company_phone": _cfg("COMPANY_PHONE", ""),
        "currency": _cfg("DEFAULT_CURRENCY", "KES"),
    }
    try:
        row = db.execute(
            text(
                "SELECT company_name, company_email, support_phone, currency "
                "FROM system_settings ORDER BY id ASC LIMIT 1"
            )
        ).fetchone()
        if row:
            info["company_name"] = row.company_name or info["company_name"]
            info["company_email"] = row.company_email or info["company_email"]
            info["company_phone"] = row.support_phone or info["company_phone"]
            info["currency"] = row.currency or info["currency"]
    except Exception as e:
        logger.debug(f"system_settings read skipped: {e}")
    return info


def _report_recipient(db: Session) -> Optional[str]:
    """Where report emails go — env REPORT_EMAIL, else company_email."""
    override = os.getenv("REPORT_EMAIL", "").strip()
    if override:
        return override
    info = _company_info(db)
    email = info.get("company_email") or ""
    return email.strip() or None


def _save_report(db: Session, report_type: str, report_date: date, data: Dict[str, Any]) -> bool:
    """Persist to generated_reports if the table exists, else fall back to a JSON file."""
    payload = json.dumps(_json_safe(data), default=str)
    try:
        db.execute(
            text(
                "INSERT INTO generated_reports (report_type, report_date, data, created_at) "
                "VALUES (:t, :d, :j, :c) "
                "ON DUPLICATE KEY UPDATE data = VALUES(data), created_at = VALUES(created_at)"
            ),
            {"t": report_type, "d": report_date, "j": payload, "c": _now()},
        )
        db.commit()
        return True
    except Exception as e:
        db.rollback()
        logger.warning(f"generated_reports unavailable ({e}); writing file fallback")

    try:
        out_dir = os.getenv("REPORTS_DIR", "/tmp/apex-reports")
        os.makedirs(out_dir, exist_ok=True)
        path = os.path.join(out_dir, f"{report_type}-{report_date.isoformat()}.json")
        with open(path, "w", encoding="utf-8") as f:
            f.write(payload)
        return True
    except Exception as e:
        logger.error(f"Report save failed: {e}")
        return False


def _send_report_email(db: Session, subject: str, body: str, extra: Optional[Dict[str, Any]] = None) -> bool:
    """Send the report summary using the notifications module (`general` template)."""
    to_email = _report_recipient(db)
    if not to_email:
        logger.info("No report recipient configured; skipping email")
        return False
    try:
        from app.tasks.notifications import send_email_notification

        ctx: Dict[str, Any] = {"subject": subject, "message": body}
        if extra:
            ctx.update(extra)

        send_email_notification.delay(to_email, "general", _json_safe(ctx))
        return True
    except Exception as e:
        logger.warning(f"Report email dispatch failed: {e}")
        return False


def _calculate_key_metrics(reports: Dict[str, Any]) -> Dict[str, Any]:
    """ARPU, collection efficiency and avg data usage per active user."""
    metrics: Dict[str, Any] = {"arpu": 0.0, "collection_efficiency": 0.0, "avg_data_usage_gb": 0.0}

    fin = reports.get("financial_summary") or {}
    cust = reports.get("customer_metrics") or {}
    usage = reports.get("usage_statistics") or {}

    active_customers = _int(cust.get("active_customers"))
    collected = _num(fin.get("total_collected"))
    invoiced = _num(fin.get("total_invoiced"))
    total_bytes = _num(usage.get("total_data_usage"))
    active_users = _int(usage.get("active_users"))

    metrics["arpu"] = round(collected / active_customers, 2) if active_customers > 0 else 0.0
    metrics["collection_efficiency"] = round((collected / invoiced) * 100, 2) if invoiced > 0 else 0.0
    metrics["avg_data_usage_gb"] = (
        round((total_bytes / (1024 ** 3)) / active_users, 3) if active_users > 0 else 0.0
    )
    return metrics


def _usage_from_radacct(radius_db: Session, start: datetime, end: datetime) -> Dict[str, Any]:
    """Aggregate usage from radacct for a [start, end) window."""
    try:
        row = radius_db.execute(
            text(
                "SELECT COUNT(DISTINCT username) AS active_users, "
                "       SUM(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)) AS total_bytes, "
                "       AVG(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)) AS avg_bytes, "
                "       SUM(COALESCE(acctsessiontime,0)) AS total_session_seconds, "
                "       COUNT(*) AS session_count "
                "FROM radacct WHERE acctstarttime >= :s AND acctstarttime < :e"
            ),
            {"s": start, "e": end},
        ).fetchone()
        return _row_to_dict(row)
    except Exception as e:
        logger.warning(f"radacct usage query failed: {e}")
        return {}


def _auth_from_radpostauth(radius_db: Session, start: datetime, end: datetime) -> Dict[str, Any]:
    """Auth summary; returns zeros if radpostauth isn't enabled."""
    try:
        row = radius_db.execute(
            text(
                "SELECT COUNT(*) AS total_auth_attempts, "
                "       SUM(CASE WHEN reply = 'Access-Accept' THEN 1 ELSE 0 END) AS successful_auths, "
                "       SUM(CASE WHEN reply = 'Access-Reject' THEN 1 ELSE 0 END) AS failed_auths, "
                "       COUNT(DISTINCT username) AS unique_users "
                "FROM radpostauth WHERE authdate >= :s AND authdate < :e"
            ),
            {"s": start, "e": end},
        ).fetchone()
        return _row_to_dict(row)
    except Exception as e:
        logger.debug(f"radpostauth unavailable: {e}")
        return {
            "total_auth_attempts": 0,
            "successful_auths": 0,
            "failed_auths": 0,
            "unique_users": 0,
        }


# =========================================================
# Base task (FIXED)
# =========================================================

class DatabaseTask(Task):
    """Base task class with app DB + RADIUS DB sessions"""

    def __call__(self, *args, **kwargs):
        app_db = next(get_app_db())
        radius_db = next(get_radius_db())
        try:
            return self.run(app_db, radius_db, *args, **kwargs)
        finally:
            app_db.close()
            radius_db.close()


# =========================================================
# DAILY REPORT
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def generate_daily_reports(self, app_db: Session, radius_db: Session):
    logger.info("Generating daily reports")
    try:
        day = _today()
        day_start = datetime.combine(day, datetime.min.time())
        day_end = day_start + timedelta(days=1)
        cfg = _company_info(app_db)
        currency = cfg["currency"]

        # Revenue
        revenue = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT COUNT(*) AS invoices_generated, "
                    "       COALESCE(SUM(total_amount),0) AS total_invoiced, "
                    "       SUM(CASE WHEN status = 'PAID' THEN 1 ELSE 0 END) AS invoices_paid, "
                    "       COALESCE(SUM(CASE WHEN status = 'PAID' THEN total_amount ELSE 0 END),0) AS total_collected, "
                    "       COALESCE(SUM(CASE WHEN status = 'PAID' THEN paid_amount ELSE 0 END),0) AS total_paid_recorded "
                    "FROM invoices "
                    "WHERE created_at >= :s AND created_at < :e"
                ),
                {"s": day_start, "e": day_end},
            ).fetchone()
        )

        # Customers
        customers = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT "
                    " SUM(CASE WHEN created_at >= :s AND created_at < :e THEN 1 ELSE 0 END) AS new_customers, "
                    " SUM(CASE WHEN status = 'ACTIVE' AND updated_at >= :s AND updated_at < :e THEN 1 ELSE 0 END) AS activated_customers, "
                    " SUM(CASE WHEN status = 'SUSPENDED' AND updated_at >= :s AND updated_at < :e THEN 1 ELSE 0 END) AS suspended_customers, "
                    " SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS total_active, "
                    " SUM(CASE WHEN status = 'SUSPENDED' THEN 1 ELSE 0 END) AS total_suspended "
                    "FROM customers"
                ),
                {"s": day_start, "e": day_end},
            ).fetchone()
        )

        # Usage (from radacct)
        usage_raw = _usage_from_radacct(radius_db, day_start, day_end)
        usage = {
            "active_users": _int(usage_raw.get("active_users")),
            "total_data_used": _num(usage_raw.get("total_bytes")),
            "avg_data_per_user": _num(usage_raw.get("avg_bytes")),
            "total_session_seconds": _num(usage_raw.get("total_session_seconds")),
            "session_count": _int(usage_raw.get("session_count")),
        }

        # Auth
        authentication = _auth_from_radpostauth(radius_db, day_start, day_end)

        # Sessions
        sessions = _row_to_dict(
            radius_db.execute(
                text(
                    "SELECT COUNT(*) AS sessions_started, "
                    "       SUM(CASE WHEN acctstoptime IS NOT NULL THEN 1 ELSE 0 END) AS sessions_ended, "
                    "       AVG(acctsessiontime) AS avg_session_duration, "
                    "       COALESCE(SUM(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)),0) AS total_traffic "
                    "FROM radacct WHERE acctstarttime >= :s AND acctstarttime < :e"
                ),
                {"s": day_start, "e": day_end},
            ).fetchone()
        )

        # Support
        support = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT "
                    " SUM(CASE WHEN created_at >= :s AND created_at < :e THEN 1 ELSE 0 END) AS new_tickets, "
                    " SUM(CASE WHEN resolved_at IS NOT NULL AND resolved_at >= :s AND resolved_at < :e THEN 1 ELSE 0 END) AS resolved_tickets, "
                    " SUM(CASE WHEN status IN ('OPEN','IN_PROGRESS') THEN 1 ELSE 0 END) AS open_tickets, "
                    " AVG(CASE WHEN resolved_at IS NOT NULL AND resolved_at >= :s AND resolved_at < :e "
                    "           THEN TIMESTAMPDIFF(MINUTE, created_at, resolved_at) / 60.0 END) AS avg_resolution_time_hours "
                    "FROM tickets"
                ),
                {"s": day_start, "e": day_end},
            ).fetchone()
        )

        reports = {
            "revenue": revenue,
            "customers": customers,
            "usage": usage,
            "authentication": authentication,
            "sessions": sessions,
            "support": support,
            "currency": currency,
        }

        _save_report(app_db, "daily", day, reports)

        subject = f"{cfg['company_name']} Daily Report — {day.isoformat()}"
        body = (
            f"{cfg['company_name']} — Daily Report ({day.isoformat()})\n\n"
            f"Revenue\n"
            f"  Invoices generated: {_int(revenue.get('invoices_generated'))}\n"
            f"  Invoiced: {_format_money(revenue.get('total_invoiced'), currency)}\n"
            f"  Paid invoices: {_int(revenue.get('invoices_paid'))}\n"
            f"  Collected: {_format_money(revenue.get('total_collected'), currency)}\n\n"
            f"Customers\n"
            f"  New: {_int(customers.get('new_customers'))}\n"
            f"  Activated: {_int(customers.get('activated_customers'))}\n"
            f"  Suspended: {_int(customers.get('suspended_customers'))}\n"
            f"  Active total: {_int(customers.get('total_active'))}\n\n"
            f"Network\n"
            f"  Active users: {usage['active_users']}\n"
            f"  Data used: {_format_bytes(usage['total_data_used'])}\n"
            f"  Sessions: {_int(sessions.get('sessions_started'))} started / "
            f"{_int(sessions.get('sessions_ended'))} ended\n"
            f"  Auth: {_int(authentication.get('total_auth_attempts'))} attempts / "
            f"{_int(authentication.get('successful_auths'))} accepted\n\n"
            f"Support\n"
            f"  New: {_int(support.get('new_tickets'))}, "
            f"Resolved: {_int(support.get('resolved_tickets'))}, "
            f"Open: {_int(support.get('open_tickets'))}\n"
            f"  Avg resolution: {_num(support.get('avg_resolution_time_hours')):.2f} h\n"
        )
        _send_report_email(app_db, subject, body, {"report_type": "daily", "report_date": day.isoformat()})

        logger.info(f"Daily reports generated for {day}")
        return {
            "status": "completed",
            "report_date": day.isoformat(),
            "reports": _json_safe(reports),
        }
    except Exception as e:
        logger.error(f"Daily report generation failed: {e}")
        raise


# =========================================================
# WEEKLY REPORT
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def generate_weekly_reports(self, app_db: Session, radius_db: Session):
    logger.info("Generating weekly reports")
    try:
        today = _today()
        week_start = today - timedelta(days=today.weekday())
        week_end = week_start + timedelta(days=6)
        win_start = datetime.combine(week_start, datetime.min.time())
        win_end = datetime.combine(week_end + timedelta(days=1), datetime.min.time())

        cfg = _company_info(app_db)
        currency = cfg["currency"]

        revenue = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT COUNT(*) AS total_invoices, "
                    "       COALESCE(SUM(total_amount),0) AS total_invoiced, "
                    "       COALESCE(SUM(paid_amount),0) AS total_collected, "
                    "       SUM(CASE WHEN status = 'OVERDUE' THEN 1 ELSE 0 END) AS overdue_invoices, "
                    "       COALESCE(SUM(CASE WHEN status = 'OVERDUE' THEN balance_due ELSE 0 END),0) AS overdue_amount "
                    "FROM invoices WHERE created_at >= :s AND created_at < :e"
                ),
                {"s": win_start, "e": win_end},
            ).fetchone()
        )

        customer_growth = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT "
                    " SUM(CASE WHEN created_at >= :s AND created_at < :e THEN 1 ELSE 0 END) AS new_customers, "
                    " SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS total_active, "
                    " SUM(CASE WHEN status = 'SUSPENDED' THEN 1 ELSE 0 END) AS total_suspended, "
                    " SUM(CASE WHEN status = 'EXPIRED' AND updated_at >= :s AND updated_at < :e THEN 1 ELSE 0 END) AS expired_customers "
                    "FROM customers"
                ),
                {"s": win_start, "e": win_end},
            ).fetchone()
        )

        usage_raw = _usage_from_radacct(radius_db, win_start, win_end)
        usage_trends = {
            "total_data_usage": _num(usage_raw.get("total_bytes")),
            "avg_daily_usage": _num(usage_raw.get("total_bytes")) / 7.0,
            "active_users": _int(usage_raw.get("active_users")),
            "session_count": _int(usage_raw.get("session_count")),
        }

        top_plans = _rows_to_dicts(
            app_db.execute(
                text(
                    "SELECT p.name AS plan_name, COUNT(s.id) AS active_subscriptions, "
                    "       COALESCE(SUM(p.monthly_fee),0) AS monthly_revenue "
                    "FROM service_plans p "
                    "JOIN subscriptions s ON p.id = s.plan_id AND s.status = 'ACTIVE' "
                    "GROUP BY p.id, p.name ORDER BY monthly_revenue DESC LIMIT 10"
                )
            ).fetchall()
        )

        support_metrics = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT "
                    " SUM(CASE WHEN created_at >= :s AND created_at < :e THEN 1 ELSE 0 END) AS new_tickets, "
                    " SUM(CASE WHEN resolved_at IS NOT NULL AND resolved_at >= :s AND resolved_at < :e THEN 1 ELSE 0 END) AS resolved_tickets, "
                    " AVG(CASE WHEN resolved_at IS NOT NULL AND resolved_at >= :s AND resolved_at < :e "
                    "           THEN TIMESTAMPDIFF(MINUTE, created_at, resolved_at) / 60.0 END) AS avg_resolution_time_hours, "
                    " SUM(CASE WHEN status IN ('OPEN','IN_PROGRESS') THEN 1 ELSE 0 END) AS open_tickets "
                    "FROM tickets"
                ),
                {"s": win_start, "e": win_end},
            ).fetchone()
        )

        network_performance = _row_to_dict(
            radius_db.execute(
                text(
                    "SELECT COUNT(DISTINCT nasipaddress) AS active_nas, "
                    "       AVG(acctsessiontime) AS avg_session_duration, "
                    "       COUNT(*) AS total_sessions, "
                    "       COALESCE(SUM(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)),0) AS total_traffic "
                    "FROM radacct WHERE acctstarttime >= :s AND acctstarttime < :e"
                ),
                {"s": win_start, "e": win_end},
            ).fetchone()
        )

        reports = {
            "revenue": revenue,
            "customer_growth": customer_growth,
            "usage_trends": usage_trends,
            "top_plans": top_plans,
            "support_metrics": support_metrics,
            "network_performance": network_performance,
            "currency": currency,
        }

        _save_report(app_db, "weekly", week_start, reports)

        subject = f"{cfg['company_name']} Weekly Report — {week_start.isoformat()} to {week_end.isoformat()}"
        body = (
            f"{cfg['company_name']} — Weekly Report ({week_start.isoformat()} → {week_end.isoformat()})\n\n"
            f"Invoices: {_int(revenue.get('total_invoices'))}, "
            f"Invoiced: {_format_money(revenue.get('total_invoiced'), currency)}, "
            f"Collected: {_format_money(revenue.get('total_collected'), currency)}, "
            f"Overdue: {_format_money(revenue.get('overdue_amount'), currency)}\n\n"
            f"New customers: {_int(customer_growth.get('new_customers'))}, "
            f"Active: {_int(customer_growth.get('total_active'))}, "
            f"Suspended: {_int(customer_growth.get('total_suspended'))}, "
            f"Expired: {_int(customer_growth.get('expired_customers'))}\n\n"
            f"Data usage: {_format_bytes(usage_trends['total_data_usage'])}, "
            f"Active users: {usage_trends['active_users']}\n\n"
            f"Tickets — new {_int(support_metrics.get('new_tickets'))}, "
            f"resolved {_int(support_metrics.get('resolved_tickets'))}, "
            f"open {_int(support_metrics.get('open_tickets'))}, "
            f"avg {_num(support_metrics.get('avg_resolution_time_hours')):.2f} h\n"
        )
        _send_report_email(
            app_db,
            subject,
            body,
            {"report_type": "weekly", "week_start": week_start.isoformat(), "week_end": week_end.isoformat()},
        )

        logger.info(f"Weekly reports generated for {week_start} → {week_end}")
        return {
            "status": "completed",
            "week_start": week_start.isoformat(),
            "week_end": week_end.isoformat(),
            "reports": _json_safe(reports),
        }
    except Exception as e:
        logger.error(f"Weekly report generation failed: {e}")
        raise


# =========================================================
# MONTHLY REPORT
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def generate_monthly_reports(self, app_db: Session, radius_db: Session):
    logger.info("Generating monthly reports")
    try:
        today = _today()
        first_day_current = today.replace(day=1)
        last_day_previous = first_day_current - timedelta(days=1)
        first_day_previous = last_day_previous.replace(day=1)

        win_start = datetime.combine(first_day_previous, datetime.min.time())
        win_end = datetime.combine(last_day_previous + timedelta(days=1), datetime.min.time())

        cfg = _company_info(app_db)
        currency = cfg["currency"]

        financial_summary = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT COUNT(*) AS total_invoices, "
                    "       COALESCE(SUM(total_amount),0) AS total_invoiced, "
                    "       COALESCE(SUM(paid_amount),0) AS total_collected, "
                    "       COALESCE(SUM(balance_due),0) AS outstanding_balance, "
                    "       AVG(total_amount) AS avg_invoice_amount, "
                    "       SUM(CASE WHEN status = 'PAID' THEN 1 ELSE 0 END) AS paid_invoices, "
                    "       SUM(CASE WHEN status = 'OVERDUE' THEN 1 ELSE 0 END) AS overdue_invoices "
                    "FROM invoices WHERE created_at >= :s AND created_at < :e"
                ),
                {"s": win_start, "e": win_end},
            ).fetchone()
        )

        customer_metrics = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT "
                    " SUM(CASE WHEN created_at >= :s AND created_at < :e THEN 1 ELSE 0 END) AS new_customers, "
                    " SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active_customers, "
                    " SUM(CASE WHEN status = 'SUSPENDED' THEN 1 ELSE 0 END) AS suspended_customers, "
                    " SUM(CASE WHEN status = 'EXPIRED' AND updated_at >= :s AND updated_at < :e THEN 1 ELSE 0 END) AS expired_customers "
                    "FROM customers"
                ),
                {"s": win_start, "e": win_end},
            ).fetchone()
        )
        active_customers = _int(customer_metrics.get("active_customers"))
        expired_customers = _int(customer_metrics.get("expired_customers"))
        customer_metrics["churn_rate"] = (
            round((expired_customers / active_customers) * 100, 2) if active_customers > 0 else 0.0
        )

        usage_raw = _usage_from_radacct(radius_db, win_start, win_end)
        usage_statistics = {
            "total_data_usage": _num(usage_raw.get("total_bytes")),
            "avg_user_usage": _num(usage_raw.get("avg_bytes")),
            "peak_user_usage": _num(usage_raw.get("avg_bytes")),
            "active_users": _int(usage_raw.get("active_users")),
            "total_session_seconds": _num(usage_raw.get("total_session_seconds")),
            "session_count": _int(usage_raw.get("session_count")),
        }

        plan_analysis = _rows_to_dicts(
            app_db.execute(
                text(
                    "SELECT p.name AS plan_name, p.monthly_fee, p.data_limit_gb, "
                    "       COUNT(s.id) AS total_subscribers, "
                    "       SUM(CASE WHEN s.status = 'ACTIVE' THEN 1 ELSE 0 END) AS active_subscribers, "
                    "       COALESCE(SUM(CASE WHEN s.status = 'ACTIVE' THEN p.monthly_fee ELSE 0 END),0) AS monthly_revenue "
                    "FROM service_plans p "
                    "LEFT JOIN subscriptions s ON p.id = s.plan_id "
                    "GROUP BY p.id, p.name, p.monthly_fee, p.data_limit_gb "
                    "ORDER BY monthly_revenue DESC"
                )
            ).fetchall()
        )

        network_summary = _row_to_dict(
            radius_db.execute(
                text(
                    "SELECT COUNT(*) AS total_sessions, "
                    "       COUNT(DISTINCT username) AS unique_users, "
                    "       COUNT(DISTINCT nasipaddress) AS active_nas, "
                    "       AVG(acctsessiontime) AS avg_session_duration, "
                    "       COALESCE(SUM(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)),0) AS total_traffic, "
                    "       MAX(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)) AS peak_user_traffic "
                    "FROM radacct WHERE acctstarttime >= :s AND acctstarttime < :e"
                ),
                {"s": win_start, "e": win_end},
            ).fetchone()
        )

        support_analysis = _row_to_dict(
            app_db.execute(
                text(
                    "SELECT COUNT(*) AS total_tickets, "
                    "       SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved_tickets, "
                    "       SUM(CASE WHEN status IN ('OPEN','IN_PROGRESS') THEN 1 ELSE 0 END) AS open_tickets, "
                    "       AVG(CASE WHEN resolved_at IS NOT NULL THEN "
                    "                TIMESTAMPDIFF(MINUTE, created_at, resolved_at) / 60.0 END) AS avg_resolution_time_hours "
                    "FROM tickets WHERE created_at >= :s AND created_at < :e"
                ),
                {"s": win_start, "e": win_end},
            ).fetchone()
        )
        top_cat_row = app_db.execute(
            text(
                "SELECT category, COUNT(*) AS cnt FROM tickets "
                "WHERE created_at >= :s AND created_at < :e "
                "GROUP BY category ORDER BY cnt DESC LIMIT 1"
            ),
            {"s": win_start, "e": win_end},
        ).fetchone()
        support_analysis["top_category"] = top_cat_row.category if top_cat_row else None

        reports = {
            "financial_summary": financial_summary,
            "customer_metrics": customer_metrics,
            "usage_statistics": usage_statistics,
            "plan_analysis": plan_analysis,
            "network_summary": network_summary,
            "support_analysis": support_analysis,
            "currency": currency,
        }
        reports["key_metrics"] = _calculate_key_metrics(reports)

        _save_report(app_db, "monthly", first_day_previous, reports)

        subject = (
            f"{cfg['company_name']} Monthly Report — "
            f"{first_day_previous.isoformat()} to {last_day_previous.isoformat()}"
        )
        body = (
            f"{cfg['company_name']} — Monthly Report "
            f"({first_day_previous.isoformat()} → {last_day_previous.isoformat()})\n\n"
            f"Financial\n"
            f"  Invoices: {_int(financial_summary.get('total_invoices'))}, "
            f"Invoiced: {_format_money(financial_summary.get('total_invoiced'), currency)}, "
            f"Collected: {_format_money(financial_summary.get('total_collected'), currency)}, "
            f"Outstanding: {_format_money(financial_summary.get('outstanding_balance'), currency)}\n\n"
            f"Customers\n"
            f"  New: {_int(customer_metrics.get('new_customers'))}, "
            f"Active: {active_customers}, "
            f"Expired: {expired_customers}, "
            f"Churn rate: {_num(customer_metrics.get('churn_rate')):.2f}%\n\n"
            f"Key metrics\n"
            f"  ARPU: {_format_money(reports['key_metrics']['arpu'], currency)}\n"
            f"  Collection efficiency: {reports['key_metrics']['collection_efficiency']:.2f}%\n"
            f"  Avg data per active user: {reports['key_metrics']['avg_data_usage_gb']:.2f} GB\n\n"
            f"Support\n"
            f"  Total: {_int(support_analysis.get('total_tickets'))}, "
            f"Resolved: {_int(support_analysis.get('resolved_tickets'))}, "
            f"Open: {_int(support_analysis.get('open_tickets'))}, "
            f"Avg resolution: {_num(support_analysis.get('avg_resolution_time_hours')):.2f} h\n"
            f"  Top category: {support_analysis.get('top_category') or '—'}\n"
        )
        _send_report_email(
            app_db,
            subject,
            body,
            {
                "report_type": "monthly",
                "month_start": first_day_previous.isoformat(),
                "month_end": last_day_previous.isoformat(),
            },
        )

        logger.info(f"Monthly report generated for {first_day_previous} → {last_day_previous}")
        return {
            "status": "completed",
            "month_start": first_day_previous.isoformat(),
            "month_end": last_day_previous.isoformat(),
            "reports": _json_safe(reports),
        }
    except Exception as e:
        logger.error(f"Monthly report generation failed: {e}")
        raise


# =========================================================
# CUSTOM REPORT
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def generate_custom_report(self, app_db: Session, radius_db: Session, report_config: Dict[str, Any]):
    logger.info(f"Generating custom report: {report_config.get('name', 'Unnamed')}")
    try:
        report_name = report_config.get("name") or "Custom Report"
        date_range = report_config.get("date_range") or {}
        metrics = report_config.get("metrics") or []

        start_date = datetime.strptime(date_range["start"], "%Y-%m-%d").date()
        end_date = datetime.strptime(date_range["end"], "%Y-%m-%d").date()
        win_start = datetime.combine(start_date, datetime.min.time())
        win_end = datetime.combine(end_date + timedelta(days=1), datetime.min.time())

        data: Dict[str, Any] = {}

        if "revenue" in metrics:
            data["revenue"] = _rows_to_dicts(
                app_db.execute(
                    text(
                        "SELECT DATE(created_at) AS day, COUNT(*) AS invoices, "
                        "       COALESCE(SUM(total_amount),0) AS total_amount, "
                        "       COALESCE(SUM(paid_amount),0) AS paid_amount "
                        "FROM invoices WHERE created_at >= :s AND created_at < :e "
                        "GROUP BY DATE(created_at) ORDER BY day"
                    ),
                    {"s": win_start, "e": win_end},
                ).fetchall()
            )

        if "usage" in metrics:
            data["usage"] = _rows_to_dicts(
                radius_db.execute(
                    text(
                        "SELECT DATE(acctstarttime) AS day, "
                        "       COUNT(DISTINCT username) AS active_users, "
                        "       COALESCE(SUM(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)),0) AS total_usage, "
                        "       AVG(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)) AS avg_usage "
                        "FROM radacct WHERE acctstarttime >= :s AND acctstarttime < :e "
                        "GROUP BY DATE(acctstarttime) ORDER BY day"
                    ),
                    {"s": win_start, "e": win_end},
                ).fetchall()
            )

        if "sessions" in metrics:
            data["sessions"] = _rows_to_dicts(
                radius_db.execute(
                    text(
                        "SELECT DATE(acctstarttime) AS day, COUNT(*) AS total_sessions, "
                        "       COUNT(DISTINCT username) AS unique_users, "
                        "       AVG(acctsessiontime) AS avg_duration "
                        "FROM radacct WHERE acctstarttime >= :s AND acctstarttime < :e "
                        "GROUP BY DATE(acctstarttime) ORDER BY day"
                    ),
                    {"s": win_start, "e": win_end},
                ).fetchall()
            )

        if "tickets" in metrics:
            data["tickets"] = _rows_to_dicts(
                app_db.execute(
                    text(
                        "SELECT DATE(created_at) AS day, COUNT(*) AS created, "
                        "       SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved "
                        "FROM tickets WHERE created_at >= :s AND created_at < :e "
                        "GROUP BY DATE(created_at) ORDER BY day"
                    ),
                    {"s": win_start, "e": win_end},
                ).fetchall()
            )

        payload = {"config": report_config, "data": data}
        _save_report(app_db, "custom", start_date, payload)

        logger.info(f"Custom report '{report_name}' generated")
        return {
            "status": "completed",
            "report_name": report_name,
            "date_range": date_range,
            "data": _json_safe(data),
        }
    except Exception as e:
        logger.error(f"Custom report generation failed: {e}")
        raise