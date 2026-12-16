"""
Apex ISP Platform - Notification Tasks
SMS (Africa's Talking / Twilio / HTTP) + Email (SMTP) with delivery outcomes,
dedupe protection and scheduling. Writes into the shared `notifications` table.
"""

import json
import logging
import os
import re
import smtplib
import hashlib
from datetime import datetime, timedelta
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any, Dict, Optional
from urllib import request as urlrequest
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
import base64

from celery import Task
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.celery import celery
from app.database import get_app_db
from app.config import settings

try:
    from twilio.rest import Client as TwilioClient
except Exception:  # twilio optional
    TwilioClient = None

try:
    from jinja2 import Environment
    _JINJA = Environment(autoescape=False)
except Exception:
    _JINJA = None

logger = logging.getLogger(__name__)


# =========================================================
# BASE TASK (FIXED: passes db to self.run)
# =========================================================

class DatabaseTask(Task):
    """Base task class with database session management"""

    def __call__(self, *args, **kwargs):
        db = next(get_app_db())
        try:
            return self.run(db, *args, **kwargs)
        finally:
            db.close()


# =========================================================
# HELPERS
# =========================================================

def _now() -> datetime:
    return datetime.utcnow()


def _cfg(name: str, default=None):
    return getattr(settings, name, os.getenv(name, default))


def _company_info(db: Session) -> Dict[str, Any]:
    info = {
        "company_name": _cfg("COMPANY_NAME", "Apex ISP"),
        "company_email": _cfg("COMPANY_EMAIL", ""),
        "company_phone": _cfg("COMPANY_PHONE", ""),
        "currency": _cfg("DEFAULT_CURRENCY", "KES"),
        "mpesa_paybill": _cfg("MPESA_PAYBILL", ""),
        "sms_sender_id": _cfg("SMS_SENDER_ID", "APEXISP"),
    }
    try:
        row = db.execute(
            text(
                "SELECT company_name, company_email, support_phone, currency, "
                "mpesa_paybill, sms_sender_id FROM system_settings ORDER BY id ASC LIMIT 1"
            )
        ).fetchone()
        if row:
            info["company_name"] = row.company_name or info["company_name"]
            info["company_email"] = row.company_email or info["company_email"]
            info["company_phone"] = row.support_phone or info["company_phone"]
            info["currency"] = row.currency or info["currency"]
            info["mpesa_paybill"] = row.mpesa_paybill or info["mpesa_paybill"]
            info["sms_sender_id"] = row.sms_sender_id or info["sms_sender_id"]
    except Exception as e:
        logger.debug(f"system_settings read skipped: {e}")
    return info


def _normalize_kenyan_phone(phone: Optional[str]) -> Optional[str]:
    if not phone:
        return None
    raw = str(phone).strip()
    if raw.startswith("+"):
        digits = re.sub(r"\D", "", raw)
        if digits.startswith("254") and len(digits) == 12:
            return f"+{digits}"
        return f"+{digits}" if len(digits) >= 10 else None
    digits = re.sub(r"\D", "", raw)
    if digits.startswith("254") and len(digits) == 12:
        return f"+{digits}"
    if digits.startswith("0") and len(digits) == 10:
        return f"+254{digits[1:]}"
    if len(digits) == 9 and (digits.startswith("7") or digits.startswith("1")):
        return f"+254{digits}"
    if len(digits) >= 10:
        return f"+{digits}"
    return None


def _render(template_str: str, context: Dict[str, Any]) -> str:
    if not template_str:
        return ""
    ctx = dict(context or {})
    if _JINJA:
        try:
            return _JINJA.from_string(template_str).render(**ctx)
        except Exception:
            pass
    def repl(m):
        key = m.group(1).strip()
        return str(ctx.get(key, ""))
    return re.sub(r"\{\{\s*([^}]+)\s*\}\}", repl, template_str)


def _hash_dedupe(*parts: str) -> str:
    return hashlib.sha256("|".join(p or "" for p in parts).encode("utf-8")).hexdigest()


def _map_type(template_name: str) -> str:
    return {
        "invoice_generated": "GENERAL",
        "payment_reminder": "EXPIRY_REMINDER",
        "payment_confirmation": "PAYMENT_CONFIRMATION",
        "service_suspended": "SUSPENSION",
        "service_reactivated": "REACTIVATION",
        "welcome": "WELCOME",
        "complaint_update": "COMPLAINT_UPDATE",
        "quota_warning": "GENERAL",
        "quota_exceeded": "SUSPENSION",
        "fup_applied": "GENERAL",
    }.get(template_name, "GENERAL")


