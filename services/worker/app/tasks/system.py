"""
Apex ISP Platform - System Tasks
Backups, log retention, health checks, DB optimization and statistics.
Designed for Kenyan ISP deployments: NAS/RADIUS health, host disk pressure,
UTC timestamps, and safe fallbacks when optional tables don't exist.
"""

import json
import logging
import os
import socket
import subprocess
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional

import psutil
from celery import Task
from sqlalchemy import text
from sqlalchemy.orm import Session

try:
    import redis  # optional
except Exception:
    redis = None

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
    return _now().date()


def _cfg(name: str, default=None):
    """Read from settings, falling back to env var, then default."""
    return getattr(settings, name, os.getenv(name, default))


def _row_to_dict(row) -> Dict[str, Any]:
    if row is None:
        return {}
    mapping = getattr(row, "_mapping", None)
    if mapping is not None:
        return dict(mapping)
    try:
        return dict(row)
    except Exception:
        return {}


def _json_safe(obj: Any) -> Any:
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


def _company_info(db: Session) -> Dict[str, Any]:
    info = {
        "company_name": _cfg("COMPANY_NAME", "Apex ISP"),
        "company_email": _cfg("COMPANY_EMAIL", os.getenv("ALERT_EMAIL", "")),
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


def _alert_recipient(db: Session) -> Optional[str]:
    override = os.getenv("ALERT_EMAIL", "").strip()
    if override:
        return override
    info = _company_info(db)
    return (info.get("company_email") or "").strip() or None


def _write_json_snapshot(kind: str, payload: Dict[str, Any], when: date) -> Optional[str]:
    """Fallback storage when optional tables don't exist."""
    try:
        out_dir = os.getenv("SYSTEM_SNAPSHOT_DIR", "/tmp/apex-system")
        os.makedirs(out_dir, exist_ok=True)
        path = os.path.join(out_dir, f"{kind}-{when.isoformat()}.json")
        with open(path, "w", encoding="utf-8") as f:
            f.write(json.dumps(_json_safe(payload), default=str))
        return path
    except Exception as e:
        logger.warning(f"Snapshot write failed ({kind}): {e}")
        return None


def _table_exists(db: Session, name: str) -> bool:
    try:
        row = db.execute(
            text(
                "SELECT COUNT(*) AS c FROM information_schema.tables "
                "WHERE table_schema = DATABASE() AND table_name = :n"
            ),
            {"n": name},
        ).fetchone()
        return bool(row and int(row.c or 0) > 0)
    except Exception:
        return False


def _cleanup_old_backups(backup_dir: str, retention_days: int) -> int:
    removed = 0
    try:
        cutoff = datetime.utcnow() - timedelta(days=retention_days)
        if not os.path.isdir(backup_dir):
            return 0
        for name in os.listdir(backup_dir):
            if not name.endswith(".sql") and not name.endswith(".sql.gz"):
                continue
            path = os.path.join(backup_dir, name)
            try:
                mtime = datetime.utcfromtimestamp(os.path.getmtime(path))
                if mtime < cutoff:
                    os.remove(path)
                    removed += 1
            except Exception:
                continue
        return removed
    except Exception as e:
        logger.warning(f"Backup cleanup failed: {e}")
        return 0


def _mysqldump(db_host: str, db_port: int, db_user: str, db_password: str, db_name: str, out_path: str) -> int:
    """Run mysqldump with password passed via env (not CLI args)."""
    env = os.environ.copy()
    if db_password:
        env["MYSQL_PWD"] = str(db_password)
    cmd = [
        "mysqldump",
        f"--host={db_host}",
        f"--port={db_port}",
        f"--user={db_user}",
        "--single-transaction",
        "--routines",
        "--triggers",
        "--quick",
        db_name,
    ]
    with open(out_path, "w", encoding="utf-8") as f:
        result = subprocess.run(cmd, stdout=f, stderr=subprocess.PIPE, text=True, env=env)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "mysqldump failed")
    return os.path.getsize(out_path)


def _tcp_probe(host: str, port: int, timeout: float = 2.0) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except Exception:
        return False


# =========================================================
# BASE TASK (FIXED)
# =========================================================

