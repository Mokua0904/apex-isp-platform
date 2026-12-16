"""
Apex ISP Platform - Billing Tasks
Background tasks for invoice generation, collection, payment processing and reactivation.
"""

from datetime import datetime, timedelta, date
import logging
import os
from typing import List, Optional
from celery import Task
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from app.celery import celery
from app.database import get_app_db
from app.config import settings

logger = logging.getLogger(__name__)


class DatabaseTask(Task):
    """Base task class with database session management"""

    def __call__(self, *args, **kwargs):
        db = next(get_app_db())
        try:
            return self.run_with_db(db, *args, **kwargs)
        finally:
            db.close()

    def run_with_db(self, db: Session, *args, **kwargs):
        return self.run(*args, **kwargs)


# =========================================================
# HELPERS
# =========================================================

def _today() -> date:
    return datetime.utcnow().date()


def _now() -> datetime:
    return datetime.utcnow()


def _parse_int_list(raw: str, fallback: List[int]) -> List[int]:
    try:
        values = [int(x.strip()) for x in str(raw).split(",") if x.strip()]
        return values or fallback
    except Exception:
        return fallback


def _get_system_settings(db: Session) -> dict:
    defaults = {
        "vat_rate": float(os.getenv("VAT_RATE", "16")),
        "tax_enabled": True,
        "currency": "KES",
        "invoice_prefix": os.getenv("INVOICE_PREFIX", "APX-INV"),
        "invoice_due_days": int(os.getenv("INVOICE_DUE_DAYS", "7")),
        "grace_period_days": int(os.getenv("OVERDUE_GRACE_DAYS", "1")),
        "auto_suspend": True,
        "company_name": "Apex ISP",
        "kra_pin": None,
    }
    try:
        row = db.execute(
            "SELECT vat_rate, tax_enabled, currency, invoice_prefix, invoice_due_days, "
            "grace_period_days, auto_suspend, company_name, kra_pin "
            "FROM system_settings ORDER BY id ASC LIMIT 1"
        ).fetchone()
        if not row:
            return defaults
        return {
            "vat_rate": float(row.vat_rate if row.vat_rate is not None else defaults["vat_rate"]),
            "tax_enabled": bool(row.tax_enabled) if row.tax_enabled is not None else True,
            "currency": row.currency or defaults["currency"],
            "invoice_prefix": row.invoice_prefix or defaults["invoice_prefix"],
            "invoice_due_days": int(row.invoice_due_days or defaults["invoice_due_days"]),
            "grace_period_days": int(row.grace_period_days or defaults["grace_period_days"]),
            "auto_suspend": bool(row.auto_suspend) if row.auto_suspend is not None else True,
            "company_name": row.company_name or defaults["company_name"],
            "kra_pin": row.kra_pin,
        }
    except Exception as e:
        logger.warning(f"system_settings unavailable, using defaults: {e}")
        return defaults


def _dispatch_email(email: Optional[str], template: str, data: dict):
    if not email:
        return
    try:
        from app.tasks.notifications import send_email_notification
        send_email_notification.delay(email, template, data)
    except Exception as e:
        logger.warning(f"Email dispatch skipped/failed ({template}): {e}")


def _dispatch_sms(phone: Optional[str], template: str, data: dict):
    if not phone:
        return
    try:
        from app.tasks.notifications import send_sms_notification
        try:
            send_sms_notification.delay(phone, template, data)
        except TypeError:
            # Fallback for (phone, message) signature
            send_sms_notification.delay(phone, data.get("message") or template)
    except Exception as e:
        logger.warning(f"SMS dispatch skipped/failed ({template}): {e}")


def _radius_suspend(username: Optional[str]):
    if not username:
        return
    try:
        from app.tasks.radius import send_coa_disconnect
        send_coa_disconnect.delay(username)
    except Exception as e:
        logger.warning(f"RADIUS suspend task unavailable for {username}: {e}")


