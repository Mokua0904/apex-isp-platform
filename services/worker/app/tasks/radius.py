"""
Apex ISP Platform - RADIUS Tasks
CoA / Disconnect, quota enforcement, usage sync from radacct,
and payment-driven reactivation. Designed around the shared schema:
  subscriptions  : status, expiry_date, plan_id, username, data_used_mb
  service_plans  : monthly_fee, validity_days, data_limit_gb
  nas_devices    : ip_address, shared_secret (app DB)
  radacct        : FreeRADIUS accounting (radius DB)
"""

import os
import logging
from datetime import datetime, timedelta
from typing import Optional, Dict, Any

from celery import Task
from sqlalchemy import text
from sqlalchemy.orm import Session

try:
    from pyrad import packet
    from pyrad.client import Client
    from pyrad.dictionary import Dictionary
    PYRAD_AVAILABLE = True
except Exception:
    PYRAD_AVAILABLE = False

from app.celery import celery
from app.database import get_app_db, get_radius_db
from app.config import settings

logger = logging.getLogger(__name__)

# ---------------------------------------------------------
# Config
# ---------------------------------------------------------

COA_TIMEOUT = int(os.getenv("COA_TIMEOUT_SECONDS", "5"))
COA_RETRIES = int(os.getenv("COA_RETRIES", "2"))
QUOTA_WARNING_THRESHOLD = float(os.getenv("QUOTA_WARNING_THRESHOLD", "0.8"))
RADIUS_DICTIONARY_PATH = os.getenv(
    "RADIUS_DICTIONARY_PATH",
    "/usr/share/freeradius/dictionary",
)


def _now() -> datetime:
    return datetime.utcnow()


def _format_bytes(bytes_value) -> str:
    try:
        bytes_value = float(bytes_value or 0)
    except Exception:
        bytes_value = 0.0
    for unit in ["B", "KB", "MB", "GB", "TB"]:
        if bytes_value < 1024.0:
            return f"{bytes_value:.1f} {unit}"
        bytes_value /= 1024.0
    return f"{bytes_value:.1f} PB"


def _load_dictionary():
    if not PYRAD_AVAILABLE:
        return None
    for path in [RADIUS_DICTIONARY_PATH, "/etc/freeradius/3.0/dictionary", "dictionary"]:
        if path and os.path.isfile(path):
            try:
                return Dictionary(path)
            except Exception as e:
                logger.debug(f"Dictionary load failed at {path}: {e}")
    logger.warning("RADIUS dictionary not found; CoA may fail on MikroTik attributes")
    return None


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
# CoA helpers (shared)
# =========================================================

def _resolve_nas_secret(app_db: Session, radius_db: Session, nas_ip: str) -> Optional[str]:
    """Prefer app DB nas_devices, fall back to FreeRADIUS nas table."""
    try:
        row = app_db.execute(
            text("SELECT shared_secret FROM nas_devices WHERE ip_address = :ip LIMIT 1"),
            {"ip": nas_ip},
        ).fetchone()
        if row and getattr(row, "shared_secret", None):
            return row.shared_secret
    except Exception:
        pass
    try:
        row = radius_db.execute(
            text("SELECT secret FROM nas WHERE nasname = :ip LIMIT 1"),
            {"ip": nas_ip},
        ).fetchone()
        if row and getattr(row, "secret", None):
            return row.secret
    except Exception:
        pass
    return None


def _get_active_session(radius_db: Session, username: str):
    try:
        return radius_db.execute(
            text(
                "SELECT nasipaddress, acctsessionid, framedipaddress "
                "FROM radacct WHERE username = :u AND acctstoptime IS NULL "
                "ORDER BY acctstarttime DESC LIMIT 1"
            ),
            {"u": username},
        ).fetchone()
    except Exception as e:
        logger.error(f"radacct lookup failed for {username}: {e}")
        return None


