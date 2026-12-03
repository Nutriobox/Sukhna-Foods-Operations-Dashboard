# -*- coding: utf-8 -*-
"""
PACT Jobs -> Supabase cache sync  (READ-ONLY).

Runs on the Linux web worker (EC2 "pact-sync-worker"), NOT on the Windows box.
It reads the PACT "Jobs" list and copies it into public.pact_jobs_cache so the WIP
dashboard page can show real jobs. Deliberately READ-ONLY.

HOW IT READS (no screen-scraping, no desktop):
  The actual read is done by jobs_read.js (Node + Playwright), which logs in and
  captures PACT's OWN response to /api/Common/GetCostCenterSummary (the call the
  Jobs tile already makes). That Node session runs behind lib/pact-web-guard.js,
  a network guard that ABORTS every request not on an exact read-only allowlist,
  so no Save / Post / Edit / Delete can be issued even by accident. jobs_read.js
  prints the rows as JSON on stdout; this script only parses and maps them.

HARD INVARIANTS (do not remove):
  * The Node reader NEVER opens a form, saves, posts, or closes/edits anything in
    PACT. The guard enforces this; this script never drives PACT directly.
  * Writes ONLY to Supabase (the cache table) via the SERVICE key. Never to PACT.
  * Before each run it checks that the PMR robot is not mid-job (see lock note)
    and SKIPS immediately if it is -- never blocks, never waits.

THE LOCK (why this is safe alongside the PMR robot):
  The DESKTOP robots on the Windows box (pmr_watcher / dispatch_watcher) serialise
  their PACT use with a Windows named mutex "Global\\PACT_UI_BUSY" (see
  pact_lock.py -> pact_ui()). That mutex is machine-local to the Windows box and
  guards REAL clicks/keys on the desktop PACT window. This reader is a SEPARATE,
  read-only, guard-blocked browser session on the Linux worker, so it physically
  cannot touch the desktop window the mutex protects. As a conservative extra
  guard we still refuse to read while a PMR job is being posted, by checking the
  shared Supabase queue (production_jobs status=processing) -- the same queue the
  PMR write path drains. If a job is processing we skip this run.

STATUS: reader wired to jobs_read.js; mapping covered by offline tests in
tests/. A live run still requires: node + the pact-worker deps on the worker, the
PACT_* env for jobs_read.js, and the cache table applied (sql/pact_jobs_cache.sql).

Env (pact-worker/.env or process env):
  SUPABASE_URL, SUPABASE_SERVICE_KEY           -- this script (cache writes)
  PACT_URL, PACT_USER, PACT_PASSWORD           -- jobs_read.js (PACT login)
  NODE_READER (optional)                       -- path to jobs_read.js
  PMR_BUSY_CHECK=0 (optional)                  -- disable the production_jobs guard
Run:  python3 jobs_sync.py --once     (one sync; for testing)
      python3 jobs_sync.py            (loop every POLL_SECONDS)
"""

import os, sys, json, time, datetime, argparse, traceback, subprocess
import urllib.request, urllib.error

HERE     = os.path.dirname(os.path.abspath(__file__))
ENV_FILE = os.environ.get("JOBS_SYNC_ENV", os.path.join(HERE, ".env"))
LOG_DIR  = os.environ.get("JOBS_SYNC_LOG_DIR", os.path.join(HERE, "logs"))
POLL     = int(os.environ.get("POLL_SECONDS", "900"))  # default 15 min
NODE_READER = os.environ.get("NODE_READER", os.path.join(HERE, "jobs_read.js"))
NODE_BIN    = os.environ.get("NODE_BIN", "node")


def load_env():
    try:
        if os.path.exists(ENV_FILE):
            for line in open(ENV_FILE, encoding="utf-8"):
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k, v = k.strip(), v.strip()
                # strip an inline ' #' comment (hash preceded by whitespace), the
                # way `node --env-file` does, then any surrounding quotes.
                for i in range(1, len(v)):
                    if v[i] == "#" and v[i - 1] in " \t":
                        v = v[:i]
                        break
                v = v.strip()
                if len(v) >= 2 and v[0] in "\"'" and v[-1] == v[0]:
                    v = v[1:-1]
                os.environ.setdefault(k, v)
    except Exception:
        pass


load_env()
SB_URL = (os.environ.get("SUPABASE_URL") or "").rstrip("/")
SB_KEY = os.environ.get("SUPABASE_SERVICE_KEY") or ""