def _radius_activate(username: Optional[str]):
    if not username:
        return
    try:
        from app.tasks.radius import send_coa_activate
        send_coa_activate.delay(username)
    except Exception as e:
        logger.warning(f"RADIUS activate task unavailable for {username}: {e}")


def _audit(
    db: Session,
    invoice_id: int,
    action: str,
    previous_status: Optional[str] = None,
    new_status: Optional[str] = None,
    amount: Optional[float] = None,
    reference: Optional[str] = None,
    reason: Optional[str] = None,
    actor_id: Optional[int] = None,
):
    try:
        db.execute(
            "INSERT INTO billing_audits "
            "(invoice_id, action, previous_status, new_status, amount, reference, reason, actor_id, created_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (
                invoice_id,
                action,
                previous_status,
                new_status,
                amount,
                reference,
                reason,
                actor_id,
                _now(),
            ),
        )
    except Exception as e:
        logger.warning(f"Audit insert skipped for invoice {invoice_id}: {e}")


def _generate_invoice_number(db: Session, prefix: str, when: Optional[datetime] = None) -> str:
    now = when or _now()
    base = f"{prefix}-{now.year}{now.month:02d}-"
    for attempt in range(5):
        try:
            row = db.execute(
                "SELECT invoice_number FROM invoices WHERE invoice_number LIKE %s "
                "ORDER BY id DESC LIMIT 1",
                (f"{base}%",),
            ).fetchone()
            last_num = 0
            if row and row.invoice_number:
                tail = str(row.invoice_number).rsplit("-", 1)[-1]
                if tail.isdigit():
                    last_num = int(tail)
            return f"{base}{last_num + 1:04d}"
        except Exception:
            if attempt == 4:
                raise
    return f"{base}{int(_now().timestamp()) % 10000:04d}"


def _generate_payment_number(db: Session, when: Optional[datetime] = None) -> str:
    now = when or _now()
    base = f"APX-PAY-{now.year}{now.month:02d}-"
    try:
        row = db.execute(
            "SELECT payment_number FROM payments WHERE payment_number LIKE %s "
            "ORDER BY id DESC LIMIT 1",
            (f"{base}%",),
        ).fetchone()
        last_num = 0
        if row and row.payment_number:
            tail = str(row.payment_number).rsplit("-", 1)[-1]
            if tail.isdigit():
                last_num = int(tail)
        return f"{base}{last_num + 1:04d}"
    except Exception:
        return f"{base}{int(_now().timestamp()) % 10000:04d}"