def _send_coa(secret: str, nas_ip: str, username: str, session_id: Optional[str],
              framed_ip: Optional[str], rate_limit: Optional[str] = None,
              disconnect: bool = False) -> Dict[str, Any]:
    """Send a CoA-Request or Disconnect-Request to the NAS."""
    if not PYRAD_AVAILABLE:
        return {"status": "error", "error": "pyrad not installed"}
    dictionary = _load_dictionary()
    if dictionary is None:
        return {"status": "error", "error": "RADIUS dictionary missing"}

    try:
        client = Client(
            server=nas_ip,
            secret=secret.encode() if isinstance(secret, str) else secret,
            dict=dictionary,
            timeout=COA_TIMEOUT,
        )
        client.retries = COA_RETRIES

        code = packet.DisconnectRequest if disconnect else packet.CoARequest
        req = client.CreateCoAPacket(code=code)
        req["User-Name"] = username
        if session_id:
            req["Acct-Session-Id"] = session_id
        if framed_ip:
            req["Framed-IP-Address"] = framed_ip
        if rate_limit and not disconnect:
            try:
                req["Mikrotik-Rate-Limit"] = rate_limit
            except Exception:
                logger.warning("Mikrotik-Rate-Limit attribute not in dictionary; ignoring")

        reply = client.SendPacket(req)
        expected = packet.DisconnectACK if disconnect else packet.CoAACK
        if reply.code == expected:
            return {
                "status": "success",
                "username": username,
                "nas_ip": nas_ip,
                "session_id": session_id,
                "rate_limit": rate_limit,
            }
        return {
            "status": "failed",
            "username": username,
            "nas_ip": nas_ip,
            "reply_code": int(reply.code) if reply is not None else None,
        }
    except Exception as e:
        logger.error(f"CoA send failed for {username} @ {nas_ip}: {e}")
        return {"status": "error", "username": username, "nas_ip": nas_ip, "error": str(e)}


# =========================================================
# 1. USAGE SYNC (radacct → subscriptions.data_used_mb)
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def update_usage_aggregates(self, app_db: Session, radius_db: Session):
    """Sync RADIUS accounting totals into subscriptions.data_used_mb."""
    logger.info("Syncing RADIUS usage into subscriptions")

    updated = 0
    skipped = 0
    try:
        lookback_hours = int(os.getenv("USAGE_LOOKBACK_HOURS", "24"))
        since = _now() - timedelta(hours=lookback_hours)

        rows = radius_db.execute(
            text(
                "SELECT username, SUM(COALESCE(acctinputoctets,0) + COALESCE(acctoutputoctets,0)) AS bytes "
                "FROM radacct WHERE acctstarttime > :since GROUP BY username"
            ),
            {"since": since},
        ).fetchall()

        for r in rows:
            username = r.username
            bytes_total = float(r.bytes or 0)
            if not username or bytes_total <= 0:
                skipped += 1
                continue

            try:
                # Store the max (session-cumulative) usage; conversion bytes→MB
                used_mb = round(bytes_total / (1024.0 * 1024.0), 3)
                res = app_db.execute(
                    text(
                        "UPDATE subscriptions SET data_used_mb = :mb, updated_at = :u "
                        "WHERE username = :u2"
                    ),
                    {"mb": used_mb, "u": _now(), "u2": username},
                )
                if res.rowcount:
                    updated += 1
                else:
                    skipped += 1
            except Exception as e:
                logger.error(f"Usage update failed for {username}: {e}")
                skipped += 1

        app_db.commit()
        logger.info(f"Usage sync complete: updated={updated}, skipped={skipped}")
        return {"status": "completed", "updated": updated, "skipped": skipped}
    except Exception as e:
        app_db.rollback()
        logger.error(f"Usage sync failed: {e}")
        raise


