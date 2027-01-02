#!/usr/bin/env python3
"""bom_sync.py -- READ-ONLY: fill public.pact_bom_ideal for jobs that have no Ideal yet.

Owner 2026-12-04 ("Yes, both"): every new product in the PACT Process Flow should get its
Ideal WIP / Ideal FG per batch automatically (before this, the table was a one-time load and
new products showed "No Ideal in BOM").

1. Product keys of the jobs in public.pact_process_flow_cache (last DAYS days).
2. Keys that already have a BOM row in public.pact_bom_ideal are done; keys tried in the last
   RETRY_HOURS (no BOM in PACT / packing BOM / ambiguous name) are not tried again yet.
3. If anything is left: bom_read.js (one PACT login, guard-blocked, read-only) opens those BOMs
   and returns their Stage-1 / last-stage outputs; rows are upserted on bom_code.
Nothing is ever written to PACT. Packing BOMs (Stage 1 has no WP... item) are skipped on purpose.

product_key MUST stay identical to productKey in lib/bom.js and src/app/api/wip-jobs/route.ts.

Env: same .env as jobs_sync.py.  Run:  python3 bom_sync.py --once   |   --dry (list keys only)
"""

import os, sys, json, re, time, argparse, tempfile, traceback, subprocess, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import jobs_sync as js  # env loading, Supabase client, logging

NODE_READER = os.environ.get("BOM_READER", os.path.join(HERE, "bom_read.js"))
STATE_FILE = os.environ.get("BOM_STATE_FILE", os.path.join(js.LOG_DIR, "bom_tried.json"))
DAYS = int(os.environ.get("BOM_DAYS", "7"))
RETRY_HOURS = float(os.environ.get("BOM_RETRY_HOURS", "20"))
# Owner 2026-12-29 (Shahi Paneer Gravy B000027: PACT's BOM was changed to 280,000 g -> 280 kg, the dashboard still had
# 283,500 g read on 7 Dec): a BOM row older than this is read again, so a changed BOM reaches the dashboard within a day.
REFRESH_HOURS = float(os.environ.get("BOM_REFRESH_HOURS", "20"))

_SUFFIX = re.compile(
    r"\s+(?:\d{1,2}(?:-|\s*/\s*)[\d`/-]*\d{2}\b|\d+(?:\.\d+)?\s*-?\s*batch|batch|\d+\s*-?\s*carton|carton\s+second|secondary\s+carton).*$",
    re.I)


def product_key(name):
    s = re.sub(r"^\s*created by ai\s*-\s*", "", str(name or ""), flags=re.I)
    s = _SUFFIX.sub("", s, count=1)
    opened = s.count("(") - s.count(")")
    if opened > 0:
        s += ")" * opened
    s = re.sub(r"\s+", " ", s.upper())
    s = re.sub(r"\s*([()/-])\s*", r"\1", s)
    s = re.sub(r"[.\s]+$", "", s)
    return s.strip()


def _age_h(stamp, now):
    try:
        t = datetime.datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).timestamp()
        return (now - t) / 3600.0
    except Exception:
        return None


def wanted_keys(job_names, bom_names, tried, now=None, retry_hours=RETRY_HOURS, refresh_hours=REFRESH_HOURS):
    """Keys of jobs with no BOM row, or whose row is older than refresh_hours (a changed BOM in PACT), minus those
    tried recently. bom_names: names, or {"bom_name", "synced_at"} rows. Pure (tested)."""
    now = now or time.time()
    have = set()
    for b in bom_names:
        n = b.get("bom_name") if isinstance(b, dict) else b
        if not n:
            continue
        age = _age_h(b.get("synced_at"), now) if isinstance(b, dict) else None
        if isinstance(b, dict) and refresh_hours and (age is None or age > refresh_hours):
            continue   # old copy: read it again
        have.add(product_key(n))
    out = []
    for n in job_names:
        k = product_key(n)
        if not k or k in have or k in out:
            continue
        if now - float(tried.get(k, 0)) < retry_hours * 3600:
            continue
        out.append(k)
    return sorted(out)


def load_state():
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            d = json.load(f)
            return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def save_state(d):
    try:
        os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
        cut = time.time() - 7 * 86400
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump({k: v for k, v in d.items() if v >= cut}, f)
    except Exception as e:
        js.log("warn: could not save", STATE_FILE, e)