# =========================================================
# 1. GENERATE INVOICES
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def generate_monthly_invoices(self, db: Session):
    """Generate invoices for active subscriptions approaching/past expiry."""
    logger.info("Starting invoice generation for active subscriptions")

    try:
        cfg = _get_system_settings(db)
        lead_days = int(os.getenv("INVOICE_LEAD_DAYS", "7"))
        today = _today()
        due_days = int(cfg["invoice_due_days"] or 7)
        vat_rate = float(cfg["vat_rate"] or 16.0)
        tax_enabled = bool(cfg["tax_enabled"])
        prefix = cfg["invoice_prefix"] or "APX-INV"

        query = """
        SELECT s.id AS subscription_id, s.customer_id, s.plan_id, s.username, s.expiry_date,
               c.customer_code, c.first_name, c.last_name, c.email, c.phone, c.mpesa_phone, c.kra_pin,
               p.name AS plan_name, p.monthly_fee, p.validity_days
        FROM subscriptions s
        JOIN customers c ON s.customer_id = c.id
        JOIN service_plans p ON s.plan_id = p.id
        WHERE s.status = 'ACTIVE'
          AND s.expiry_date IS NOT NULL
          AND s.expiry_date <= DATE_ADD(CURDATE(), INTERVAL %s DAY)
        """
        rows = db.execute(query, (lead_days,)).fetchall()

        invoice_count = 0
        total_amount = 0.0
        skipped = 0

        for sub in rows:
            try:
                period_start = sub.expiry_date if isinstance(sub.expiry_date, date) else _today()
                validity = int(sub.validity_days or 30)
                period_end = period_start + timedelta(days=validity - 1)

                # Idempotency: skip if an invoice exists for this customer + cycle
                existing = db.execute(
                    "SELECT id FROM invoices "
                    "WHERE customer_id = %s AND period_start = %s AND status <> 'VOID' LIMIT 1",
                    (sub.customer_id, period_start),
                ).fetchone()
                if existing:
                    skipped += 1
                    continue

                subtotal = float(sub.monthly_fee or 0)
                vat_amount = round(subtotal * (vat_rate / 100.0), 2) if tax_enabled else 0.0
                total = round(subtotal + vat_amount, 2)
                if total <= 0:
                    logger.warning(f"Skipping subscription {sub.subscription_id}: zero amount")
                    continue

                due_date = period_start if period_start >= today else today + timedelta(days=due_days)
                invoice_number = _generate_invoice_number(db, prefix)
                notes = f"{sub.plan_name} — {period_start.isoformat()} to {period_end.isoformat()}"

                res = db.execute(
                    "INSERT INTO invoices "
                    "(invoice_number, customer_id, kra_pin, subtotal, vat_amount, total_amount, "
                    " paid_amount, balance_due, period_start, period_end, due_date, status, notes, "
                    " created_at, updated_at) "
                    "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                    (
                        invoice_number,
                        sub.customer_id,
                        sub.kra_pin,
                        subtotal,
                        vat_amount,
                        total,
                        0.0,
                        total,
                        period_start,
                        period_end,
                        due_date,
                        "UNPAID",
                        notes,
                        _now(),
                        _now(),
                    ),
                )
                invoice_id = res.lastrowid

                _audit(
                    db,
                    invoice_id,
                    "INVOICE_CREATED",
                    None,
                    "UNPAID",
                    total,
                    invoice_number,
                    "Worker invoice generation",
                )

                customer_name = " ".join(
                    [n for n in [sub.first_name, sub.last_name] if n]
                ) or sub.customer_code or "Customer"

                payload = {
                    "customer_name": customer_name,
                    "plan_name": sub.plan_name,
                    "amount": total,
                    "subtotal": subtotal,
                    "vat": vat_amount,
                    "currency": cfg["currency"],
                    "invoice_number": invoice_number,
                    "due_date": due_date.isoformat(),
                    "message": (
                        f"Dear {customer_name}, your Apex ISP invoice {invoice_number} "
                        f"for {cfg['currency']} {total:,.2f} is due on {due_date.isoformat()}. "
                        f"Pay via M-Pesa to avoid interruption."
                    ),
                }

                _dispatch_sms(sub.mpesa_phone or sub.phone, "invoice_generated", payload)
                _dispatch_email(sub.email, "invoice_generated", payload)

                invoice_count += 1
                total_amount += total

            except IntegrityError:
                db.rollback()
                logger.warning(f"Duplicate invoice skipped for subscription {sub.subscription_id}")
                continue
            except Exception as e:
                logger.error(f"Invoice failed for subscription {sub.subscription_id}: {e}")
                continue

        db.commit()
        logger.info(
            f"Generated {invoice_count} invoices ({skipped} skipped), total: {total_amount:.2f}"
        )

        return {
            "status": "completed",
            "invoices_generated": invoice_count,
            "skipped": skipped,
            "total_amount": round(total_amount, 2),
            "currency": cfg["currency"],
            "period": today.strftime("%Y-%m"),
        }

    except Exception as e:
        db.rollback()
        logger.error(f"Invoice generation failed: {e}")
        raise