# =========================================================
# DEFAULT TEMPLATES
# =========================================================

EMAIL_TEMPLATES = {
    "invoice_generated": {
        "subject": "New Invoice {{invoice_number}} - {{company_name}}",
        "body": """Dear {{customer_name}},

A new invoice has been generated for your {{plan_name}} service.

Invoice: {{invoice_number}}
Amount: {{currency}} {{amount}}
Due date: {{due_date}}

Pay via M-Pesa (Paybill {{mpesa_paybill}}) to avoid interruption.

{{company_name}}
{{company_phone}}""",
    },
    "payment_reminder": {
        "subject": "Payment Reminder - Invoice {{invoice_number}}",
        "body": """Dear {{customer_name}},

Your invoice {{invoice_number}} is due in {{days_until_due}} day(s).

Amount: {{currency}} {{amount}}
Due date: {{due_date}}

{{company_name}}
{{company_phone}}""",
    },
    "payment_confirmation": {
        "subject": "Payment Received - {{company_name}}",
        "body": """Dear {{customer_name}},

Thank you for your payment. Your Apex ISP service is active.

Reference: {{reference}}
Expiry: {{expiry_date}}

{{company_name}}""",
    },
    "service_suspended": {
        "subject": "Service Suspended - Overdue Payment",
        "body": """Dear {{customer_name}},

Your service ({{username}}) has been suspended due to non-payment.
Pay via M-Pesa (Paybill {{mpesa_paybill}}) to reactivate.

{{company_name}}
{{company_phone}}""",
    },
    "service_reactivated": {
        "subject": "Service Reactivated - Welcome Back",
        "body": """Dear {{customer_name}},

Your service ({{username}}) has been reactivated.

{{company_name}}""",
    },
    "welcome": {
        "subject": "Welcome to {{company_name}}",
        "body": """Dear {{customer_name}},

Welcome to {{company_name}}! Your account is active.

Username: {{username}}
Plan: {{plan_name}}

{{company_name}}""",
    },
    "quota_warning": {
        "subject": "Data Usage Warning - {{percentage}}% Used",
        "body": """Dear {{customer_name}},

You have used {{percentage}}% of your {{plan_name}} data quota.
Used: {{used_quota}} / {{total_quota}}

{{company_name}}""",
    },
    "quota_exceeded": {
        "subject": "Data Quota Exceeded - Service Suspended",
        "body": """Dear {{customer_name}},

Your data quota for {{plan_name}} has been exceeded.
Used: {{used_quota}} / {{total_quota}}

{{company_name}}""",
    },
    "fup_applied": {
        "subject": "Fair Usage Policy Applied",
        "body": """Dear {{customer_name}},

You exceeded your {{plan_name}} data quota. Speed reduced to {{new_speed}}.

{{company_name}}""",
    },
    "complaint_update": {
        "subject": "Support Ticket Update - {{ticket_number}}",
        "body": """Dear {{customer_name}},

Your ticket {{ticket_number}} ({{subject}}) is now {{status}}.
{{note}}

{{company_name}}""",
    },
    "general": {
        "subject": "{{subject}}",
        "body": "{{message}}",
    },
}

SMS_TEMPLATES = {
    "invoice_generated": (
        "Dear {{customer_name}}, your Apex ISP invoice {{invoice_number}} for "
        "{{currency}} {{amount}} is due {{due_date}}. Pay via M-Pesa Paybill {{mpesa_paybill}}."
    ),
    "payment_reminder": (
        "Dear {{customer_name}}, invoice {{invoice_number}} of {{currency}} {{amount}} "
        "is due in {{days_until_due}} day(s). Pay via M-Pesa to stay connected."
    ),
    "payment_confirmation": (
        "Thank you {{customer_name}}. Payment received. Your Apex ISP service is active "
        "until {{expiry_date}}."
    ),
    "service_suspended": (
        "Dear {{customer_name}}, your Apex ISP service ({{username}}) was suspended "
        "due to non-payment. Pay via M-Pesa to reactivate."
    ),
    "service_reactivated": (
        "Welcome back {{customer_name}}! Your Apex ISP service ({{username}}) is active."
    ),
    "welcome": (
        "Welcome {{customer_name}} to Apex ISP! Username: {{username}} Plan: {{plan_name}}."
    ),
    "quota_warning": (
        "Data warning: {{percentage}}% of {{plan_name}} used. Upgrade to avoid slowdown."
    ),
    "quota_exceeded": (
        "Data quota exceeded on {{plan_name}}. Service suspended. Upgrade or wait for reset."
    ),
    "fup_applied": (
        "Fair usage applied on {{plan_name}}. Speed reduced to {{new_speed}}."
    ),
    "complaint_update": (
        "Ticket {{ticket_number}} ({{subject}}) is now {{status}}. {{note}}"
    ),
    "general": "{{message}}",
}