class DatabaseTask(Task):
    """Base task with app DB session."""

    def __call__(self, *args, **kwargs):
        db = next(get_app_db())
        try:
            return self.run(db, *args, **kwargs)
        finally:
            db.close()


# =========================================================
# 1. BACKUP
# =========================================================

@celery.task(bind=True, base=DatabaseTask, soft_time_limit=1800, time_limit=2400)
def backup_database(self, db: Session):
    logger.info("Starting database backup")
    timestamp = _now().strftime("%Y%m%d_%H%M%S")
    backup_dir = os.getenv("BACKUP_DIR", "/app/backups")
    os.makedirs(backup_dir, exist_ok=True)

    retention_days = int(_cfg("BACKUP_RETENTION_DAYS", os.getenv("BACKUP_RETENTION_DAYS", 14)))

    app_host = _cfg("DB_HOST", os.getenv("DB_HOST", "mysql"))
    app_port = int(_cfg("DB_PORT", os.getenv("DB_PORT", 3306)))
    app_user = _cfg("DB_USER", os.getenv("DB_USER", "apex"))
    app_pass = _cfg("DB_PASSWORD", os.getenv("DB_PASSWORD", ""))
    app_name = _cfg("DB_NAME", os.getenv("DB_NAME", "apex_isp"))

    radius_host = _cfg("RADIUS_DB_HOST", os.getenv("RADIUS_DB_HOST", "freeradius"))
    radius_port = int(_cfg("RADIUS_DB_PORT", os.getenv("RADIUS_DB_PORT", 3306)))
    radius_user = _cfg("RADIUS_DB_USER", os.getenv("RADIUS_DB_USER", app_user))
    radius_pass = _cfg("RADIUS_DB_PASSWORD", os.getenv("RADIUS_DB_PASSWORD", app_pass))
    radius_name = _cfg("RADIUS_DB_NAME", os.getenv("RADIUS_DB_NAME", "radius"))

    app_file = os.path.join(backup_dir, f"apex_app_{timestamp}.sql")
    radius_file = os.path.join(backup_dir, f"apex_radius_{timestamp}.sql")

    results: Dict[str, Any] = {
        "timestamp": timestamp,
        "app_backup": app_file,
        "radius_backup": radius_file,
        "app_size": 0,
        "radius_size": 0,
        "app_ok": False,
        "radius_ok": False,
        "errors": [],
        "retention_days": retention_days,
    }

    try:
        results["app_size"] = _mysqldump(app_host, app_port, app_user, app_pass, app_name, app_file)
        results["app_ok"] = True
    except Exception as e:
        msg = f"App DB backup failed: {e}"
        logger.error(msg)
        results["errors"].append(msg)

    try:
        results["radius_size"] = _mysqldump(radius_host, radius_port, radius_user, radius_pass, radius_name, radius_file)
        results["radius_ok"] = True
    except Exception as e:
        msg = f"RADIUS DB backup failed: {e}"
        logger.warning(msg)
        results["errors"].append(msg)

    # Persist backup record if `system_backups` exists; otherwise snapshot file
    if _table_exists(db, "system_backups"):
        try:
            for kind, path, size, ok in (
                ("application", app_file, results["app_size"], results["app_ok"]),
                ("radius", radius_file, results["radius_size"], results["radius_ok"]),
            ):
                db.execute(
                    text(
                        "INSERT INTO system_backups "
                        "(backup_type, file_path, file_size, status, error_message, created_at) "
                        "VALUES (:t, :p, :s, :st, :e, :c)"
                    ),
                    {
                        "t": kind,
                        "p": path,
                        "s": size,
                        "st": "completed" if ok else "failed",
                        "e": None if ok else "; ".join(results["errors"])[:500],
                        "c": _now(),
                    },
                )
            db.commit()
        except Exception as e:
            db.rollback()
            logger.warning(f"system_backups insert failed: {e}")
    else:
        _write_json_snapshot("backup", results, _today())

    results["removed_old"] = _cleanup_old_backups(backup_dir, retention_days)

    logger.info(
        f"Backup finished: app={results['app_size']}B, radius={results['radius_size']}B, "
        f"removed_old={results['removed_old']}"
    )

    if not results["app_ok"] and not results["radius_ok"]:
        raise RuntimeError("Both database backups failed")

    return {
        "status": "completed" if (results["app_ok"] and results["radius_ok"]) else "partial",
        **{k: results[k] for k in ("app_backup", "radius_backup", "app_size", "radius_size", "removed_old", "timestamp")},
        "errors": results["errors"],
    }