# =========================================================
# 2. OVERDUE & SUSPENSION
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def process_overdue_accounts(self, db: Session):
    """Mark overdue invoices and suspend services past the grace period."""
    logger.info("Processing overdue accounts")

    try:
        cfg = _get_system_settings(db)
        grace_days = int(cfg["grace_period_days"] or 0)
        auto_suspend = bool(cfg["auto_suspend"])

        # 1. Mark UNPAID/PARTIAL invoices past due as OVERDUE
        overdue_res = db.execute(
            "UPDATE invoices SET status = 'OVERDUE', updated_at = %s "
            "WHERE status IN ('UNPAID', 'PARTIAL') AND due_date < CURDATE() AND balance_due > 0",
            (_now(),),
        )
        overdue_marked = overdue_res.rowcount or 0

        suspended_count = 0

        if auto_suspend:
            subs = db.execute(
                """
                SELECT s.id AS subscription_id, s.customer_id, s.username, s.expiry_date,
                       c.customer_code, c.first_name, c.last_name, c.email, c.phone, c.mpesa_phone
                FROM subscriptions s
                JOIN customers c ON s.customer_id = c.id
                WHERE s.status = 'ACTIVE'
                  AND s.expiry_date IS NOT NULL
                  AND s.expiry_date < DATE_SUB(CURDATE(), INTERVAL %s DAY)
                """,
                (grace_days,),
            ).fetchall()

            for sub in subs:
                try:
                    db.execute(
                        "UPDATE subscriptions SET status = 'SUSPENDED', updated_at = %s WHERE id = %s",
                        (_now(), sub.subscription_id),
                    )
                    db.execute(
                        "UPDATE customers SET status = 'SUSPENDED', network_status = 'OFFLINE', updated_at = %s "
                        "WHERE id = %s",
                        (_now(), sub.customer_id),
                    )

                    _radius_suspend(sub.username)

                    customer_name = " ".join(
                        [n for n in [sub.first_name, sub.last_name] if n]
                    ) or sub.customer_code or "Customer"

                    payload = {
                        "customer_name": customer_name,
                        "username": sub.username,
                        "currency": cfg["currency"],
                        "message": (
                            f"Dear {customer_name}, your Apex ISP service ({sub.username or 'account'}) "
                            f"was suspended due to non-payment. Pay via M-Pesa to reactivate."
                        ),
                    }

                    _dispatch_sms(sub.mpesa_phone or sub.phone, "service_suspended", payload)
                    _dispatch_email(sub.email, "service_suspended", payload)

                    suspended_count += 1
                except Exception as e:
                    logger.error(
                        f"Failed to suspend subscription {sub.subscription_id}: {e}"
                    )
                    continue

        db.commit()
        logger.info(
            f"Overdue marked: {overdue_marked}, suspended: {suspended_count}, grace: {grace_days}d"
        )

        return {
            "status": "completed",
            "overdue_marked": overdue_marked,
            "suspended_count": suspended_count,
            "grace_period_days": grace_days,
        }

    except Exception as e:
        db.rollback()
        logger.error(f"Overdue processing failed: {e}")
        raise