# =========================================================
# 2. QUOTA CHECK (data_limit_gb + warning / auto-suspend)
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def check_quota_limits(self, app_db: Session, radius_db: Session):
    """Warn customers at threshold and suspend those who exceed data_limit_gb."""
    logger.info("Checking subscription data quotas")

    warnings = 0
    suspended = 0
    skipped = 0

    try:
        subs = app_db.execute(
            text(
                """
                SELECT s.id, s.customer_id, s.username, s.data_used_mb, s.status,
                       p.name AS plan_name, p.data_limit_gb,
                       c.customer_code, c.first_name, c.last_name, c.email, c.phone, c.mpesa_phone
                FROM subscriptions s
                JOIN service_plans p ON s.plan_id = p.id
                JOIN customers c ON s.customer_id = c.id
                WHERE s.status = 'ACTIVE'
                  AND p.data_limit_gb IS NOT NULL
                  AND p.data_limit_gb > 0
                """
            )
        ).fetchall()

        for s in subs:
            try:
                limit_mb = float(s.data_limit_gb) * 1024.0
                used_mb = float(s.data_used_mb or 0)
                if limit_mb <= 0:
                    skipped += 1
                    continue
                ratio = used_mb / limit_mb

                customer_name = (
                    " ".join([n for n in [s.first_name, s.last_name] if n])
                    or s.customer_code
                    or "Customer"
                )
                sms_phone = s.mpesa_phone or s.phone
                plan_label = s.plan_name or "your plan"

                if ratio >= 1.0:
                    # Exceeded → disconnect + suspend
                    result = send_coa_disconnect(s.username)
                    app_db.execute(
                        text(
                            "UPDATE subscriptions SET status='SUSPENDED', updated_at=:u "
                            "WHERE id=:id AND status='ACTIVE'"
                        ),
                        {"u": _now(), "id": s.id},
                    )
                    app_db.execute(
                        text(
                            "UPDATE customers SET status='SUSPENDED', network_status='OFFLINE', updated_at=:u "
                            "WHERE id=:cid"
                        ),
                        {"u": _now(), "cid": s.customer_id},
                    )
                    suspended += 1

                    # Notify (SMS-first, Kenya)
                    try:
                        from app.tasks.notifications import send_sms_notification
                        from app.tasks.notifications import send_email_notification
                        ctx = {
                            "customer_id": s.customer_id,
                            "customer_name": customer_name,
                            "plan_name": plan_label,
                            "used_quota": _format_bytes(used_mb * 1024 * 1024),
                            "total_quota": _format_bytes(limit_mb * 1024 * 1024),
                            "username": s.username,
                            "reference_id": f"quota-{s.id}-{_now().strftime('%Y-%m')}",
                        }
                        if sms_phone:
                            send_sms_notification.delay(sms_phone, "quota_exceeded", ctx)
                        if s.email:
                            send_email_notification.delay(s.email, "quota_exceeded", ctx)
                    except Exception as e:
                        logger.debug(f"Quota-exceeded notification skipped: {e}")

                elif ratio >= QUOTA_WARNING_THRESHOLD:
                    # Warning (once per billing month per subscription)
                    try:
                        from app.tasks.notifications import send_sms_notification
                        from app.tasks.notifications import send_email_notification
                        ctx = {
                            "customer_id": s.customer_id,
                            "customer_name": customer_name,
                            "plan_name": plan_label,
                            "used_quota": _format_bytes(used_mb * 1024 * 1024),
                            "total_quota": _format_bytes(limit_mb * 1024 * 1024),
                            "percentage": int(ratio * 100),
                            "reference_id": f"quota-warn-{s.id}-{_now().strftime('%Y-%m')}",
                        }
                        if sms_phone:
                            send_sms_notification.delay(sms_phone, "quota_warning", ctx)
                        if s.email:
                            send_email_notification.delay(s.email, "quota_warning", ctx)
                        warnings += 1
                    except Exception as e:
                        logger.debug(f"Quota-warning notification skipped: {e}")
                else:
                    skipped += 1

            except Exception as e:
                logger.error(f"Quota check failed for subscription {s.id}: {e}")
                skipped += 1
                continue

        app_db.commit()
        logger.info(f"Quota check done: warnings={warnings}, suspended={suspended}, skipped={skipped}")
        return {
            "status": "completed",
            "warnings": warnings,
            "suspended": suspended,
            "skipped": skipped,
        }
    except Exception as e:
        app_db.rollback()
        logger.error(f"Quota check failed: {e}")
        raise


# =========================================================
# 3. MONTHLY QUOTA RESET
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def reset_monthly_quotas(self, app_db: Session, radius_db: Session):
    """Reset data_used_mb on the first of every month."""
    logger.info("Resetting monthly data usage")
    try:
        res = app_db.execute(
            text("UPDATE subscriptions SET data_used_mb = 0, updated_at = :u WHERE data_used_mb > 0"),
            {"u": _now()},
        )
        reset_count = res.rowcount or 0
        app_db.commit()
        logger.info(f"Monthly usage reset: {reset_count} subscriptions")
        return {"status": "completed", "reset_count": reset_count}
    except Exception as e:
        app_db.rollback()
        logger.error(f"Monthly reset failed: {e}")
        raise


