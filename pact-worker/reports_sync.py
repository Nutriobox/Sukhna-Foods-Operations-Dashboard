#!/usr/bin/env python3
"""reports_sync.py -- READ-ONLY refresh of three PACT BI reports into Supabase.

Runs reports_read.js once (one PACT login, guard-blocked, read-only) and, for each
report that was read, replaces its date window in the matching cache table:

  process_flow (10247) -> public.pact_process_flow_cache  (jobs list, window = production_date)
  wip          (10207) -> public.pact_wip_receipts        (Punched WIP, window = last_doc_date)
  fg           (10208) -> public.pact_fg_receipts         (Punched FG,  window = last_doc_date)

Per table: 1. upsert every row with a fresh synced_at, 2. delete rows inside the window
that this run did not see (voucher/job removed in PACT). A report that failed or came
back with 0 rows is NOT written: its table keeps the last good data. Writes go ONLY to
Supabase, never to PACT. Each report's result is logged in public.pact_jobs_sync_runs.

Env: same .env as jobs_sync.py (SUPABASE_URL, SUPABASE_SERVICE_KEY, PACT_*).
Run:  python3 reports_sync.py --once [--only process_flow,wip,fg]
"""

import os, sys, json, argparse, traceback, subprocess, urllib.parse, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import jobs_sync as js  # env loading, Supabase client, logging

NODE_READER = os.environ.get("REPORTS_READER", os.path.join(HERE, "reports_read.js"))
KINDS = ("process_flow", "wip", "fg")

TABLES = {
    "process_flow": {"table": "pact_process_flow_cache", "conflict": "job_name,batch,production_date", "date_col": "production_date"},
    "wip": {"table": "pact_wip_receipts", "conflict": "job_name,batch_no,stage,product_code", "date_col": "last_doc_date"},
    "fg": {"table": "pact_fg_receipts", "conflict": "job_name,batch_no,product_code", "date_col": "last_doc_date"},
}


def _run_reader(kinds):
    if not os.path.exists(NODE_READER):
        raise RuntimeError("reader not found: " + NODE_READER)
    cmd = [js.NODE_BIN, NODE_READER]
    env_file = os.environ.get("PACT_ENV_FILE")
    if env_file and os.path.exists(env_file):
        cmd = [js.NODE_BIN, "--env-file=" + env_file, NODE_READER]
    proc = subprocess.run(cmd + list(kinds), cwd=HERE, capture_output=True, text=True, timeout=1500)
    for line in (proc.stderr or "").strip().splitlines()[-40:]:
        js.log("  reader:", line)
    out = (proc.stdout or "").strip()
    payload = json.loads(out) if out.startswith("{") else None
    if not payload or not isinstance(payload.get("reports"), dict):
        err = (payload or {}).get("error") or (proc.stderr or "").strip()[-300:]
        raise RuntimeError("reports_read.js failed: %s" % err)
    return payload


# --- reader rows -> table rows (pure; covered by tests/test_reports_sync.py) ---------
def utc_now():
    """Timezone-aware UTC stamp: synced_at is timestamptz and the page judges freshness by it."""
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def map_process_flow(rows, stamp):
    out = {}
    for r in rows or []:
        job = (r.get("job_name") or "").strip()
        date = r.get("production_date")
        if not job or not date:
            continue
        batch = (r.get("batch") or "Batch 1").strip()
        out[(job, batch, date)] = {
            "job_name": job, "batch": batch, "production_date": date,
            "issued": bool(r.get("issued")), "lines": int(r.get("lines") or 0), "synced_at": stamp,
        }
    return list(out.values())


