#!/bin/bash
# WIP challans -> PACT robot (wip_agent.py), one queued challan per run.
# Cron (installed ONLY after the owner approves the first supervised real save):
#   * 1-16 * * * /opt/pact-jobpmr/run-wip-agent.sh
# Does nothing unless the arm file exists (without it, wip_agent.py is a dry run that never
# saves). Shares the PACT session lock with the read syncs; -n: skip this minute if busy.
export PATH=/usr/local/bin:/usr/bin:/bin
export JOBS_SYNC_ENV=/opt/pact-worker/.env
export WIP_ARM_FILE=/opt/pact-jobpmr/ARM_WIP
[ -f "$WIP_ARM_FILE" ] || exit 0
cd /opt/pact-jobpmr || exit 1
mkdir -p /opt/pact-jobpmr/logs
exec /usr/bin/flock -n /tmp/jobs_sync.lock /usr/bin/timeout 300 /usr/bin/python3 wip_agent.py --once \
  >> /opt/pact-jobpmr/logs/wip_agent_cron.log 2>&1