# =========================================================
# 4. CoA TASKS (disconnect / rate limit / activate)
# =========================================================

@celery.task
def send_coa_disconnect(username: str):
    """Terminate a live PPPoE session so the user reconnects with the new profile."""
    logger.info(f"CoA disconnect requested: {username}")
    app_db = next(get_app_db())
    radius_db = next(get_radius_db())
    try:
        session = _get_active_session(radius_db, username)
        if not session:
            logger.info(f"No active session for {username}")
            return {"status": "no_session", "username": username}

        secret = _resolve_nas_secret(app_db, radius_db, session.nasipaddress)
        if not secret:
            logger.error(f"No shared secret for NAS {session.nasipaddress}")
            return {"status": "nas_secret_missing", "nas_ip": session.nasipaddress, "username": username}

        return _send_coa(
            secret=secret,
            nas_ip=session.nasipaddress,
            username=username,
            session_id=session.acctsessionid,
            framed_ip=session.framedipaddress,
            disconnect=True,
        )
    finally:
        app_db.close()
        radius_db.close()


@celery.task
def send_coa_rate_limit(username: str, rate_limit: str):
    """Live-change a user's bandwidth profile via CoA-Request."""
    logger.info(f"CoA rate limit requested: {username} → {rate_limit}")
    app_db = next(get_app_db())
    radius_db = next(get_radius_db())
    try:
        session = _get_active_session(radius_db, username)
        if not session:
            return {"status": "no_session", "username": username}

        secret = _resolve_nas_secret(app_db, radius_db, session.nasipaddress)
        if not secret:
            return {"status": "nas_secret_missing", "nas_ip": session.nasipaddress, "username": username}

        return _send_coa(
            secret=secret,
            nas_ip=session.nasipaddress,
            username=username,
            session_id=session.acctsessionid,
            framed_ip=session.framedipaddress,
            rate_limit=rate_limit,
            disconnect=False,
        )
    finally:
        app_db.close()
        radius_db.close()


@celery.task
def send_coa_activate(username: str, rate_limit: Optional[str] = None):
    """
    Reactivate a customer after payment.
    - If they have an active session: apply the plan rate limit via CoA (or disconnect
      to force reconnect when we don't know the rate limit).
    - If they are offline: nothing to send; they'll reconnect with the profile
      already updated by the API's RadiusService.activateUser().
    """
    logger.info(f"CoA activate requested: {username}")
    app_db = next(get_app_db())
    radius_db = next(get_radius_db())
    try:
        session = _get_active_session(radius_db, username)
        if not session:
            logger.info(f"{username} is offline; they will reconnect on the restored profile")
            return {"status": "pending_reconnect", "username": username}

        secret = _resolve_nas_secret(app_db, radius_db, session.nasipaddress)
        if not secret:
            return {"status": "nas_secret_missing", "nas_ip": session.nasipaddress, "username": username}

        if rate_limit:
            return _send_coa(
                secret=secret,
                nas_ip=session.nasipaddress,
                username=username,
                session_id=session.acctsessionid,
                framed_ip=session.framedipaddress,
                rate_limit=rate_limit,
                disconnect=False,
            )

        # No rate limit known — force reconnect to pick up the updated profile
        return _send_coa(
            secret=secret,
            nas_ip=session.nasipaddress,
            username=username,
            session_id=session.acctsessionid,
            framed_ip=session.framedipaddress,
            disconnect=True,
        )
    finally:
        app_db.close()
        radius_db.close()


@celery.task
def sync_active_session_count():
    """Light task: update nas_devices.connected_users from radacct."""
    app_db = next(get_app_db())
    radius_db = next(get_radius_db())
    try:
        rows = radius_db.execute(
            text(
                "SELECT nasipaddress, COUNT(*) AS c FROM radacct "
                "WHERE acctstoptime IS NULL GROUP BY nasipaddress"
            )
        ).fetchall()
        total = 0
        for r in rows:
            try:
                res = app_db.execute(
                    text("UPDATE nas_devices SET connected_users = :c, updated_at = :u WHERE ip_address = :ip"),
                    {"c": int(r.c or 0), "u": _now(), "ip": r.nasipaddress},
                )
                total += res.rowcount or 0
            except Exception:
                continue
        app_db.commit()
        return {"status": "completed", "devices_updated": total}
    finally:
        app_db.close()
        radius_db.close()