# =========================================================
# 2. LOG CLEANUP
# =========================================================

@celery.task(bind=True, base=DatabaseTask, soft_time_limit=600)
def cleanup_old_logs(self, db: Session):
    logger.info("Cleaning up old logs")

    deleted_audit = 0
    deleted_radius = 0
    deleted_postauth = 0
    deleted_usage = 0
    skipped: List[str] = []

    # App DB: optional tables guarded
    for table, cutoff_days, label in (
        ("audit_logs", 365, "audit"),
        ("usage_aggregates", 730, "usage"),
    ):
        if not _table_exists(db, table):
            skipped.append(table)
            continue
        try:
            cutoff = _now() - timedelta(days=cutoff_days)
            col = "date" if table == "usage_aggregates" else "created_at"
            res = db.execute(text(f"DELETE FROM {table} WHERE {col} < :c"), {"c": cutoff})
            if label == "audit":
                deleted_audit = res.rowcount or 0
            else:
                deleted_usage = res.rowcount or 0
        except Exception as e:
            logger.warning(f"{table} cleanup failed: {e}")

    db.commit()

    # RADIUS DB
    radius_db = next(get_radius_db())
    try:
        try:
            cutoff = _now() - timedelta(days=730)
            res = radius_db.execute(
                text("DELETE FROM radacct WHERE acctstarttime < :c"), {"c": cutoff}
            )
            deleted_radius = res.rowcount or 0
            radius_db.commit()
        except Exception as e:
            radius_db.rollback()
            logger.warning(f"radacct cleanup failed: {e}")

        try:
            cutoff = _now() - timedelta(days=180)
            res = radius_db.execute(
                text("DELETE FROM radpostauth WHERE authdate < :c"), {"c": cutoff}
            )
            deleted_postauth = res.rowcount or 0
            radius_db.commit()
        except Exception as e:
            radius_db.rollback()
            logger.warning(f"radpostauth cleanup failed: {e}")
    finally:
        radius_db.close()

    logger.info(
        f"Log cleanup: audit={deleted_audit}, radius={deleted_radius}, "
        f"postauth={deleted_postauth}, usage={deleted_usage}, skipped={skipped}"
    )

    return {
        "status": "completed",
        "deleted_audit_logs": deleted_audit,
        "deleted_radius_logs": deleted_radius,
        "deleted_postauth_logs": deleted_postauth,
        "deleted_usage_logs": deleted_usage,
        "skipped_tables": skipped,
    }


# =========================================================
# 3. HEALTH CHECK
# =========================================================

