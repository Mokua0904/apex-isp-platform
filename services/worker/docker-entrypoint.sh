#!/bin/sh
set -e

CMD="${1:-worker}"
[ $# -gt 0 ] && shift || true

case "$CMD" in
  worker)
    exec celery -A app.celery worker \
      --loglevel="${CELERY_LOGLEVEL:-info}" \
      --concurrency="${CELERY_CONCURRENCY:-2}" \
      --max-tasks-per-child="${CELERY_MAX_TASKS_PER_CHILD:-500}" \
      -Q "${CELERY_QUEUES:-default}" \
      "$@"
    ;;
  beat)
    exec celery -A app.celery beat \
      --loglevel="${CELERY_LOGLEVEL:-info}" \
      --schedule="${CELERY_BEAT_SCHEDULE_FILE:-/tmp/celerybeat-schedule}" \
      "$@"
    ;;
  flower)
    exec celery -A app.celery flower \
      --loglevel="${CELERY_LOGLEVEL:-info}" \
      --port="${FLOWER_PORT:-5555}" \
      "$@"
    ;;
  python)
    exec python "$@"
    ;;
  *)
    exec "$@"
    ;;
esac