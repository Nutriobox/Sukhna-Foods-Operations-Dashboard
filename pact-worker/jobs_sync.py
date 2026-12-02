# -*- coding: utf-8 -*-
"""
PACT Jobs -> Supabase cache sync  (READ-ONLY).  Runs on the Windows PACT box.

Purpose: read the PACT "Jobs" list and copy it into public.pact_jobs_cache so the
WIP dashboard page can show it. This script is deliberately READ-ONLY.

HARD INVARIANTS (do not remove):
  * NEVER opens a form, NEVER saves, NEVER posts, NEVER closes a tab, NEVER
    clicks anything that changes PACT data. The only PACT interaction is reading.
  * Uses the SAME PACT lock as the PMR robot and SKIPS immediately if it is busy
    (never blocks / waits), so it can never run while the PMR robot is working.
  * Writes ONLY to Supabase (the cache table) via the SERVICE key. Never to PACT.

STATUS: NOT WIRED YET. read_jobs_from_pact() is a stub and the script refuses to
run a real sync until (a) the reader is implemented and (b) the PMR lock handle is
confirmed on this box. Running it now just logs 'error: reader not implemented'
and exits without touching PACT. Implement + test under supervision before use.

Env (C:\\pact\\jobs_sync.env or process env):
  SUPABASE_URL, SUPABASE_SERVICE_KEY
Run:  py C:\\pact\\jobs_sync.py --once     (one sync; for testing)
      py C:\\pact\\jobs_sync.py            (loop every POLL_SECONDS)
"""

import os, sys, json, time, datetime, argparse, traceback
import urllib.request

PACT_DIR = os.environ.get("PACT_DIR", r"C:\pact")
ENV_FILE = os.path.join(PACT_DIR, "jobs_sync.env")
LOG_DIR  = os.path.join(PACT_DIR, "logs")
POLL     = int(os.environ.get("POLL_SECONDS", "900"))  # default 15 min

# --- The PACT lock -----------------------------------------------------------
# TODO(box): point this at the SAME lock the PMR robot uses. Confirm the exact
# handle in pmr_agent.py / pmr_watcher.py on this machine. If the PMR robot uses
# a named mutex instead of a file, replace try_acquire_lock()/release_lock()
# with that mutex. Until confirmed, this uses a lock FILE at the path below.
PACT_LOCK_FILE = os.path.join(PACT_DIR, "PACT.lock")   # <-- confirm/replace

def load_env():
    try:
        if os.path.exists(ENV_FILE):
            for line in open(ENV_FILE, encoding="utf-8"):
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())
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
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read().decode("utf-8", "replace")
        return json.loads(raw) if raw.strip() else []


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


# --- The PACT lock: acquire, or SKIP if busy (never block) --------------------
def try_acquire_lock():
    """Return a lock handle if free, else None (another process holds it).
    Non-blocking: if the PMR robot holds the lock we skip this run entirely."""
    try:
        # O_CREAT|O_EXCL fails if the file already exists -> lock is held.
        fd = os.open(PACT_LOCK_FILE, os.O_CREAT | os.O_EXCL | os.O_RDWR)
        os.write(fd, ("jobs_sync " + now()).encode("utf-8"))
        return fd
    except FileExistsError:
        return None
    except Exception as e:
        log("warn: lock check failed, skipping to be safe:", e)
        return None


def release_lock(fd):
    try:
        os.close(fd)
    except Exception:
        pass
    try:
        os.remove(PACT_LOCK_FILE)
    except Exception:
        pass


# --- Read the PACT Jobs list (READ-ONLY). NOT IMPLEMENTED YET. ----------------
def read_jobs_from_pact():
    """Return a list of dicts: {job_code, order_code, name, production_date}.

    Implement on the box, READ-ONLY, using the approved option:
      Option A (screen-read): attach to the PACT window with pywinauto and read
        the Jobs grid rows. Do NOT expand folders unless that was approved; if
        job-level codes are needed and expansion is approved, expanding to READ
        is the only allowed UI action — still no save/post/close.
      Option B (Export): click Export, read the exported file, then dismiss the
        dialog. Dismissing a Save dialog must not alter any PACT data.

    MUST remain read-only. Return [] if nothing is found. Never raise on an empty
    list — raise only if the read genuinely failed.
    """
    raise NotImplementedError(
        "read_jobs_from_pact() is a stub. Implement the approved read option on "
        "the PACT box and confirm the PMR lock handle before enabling sync."
    )


def upsert_cache(rows):
    """Replace the cache with the freshly-read rows (write to Supabase only)."""
    stamp = now()
    payload = []
    for r in rows:
        jc = (r.get("job_code") or "").strip()
        if not jc:
            continue
        payload.append({
            "job_code": jc,
            "order_code": (r.get("order_code") or None),
            "name": (r.get("name") or None),
            "production_date": (r.get("production_date") or None),
            "synced_at": stamp,
        })
    if not payload:
        return 0
    # Upsert on the primary key (job_code). Stale rows are left as-is unless you
    # choose to clear first; keep it simple and idempotent for now.
    sb("POST", "pact_jobs_cache?on_conflict=job_code",
       body=payload, headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
    return len(payload)


def sync_once():
    started = now()
    if not SB_URL or not SB_KEY:
        log("error: SUPABASE_URL / SUPABASE_SERVICE_KEY not set")
        return
    lock = try_acquire_lock()
    if lock is None:
        log("skip: PACT lock is busy (PMR robot likely running)")
        log_run("skipped_lock", note="lock busy", started_at=started)
        return
    try:
        rows = read_jobs_from_pact()          # READ-ONLY
        n = upsert_cache(rows)                 # writes to Supabase only
        log("ok: synced", n, "job rows")
        log_run("ok", row_count=n, started_at=started)
    except NotImplementedError as e:
        log("error:", e)
        log_run("error", note=str(e), started_at=started)
    except Exception as e:
        log("error:", e)
        log("trace:", traceback.format_exc())
        log_run("error", note=str(e)[:500], started_at=started)
    finally:
        release_lock(lock)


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
