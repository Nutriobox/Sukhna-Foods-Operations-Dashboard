#!/bin/bash
# PACT BI reports -> Supabase (jobs list, Punched WIP, Punched FG) for the WIP / FG pages.
# READ-ONLY on PACT (web-guard aborts any write); writes only to our cache tables.
#
# Cron (UTC; = every 30 min from about 06:45 to 22:15 IST), offset from jobs sync (:00/:30):
#   15,45 1-16 * * * /opt/pact-jobpmr/run-reports-sync.sh
# Shares the jobs-sync lock, so only one PACT read session runs at a time; -n: if the
# other sync still holds it, skip this cycle rather than pile up.
export PATH=/usr/local/bin:/usr/bin:/bin
export JOBS_SYNC_ENV=/opt/pact-worker/.env
export PACT_ENV_FILE=/opt/pact-worker/.env
export NODE_BIN=/usr/bin/node
cd /opt/pact-jobpmr || exit 1
mkdir -p /opt/pact-jobpmr/logs
exec /usr/bin/flock -n /tmp/jobs_sync.lock /usr/bin/timeout 1700 /usr/bin/python3 reports_sync.py --once \
  >> /opt/pact-jobpmr/logs/reports_sync_cron.log 2>&1