@celery.task(bind=True, base=DatabaseTask, soft_time_limit=120)
def system_health_check(self, db: Session):
    logger.info("Performing system health check")

    issues: List[str] = []
    warnings: List[str] = []
    health: Dict[str, Any] = {"timestamp": _now().isoformat()}

    # --- Resources ---
    try:
        mem = psutil.virtual_memory()
        health["memory"] = {"total": mem.total, "available": mem.available, "percent": mem.percent}
        if mem.percent > 90:
            issues.append(f"High memory usage: {mem.percent}%")
    except Exception as e:
        warnings.append(f"memory probe failed: {e}")

    try:
        disk_path = os.getenv("HEALTH_DISK_PATH", "/")
        disk = psutil.disk_usage(disk_path)
        disk_pct = (disk.used / disk.total) * 100 if disk.total else 0
        health["disk"] = {"path": disk_path, "total": disk.total, "free": disk.free, "percent": round(disk_pct, 2)}
        if disk_pct > 90:
            issues.append(f"High disk usage on {disk_path}: {disk_pct:.1f}%")
    except Exception as e:
        warnings.append(f"disk probe failed: {e}")

    try:
        cpu = psutil.cpu_percent(interval=0.5)
        health["cpu"] = {"percent": cpu}
        if cpu > 90:
            issues.append(f"High CPU usage: {cpu}%")
    except Exception as e:
        warnings.append(f"cpu probe failed: {e}")

    # --- App DB ---
    try:
        db.execute(text("SELECT 1"))
        health["database"] = "healthy"
    except Exception as e:
        health["database"] = "unhealthy"
        issues.append(f"App DB: {e}")

    # --- RADIUS DB ---
    radius_db = None
    try:
        radius_db = next(get_radius_db())
        radius_db.execute(text("SELECT 1"))
        health["radius_database"] = "healthy"
    except Exception as e:
        health["radius_database"] = "unhealthy"
        issues.append(f"RADIUS DB: {e}")

    # --- FreeRADIUS TCP (auth port) ---
    try:
        fr_host = os.getenv("FREERADIUS_HOST", "freeradius")
        fr_port = int(os.getenv("RADIUS_AUTH_PORT", "1812"))
        health["freeradius_tcp"] = "healthy" if _tcp_probe(fr_host, fr_port) else "unhealthy"
        if health["freeradius_tcp"] != "healthy":
            issues.append(f"FreeRADIUS auth port unreachable ({fr_host}:{fr_port})")
    except Exception as e:
        warnings.append(f"freeradius probe failed: {e}")

    # --- Redis ---
    if redis is not None:
        try:
            r = redis.Redis(
                host=_cfg("REDIS_HOST", os.getenv("REDIS_HOST", "redis")),
                port=int(_cfg("REDIS_PORT", os.getenv("REDIS_PORT", 6379))),
                password=_cfg("REDIS_PASSWORD", os.getenv("REDIS_PASSWORD", "")),
                db=int(_cfg("REDIS_DB", os.getenv("REDIS_DB", 0))),
                socket_connect_timeout=2,
            )
            r.ping()
            health["redis"] = "healthy"
        except Exception as e:
            health["redis"] = "unhealthy"
            issues.append(f"Redis: {e}")
    else:
        health["redis"] = "not_installed"

    # --- Active sessions + NAS health (Kenya power-outage awareness) ---
    active_sessions = 0
    if radius_db is not None:
        try:
            row = radius_db.execute(
                text("SELECT COUNT(*) AS c FROM radacct WHERE acctstoptime IS NULL")
            ).fetchone()
            active_sessions = int(row.c or 0) if row else 0
            health["active_sessions"] = active_sessions
        except Exception as e:
            warnings.append(f"active sessions probe failed: {e}")
        finally:
            try:
                radius_db.close()
            except Exception:
                pass

    try:
        if _table_exists(db, "nas_devices"):
            row = db.execute(
                text(
                    "SELECT "
                    " SUM(CASE WHEN status = 'ONLINE' THEN 1 ELSE 0 END) AS online, "
                    " SUM(CASE WHEN status <> 'ONLINE' THEN 1 ELSE 0 END) AS offline, "
                    " COUNT(*) AS total, "
                    " SUM(CASE WHEN last_seen IS NOT NULL AND last_seen < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE) THEN 1 ELSE 0 END) AS stale "
                    "FROM nas_devices"
                )
            ).fetchone()
            nas = _row_to_dict(row)
            health["nas_devices"] = {
                "online": int(nas.get("online") or 0),
                "offline": int(nas.get("offline") or 0),
                "stale": int(nas.get("stale") or 0),
                "total": int(nas.get("total") or 0),
            }
            if int(nas.get("offline") or 0) > 0:
                issues.append(f"{int(nas['offline'])} NAS device(s) offline (power/network?)")
            if int(nas.get("stale") or 0) > 0:
                warnings.append(f"{int(nas['stale'])} NAS device(s) not seen in 10 min")
    except Exception as e:
        warnings.append(f"nas_devices probe failed: {e}")

    # --- Pending notifications/backups ---
    try:
        if _table_exists(db, "notifications"):
            row = db.execute(
                text("SELECT COUNT(*) AS c FROM notifications WHERE status = 'FAILED' AND created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR)")
            ).fetchone()
            failed_24h = int(row.c or 0) if row else 0
            health["notifications_failed_24h"] = failed_24h
            if failed_24h > 20:
                issues.append(f"{failed_24h} notifications failed in the last 24h")
    except Exception as e:
        warnings.append(f"notifications probe failed: {e}")

    status = "healthy" if not issues and not warnings else ("warning" if not issues else "critical")

    # --- Persist ---
    snapshot = {"status": status, "data": health, "issues": issues, "warnings": warnings}
    if _table_exists(db, "system_health_logs"):
        try:
            db.execute(
                text(
                    "INSERT INTO system_health_logs (status, data, issues, created_at) "
                    "VALUES (:s, :d, :i, :c)"
                ),
                {
                    "s": status,
                    "d": json.dumps(_json_safe(health)),
                    "i": json.dumps(_json_safe(issues)),
                    "c": _now(),
                },
            )
            db.commit()
        except Exception as e:
            db.rollback()
            logger.warning(f"system_health_logs insert failed: {e}")
            _write_json_snapshot("health", snapshot, _today())
    else:
        _write_json_snapshot("health", snapshot, _today())

    # --- Alert on issues ---
    if issues:
        logger.warning(f"System health issues: {issues}")
        recipient = _alert_recipient(db)
        if recipient:
            try:
                from app.tasks.notifications import send_email_notification
                cfg = _company_info(db)
                subject = f"[{cfg['company_name']}] System health alert — {status.upper()}"
                message = (
                    f"{cfg['company_name']} — System health alert at {_now().isoformat()}\n\n"
                    f"Issues:\n- " + "\n- ".join(issues) + "\n\n"
                    + (f"Warnings:\n- " + "\n- ".join(warnings) + "\n\n" if warnings else "")
                    + f"Active sessions: {health.get('active_sessions', 0)}\n"
                    + f"NAS: {health.get('nas_devices', {})}\n"
                )
                send_email_notification.delay(recipient, "general", {"subject": subject, "message": message})
            except Exception as e:
                logger.warning(f"Health alert email dispatch failed: {e}")

    logger.info(f"System health check completed: {status}")
    return {
        "status": status,
        "data": _json_safe(health),
        "issues": issues,
        "warnings": warnings,
        "timestamp": health["timestamp"],
    }