# =========================================================
# 3. PAYMENT REMINDERS
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def send_payment_reminders(self, db: Session):
    """Send SMS/email reminders for invoices approaching due date."""
    logger.info("Sending payment reminders")

    try:
        cfg = _get_system_settings(db)
        reminder_days = _parse_int_list(
            os.getenv("PAYMENT_REMINDER_DAYS", "3,1"), [3, 1]
        )
        sent = 0

        for days_before in reminder_days:
            target = _today() + timedelta(days=days_before)

            rows = db.execute(
                """
                SELECT i.id AS invoice_id, i.invoice_number, i.total_amount, i.balance_due, i.due_date,
                       i.customer_id,
                       c.customer_code, c.first_name, c.last_name, c.email, c.phone, c.mpesa_phone
                FROM invoices i
                JOIN customers c ON i.customer_id = c.id
                WHERE i.status IN ('UNPAID', 'PARTIAL', 'OVERDUE')
                  AND i.balance_due > 0
                  AND i.due_date = %s
                """,
                (target,),
            ).fetchall()

            for inv in rows:
                try:
                    # Best-effort duplicate check for today
                    already = None
                    try:
                        already = db.execute(
                            "SELECT id FROM notifications "
                            "WHERE customer_id = %s AND reference_type = 'INVOICE' "
                            "AND reference_id = %s AND DATE(created_at) = CURDATE() LIMIT 1",
                            (inv.customer_id, str(inv.invoice_id)),
                        ).fetchone()
                    except Exception:
                        already = None

                    if already:
                        continue

                    customer_name = " ".join(
                        [n for n in [inv.first_name, inv.last_name] if n]
                    ) or inv.customer_code or "Customer"

                    payload = {
                        "customer_name": customer_name,
                        "invoice_number": inv.invoice_number,
                        "amount": float(inv.balance_due or 0),
                        "currency": cfg["currency"],
                        "due_date": inv.due_date.isoformat() if inv.due_date else None,
                        "days_until_due": days_before,
                        "message": (
                            f"Dear {customer_name}, your Apex ISP invoice {inv.invoice_number} "
                            f"of {cfg['currency']} {float(inv.balance_due or 0):,.2f} is due in "
                            f"{days_before} day(s). Pay via M-Pesa to stay connected."
                        ),
                    }

                    _dispatch_sms(inv.mpesa_phone or inv.phone, "payment_reminder", payload)
                    _dispatch_email(inv.email, "payment_reminder", payload)
                    sent += 1

                except Exception as e:
                    logger.error(f"Reminder failed for invoice {inv.invoice_id}: {e}")
                    continue

        db.commit()
        logger.info(f"Sent {sent} payment reminders")
        return {"status": "completed", "reminders_sent": sent}

    except Exception as e:
        db.rollback()
        logger.error(f"Payment reminder task failed: {e}")
        raise


# =========================================================
# 4. PROCESS PAYMENT (offline / callback reconciliation)
# =========================================================

