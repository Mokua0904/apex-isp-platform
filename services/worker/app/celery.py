"""
Apex ISP Platform - Celery Configuration
Background tasks for billing, notifications, RADIUS, reports and system maintenance.

Notes for operations:
- Beat is intended to run in Africa/Nairobi business hours.
- Set CELERY_QUEUES_ENABLED=true in env to enable per-module queues; otherwise
  all tasks go to the default queue so a single worker consumes everything.
- Install 'tzdata' in the worker image (Debian: apt-get install tzdata,
  Alpine: apk add tzdata, or pip install tzdata) so 'Africa/Nairobi' resolves.
"""

import os
from celery import Celery
from celery.schedules import crontab

from app.config import settings

# ---------------------------------------------------------
# App
# ---------------------------------------------------------

celery = Celery(
    "apex_worker",
    broker=settings.CELERY_BROKER_URL,
    backend=settings.CELERY_RESULT_BACKEND,
    include=[
        "app.tasks.billing",
        "app.tasks.notifications",
        "app.tasks.radius",
        "app.tasks.reports",
        "app.tasks.system",
    ],
)

# ---------------------------------------------------------
# Routing (optional)
# ---------------------------------------------------------

_QUEUES_ENABLED = str(
    os.getenv("CELERY_QUEUES_ENABLED", getattr(settings, "CELERY_QUEUES_ENABLED", "false"))
).lower() in ("1", "true", "yes")

_TASK_ROUTES = (
    {
        "app.tasks.billing.*": {"queue": "billing"},
        "app.tasks.notifications.*": {"queue": "notifications"},
        "app.tasks.radius.*": {"queue": "radius"},
        "app.tasks.reports.*": {"queue": "reports"},
        "app.tasks.system.*": {"queue": "system"},
    }
    if _QUEUES_ENABLED
    else {}
)

# ---------------------------------------------------------
# Broker safety for Redis
# ---------------------------------------------------------

_VISIBILITY_TIMEOUT = int(os.getenv("CELERY_VISIBILITY_TIMEOUT", "3600"))  # >= longest task (backup)

_BROKER_TRANSPORT_OPTIONS = {
    "visibility_timeout": _VISIBILITY_TIMEOUT,
    "socket_timeout": int(os.getenv("CELERY_SOCKET_TIMEOUT", "30")),
    "socket_connect_timeout": int(os.getenv("CELERY_SOCKET_CONNECT_TIMEOUT", "10")),
    "retry_on_timeout": True,
}

# ---------------------------------------------------------
# Configuration
# ---------------------------------------------------------