# =========================================================
# 4. DATABASE OPTIMIZE
# =========================================================

_OPTIMIZE_SKIP = {"radacct", "radpostauth", "nat_logs"}  # huge / high-volume tables


@celery.task(bind=True, base=DatabaseTask, soft_time_limit=900)
def optimize_database(self, db: Session):
    logger.info("Optimizing database tables")
    optimized: List[str] = []
    skipped: List[str] = []

    def _safe_optimize(session: Session, table: str) -> bool:
        if not table or not table.replace("_", "").isalnum():
            return False
        try:
            session.execute(text(f"OPTIMIZE TABLE `{table}`"))
            session.commit()
            return True
        except Exception as e:
            session.rollback()
            logger.warning(f"OPTIMIZE TABLE {table} failed: {e}")
            return False

    # App DB tables
    try:
        rows = db.execute(
            text(
                "SELECT table_name AS t FROM information_schema.tables "
                "WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'"
            )
        ).fetchall()
        for r in rows:
            name = getattr(r, "t", None) or getattr(r, "table_name", None)
            if not name:
                continue
            if name in _OPTIMIZE_SKIP:
                skipped.append(name)
                continue
            if _safe_optimize(db, name):
                optimized.append(name)
    except Exception as e:
        logger.warning(f"App table enumeration failed: {e}")

    # RADIUS DB (skip the big ones)
    radius_db = next(get_radius_db())
    try:
        for table in ("radcheck", "radreply", "radusergroup", "radgroupcheck", "radgroupreply"):
            if _safe_optimize(radius_db, table):
                optimized.append(f"radius.{table}")
        for big in ("radacct", "radpostauth"):
            skipped.append(f"radius.{big}")
    finally:
        radius_db.close()

    logger.info(f"Optimized {len(optimized)} tables (skipped {len(skipped)})")
    return {
        "status": "completed",
        "optimized_tables": optimized,
        "skipped_tables": skipped,
        "total_tables": len(optimized),
    }


# =========================================================
# 5. SYSTEM STATISTICS
# =========================================================

