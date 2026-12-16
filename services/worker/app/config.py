"""
Apex ISP Platform - Worker Configuration
Environment-driven settings for the Celery worker (billing, notifications,
RADIUS, reports, system tasks). Designed for Kenyan ISP deployments.
"""

import os
from typing import Optional, Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings (env-first, .env fallback)."""

    # =========================================================
    # Environment
    # =========================================================
    ENVIRONMENT: Literal["development", "staging", "production"] = "development"

    # =========================================================
    # Celery
    # =========================================================
    CELERY_BROKER_URL: str = "redis://redis:6379/0"
    CELERY_RESULT_BACKEND: str = "redis://redis:6379/0"
    CELERY_TIMEZONE: str = "Africa/Nairobi"
    CELERY_QUEUES_ENABLED: bool = False
    CELERY_RESULT_EXPIRES: int = 3600
    CELERY_VISIBILITY_TIMEOUT: int = 3600
    CELERY_MAX_TASKS_PER_CHILD: int = 500
    CELERY_DEFAULT_SOFT_TIME_LIMIT: int = 1800
    CELERY_DEFAULT_TIME_LIMIT: int = 2400

    # =========================================================
    # Application DB (Apex ISP)
    # =========================================================
    DB_HOST: str = "mysql"
    DB_PORT: int = 3306
    DB_NAME: str = "apex_isp"
    DB_USER: str = "apex"
    DB_PASSWORD: str = "apex123"

    # =========================================================
    # RADIUS DB (FreeRADIUS)
    # =========================================================
    RADIUS_DB_HOST: str = "mysql"
    RADIUS_DB_PORT: int = 3306
    RADIUS_DB_NAME: str = "radius"
    RADIUS_DB_USER: str = "radius"
    RADIUS_DB_PASSWORD: str = "radpass"

    # =========================================================
    # Redis
    # =========================================================
    REDIS_HOST: str = "redis"
    REDIS_PORT: int = 6379
    REDIS_PASSWORD: Optional[str] = ""
    REDIS_DB: int = 0

    # =========================================================
    # Email (SMTP)
    # =========================================================
    SMTP_HOST: str = ""            # empty ⇒ notifications skip email cleanly
    SMTP_PORT: int = 587
    SMTP_USER: Optional[str] = ""
    SMTP_PASSWORD: Optional[str] = ""
    SMTP_USE_TLS: bool = True
    SMTP_USE_SSL: bool = False
    SMTP_FROM_EMAIL: str = ""
    SMTP_FROM_NAME: str = "Apex ISP"

    # =========================================================
    # SMS providers (Kenya-first)
    # =========================================================
    # AUTO picks the first configured provider (AFRICASTALKING → TWILIO → HTTP).
    SMS_PROVIDER: Literal["AUTO", "AFRICASTALKING", "TWILIO", "HTTP", "NONE"] = "AUTO"
    SMS_SENDER_ID: str = "APEXISP"

    # Africa's Talking
    AFRICASTALKING_USERNAME: Optional[str] = ""
    AFRICASTALKING_API_KEY: Optional[str] = ""
    AFRICASTALKING_SENDER_ID: str = "APEXISP"

    # Twilio (fallback / international)
    TWILIO_ACCOUNT_SID: Optional[str] = ""
    TWILIO_AUTH_TOKEN: Optional[str] = ""
    TWILIO_FROM_NUMBER: Optional[str] = ""

    # HTTP SMS gateway (generic)
    SMS_HTTP_GATEWAY_URL: Optional[str] = ""
    SMS_HTTP_API_KEY: Optional[str] = ""
    SMS_HTTP_USERNAME: Optional[str] = ""
    SMS_HTTP_PASSWORD: Optional[str] = ""
    SMS_HTTP_SENDER_ID: str = "APEXISP"

    # =========================================================
    # M-Pesa (Kenyan payments)
    # =========================================================
    MPESA_ENV: Literal["sandbox", "production"] = "sandbox"
    MPESA_CONSUMER_KEY: Optional[str] = ""
    MPESA_CONSUMER_SECRET: Optional[str] = ""
    MPESA_SHORTCODE: Optional[str] = ""
    MPESA_PASSKEY: Optional[str] = ""
    MPESA_CALLBACK_URL: str = ""
    MPESA_PAYBILL: str = ""        # shown in customer SMS templates

    # =========================================================
    # International card payments (optional)
    # =========================================================
    STRIPE_SECRET_KEY: Optional[str] = ""
    STRIPE_PUBLISHABLE_KEY: Optional[str] = ""

    # =========================================================
    # Company identity (Kenyan defaults)
    # =========================================================
    COMPANY_NAME: str = "Apex ISP"
    COMPANY_EMAIL: str = "admin@apexisp.co.ke"
    COMPANY_PHONE: str = ""
    COMPANY_TIMEZONE: str = "Africa/Nairobi"
    DEFAULT_CURRENCY: str = "KES"
    KRA_PIN: str = ""              # Apex ISP KRA PIN used in tax invoices

    # =========================================================
    # RADIUS / CoA
    # =========================================================
    FREERADIUS_HOST: str = "freeradius"
    RADIUS_AUTH_PORT: int = 1812
    RADIUS_ACCT_PORT: int = 1813
    COA_PORT: int = 3799
    COA_SECRET: str = "apex-coa-secret-change-me"
    COA_TIMEOUT_SECONDS: int = 5
    COA_RETRIES: int = 2
    RADIUS_DICTIONARY_PATH: str = "/usr/share/freeradius/dictionary"

    # =========================================================
    # Backups & snapshots
    # =========================================================
    BACKUP_DIR: str = "/app/backups"
    BACKUP_RETENTION_DAYS: int = 14
    SYSTEM_SNAPSHOT_DIR: str = "/tmp/apex-system"

    # Optional S3 offsite backup
    S3_BACKUP_BUCKET: Optional[str] = ""
    AWS_ACCESS_KEY_ID: Optional[str] = ""
    AWS_SECRET_ACCESS_KEY: Optional[str] = ""

    # =========================================================
    # Alerts & reports recipients
    # =========================================================
    ALERT_EMAIL: str = ""          # health alerts; falls back to COMPANY_EMAIL
    REPORT_EMAIL: str = ""         # report emails; falls back to COMPANY_EMAIL

    # =========================================================
    # Monitoring / logging
    # =========================================================
    MONITORING_ENABLED: bool = True
    METRICS_RETENTION_DAYS: int = 90
    HEALTH_DISK_PATH: str = "/"    # point at a host-mounted volume in prod
    LOG_LEVEL: str = "INFO"
    LOG_FORMAT: str = "%(asctime)s - %(name)s - %(levelname)s - %(message)s"

    # =========================================================
    # Billing / quotas
    # =========================================================
    INVOICE_LEAD_DAYS: int = 7     # issue invoices N days before expiry
    INVOICE_PREFIX: str = "APX-INV"
    INVOICE_DUE_DAYS: int = 7
    VAT_RATE: float = 16.0         # Kenyan standard VAT
    OVERDUE_GRACE_DAYS: int = 1    # prepaid: suspend 1 day after expiry
    QUOTA_WARNING_THRESHOLD: float = 0.8

    # NOTE: comma-separated string (billing.py parses it with split(',')). Do NOT
    # use a list[int] here — pydantic-settings v2 requires JSON for list fields
    # and would crash at boot on "3,1".
    PAYMENT_REMINDER_DAYS: str = "3,1"

    USAGE_LOOKBACK_HOURS: int = 24

    # Legacy — kept for backwards compatibility; new billing is expiry-driven
    BILLING_CYCLE_DAY: int = 1

    # =========================================================
    # Notification retention
    # =========================================================
    NOTIFICATION_RETENTION_DAYS: int = 90

    # =========================================================
    # Pydantic config (v2)
    # =========================================================
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
    )

    # =========================================================
    # Derived URLs
    # =========================================================
    @property
    def database_url(self) -> str:
        return (
            f"mysql+pymysql://{self.DB_USER}:{self.DB_PASSWORD}"
            f"@{self.DB_HOST}:{self.DB_PORT}/{self.DB_NAME}?charset=utf8mb4"
        )

    @property
    def radius_database_url(self) -> str:
        return (
            f"mysql+pymysql://{self.RADIUS_DB_USER}:{self.RADIUS_DB_PASSWORD}"
            f"@{self.RADIUS_DB_HOST}:{self.RADIUS_DB_PORT}/{self.RADIUS_DB_NAME}?charset=utf8mb4"
        )

    @property
    def redis_url(self) -> str:
        auth = f":{self.REDIS_PASSWORD}@" if self.REDIS_PASSWORD else ""
        return f"redis://{auth}{self.REDIS_HOST}:{self.REDIS_PORT}/{self.REDIS_DB}"

    # =========================================================
    # Validators
    # =========================================================
    @field_validator("COA_SECRET")
    @classmethod
    def _coa_secret_not_default_in_prod(cls, v: str, info) -> str:
        env = (info.data or {}).get("ENVIRONMENT", os.getenv("ENVIRONMENT", "development"))
        if env == "production" and v == "apex-coa-secret-change-me":
            raise ValueError(
                "COA_SECRET must be set to a strong value in production "
                "(cannot use the default)."
            )
        return v

    @field_validator("PAYMENT_REMINDER_DAYS")
    @classmethod
    def _reminder_days_sane(cls, v: str) -> str:
        raw = (v or "").strip()
        if not raw:
            return "3,1"
        try:
            days = [int(x.strip()) for x in raw.split(",") if x.strip()]
        except ValueError:
            raise ValueError("PAYMENT_REMINDER_DAYS must be comma-separated integers, e.g. '3,1'")
        if any(d < 0 or d > 60 for d in days):
            raise ValueError("PAYMENT_REMINDER_DAYS values must be between 0 and 60")
        return ",".join(str(d) for d in days)


settings = Settings()