celery.conf.update(
    # --- Serialization ---
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    result_expires=int(os.getenv("CELERY_RESULT_EXPIRES", "3600")),

    # --- Timezone (Kenya) ---
    timezone=os.getenv("CELERY_TIMEZONE", "Africa/Nairobi"),
    enable_utc=True,

    # --- Routing ---
    task_routes=_TASK_ROUTES,
    task_default_queue="default",
    task_create_missing_queues=True,

    # --- Broker / backend safety ---
    broker_connection_retry_on_startup=True,
    broker_transport_options=_BROKER_TRANSPORT_OPTIONS,
    result_backend_transport_options={"visibility_timeout": _VISIBILITY_TIMEOUT},

    # --- Worker behavior ---
    worker_prefetch_multiplier=1,
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_max_tasks_per_child=int(os.getenv("CELERY_MAX_TASKS_PER_CHILD", "500")),
    worker_cancel_long_running_tasks_on_connection_loss=True,

    # --- Defaults for tasks that don't set their own ---
    task_default_retry_delay=60,
    task_max_retries=3,
    task_soft_time_limit=int(os.getenv("CELERY_DEFAULT_SOFT_TIME_LIMIT", "1800")),
    task_time_limit=int(os.getenv("CELERY_DEFAULT_TIME_LIMIT", "2400")),

    # --- Monitoring ---
    worker_send_task_events=True,
    task_send_sent_event=True,

    # ---------------------------------------------------------
    # Beat schedule (Africa/Nairobi business time unless overridden)
    # Each periodic task expires if it cannot run promptly, so a beat backlog
    # does not queue up duplicate runs after downtime.
    # ---------------------------------------------------------
    beat_schedule={
        # ----- Billing (prepaid / expiry-driven) -----
        "generate-invoices-daily": {
            "task": "app.tasks.billing.generate_monthly_invoices",
            "schedule": crontab(hour=6, minute=30),  # 06:30 EAT, idempotent per (customer, period_start)
            "options": {"expires": 3600},
        },
        "process-overdue-accounts": {
            "task": "app.tasks.billing.process_overdue_accounts",
            "schedule": crontab(hour=7, minute=0),
            "options": {"expires": 3600},
        },
        "send-payment-reminders-morning": {
            "task": "app.tasks.billing.send_payment_reminders",
            "schedule": crontab(hour=8, minute=30),
            "options": {"expires": 3600},
        },
        "send-payment-reminders-evening": {
            "task": "app.tasks.billing.send_payment_reminders",
            "schedule": crontab(hour=17, minute=30),
            "options": {"expires": 3600},
        },

        # ----- Usage & quotas -----
        "update-usage-aggregates": {
            "task": "app.tasks.radius.update_usage_aggregates",
            "schedule": crontab(minute="*/15"),
            "options": {"expires": 600},
        },
        "check-quota-limits": {
            "task": "app.tasks.radius.check_quota_limits",
            "schedule": crontab(minute="*/30"),
            "options": {"expires": 900},
        },
        "reset-monthly-quotas": {
            "task": "app.tasks.radius.reset_monthly_quotas",
            "schedule": crontab(hour=0, minute=5, day_of_month=1),
            "options": {"expires": 1800},
        },
        "sync-active-session-count": {
            "task": "app.tasks.radius.sync_active_session_count",
            "schedule": crontab(minute="*/5"),
            "options": {"expires": 240},
        },

        # ----- Notifications -----
        "process-pending-notifications": {
            "task": "app.tasks.notifications.process_pending_notifications",
            "schedule": crontab(minute="*/2"),
            "options": {"expires": 120},
        },
        "cleanup-sent-notifications": {
            "task": "app.tasks.notifications.cleanup_sent_notifications",
            "schedule": crontab(hour=4, minute=30),
            "options": {"expires": 3600},
        },

        # ----- System maintenance -----
        "backup-database": {
            "task": "app.tasks.system.backup_database",
            "schedule": crontab(hour=1, minute=30),
            "options": {"expires": 1800},
        },
        "cleanup-old-logs": {
            "task": "app.tasks.system.cleanup_old_logs",
            "schedule": crontab(hour=3, minute=0),
            "options": {"expires": 3600},
        },
        "optimize-database-weekly": {
            "task": "app.tasks.system.optimize_database",
            "schedule": crontab(hour=3, minute=30, day_of_week="sun"),
            "options": {"expires": 3600},
        },
        "update-system-statistics": {
            "task": "app.tasks.system.update_system_statistics",
            "schedule": crontab(hour=0, minute=15),
            "options": {"expires": 900},
        },
        "system-health-check": {
            "task": "app.tasks.system.system_health_check",
            "schedule": crontab(minute="*/10"),
            "options": {"expires": 480},
        },

        # ----- Reports -----
        "generate-daily-reports": {
            "task": "app.tasks.reports.generate_daily_reports",
            "schedule": crontab(hour=8, minute=0),
            "options": {"expires": 3600},
        },
        "generate-weekly-reports": {
            "task": "app.tasks.reports.generate_weekly_reports",
            "schedule": crontab(hour=8, minute=15, day_of_week="mon"),
            "options": {"expires": 7200},
        },
        "generate-monthly-reports": {
            "task": "app.tasks.reports.generate_monthly_reports",
            "schedule": crontab(hour=9, minute=0, day_of_month=1),
            "options": {"expires": 7200},
        },
    },
)

# Auto-discover any tasks not listed in include
celery.autodiscover_tasks(["app"])

if __name__ == "__main__":
    celery.start()