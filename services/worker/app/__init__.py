"""
Apex ISP Platform - Tasks Package
Exports the scheduled/background task modules so Celery registers them at worker startup.

Why this file matters:
- Celery only registers tasks that have been imported by the time the worker
  initializes. If a task module is not imported (and not listed in
  `Celery(include=[...])`), `some_task.delay(...)` fails with `NotRegistered`.
- Our `services/worker/app/celery.py` already includes the five modules, but this
  package __init__ is a belt-and-braces guarantee: any code that does
  `import app.tasks` (or `from app.tasks import billing`) will also register them.
"""

# Import task modules so Celery registers them on worker boot.
from . import billing         # noqa: F401
from . import notifications   # noqa: F401
from . import radius          # noqa: F401
from . import reports         # noqa: F401
from . import system          # noqa: F401

__all__ = [
    "billing",
    "notifications",
    "radius",
    "reports",
    "system",
]

# Convenience re-exports (optional, keeps callers readable):
# from app.tasks import billing, notifications, radius, reports, system
# from app.tasks.billing import generate_monthly_invoices, process_overdue_accounts
# from app.tasks.radius import send_coa_disconnect, send_coa_activate, send_coa_rate_limit
# from app.tasks.notifications import send_sms_notification, send_email_notification
# from app.tasks.reports import generate_daily_reports, generate_weekly_reports, generate_monthly_reports
# from app.tasks.system import backup_database, system_health_check, update_system_statistics