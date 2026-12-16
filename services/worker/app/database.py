"""
Apex ISP Platform - Database Configuration
Two engines: application DB (Apex ISP) and RADIUS DB (FreeRADIUS).

Sessions:
- Celery worker tasks receive `db` / `app_db` + `radius_db` from DatabaseTask,
  which is responsible for closing them (see app/celery.py and each task file).
- For ad-hoc code, use the context managers `app_db_session()` / `radius_db_session()`
  instead of calling get_app_db()/get_radius_db() directly.
"""

import logging
import os
from contextlib import contextmanager
from typing import Iterator, Optional

from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base, sessionmaker, Session

from app.config import settings

logger = logging.getLogger(__name__)


# =========================================================
# Helpers
# =========================================================

def _int_env(name: str, default: int) -> int:
    try:
        v = os.getenv(name)
        return int(v) if v is not None and v != "" else default
    except Exception:
        return default


def _build_connect_args() -> dict:
    """MySQL/pymysql safe connection args: short timeout + UTC session."""
    return {
        "connect_timeout": _int_env("DB_CONNECT_TIMEOUT", 10),
        # `+00:00` is a fixed offset — works even when MySQL tz tables are not loaded.
        "init_command": "SET time_zone = '+00:00'",
        "charset": "utf8mb4",
    }


# =========================================================
# Application database (Apex ISP)
# =========================================================

app_engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_recycle=_int_env("DB_POOL_RECYCLE", 300),
    pool_size=_int_env("DB_POOL_SIZE", 5),
    max_overflow=_int_env("DB_MAX_OVERFLOW", 10),
    pool_timeout=_int_env("DB_POOL_TIMEOUT", 30),
    connect_args=_build_connect_args(),
    echo=str(os.getenv("DB_ECHO", "false")).lower() in ("1", "true", "yes"),
    future=True,
)

AppSessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    expire_on_commit=False,
    bind=app_engine,
    future=True,
)

# Optional — kept for future ORM models in the worker.
AppBase = declarative_base()


# =========================================================
# RADIUS database (FreeRADIUS)
# =========================================================

radius_engine = create_engine(
    settings.radius_database_url,
    pool_pre_ping=True,
    pool_recycle=_int_env("RADIUS_DB_POOL_RECYCLE", 300),
    pool_size=_int_env("RADIUS_DB_POOL_SIZE", 3),
    max_overflow=_int_env("RADIUS_DB_MAX_OVERFLOW", 5),
    pool_timeout=_int_env("RADIUS_DB_POOL_TIMEOUT", 30),
    connect_args=_build_connect_args(),
    echo=str(os.getenv("RADIUS_DB_ECHO", "false")).lower() in ("1", "true", "yes"),
    future=True,
)

RadiusSessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    expire_on_commit=False,
    bind=radius_engine,
    future=True,
)

RadiusBase = declarative_base()


# =========================================================
# Legacy generator interface (used by DatabaseTask.__call__)
# =========================================================
# NOTE: These yield a session once. Do NOT call them without also closing the
# session in a finally block (DatabaseTask does this). For new code use
# `app_db_session()` / `radius_db_session()` context managers below.

def get_app_db() -> Iterator[Session]:
    """Legacy generator — DatabaseTask calls next(get_app_db())."""
    db = AppSessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_radius_db() -> Iterator[Session]:
    """Legacy generator — DatabaseTask calls next(get_radius_db())."""
    db = RadiusSessionLocal()
    try:
        yield db
    finally:
        db.close()


# =========================================================
# Context managers (preferred for new code)
# =========================================================

@contextmanager
def app_db_session() -> Iterator[Session]:
    """with app_db_session() as db: ..."""
    db = AppSessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def radius_db_session() -> Iterator[Session]:
    """with radius_db_session() as db: ..."""
    db = RadiusSessionLocal()
    try:
        yield db
    finally:
        db.close()


# =========================================================
# Small utility (health check / scripts)
# =========================================================

def ping_app_db(timeout_seconds: int = 5) -> bool:
    """Quick liveness probe used by health checks."""
    try:
        with app_engine.connect() as conn:
            conn.exec_driver_sql("SELECT 1")
        return True
    except Exception as e:
        logger.warning(f"app DB ping failed: {e}")
        return False


def ping_radius_db(timeout_seconds: int = 5) -> bool:
    try:
        with radius_engine.connect() as conn:
            conn.exec_driver_sql("SELECT 1")
        return True
    except Exception as e:
        logger.warning(f"radius DB ping failed: {e}")
        return False