# =========================================================
# PROVIDER DISPATCH
# =========================================================

def _send_via_africastalking(phone: str, message: str) -> Dict[str, Any]:
    username = _cfg("AFRICASTALKING_USERNAME", os.getenv("AFRICASTALKING_USERNAME", ""))
    api_key = _cfg("AFRICASTALKING_API_KEY", os.getenv("AFRICASTALKING_API_KEY", ""))
    sender = _cfg("AFRICASTALKING_SENDER_ID", os.getenv("AFRICASTALKING_SENDER_ID", "APEXISP"))
    if not username or not api_key:
        return {"success": False, "provider": "AFRICASTALKING", "error": "Africa's Talking not configured"}

    data = {"username": username, "to": phone, "message": message}
    if sender:
        data["from"] = sender
    req = urlrequest.Request(
        "https://api.africastalking.com/version1/messaging",
        data=urlencode(data).encode("utf-8"),
        headers={
            "apiKey": api_key,
            "Accept": "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    try:
        with urlrequest.urlopen(req, timeout=15) as resp:
            body = json.loads(resp.read().decode("utf-8") or "{}")
        rec = (body.get("SMSMessageData") or {}).get("Recipients", [{}])[0] or {}
        if rec.get("statusCode") and int(rec["statusCode"]) >= 400:
            return {"success": False, "provider": "AFRICASTALKING", "error": rec.get("status") or "rejected"}
        return {"success": True, "provider": "AFRICASTALKING", "provider_message_id": rec.get("messageId") or "AT_SENT"}
    except HTTPError as e:
        return {"success": False, "provider": "AFRICASTALKING", "error": f"HTTP {e.code}"}
    except Exception as e:
        return {"success": False, "provider": "AFRICASTALKING", "error": str(e)}


def _send_via_twilio(phone: str, message: str) -> Dict[str, Any]:
    sid = _cfg("TWILIO_ACCOUNT_SID", os.getenv("TWILIO_ACCOUNT_SID", ""))
    token = _cfg("TWILIO_AUTH_TOKEN", os.getenv("TWILIO_AUTH_TOKEN", ""))
    from_num = _cfg("TWILIO_FROM_NUMBER", os.getenv("TWILIO_FROM_NUMBER", ""))
    if not sid or not token or not from_num:
        return {"success": False, "provider": "TWILIO", "error": "Twilio not configured"}

    if TwilioClient:
        try:
            client = TwilioClient(sid, token)
            msg = client.messages.create(body=message, from_=from_num, to=phone)
            return {"success": True, "provider": "TWILIO", "provider_message_id": msg.sid}
        except Exception as e:
            return {"success": False, "provider": "TWILIO", "error": str(e)}

    # Fallback via HTTP
    url = f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json"
    data = urlencode({"To": phone, "From": from_num, "Body": message}).encode("utf-8")
    auth = base64.b64encode(f"{sid}:{token}".encode()).decode()
    req = urlrequest.Request(
        url, data=data,
        headers={
            "Authorization": f"Basic {auth}",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    try:
        with urlrequest.urlopen(req, timeout=15) as resp:
            body = json.loads(resp.read().decode("utf-8") or "{}")
        return {"success": True, "provider": "TWILIO", "provider_message_id": body.get("sid", "TWILIO_SENT")}
    except Exception as e:
        return {"success": False, "provider": "TWILIO", "error": str(e)}


def _send_via_http(phone: str, message: str) -> Dict[str, Any]:
    url = os.getenv("SMS_HTTP_GATEWAY_URL", "")
    api_key = os.getenv("SMS_HTTP_API_KEY", "")
    username = os.getenv("SMS_HTTP_USERNAME", "")
    password = os.getenv("SMS_HTTP_PASSWORD", "")
    sender = os.getenv("SMS_HTTP_SENDER_ID", "APEXISP")
    if not url:
        return {"success": False, "provider": "HTTP", "error": "HTTP SMS gateway not configured"}

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    elif username and password:
        headers["Authorization"] = "Basic " + base64.b64encode(f"{username}:{password}".encode()).decode()

    payload = json.dumps({"to": phone, "message": message, "senderId": sender, "username": username or None}).encode()
    req = urlrequest.Request(url, data=payload, headers=headers, method="POST")
    try:
        with urlrequest.urlopen(req, timeout=15) as resp:
            body = json.loads(resp.read().decode("utf-8") or "{}")
        return {"success": True, "provider": "HTTP", "provider_message_id": body.get("messageId") or body.get("id") or "HTTP_SENT"}
    except Exception as e:
        return {"success": False, "provider": "HTTP", "error": str(e)}


def _dispatch_sms(phone: str, message: str) -> Dict[str, Any]:
    provider = os.getenv("SMS_PROVIDER", "").upper()
    if not provider:
        if os.getenv("AFRICASTALKING_USERNAME") and os.getenv("AFRICASTALKING_API_KEY"):
            provider = "AFRICASTALKING"
        elif os.getenv("TWILIO_ACCOUNT_SID") and os.getenv("TWILIO_AUTH_TOKEN"):
            provider = "TWILIO"
        elif os.getenv("SMS_HTTP_GATEWAY_URL"):
            provider = "HTTP"
    if provider == "AFRICASTALKING":
        return _send_via_africastalking(phone, message)
    if provider == "TWILIO":
        return _send_via_twilio(phone, message)
    if provider == "HTTP":
        return _send_via_http(phone, message)
    return {"success": False, "provider": "NONE", "error": "SMS provider not configured"}


def _dispatch_email(email: str, subject: str, body: str) -> Dict[str, Any]:
    host = _cfg("SMTP_HOST", os.getenv("SMTP_HOST", ""))
    port = int(_cfg("SMTP_PORT", os.getenv("SMTP_PORT", 587)) or 587)
    user = _cfg("SMTP_USER", os.getenv("SMTP_USER", ""))
    password = _cfg("SMTP_PASSWORD", os.getenv("SMTP_PASSWORD", ""))
    use_tls = str(_cfg("SMTP_USE_TLS", os.getenv("SMTP_USE_TLS", "true"))).lower() in ("1", "true", "yes")
    use_ssl = str(_cfg("SMTP_USE_SSL", os.getenv("SMTP_USE_SSL", "false"))).lower() in ("1", "true", "yes")
    from_email = _cfg("SMTP_FROM_EMAIL", os.getenv("SMTP_FROM_EMAIL", user or _cfg("COMPANY_EMAIL", "no-reply@apexisp.co.ke")))
    from_name = _cfg("SMTP_FROM_NAME", os.getenv("SMTP_FROM_NAME", _cfg("COMPANY_NAME", "Apex ISP")))

    if not host:
        return {"success": False, "provider": "SMTP", "error": "SMTP not configured"}

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = f"{from_name} <{from_email}>" if from_name else from_email
    msg["To"] = email
    msg.attach(MIMEText(body, "plain", "utf-8"))

    try:
        if use_ssl:
            server = smtplib.SMTP_SSL(host, port, timeout=20)
        else:
            server = smtplib.SMTP(host, port, timeout=20)
            if use_tls:
                server.starttls()
        if user and password:
            server.login(user, password)
        server.send_message(msg)
        server.quit()
        return {"success": True, "provider": "SMTP", "provider_message_id": "SMTP_SENT"}
    except Exception as e:
        return {"success": False, "provider": "SMTP", "error": str(e)}


# =========================================================
# DELIVERY OUTCOME / DEDUPE
# =========================================================

def _find_existing(
    db: Session,
    template_name: str,
    recipient: str,
    reference_id: Optional[str],
) -> Optional[Any]:
    try:
        if reference_id:
            return db.execute(
                text(
                    "SELECT id, status, attempts, message, recipient, channel, provider "
                    "FROM notifications WHERE template_key = :tpl AND recipient = :r "
                    "AND reference_id = :ref AND status IN ('SENT', 'PENDING') LIMIT 1"
                ),
                {"tpl": template_name, "r": recipient, "ref": str(reference_id)},
            ).fetchone()
        return db.execute(
            text(
                "SELECT id, status, attempts, message, recipient, channel, provider "
                "FROM notifications WHERE template_key = :tpl AND recipient = :r "
                "AND DATE(created_at) = CURDATE() AND status IN ('SENT', 'PENDING') LIMIT 1"
            ),
            {"tpl": template_name, "r": recipient},
        ).fetchone()
    except Exception:
        return None


def _record(
    db: Session,
    channel: str,
    recipient: str,
    template_name: str,
    message: str,
    context: Dict[str, Any],
    result: Dict[str, Any],
    subject: Optional[str] = None,
) -> int:
    """Insert/update the notifications row with the delivery outcome."""
    ref_id = context.get("reference_id") or context.get("invoice_id") or context.get("invoice_number") or context.get("reference")
    ref_type = context.get("reference_type") or (
        "INVOICE" if template_name in ("invoice_generated", "payment_reminder", "payment_confirmation") else
        "SUBSCRIPTION" if template_name in ("service_suspended", "service_reactivated") else
        "TICKET" if template_name in ("complaint_update",) else None
    )
    dedupe = _hash_dedupe(
        _map_type(template_name),
        str(context.get("customer_id") or ""),
        recipient,
        str(ref_type or ""),
        str(ref_id or ""),
        message,
        "" if ref_id else _now().strftime("%Y-%m-%d"),
    )
    status = "SENT" if result.get("success") else (
        "SKIPPED" if "not configured" in str(result.get("error", "")).lower() else "FAILED"
    )
    provider = result.get("provider")
    provider_id = result.get("provider_message_id")
    error = None if result.get("success") else result.get("error")

    try:
        # Update existing row if same dedupe_key
        row = db.execute(
            text("SELECT id, attempts FROM notifications WHERE dedupe_key = :k LIMIT 1"),
            {"k": dedupe},
        ).fetchone()
        if row:
            attempts = int(row.attempts or 0) + 1
            db.execute(
                text(
                    "UPDATE notifications SET status=:st, provider=:pv, provider_message_id=:pid, "
                    "error=:err, attempts=:a, sent_at=:sa, updated_at=:u WHERE id=:id"
                ),
                {
                    "st": status, "pv": provider, "pid": provider_id, "err": error,
                    "a": attempts, "sa": _now() if status == "SENT" else None,
                    "u": _now(), "id": row.id,
                },
            )
            db.commit()
            return row.id

        res = db.execute(
            text(
                "INSERT INTO notifications "
                "(customer_id, type, channel, recipient, subject, message, template_key, "
                " reference_type, reference_id, dedupe_key, status, provider, provider_message_id, "
                " error, attempts, sent_at, created_at, updated_at) "
                "VALUES (:cid, :typ, :ch, :rec, :sub, :msg, :tpl, :rt, :rid, :dk, :st, :pv, :pid, "
                " :err, 1, :sa, :ca, :ua)"
            ),
            {
                "cid": context.get("customer_id"),
                "typ": _map_type(template_name),
                "ch": "SMS" if channel == "sms" else "EMAIL",
                "rec": recipient,
                "sub": subject,
                "msg": message,
                "tpl": template_name,
                "rt": ref_type,
                "rid": str(ref_id) if ref_id else None,
                "dk": dedupe,
                "st": status,
                "pv": provider,
                "pid": provider_id,
                "err": error,
                "sa": _now() if status == "SENT" else None,
                "ca": _now(),
                "ua": _now(),
            },
        )
        db.commit()
        try:
            return int(res.lastrowid)
        except Exception:
            return 0
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to record notification outcome: {e}")
        return 0


def _build_context(db: Session, context: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    company = _company_info(db)
    ctx = dict(context or {})
    for k, v in company.items():
        ctx.setdefault(k, v)
    return ctx


# =========================================================
# EMAIL TASK
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def send_email_notification(
    self, db: Session, email: str, template_name: str, context: Optional[Dict[str, Any]] = None
):
    ctx = _build_context(db, context)
    logger.info(f"Email notification: {template_name} → {email}")

    if not email:
        return {"status": "skipped", "reason": "no_email"}

    tpl = EMAIL_TEMPLATES.get(template_name, EMAIL_TEMPLATES["general"])
    subject = _render(tpl["subject"], ctx)
    body = _render(tpl["body"], ctx)

    existing = _find_existing(db, template_name, email, ctx.get("reference_id") or ctx.get("invoice_id") or ctx.get("invoice_number"))
    if existing and existing.status in ("SENT", "PENDING"):
        return {"status": "duplicate", "notification_id": existing.id}

    result = _dispatch_email(email, subject, body)
    notification_id = _record(db, "email", email, template_name, body, ctx, result, subject=subject)

    if result.get("success"):
        logger.info(f"Email sent: {template_name} → {email}")
        return {"status": "sent", "email": email, "template": template_name, "subject": subject, "notification_id": notification_id}

    logger.warning(f"Email failed: {template_name} → {email}: {result.get('error')}")
    return {"status": "failed", "email": email, "template": template_name, "error": result.get("error"), "notification_id": notification_id}


# =========================================================
# SMS TASK
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def send_sms_notification(
    self, db: Session, phone: str, template_name: str, context: Optional[Dict[str, Any]] = None
):
    ctx = _build_context(db, context)
    logger.info(f"SMS notification: {template_name} → {phone}")

    normalized = _normalize_kenyan_phone(phone)
    if not normalized:
        res = {"success": False, "provider": "NONE", "error": "Invalid phone number"}
        nid = _record(db, "sms", str(phone), template_name, "", ctx, res)
        return {"status": "failed", "phone": phone, "error": "Invalid phone number", "notification_id": nid}

    tpl_str = SMS_TEMPLATES.get(template_name, SMS_TEMPLATES["general"])
    message = _render(tpl_str, ctx)
    if not message:
        return {"status": "skipped", "reason": "empty_message"}

    existing = _find_existing(db, template_name, normalized, ctx.get("reference_id") or ctx.get("invoice_id") or ctx.get("invoice_number"))
    if existing and existing.status in ("SENT", "PENDING"):
        return {"status": "duplicate", "notification_id": existing.id}

    result = _dispatch_sms(normalized, message)
    notification_id = _record(db, "sms", normalized, template_name, message, ctx, result)

    if result.get("success"):
        logger.info(f"SMS sent: {template_name} → {normalized}")
        return {"status": "sent", "phone": normalized, "template": template_name, "message_sid": result.get("provider_message_id"), "notification_id": notification_id}

    logger.warning(f"SMS failed: {template_name} → {normalized}: {result.get('error')}")
    return {"status": "failed", "phone": normalized, "template": template_name, "error": result.get("error"), "notification_id": notification_id}


@celery.task(bind=True, base=DatabaseTask)
def send_notification(
    self, db: Session, channel: str, recipient: str, template_name: str, context: Optional[Dict[str, Any]] = None
):
    if str(channel).lower() == "email":
        return send_email_notification(recipient, template_name, context or {})
    return send_sms_notification(recipient, template_name, context or {})


# =========================================================
# QUEUE (scheduled) — writes to `notifications`
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def queue_notification(
    self, db: Session, recipient: str, notification_type: str, template: str,
    context: Optional[Dict[str, Any]] = None, scheduled_at=None
):
    ctx = _build_context(db, context)
    channel = "EMAIL" if str(notification_type).lower() == "email" else "SMS"
    if channel == "SMS":
        recipient = _normalize_kenyan_phone(recipient) or recipient
        msg = _render(SMS_TEMPLATES.get(template, SMS_TEMPLATES["general"]), ctx)
        subject = None
    else:
        tpl = EMAIL_TEMPLATES.get(template, EMAIL_TEMPLATES["general"])
        subject = _render(tpl["subject"], ctx)
        msg = _render(tpl["body"], ctx)

    dedupe = _hash_dedupe(_map_type(template), str(ctx.get("customer_id") or ""), recipient, template, str(scheduled_at or _now().strftime("%Y-%m-%d")))
    try:
        db.execute(
            text(
                "INSERT INTO notifications "
                "(customer_id, type, channel, recipient, subject, message, template_key, dedupe_key, status, "
                " scheduled_at, attempts, created_at, updated_at) "
                "VALUES (:cid, :typ, :ch, :rec, :sub, :msg, :tpl, :dk, 'PENDING', :sa, 0, :ca, :ua)"
            ),
            {
                "cid": ctx.get("customer_id"),
                "typ": _map_type(template),
                "ch": channel,
                "rec": recipient,
                "sub": subject,
                "msg": msg,
                "tpl": template,
                "dk": dedupe,
                "sa": scheduled_at,
                "ca": _now(),
                "ua": _now(),
            },
        )
        db.commit()
        return {"status": "queued", "recipient": recipient, "type": channel, "template": template}
    except Exception as e:
        db.rollback()
        logger.error(f"Queue failed: {e}")
        return {"status": "failed", "error": str(e)}


# =========================================================
# PROCESS SCHEDULED / PENDING
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def process_pending_notifications(self, db: Session):
    logger.info("Processing pending notifications")
    processed = 0
    try:
        rows = db.execute(
            text(
                "SELECT id, channel, recipient, subject, message, template_key, reference_id, customer_id, attempts "
                "FROM notifications WHERE status = 'PENDING' "
                "AND (scheduled_at IS NULL OR scheduled_at <= :now) "
                "AND COALESCE(attempts, 0) < 5 ORDER BY created_at ASC LIMIT 100"
            ),
            {"now": _now()},
        ).fetchall()

        for row in rows:
            try:
                ctx = {"customer_id": row.customer_id, "reference_id": row.reference_id}
                if str(row.channel).upper() == "EMAIL":
                    result = _dispatch_email(row.recipient, row.subject or "Apex ISP Notification", row.message or "")
                else:
                    phone = _normalize_kenyan_phone(row.recipient)
                    if not phone:
                        result = {"success": False, "provider": "NONE", "error": "Invalid phone number"}
                    else:
                        result = _dispatch_sms(phone, row.message or "")

                status = "SENT" if result.get("success") else (
                    "SKIPPED" if "not configured" in str(result.get("error", "")).lower() else "FAILED"
                )
                db.execute(
                    text(
                        "UPDATE notifications SET status=:st, provider=:pv, provider_message_id=:pid, "
                        "error=:err, attempts=COALESCE(attempts,0)+1, sent_at=:sa, updated_at=:u WHERE id=:id"
                    ),
                    {
                        "st": status,
                        "pv": result.get("provider"),
                        "pid": result.get("provider_message_id"),
                        "err": None if result.get("success") else result.get("error"),
                        "sa": _now() if status == "SENT" else None,
                        "u": _now(),
                        "id": row.id,
                    },
                )
                db.commit()
                processed += 1
            except Exception as e:
                db.rollback()
                logger.error(f"Pending notification {row.id} failed: {e}")
                try:
                    db.execute(
                        text("UPDATE notifications SET status='FAILED', error=:err, attempts=COALESCE(attempts,0)+1, updated_at=:u WHERE id=:id"),
                        {"err": str(e), "u": _now(), "id": row.id},
                    )
                    db.commit()
                except Exception:
                    pass
                continue

        logger.info(f"Processed {processed} pending notifications")
        return {"status": "completed", "processed_count": processed}
    except Exception as e:
        db.rollback()
        logger.error(f"process_pending_notifications failed: {e}")
        raise


# Backwards-compatible alias
@celery.task(bind=True, base=DatabaseTask)
def send_pending_notifications(self, db: Session):
    return process_pending_notifications()


# =========================================================
# CLEANUP
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def cleanup_sent_notifications(self, db: Session):
    logger.info("Cleaning up old notifications")
    try:
        retention_days = int(os.getenv("NOTIFICATION_RETENTION_DAYS", "90"))
        cutoff = _now() - timedelta(days=retention_days)

        res1 = db.execute(
            text("DELETE FROM notifications WHERE status IN ('SENT', 'FAILED', 'SKIPPED') AND created_at < :c"),
            {"c": cutoff},
        )
        deleted_notifications = res1.rowcount or 0

        deleted_outcomes = 0
        try:
            res2 = db.execute(
                text("DELETE FROM notification_outcomes WHERE created_at < :c"),
                {"c": cutoff},
            )
            deleted_outcomes = res2.rowcount or 0
        except Exception:
            deleted_outcomes = 0

        db.commit()
        logger.info(f"Cleanup: {deleted_notifications} notifications, {deleted_outcomes} outcomes")
        return {
            "status": "completed",
            "deleted_notifications": deleted_notifications,
            "deleted_outcomes": deleted_outcomes,
            "retention_days": retention_days,
        }
    except Exception as e:
        db.rollback()
        logger.error(f"Notification cleanup failed: {e}")
        raise