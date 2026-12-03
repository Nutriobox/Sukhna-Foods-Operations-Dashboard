#!/usr/bin/env python3
"""process_flow_sync.py -- READ-ONLY sync of the PACT Process Flow Report into Supabase.

Runs process_flow_read.js (PACT, guard-blocked, read-only), then replaces the
window [from, to] (today-5 .. today, IST) in public.pact_process_flow_cache:
  1. upsert every (job_name, batch, production_date) row with a fresh synced_at
  2. delete rows inside the window that this run did not see (job removed in PACT)
Writes go ONLY to Supabase, never to PACT. A failed read raises and logs an
'error' run; it never clears the cache.

Env: same .env as jobs_sync.py (SUPABASE_URL, SUPABASE_SERVICE_KEY, PACT_*).
Run:  python3 process_flow_sync.py --once
"""

import os, sys, json, argparse, traceback, subprocess, urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import jobs_sync as js  # reuse env loading, Supabase client, logging, PMR-busy check

NODE_READER = os.environ.get("PFR_READER", os.path.join(HERE, "process_flow_read.js"))


def _run_reader():
    if not os.path.exists(NODE_READER):
        raise RuntimeError("reader not found: " + NODE_READER)
    cmd = [js.NODE_BIN, NODE_READER]
    env_file = os.environ.get("PACT_ENV_FILE")
    if env_file and os.path.exists(env_file):
        cmd = [js.NODE_BIN, "--env-file=" + env_file, NODE_READER]
    proc = subprocess.run(cmd, cwd=HERE, capture_output=True, text=True, timeout=600)
    out = (proc.stdout or "").strip()
    payload = json.loads(out) if out.startswith("{") else None
    if proc.returncode != 0 or not payload or payload.get("ok") is not True:
        err = (payload or {}).get("error") or (proc.stderr or "").strip()[-300:]
        raise RuntimeError("process_flow_read.js failed: %s" % err)
    return payload


def map_rows(payload, stamp):
    """Reader rows -> cache rows. Dedups on the primary key (last wins)."""
    out = {}
    for r in payload.get("rows") or []:
        job = (r.get("job_name") or "").strip()
        date = r.get("production_date")
        if not job or not date:
            continue
        batch = (r.get("batch") or "Batch 1").strip()
        out[(job, batch, date)] = {
            "job_name": job,
            "batch": batch,
            "production_date": date,
            "issued": bool(r.get("issued")),
            "lines": int(r.get("lines") or 0),
            "synced_at": stamp,
        }
    return list(out.values())


def replace_window(rows, d_from, d_to, stamp, chunk=500):
    for i in range(0, len(rows), chunk):
        js.sb("POST", "pact_process_flow_cache?on_conflict=job_name,batch,production_date",
              body=rows[i:i + chunk],
              headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
    # Drop rows in the window that PACT no longer reports (older synced_at).
    q = "pact_process_flow_cache?production_date=gte.%s&production_date=lte.%s&synced_at=lt.%s" % (
        d_from, d_to, urllib.parse.quote(stamp))
    js.sb("DELETE", q, headers={"Prefer": "return=minimal"})


def sync_once(fetcher=None):
    started = js.now()
    if not js.SB_URL or not js.SB_KEY:
        js.log("pfr error: SUPABASE_URL / SUPABASE_SERVICE_KEY not set")
        return
    if js.pmr_robot_busy():
        js.log("pfr skip: a PMR job is processing")
        _log_run("skipped_lock", note="pmr job processing", started_at=started)
        return
    try:
        payload = (fetcher or _run_reader)()
        stamp = js.now()
        rows = map_rows(payload, stamp)
        if not rows:
            raise RuntimeError("reader returned 0 rows for %s..%s; cache left as-is" % (payload.get("from"), payload.get("to")))
        replace_window(rows, payload["from"], payload["to"], stamp)
        js.log("pfr ok: %d batch rows (%s..%s, %s raw lines)" % (len(rows), payload["from"], payload["to"], payload.get("raw_rows")))
        _log_run("ok", row_count=len(rows), started_at=started)
    except Exception as e:
        js.log("pfr error:", e)
        js.log("trace:", traceback.format_exc())
        _log_run("error", note=str(e)[:500], started_at=started)


def _log_run(status, row_count=None, note=None, started_at=None):
    try:
        js.sb("POST", "pact_jobs_sync_runs", body=[{
            "started_at": started_at or js.now(), "finished_at": js.now(),
            "status": status, "row_count": row_count, "note": "process_flow: " + (note or ""),
        }], headers={"Prefer": "return=minimal"})
    except Exception as e:
        js.log("warn: could not write sync_runs:", e)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.parse_args()
    sync_once()
