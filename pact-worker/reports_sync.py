#!/usr/bin/env python3
"""reports_sync.py -- READ-ONLY refresh of three PACT BI reports into Supabase.

Runs reports_read.js once (one PACT login, guard-blocked, read-only) and, for each
report that was read, replaces its date window in the matching cache table:

  process_flow (10247) -> public.pact_process_flow_cache  (jobs list, window = production_date)
  wip          (10207) -> public.pact_wip_receipts        (Punched WIP, window = last_doc_date)
  fg           (10208) -> public.pact_fg_receipts         (Punched FG,  window = last_doc_date)
  mat_return   (10210) -> public.pact_material_returns    (Material Return to Store tab, window = doc_date)

Per table: 1. upsert every row with a fresh synced_at, 2. delete rows inside the window
that this run did not see (voucher/job removed in PACT). A report that failed or came
back with 0 rows is NOT written: its table keeps the last good data. Writes go ONLY to
Supabase, never to PACT. Each report's result is logged in public.pact_jobs_sync_runs.

Process Flow is also saved as one CSV per production date in Supabase Storage, bucket
"pact-reports", path "<yyyy-mm-dd>/process-flow.csv" (the date folders; overwritten by each
read so a folder always holds that day's latest report).

"Sync from PACT" button (owner 2026-12-04): the WIP page adds a row to
public.pact_sync_requests; --pending (cron every minute) runs a sync right away when a
request is queued, and every finished sync marks the requests it covered as done.

Env: same .env as jobs_sync.py (SUPABASE_URL, SUPABASE_SERVICE_KEY, PACT_*).
Run:  python3 reports_sync.py --once [--only process_flow,wip,fg]
      python3 reports_sync.py --pending        (only if a page request is queued)
      python3 reports_sync.py --check-pending  (exit 0 if one is queued; used before taking the lock)
"""

import os, sys, json, argparse, traceback, subprocess, urllib.parse, urllib.request, urllib.error, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import jobs_sync as js  # env loading, Supabase client, logging

NODE_READER = os.environ.get("REPORTS_READER", os.path.join(HERE, "reports_read.js"))
KINDS = ("process_flow", "wip", "fg", "mat_return")
# Kinds where an empty window is normal (no returns that month): not an error, table untouched.
EMPTY_OK = ("mat_return",)