def now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def log(*a):
    line = now() + "  " + " ".join(str(x) for x in a)
    print(line, flush=True)
    try:
        os.makedirs(LOG_DIR, exist_ok=True)
        with open(os.path.join(LOG_DIR, "jobs_sync.log"), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


# --- Supabase REST (service key; writes ONLY to our cache, never to PACT) -----
def sb(method, path, body=None, headers=None):
    url = SB_URL + "/rest/v1/" + path
    data = json.dumps(body).encode("utf-8") if body is not None else None
    h = {"apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY, "Content-Type": "application/json"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read().decode("utf-8", "replace")
            return json.loads(raw) if raw.strip() else []
    except urllib.error.HTTPError as e:
        # Surface PostgREST's error body (message/hint/details) instead of a bare
        # "HTTP Error 500", so failures are diagnosable from the run log.
        try:
            detail = e.read().decode("utf-8", "replace").strip()
        except Exception:
            detail = ""
        raise RuntimeError("Supabase %s %s -> HTTP %s: %s" % (
            method, path.split("?")[0], e.code, detail[:400])) from None


def log_run(status, row_count=None, note=None, started_at=None):
    try:
        sb("POST", "pact_jobs_sync_runs", body=[{
            "started_at": started_at or now(),
            "finished_at": now(),
            "status": status,
            "row_count": row_count,
            "note": note,
        }], headers={"Prefer": "return=minimal"})
    except Exception as e:
        log("warn: could not write sync_runs:", e)


# --- Coordination: skip while the PMR robot is posting a job ------------------
def pmr_robot_busy():
    """True if a PMR job is currently being posted (shared Supabase queue).

    The desktop PMR robot drains public.production_jobs; a row in 'processing'
    means it is actively driving the PACT window. We skip our read then, purely
    as a conservative courtesy -- our read is a separate guard-blocked session
    and cannot touch the desktop window regardless. Returns False (don't block)
    if the check can't run, and is disabled entirely with PMR_BUSY_CHECK=0.
    """
    if os.environ.get("PMR_BUSY_CHECK", "1") == "0":
        return False
    if not (SB_URL and SB_KEY):
        return False
    try:
        rows = sb("GET", "production_jobs?status=eq.processing&select=id&limit=1")
        return bool(rows)
    except Exception as e:
        log("warn: pmr-busy check failed, proceeding (read is guard-blocked):", e)
        return False


# --- Pure mapping helpers (covered by tests/test_jobs_sync.py) ---------------
def _parse_pact_date(s):
    """PACT ccAlpha49 production-date string -> ISO 'YYYY-MM-DD', or None.

    PACT shows day-first dates (e.g. '02/12/2026' or '02-12-2026'). Accepts a few
    separators; already-ISO values pass through. Returns None when unparseable,
    so a bad/blank date never crashes a sync (the row still caches with date=None).
    """
    if not s:
        return None
    t = str(s).strip()
    if not t:
        return None
    # already ISO?
    try:
        if len(t) >= 10 and t[4] == "-" and t[7] == "-":
            datetime.date(int(t[0:4]), int(t[5:7]), int(t[8:10]))
            return t[0:10]
    except Exception:
        pass
    # PACT renders day-first with a month that is either numeric ("02/12/2026")
    # or a 3-letter name ("02/Dec/2026"), separated by / - or space.
    months = {m: i for i, m in enumerate(
        ["jan", "feb", "mar", "apr", "may", "jun",
         "jul", "aug", "sep", "oct", "nov", "dec"], start=1)}
    sep = "/" if "/" in t else ("-" if "-" in t else (" " if " " in t else None))
    if not sep:
        return None
    parts = [p for p in t.split(sep) if p]
    if len(parts) < 3:
        return None
    try:
        d = int(parts[0])
        mp = parts[1].strip()
        m = months.get(mp[:3].lower()) if mp[:1].isalpha() else int(mp)
        if not m:
            return None
        y = int(parts[2][:4])
        if y < 100:
            y += 2000
        return datetime.date(y, m, d).isoformat()
    except Exception:
        return None


def _rows_from_payload(payload):
    """Normalise whatever the reader returned into a flat list of row dicts.

    Accepts either:
      * jobs_read.js shape:            {"rows": [ {NodeID, Code, ...}, ... ]}
      * raw GetCostCenterSummary shape: {"Tables": [ [ {..}, {..} ], ... ]}
        (the offline fake PACT serves this so the mapping is exercised end-to-end)
    """
    if payload is None:
        return []
    if isinstance(payload, list):
        return list(payload)
    if isinstance(payload, dict):
        if isinstance(payload.get("rows"), list):
            return list(payload["rows"])
        out = []
        tables = payload.get("Tables")
        if isinstance(tables, list):
            for tbl in tables:
                if isinstance(tbl, list):
                    out.extend(x for x in tbl if isinstance(x, dict))
                elif isinstance(tbl, dict):
                    out.append(tbl)
        return out
    return []


def _map_summary_rows(rows):
    """Map raw PACT summary rows -> cache rows {job_code, order_code, name,
    production_date}. Dedups by NodeID, skips group/date-folder rows (IsGroup),
    skips rows without a Code, and resolves order_code from the parent group's
    Code when ParentNodeID points at a group we saw."""
    # First pass: index groups by NodeID so children can borrow the group code.
    group_code = {}
    for r in rows:
        if r.get("IsGroup"):
            nid = r.get("NodeID")
            if nid is not None:
                group_code[nid] = (str(r.get("Code")).strip() if r.get("Code") is not None else None) \
                    or (str(r.get("Name")).strip() if r.get("Name") is not None else None)

    out, seen = [], set()
    for r in rows:
        if r.get("IsGroup"):
            continue
        nid = r.get("NodeID")
        if nid is not None:
            if nid in seen:
                continue
            seen.add(nid)
        code = r.get("Code")
        job_code = str(code).strip() if code is not None else ""
        if not job_code:
            continue
        out.append({
            "job_code": job_code,
            "name": (str(r.get("Name")).strip() if r.get("Name") is not None else None) or None,
            "production_date": _parse_pact_date(r.get("ccAlpha49")),
            "order_code": group_code.get(r.get("ParentNodeID")) or None,
        })
    return out


# --- Read the PACT Jobs list (READ-ONLY, via jobs_read.js) -------------------
def _run_node_reader():
    """Default fetcher: run jobs_read.js and return its parsed JSON payload.

    jobs_read.js prints one JSON object on stdout (logs go to stderr). Raises on a
    non-zero exit or an {ok:false} payload so a failed read is never mistaken for
    'no jobs' (which would wrongly clear the dashboard)."""
    if not os.path.exists(NODE_READER):
        raise RuntimeError("node reader not found: " + NODE_READER)
    # Prefer node's own --env-file for the child's PACT creds (authoritative dotenv
    # parse: strips inline comments, handles quotes) when PACT_ENV_FILE is set.
    cmd = [NODE_BIN, NODE_READER]
    env_file = os.environ.get("PACT_ENV_FILE")
    if env_file and os.path.exists(env_file):
        cmd = [NODE_BIN, "--env-file=" + env_file, NODE_READER]
    proc = subprocess.run(
        cmd, cwd=HERE, capture_output=True, text=True, timeout=240,
    )
    if proc.returncode != 0:
        raise RuntimeError("jobs_read.js exit %d: %s" % (proc.returncode, (proc.stderr or "").strip()[:300]))
    out = (proc.stdout or "").strip()
    if not out:
        raise RuntimeError("jobs_read.js produced no output")
    payload = json.loads(out)
    if isinstance(payload, dict) and payload.get("ok") is False:
        raise RuntimeError("jobs_read.js error: " + str(payload.get("error")))
    return payload


def read_jobs_from_pact(fetcher=None):
    """Return cache rows [{job_code, order_code, name, production_date}] (READ-ONLY).

    `fetcher` (callable -> payload) is injectable so tests can feed a fake PACT.
    Default = the Node reader (jobs_read.js). Returns [] only when PACT genuinely
    has no job rows; a failed read raises (never silently returns [])."""
    fetch = fetcher or _run_node_reader
    payload = fetch()
    rows = _rows_from_payload(payload)
    return _map_summary_rows(rows)


def upsert_cache(rows, chunk_size=500):
    """Upsert the freshly-read rows into the cache (write to Supabase only).

    De-duplicates by job_code BEFORE sending: PACT can hand back the same Code
    under two NodeIDs, and Postgres rejects an ON CONFLICT upsert that touches the
    same key twice in one statement ("cannot affect row a second time" -> HTTP 500).
    Last occurrence wins. The upsert is also chunked so a large grid (thousands of
    rows) never trips a request-size or statement-timeout limit."""
    stamp = now()
    by_code = {}
    for r in rows:
        jc = (r.get("job_code") or "").strip()
        if not jc:
            continue
        by_code[jc] = {
            "job_code": jc,
            "order_code": (r.get("order_code") or None),
            "name": (r.get("name") or None),
            "production_date": (r.get("production_date") or None),
            "synced_at": stamp,
        }
    payload = list(by_code.values())
    if not payload:
        return 0
    # Upsert on the primary key (job_code), in chunks. Idempotent; stale rows
    # are left as-is.
    for i in range(0, len(payload), chunk_size):
        sb("POST", "pact_jobs_cache?on_conflict=job_code",
           body=payload[i:i + chunk_size],
           headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
    return len(payload)


def sync_once():
    started = now()
    if not SB_URL or not SB_KEY:
        log("error: SUPABASE_URL / SUPABASE_SERVICE_KEY not set")
        return
    if pmr_robot_busy():
        log("skip: a PMR job is processing (production_jobs); not reading this cycle")
        log_run("skipped_lock", note="pmr job processing", started_at=started)
        return
    try:
        rows = read_jobs_from_pact()          # READ-ONLY (Node reader + guard)
        n = upsert_cache(rows)                 # writes to Supabase only
        log("ok: synced", n, "job rows")
        log_run("ok", row_count=n, started_at=started)
    except Exception as e:
        log("error:", e)
        log("trace:", traceback.format_exc())
        log_run("error", note=str(e)[:500], started_at=started)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true", help="run one sync and exit")
    args = ap.parse_args()
    if args.once:
        sync_once()
        return
    log("jobs_sync loop starting; poll =", POLL, "s")
    while True:
        try:
            sync_once()
        except Exception as e:
            log("loop error:", e)
        time.sleep(POLL)


if __name__ == "__main__":
    main()
