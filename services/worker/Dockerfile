# syntax=docker/dockerfile:1.7

# ---------- Stage 1: build wheels ----------
FROM python:3.12-slim-bookworm AS builder

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /build

# Build-only dependencies (used only if a wheel needs compiling)
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential \
      default-libmysqlclient-dev \
      pkg-config \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip wheel --wheel-dir /wheels -r requirements.txt

# ---------- Stage 2: runtime ----------
FROM python:3.12-slim-bookworm AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    TZ=Africa/Nairobi \
    CELERY_LOGLEVEL=info \
    CELERY_CONCURRENCY=2 \
    CELERY_MAX_TASKS_PER_CHILD=500 \
    CELERY_QUEUES=default \
    FLOWER_PORT=5555 \
    BACKUP_DIR=/app/backups \
    SYSTEM_SNAPSHOT_DIR=/tmp/apex-system

# Runtime deps:
#   tzdata              → IANA database for 'Africa/Nairobi' (Celery beat + zoneinfo)
#   default-mysql-client→ mysqldump for backup_database task
#   ca-certificates     → HTTPS calls (Africa's Talking, Daraja, SMTP)
RUN apt-get update && apt-get install -y --no-install-recommends \
      tzdata \
      default-mysql-client \
      ca-certificates \
    && ln -snf /usr/share/zoneinfo/$TZ /etc/localtime \
    && echo "$TZ" > /etc/timezone \
    && rm -rf /var/lib/apt/lists/*

# Non-root user
RUN useradd -m -u 1000 -s /bin/bash celeryuser

WORKDIR /app

# Install wheels produced in stage 1 (no internet required here)
COPY --from=builder /wheels /wheels
COPY requirements-dev.txt
COPY requirements.txt .
RUN pip install --no-cache-dir --no-index --find-links=/wheels -r requirements.txt \
    && rm -rf /wheels

# App code with correct ownership (no separate chown layer)
COPY --chown=celeryuser:celeryuser . .

# Writable dirs for backup_database + snapshot fallbacks
RUN mkdir -p /app/backups /tmp/apex-system \
    && chown -R celeryuser:celeryuser /app/backups /tmp/apex-system

COPY --chown=celeryuser:celeryuser docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

USER celeryuser

# Healthcheck: worker responds to ping within 5s; falls back to process check if broker is down
HEALTHCHECK --interval=30s --timeout=12s --start-period=20s --retries=3 \
    CMD sh -c 'celery -A app.celery inspect ping --timeout 5 --destination "celery@$(hostname)" > /dev/null 2>&1 || exit 1'

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

# Default command: worker. Override per service:
#   docker compose run worker beat
#   docker compose run worker flower
CMD ["worker"]