def map_receipts(rows, kind, stamp):
    out = {}
    for r in rows or []:
        job = (r.get("job_name") or "").strip()
        code = (r.get("product_code") or "").strip()
        batch = r.get("batch_no")
        if not job or not code or not isinstance(batch, int):
            continue
        row = {
            "job_name": job, "batch_no": batch, "product_code": code,
            "product_name": r.get("product_name"),
            "qty": r.get("qty"), "docs": int(r.get("docs") or len(r.get("entries") or []) or 1),
            "last_doc_date": r.get("last_doc_date"), "entries": r.get("entries") or [],
            "synced_at": stamp,
        }
        key = (job, batch, code)
        if kind == "wip":
            row["stage"] = (r.get("stage") or "Stage 1").strip()
            key = (job, batch, row["stage"], code)
        out[key] = row
    return list(out.values())


def map_rows(kind, rows, stamp):
    return map_process_flow(rows, stamp) if kind == "process_flow" else map_receipts(rows, kind, stamp)


def replace_window(kind, rows, d_from, d_to, stamp, chunk=500):
    t = TABLES[kind]
    for i in range(0, len(rows), chunk):
        js.sb("POST", "%s?on_conflict=%s" % (t["table"], t["conflict"]), body=rows[i:i + chunk],
              headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
    q = "%s?%s=gte.%s&%s=lte.%s&synced_at=lt.%s" % (
        t["table"], t["date_col"], d_from, t["date_col"], d_to, urllib.parse.quote(stamp))
    js.sb("DELETE", q, headers={"Prefer": "return=minimal"})


def apply_payload(payload, kinds=KINDS):
    """Write every report that was read OK. Returns {kind: (status, rows, note)}."""
    result = {}
    for kind in kinds:
        rep = (payload.get("reports") or {}).get(kind)
        if not rep:
            result[kind] = ("error", None, "not read")
            continue
        if not rep.get("ok"):
            result[kind] = ("error", None, rep.get("error") or "read failed")
            continue
        stamp = utc_now()
        rows = map_rows(kind, rep.get("rows"), stamp)
        if not rows:
            result[kind] = ("error", 0, "0 rows for %s..%s; table left as-is" % (rep.get("from"), rep.get("to")))
            continue
        try:
            replace_window(kind, rows, rep["from"], rep["to"], stamp)
            result[kind] = ("ok", len(rows), "%s..%s, %s lines" % (rep["from"], rep["to"], rep.get("lines")))
        except Exception as e:
            result[kind] = ("error", len(rows), "supabase: %s" % str(e)[:300])
    return result


def _log_run(kind, status, row_count=None, note=None, started_at=None):
    try:
        js.sb("POST", "pact_jobs_sync_runs", body=[{
            "started_at": started_at or js.now(), "finished_at": js.now(),
            "status": status, "row_count": row_count, "note": ("report %s: %s" % (kind, note or ""))[:1000],
        }], headers={"Prefer": "return=minimal"})
    except Exception as e:
        js.log("warn: could not write sync_runs:", e)


def sync_once(kinds=KINDS, fetcher=None):
    started = js.now()
    if not js.SB_URL or not js.SB_KEY:
        js.log("reports error: SUPABASE_URL / SUPABASE_SERVICE_KEY not set")
        return {}
    try:
        payload = (fetcher or _run_reader)(kinds)
        if payload.get("blocked"):
            js.log("reports: guard blocked %d call(s): %s" % (len(payload["blocked"]), ", ".join(
                sorted(set("%s %s" % (b.get("method"), b.get("path")) for b in payload["blocked"])))[:400]))
        result = apply_payload(payload, kinds)
    except Exception as e:
        js.log("reports error:", e)
        js.log("trace:", traceback.format_exc())
        result = {k: ("error", None, str(e)[:500]) for k in kinds}
    for kind, (status, n, note) in result.items():
        js.log("reports %s %s: %s rows (%s)" % (kind, status, n, note))
        _log_run(kind, status, row_count=n, note=note, started_at=started)
    return result


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--only", default="", help="comma list of: " + ",".join(KINDS))
    a = ap.parse_args()
    kinds = tuple(k for k in a.only.split(",") if k in KINDS) or KINDS
    res = sync_once(kinds)
    sys.exit(0 if res and all(s == "ok" for s, _, _ in res.values()) else 1)