TABLES = {
    "process_flow": {"table": "pact_process_flow_cache", "conflict": "job_name,batch,production_date", "date_col": "production_date"},
    "wip": {"table": "pact_wip_receipts", "conflict": "job_name,batch_no,stage,product_code", "date_col": "last_doc_date"},
    "fg": {"table": "pact_fg_receipts", "conflict": "job_name,batch_no,product_code", "date_col": "last_doc_date"},
    "mat_return": {"table": "pact_material_returns", "conflict": "doc_no,product_code,stage", "date_col": "doc_date"},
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
            "issued": bool(r.get("issued")), "produced": bool(r.get("produced")),
            "lines": int(r.get("lines") or 0), "synced_at": stamp,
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


RETURN_COLS = ("doc_no", "doc_date", "product_code", "stage", "product_name", "units", "qty", "value",
               "unit_price", "lines", "lots", "batch_label", "batch_no", "bom", "production_order", "warehouse")


def map_returns(rows, stamp):
    out = {}
    for r in rows or []:
        doc = (r.get("doc_no") or "").strip()
        code = (r.get("product_code") or "").strip()
        if not doc or not code or not r.get("doc_date"):
            continue
        row = {k: r.get(k) for k in RETURN_COLS}
        row.update(doc_no=doc, product_code=code, stage=(r.get("stage") or "").strip(),
                   lots=r.get("lots") or [], lines=int(r.get("lines") or 1), synced_at=stamp)
        out[(doc, code, row["stage"])] = row
    return list(out.values())


DRY_TABLE = "pact_dry_store_balance"
DRY_COLS = ("job_name", "production_date", "last_production_date", "batches", "batches_produced", "product_code",
            "product_name", "units", "issued", "used", "excess", "balance", "produced", "status",
            "issue_nos", "production_nos", "excess_nos")


def map_dry(rows, stamp):
    """Dry-store balance rows (one per job + item, all batches) from the Process Flow read."""
    out = {}
    for r in rows or []:
        job = (r.get("job_name") or "").strip()
        code = (r.get("product_code") or "").strip()
        date = r.get("production_date")
        if not job or not code or not date:
            continue
        row = {k: r.get(k) for k in DRY_COLS}
        row.update(job_name=job, product_code=code, last_production_date=r.get("last_production_date") or date,
                   batches=int(r.get("batches") or 0), batches_produced=int(r.get("batches_produced") or 0),
                   produced=bool(r.get("produced")), issue_nos=r.get("issue_nos") or [],
                   production_nos=r.get("production_nos") or [], excess_nos=r.get("excess_nos") or [],
                   synced_at=stamp)
        out[(job, code)] = row
    return list(out.values())


def apply_dry(rep):
    """Write the dry-store balance that rides on the Process Flow read. Never affects the jobs
    list: errors are only logged and returned as a note."""
    if rep.get("dry_error"):
        return "dry store NOT read (%s)" % rep["dry_error"][:120]
    if rep.get("dry") is None:
        return ""
    stamp = utc_now()
    rows = map_dry(rep.get("dry"), stamp)
    try:
        for i in range(0, len(rows), 500):
            js.sb("POST", "%s?on_conflict=job_name,product_code" % DRY_TABLE, body=rows[i:i + 500],
                  headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
        js.sb("DELETE", "%s?production_date=gte.%s&production_date=lte.%s&synced_at=lt.%s" % (
            DRY_TABLE, rep["from"], rep["to"], urllib.parse.quote(stamp)), headers={"Prefer": "return=minimal"})
        return "dry store %d item rows" % len(rows)
    except Exception as e:   # table not created yet, or Supabase down: jobs list stays OK
        js.log("reports dry store: %s" % e)
        return "dry store NOT saved (%s)" % str(e)[:120]


def map_rows(kind, rows, stamp):
    if kind == "process_flow":
        return map_process_flow(rows, stamp)
    if kind == "mat_return":
        return map_returns(rows, stamp)
    return map_receipts(rows, kind, stamp)


def carry_seen(kind, rows, d_from, stamp):
    """Give every receipt voucher a "seen" time: when this sync FIRST read it from PACT
    (PACT's report has only the voucher date). Vouchers already cached keep their seen time;
    ones cached before this existed get none (unknown) rather than a wrong time."""
    try:
        prior = js.sb("GET", "%s?select=entries&last_doc_date=gte.%s" % (TABLES[kind]["table"], d_from)) or []
    except Exception as e:
        js.log("reports %s: could not read earlier vouchers (%s); no seen times this run" % (kind, e))
        return
    known = {}
    for p in prior:
        for e in p.get("entries") or []:
            if e.get("doc"):
                known[e["doc"]] = e.get("seen")
    for r in rows:
        for e in r.get("entries") or []:
            doc = e.get("doc")
            if not doc:
                continue
            if doc in known:
                if known[doc]:
                    e["seen"] = known[doc]
            else:
                e["seen"] = stamp


def replace_window(kind, rows, d_from, d_to, stamp, chunk=500):
    t = TABLES[kind]
    for i in range(0, len(rows), chunk):
        part = rows[i:i + chunk]
        try:
            js.sb("POST", "%s?on_conflict=%s" % (t["table"], t["conflict"]), body=part,
                  headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
        except Exception as e:
            # Column "produced" (sql/pact_process_flow_cache_produced.sql, owner 2026-12-05) not
            # added yet: keep the jobs list syncing without the Stock Production colour.
            if kind != "process_flow" or "produced" not in str(e):
                raise
            js.log("pact_process_flow_cache has no 'produced' column yet; synced without it")
            js.sb("POST", "%s?on_conflict=%s" % (t["table"], t["conflict"]),
                  body=[{k: v for k, v in r.items() if k != "produced"} for r in part],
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
            st = "ok" if kind in EMPTY_OK else "error"
            result[kind] = (st, 0, "0 rows for %s..%s; table left as-is" % (rep.get("from"), rep.get("to")))
            continue
        try:
            if kind in ("wip", "fg"):
                carry_seen(kind, rows, rep["from"], stamp)
            replace_window(kind, rows, rep["from"], rep["to"], stamp)
            result[kind] = ("ok", len(rows), "%s..%s, %s lines" % (rep["from"], rep["to"], rep.get("lines")))
        except Exception as e:
            result[kind] = ("error", len(rows), "supabase: %s" % str(e)[:300])
            continue
        if kind == "process_flow":
            note = apply_dry(rep)
            if note:
                result[kind] = ("ok", len(rows), result[kind][2] + ", " + note)
        if rep.get("files"):
            try:
                n = upload_date_files(rep["files"])
                result[kind] = ("ok", len(rows), result[kind][2] + ", %d date file(s) saved" % n)
            except Exception as e:   # the table is updated; only the saved copy failed
                js.log("reports %s: %s" % (kind, e))
                result[kind] = ("ok", len(rows), result[kind][2] + ", date files NOT saved (%s)" % str(e)[:120])
    return result


BUCKET = os.environ.get("PACT_REPORTS_BUCKET", "pact-reports")


def upload_date_files(files):
    """Upload {date: local csv path} to <bucket>/<date>/process-flow.csv (upsert). Returns count."""
    n = 0
    for date, path in sorted((files or {}).items()):
        if len(str(date)) != 10 or not os.path.exists(path):
            continue
        with open(path, "rb") as f:
            data = f.read()
        url = "%s/storage/v1/object/%s/%s/process-flow.csv" % (js.SB_URL, BUCKET, date)
        req = urllib.request.Request(url, data=data, method="POST", headers={
            "apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
            "Content-Type": "text/csv; charset=utf-8", "x-upsert": "true", "cache-control": "no-cache"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                r.read()
            n += 1
        except urllib.error.HTTPError as e:
            raise RuntimeError("storage upload %s -> HTTP %s: %s" % (date, e.code, e.read().decode("utf-8", "replace")[:300])) from None
    return n


# --- "Sync from PACT" requests from the page ----------------------------------------
def queued_requests():
    return js.sb("GET", "pact_sync_requests?select=id,requested_at&status=eq.queued&order=id.asc&limit=20") or []


def finish_requests(started, result):
    """Mark every request made before this run started as done / error."""
    ok = [k for k, v in result.items() if v[0] == "ok"]
    bad = ["%s: %s" % (k, v[2]) for k, v in result.items() if v[0] != "ok"]
    status = "done" if ok and not bad else ("error" if not ok else "done")
    note = ("read " + ", ".join(ok) if ok else "") + (("; failed " + "; ".join(bad)) if bad else "")
    try:
        js.sb("PATCH", "pact_sync_requests?status=in.(queued,running)&requested_at=lte.%s" % urllib.parse.quote(started),
              body={"status": status, "finished_at": utc_now(), "note": note[:900]}, headers={"Prefer": "return=minimal"})
    except Exception as e:
        js.log("warn: could not update pact_sync_requests:", e)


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
    started_utc = utc_now()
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
    if set(kinds) == set(KINDS):
        finish_requests(started_utc, result)
    return result


def run_pending(fetcher=None):
    """Cron every minute: sync now if the page asked for it, else do nothing (one cheap query)."""
    if not js.SB_URL or not js.SB_KEY:
        return None
    try:
        reqs = queued_requests()
    except Exception as e:
        js.log("pending: could not read pact_sync_requests:", e)
        return None
    if not reqs:
        return None
    js.log("pending: %d sync request(s) from the page; reading PACT now" % len(reqs))
    try:
        js.sb("PATCH", "pact_sync_requests?status=eq.queued&id=lte.%d" % reqs[-1]["id"],
              body={"status": "running", "started_at": utc_now()}, headers={"Prefer": "return=minimal"})
    except Exception as e:
        js.log("warn: could not mark requests running:", e)
    return sync_once(KINDS, fetcher)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--only", default="", help="comma list of: " + ",".join(KINDS))
    ap.add_argument("--pending", action="store_true", help="sync only if the page queued a request")
    ap.add_argument("--check-pending", action="store_true", help="exit 0 if a page request is queued (no PACT, no lock)")
    a = ap.parse_args()
    if a.check_pending:
        try:
            sys.exit(0 if (js.SB_URL and js.SB_KEY and queued_requests()) else 1)
        except Exception:
            sys.exit(1)
    if a.pending:
        res = run_pending()
        sys.exit(0 if res is None or all(s == "ok" for s, _, _ in res.values()) else 1)
    kinds = tuple(k for k in a.only.split(",") if k in KINDS) or KINDS
    res = sync_once(kinds)
    sys.exit(0 if res and all(s == "ok" for s, _, _ in res.values()) else 1)