@celery.task(bind=True, base=DatabaseTask, soft_time_limit=120)
def update_system_statistics(self, db: Session):
    logger.info("Updating system statistics")
    stats: Dict[str, Any] = {}
    cfg = _company_info(db)

    try:
        # Customers
        stats["customers"] = _row_to_dict(
            db.execute(
                text(
                    "SELECT COUNT(*) AS total_customers, "
                    " SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active_customers, "
                    " SUM(CASE WHEN status = 'SUSPENDED' THEN 1 ELSE 0 END) AS suspended_customers, "
                    " SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_customers "
                    "FROM customers"
                )
            ).fetchone()
        )

        # Subscriptions
        stats["subscriptions"] = _row_to_dict(
            db.execute(
                text(
                    "SELECT COUNT(*) AS total_subscriptions, "
                    " SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active_subscriptions, "
                    " SUM(CASE WHEN status = 'SUSPENDED' THEN 1 ELSE 0 END) AS suspended_subscriptions, "
                    " SUM(CASE WHEN status = 'EXPIRED' THEN 1 ELSE 0 END) AS expired_subscriptions "
                    "FROM subscriptions"
                )
            ).fetchone()
        )

        # Financials for the current month (created_at, not issue_date)
        stats["financials"] = _row_to_dict(
            db.execute(
                text(
                    "SELECT COUNT(*) AS total_invoices, "
                    " SUM(CASE WHEN status = 'PAID' THEN 1 ELSE 0 END) AS paid_invoices, "
                    " SUM(CASE WHEN status = 'OVERDUE' THEN 1 ELSE 0 END) AS overdue_invoices, "
                    " COALESCE(SUM(CASE WHEN status = 'PAID' THEN total_amount ELSE 0 END), 0) AS total_revenue, "
                    " COALESCE(SUM(CASE WHEN status NOT IN ('PAID','VOID') THEN balance_due ELSE 0 END), 0) AS outstanding_balance "
                    "FROM invoices "
                    "WHERE YEAR(created_at) = YEAR(UTC_TIMESTAMP()) "
                    "  AND MONTH(created_at) = MONTH(UTC_TIMESTAMP())"
                )
            ).fetchone()
        )

        # Tickets
        try:
            stats["tickets"] = _row_to_dict(
                db.execute(
                    text(
                        "SELECT COUNT(*) AS total_tickets, "
                        " SUM(CASE WHEN status IN ('OPEN','IN_PROGRESS') THEN 1 ELSE 0 END) AS open_tickets, "
                        " SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved_tickets "
                        "FROM tickets"
                    )
                ).fetchone()
            )
        except Exception:
            stats["tickets"] = {}

        # Active sessions from RADIUS
        radius_db = next(get_radius_db())
        try:
            stats["sessions"] = _row_to_dict(
                radius_db.execute(
                    text(
                        "SELECT COUNT(*) AS active_sessions, "
                        " COUNT(DISTINCT nasipaddress) AS active_nas "
                        "FROM radacct WHERE acctstoptime IS NULL"
                    )
                ).fetchone()
            )
        finally:
            radius_db.close()

        stats["currency"] = cfg["currency"]
        stats["generated_at"] = _now().isoformat()
        stats = _json_safe(stats)

        # Persist if the table exists
        if _table_exists(db, "system_statistics"):
            try:
                db.execute(
                    text(
                        "INSERT INTO system_statistics (stats_date, data, created_at, updated_at) "
                        "VALUES (:d, :j, :c, :u) "
                        "ON DUPLICATE KEY UPDATE data = VALUES(data), updated_at = VALUES(updated_at)"
                    ),
                    {
                        "d": _today(),
                        "j": json.dumps(stats),
                        "c": _now(),
                        "u": _now(),
                    },
                )
                db.commit()
            except Exception as e:
                db.rollback()
                logger.warning(f"system_statistics insert failed: {e}")
                _write_json_snapshot("stats", stats, _today())
        else:
            _write_json_snapshot("stats", stats, _today())

        logger.info("System statistics updated")
        return {"status": "completed", "statistics": stats, "timestamp": stats["generated_at"]}
    except Exception as e:
        db.rollback()
        logger.error(f"System statistics update failed: {e}")
        raise