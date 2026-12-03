#!/bin/bash
# "Sync from PACT" button on the WIP / FG page -> read PACT now (READ-ONLY, same as the
# 30-min sync). Cron every minute during plant hours (UTC):
#   * 1-16 * * * /opt/pact-jobpmr/run-reports-request.sh
# 1. Cheap check outside the lock: is a request queued in pact_sync_requests? If not, exit.
#    (So the every-minute check never makes the :00/:30 jobs sync or :15/:45 reports sync skip.)
# 2. Take the shared PACT lock (-n: if another sync is running, try again next minute; that
#    sync also marks older requests done when it finishes) and run all three reports.
export PATH=/usr/local/bin:/usr/bin:/bin
export JOBS_SYNC_ENV=/opt/pact-worker/.env
export PACT_ENV_FILE=/opt/pact-worker/.env
export NODE_BIN=/usr/bin/node
cd /opt/pact-jobpmr || exit 1
/usr/bin/python3 reports_sync.py --check-pending >/dev/null 2>&1 || exit 0
mkdir -p /opt/pact-jobpmr/logs
exec /usr/bin/flock -n /tmp/jobs_sync.lock /usr/bin/timeout 1700 /usr/bin/python3 reports_sync.py --pending \
  >> /opt/pact-jobpmr/logs/reports_sync_cron.log 2>&1