def _run_reader(keys):
    if not os.path.exists(NODE_READER):
        raise RuntimeError("reader not found: " + NODE_READER)
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
        json.dump(keys, f)
        wanted_file = f.name
    try:
        cmd = [js.NODE_BIN, NODE_READER]
        env_file = os.environ.get("PACT_ENV_FILE")
        if env_file and os.path.exists(env_file):
            cmd = [js.NODE_BIN, "--env-file=" + env_file, NODE_READER]
        env = dict(os.environ, BOM_WANTED_FILE=wanted_file)
        proc = subprocess.run(cmd, cwd=HERE, capture_output=True, text=True, timeout=1500, env=env)
    finally:
        os.unlink(wanted_file)
    for line in (proc.stderr or "").strip().splitlines()[-60:]:
        js.log("  reader:", line)
    out = (proc.stdout or "").strip()
    payload = json.loads(out) if out.startswith("{") else None
    if not payload or not payload.get("ok"):
        raise RuntimeError("bom_read.js failed: %s" % ((payload or {}).get("error") or (proc.stderr or "").strip()[-300:]))
    return payload


def apply_payload(payload, keys, tried, now=None):
    """Upsert BOM rows; remember keys that need no retry soon. Returns (rows_written, note). Tested."""
    now = now or time.time()
    rows = [r for r in payload.get("rows") or [] if r.get("bom_code") and r.get("ideal_qty")]
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    for r in rows:
        r["synced_at"] = stamp
    if rows:
        js.sb("POST", "pact_bom_ideal?on_conflict=bom_code", body=rows,
              headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
    # Only keys PACT has no usable BOM for (missing / ambiguous / packing = no WIP) wait
    # RETRY_HOURS. Everything else is looked up again next run: failed reads, and keys the
    # reader did not reach this run because of BOM_MAX (box run 2026-12-04 07:02 marked 39
    # unread keys as tried; fixed).
    failed_keys = {f.get("key") for f in payload.get("failed") or []}
    done_keys = {product_key(r.get("bom_name")) for r in rows}
    no_bom = set(payload.get("missing") or []) | {a.get("key") for a in payload.get("ambiguous") or []} \
        | set(payload.get("no_wip_keys") or [])
    # 2026-12-29: a BOM whose read itself failed (PACT timed out opening it) waits too, else the same few failures at the
    # front of the list stop every run after 3 in a row and later products (Shahi Paneer Gravy) are never reached.
    # Keys only skipped because of those 3 in a row were not tried and stay wanted.
    bad_read = {f.get("key") for f in payload.get("failed") or [] if "skipped after" not in str(f.get("error") or "")}
    for k in keys:
        if k in done_keys:
            tried.pop(k, None)
        elif k in no_bom or k in bad_read:
            tried[k] = now
    note = "list %s; wanted %d; saved %d; no WIP %d; missing %d; ambiguous %d; failed %d" % (
        payload.get("list"), len(keys), len(rows), len(payload.get("no_wip") or []),
        len(payload.get("missing") or []), len(payload.get("ambiguous") or []), len(failed_keys))
    return len(rows), note


def _log_run(status, n, note, started):
    try:
        js.sb("POST", "pact_jobs_sync_runs", body=[{
            "started_at": started, "finished_at": js.now(), "status": status, "row_count": n,
            "note": ("bom: %s" % (note or ""))[:1000]}], headers={"Prefer": "return=minimal"})
    except Exception as e:
        js.log("warn: could not write sync_runs:", e)


def sync_once(dry=False, fetcher=None):
    started = js.now()
    if not js.SB_URL or not js.SB_KEY:
        js.log("bom error: SUPABASE_URL / SUPABASE_SERVICE_KEY not set")
        return "error"
    since = (datetime.date.today() - datetime.timedelta(days=DAYS)).isoformat()
    jobs = js.sb("GET", "pact_process_flow_cache?select=job_name&production_date=gte.%s" % since) or []
    boms = js.sb("GET", "pact_bom_ideal?select=bom_name,synced_at") or []
    tried = load_state()
    keys = wanted_keys([j["job_name"] for j in jobs], boms, tried)
    js.log("bom: %d job rows since %s; %d product(s) without Ideal to look up" % (len(jobs), since, len(keys)))
    if dry or not keys:
        for k in keys:
            js.log("  wanted:", k)
        return "idle"
    try:
        payload = (fetcher or _run_reader)(keys)
        n, note = apply_payload(payload, keys, tried)
        save_state(tried)
        js.log("bom ok:", note)
        _log_run("ok", n, note, started)
        return "ok"
    except Exception as e:
        js.log("bom error:", e)
        js.log("trace:", traceback.format_exc())
        _log_run("error", None, str(e)[:500], started)
        return "error"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--dry", action="store_true", help="only list the product keys that would be looked up")
    a = ap.parse_args()
    sys.exit(0 if sync_once(dry=a.dry) in ("ok", "idle") else 1)