@celery.task(bind=True, base=DatabaseTask)
def process_payment(self, db: Session, payment_data: dict):
    """Apply a payment to an invoice, audit it, renew subscription & reactivate RADIUS."""
    logger.info(f"Processing payment: {payment_data}")

    try:
        invoice_id = int(payment_data["invoice_id"])
        amount = float(payment_data["amount"])
        method = (payment_data.get("method") or "CASH").upper()
        transaction_id = payment_data.get("transaction_id")
        phone = payment_data.get("phone")

        if amount <= 0:
            raise ValueError("Payment amount must be positive")

        # Duplicate protection by receipt/transaction id
        if transaction_id:
            dup = db.execute(
                "SELECT id FROM payments WHERE mpesa_receipt_number = %s LIMIT 1",
                (transaction_id,),
            ).fetchone()
            if dup:
                return {
                    "status": "duplicate_ignored",
                    "message": f"Payment with reference {transaction_id} already processed",
                }

            dup_audit = db.execute(
                "SELECT id FROM billing_audits WHERE reference = %s AND action = 'PAYMENT_RECORDED' LIMIT 1",
                (transaction_id,),
            ).fetchone()
            if dup_audit:
                return {
                    "status": "duplicate_ignored",
                    "message": f"Audit already records reference {transaction_id}",
                }

        invoice = db.execute(
            "SELECT id, invoice_number, customer_id, total_amount, paid_amount, balance_due, status "
            "FROM invoices WHERE id = %s",
            (invoice_id,),
        ).fetchone()

        if not invoice:
            raise ValueError(f"Invoice {invoice_id} not found")
        if invoice.status == "VOID":
            raise ValueError(f"Invoice {invoice_id} is VOID")
        if invoice.status == "PAID":
            return {"status": "already_paid", "invoice_id": invoice_id}

        previous_status = invoice.status
        payment_number = _generate_payment_number(db)

        db.execute(
            "INSERT INTO payments "
            "(payment_number, customer_id, amount, status, phone_number, mpesa_receipt_number, created_at, updated_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            (
                payment_number,
                invoice.customer_id,
                amount,
                "SUCCESS",
                phone,
                transaction_id,
                _now(),
                _now(),
            ),
        )

        paid = float(invoice.paid_amount or 0) + amount
        balance = max(float(invoice.total_amount or 0) - paid, 0.0)
        new_status = "PAID" if balance <= 0 else "PARTIAL"

        db.execute(
            "UPDATE invoices SET paid_amount = %s, balance_due = %s, status = %s, "
            "payment_method = %s, transaction_ref = %s, updated_at = %s WHERE id = %s",
            (paid, balance, new_status, method, transaction_id, _now(), invoice_id),
        )

        _audit(
            db,
            invoice_id,
            "PAYMENT_RECORDED",
            previous_status,
            new_status,
            amount,
            transaction_id or payment_number,
            f"method={method}; payment_number={payment_number}",
        )

        renewed_to = None
        if new_status == "PAID":
            renewed_to = self._renew_and_reactivate(
                db, invoice.customer_id, transaction_id or payment_number
            )

        db.commit()

        logger.info(f"Payment processed: {payment_number} → invoice {new_status}")
        return {
            "status": "completed",
            "payment_number": payment_number,
            "invoice_status": new_status,
            "balance_due": balance,
            "renewed_to": renewed_to.isoformat() if renewed_to else None,
        }

    except Exception as e:
        db.rollback()
        logger.error(f"Payment processing failed: {e}")
        raise

    def _renew_and_reactivate(self, db: Session, customer_id: int, payment_ref: str):
        """Extend the latest subscription, reactivate RADIUS and notify the customer."""
        sub = db.execute(
            "SELECT s.id, s.username, s.expiry_date, s.plan_id, p.validity_days, "
            "       c.customer_code, c.first_name, c.last_name, c.email, c.phone, c.mpesa_phone "
            "FROM subscriptions s "
            "JOIN service_plans p ON s.plan_id = p.id "
            "JOIN customers c ON s.customer_id = c.id "
            "WHERE s.customer_id = %s ORDER BY s.id DESC LIMIT 1",
            (customer_id,),
        ).fetchone()

        if not sub:
            logger.warning(f"No subscription found for customer {customer_id}")
            return None

        validity = int(sub.validity_days or 30)
        today = _today()
        base = sub.expiry_date if isinstance(sub.expiry_date, date) and sub.expiry_date > today else today
        new_expiry = base + timedelta(days=validity)

        db.execute(
            "UPDATE subscriptions SET status = 'ACTIVE', expiry_date = %s, updated_at = %s WHERE id = %s",
            (new_expiry, _now(), sub.id),
        )
        db.execute(
            "UPDATE customers SET status = 'ACTIVE', updated_at = %s WHERE id = %s",
            (_now(), customer_id),
        )

        _radius_activate(sub.username)

        customer_name = " ".join(
            [n for n in [sub.first_name, sub.last_name] if n]
        ) or sub.customer_code or "Customer"
        cfg = _get_system_settings(db)

        payload = {
            "customer_name": customer_name,
            "username": sub.username,
            "expiry_date": new_expiry.isoformat(),
            "currency": cfg["currency"],
            "reference": payment_ref,
            "message": (
                f"Thank you {customer_name}. Payment received. Your Apex ISP service "
                f"({sub.username or 'account'}) is active until {new_expiry.isoformat()}."
            ),
        }
        _dispatch_sms(sub.mpesa_phone or sub.phone, "payment_confirmation", payload)
        _dispatch_email(sub.email, "payment_confirmation", payload)

        return new_expiry