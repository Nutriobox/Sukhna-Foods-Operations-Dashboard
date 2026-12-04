# -*- coding: utf-8 -*-
"""
WIP challans -> PACT RevenU robot  (owner 2026-12-04: "Submit & Print should also save in PACT").

The WIP page saves each challan in Supabase and queues it in public.wip_pact_queue
(/api/wip-inbox, sql/wip_pact_queue.sql). This robot, on the EC2 worker, takes ONE queued
challan at a time and enters it in PACT through Chrome (Python Playwright).

ONE VOUCHER PER CHALLAN, NEVER TWICE
  * Every challan has a fixed ref "DASH-WIP-<entry_id>". The robot writes it into the
    voucher (Remarks/Narration) and, before creating anything, looks the ref up in PACT.
    Found -> it edits that voucher (when the qty differs) instead of making a new one.
  * Retry and Update from the page only put the row back to "pending"; the look-up above
    runs again, so a voucher that was in fact saved is never saved twice.
  * A row is claimed with a conditional PATCH (status=eq.pending -> processing), so two
    robots can never take the same row. Rows stuck in processing (robot died) go back to
    pending after STALE_MIN and are reconciled by ref like any other.

SAFE BY DEFAULT
  * Dry run unless the arm file exists (ARM_FILE, default /opt/pact-jobpmr/ARM_WIP):
    it fills the form and takes a screenshot but NEVER clicks Save, and leaves the queue
    row untouched. Cron is installed only once the owner has approved a real first save.
  * Uses its OWN PACT user (PACT_WIP_USER / PACT_WIP_PASS in /opt/pact-worker/.env, filled in
    by the owner). Without them it refuses to start; it never falls back to another login.
  * Network guard: requests to any host other than PACT are aborted.

PACT SCREENS: the functions in class PactWip that touch PACT raise NotImplementedError
until the owner has sent screenshots of the real screens (we do not guess PACT screens).

Run:  python3 wip_agent.py --once            (take one pending row; dry unless armed)
      python3 wip_agent.py --once --id 123   (that queue row only)
      python3 wip_agent.py --status          (print the queue counts)
"""

import os, sys, json, argparse, datetime, traceback
from urllib.parse import urlparse

import jobs_sync as js   # load_env (+ JOBS_SYNC_ENV), Supabase sb() helper

HERE      = os.path.dirname(os.path.abspath(__file__))
LOG_DIR   = os.environ.get("JOBS_SYNC_LOG_DIR", os.path.join(HERE, "logs"))
ARM_FILE  = os.environ.get("WIP_ARM_FILE", "/opt/pact-jobpmr/ARM_WIP")
SHOT_DIR  = os.environ.get("WIP_SHOT_DIR", os.path.join(LOG_DIR, "wip_shots"))
QUEUE     = "wip_pact_queue"
STALE_MIN = int(os.environ.get("WIP_STALE_MIN", "15"))
MAX_NOTE  = 400


def utcnow():
    return datetime.datetime.now(datetime.timezone.utc)


def iso(t=None):
    return (t or utcnow()).isoformat(timespec="seconds")


def log(*a):
    line = datetime.datetime.now().isoformat(timespec="seconds") + "  " + " ".join(str(x) for x in a)
    print(line, flush=True)
    try:
        os.makedirs(LOG_DIR, exist_ok=True)
        with open(os.path.join(LOG_DIR, "wip_agent.log"), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def armed():
    return os.path.exists(ARM_FILE)


def robot_credentials():
    """The robot's own PACT login. Never falls back to PACT_USER / PACT_PASSWORD."""
    u = (os.environ.get("PACT_WIP_USER") or "").strip()
    p = os.environ.get("PACT_WIP_PASS") or ""
    if not u or not p:
        raise SystemExit("PACT_WIP_USER / PACT_WIP_PASS are not set in the .env; the WIP robot will not start.")
    return u, p


# ---------------------------------------------------------------- queue (Supabase)

def reset_stale():
    """processing rows older than STALE_MIN -> pending (the ref look-up makes this safe)."""
    cut = iso(utcnow() - datetime.timedelta(minutes=STALE_MIN))
    rows = js.sb("PATCH", "%s?status=eq.processing&started_at=lt.%s" % (QUEUE, cut),
                 body={"status": "pending", "note": "robot stopped mid-way; will check PACT again", "updated_at": iso()},
                 headers={"Prefer": "return=representation"})
    if rows:
        log("stale reset:", [r.get("id") for r in rows])
    return rows or []


def next_pending(row_id=None):
    q = "%s?select=*&status=eq.pending&order=id.asc&limit=1" % QUEUE
    if row_id:
        q = "%s?select=*&id=eq.%d&status=eq.pending" % (QUEUE, int(row_id))
    rows = js.sb("GET", q)
    return rows[0] if rows else None


def claim(row):
    """pending -> processing, only if still pending. Returns the claimed row or None."""
    rows = js.sb("PATCH", "%s?id=eq.%d&status=eq.pending" % (QUEUE, int(row["id"])),
                 body={"status": "processing", "started_at": iso(), "updated_at": iso(),
                       "attempts": int(row.get("attempts") or 0) + 1},
                 headers={"Prefer": "return=representation"})
    return rows[0] if rows else None


def finish(row, status, note, pact_doc=None, pact_qty=None):
    body = {"status": status, "note": (note or "")[:MAX_NOTE], "finished_at": iso(), "updated_at": iso()}
    if pact_doc is not None:
        body["pact_doc"] = pact_doc
    if pact_qty is not None:
        body["pact_qty"] = pact_qty
    # Only the row we hold (still processing); an Update from the page cannot land meanwhile (409 busy).
    js.sb("PATCH", "%s?id=eq.%d&status=eq.processing" % (QUEUE, int(row["id"])), body=body,
          headers={"Prefer": "return=minimal"})


def counts():
    out = {}
    for r in js.sb("GET", "%s?select=status" % QUEUE) or []:
        out[r["status"]] = out.get(r["status"], 0) + 1
    return out


# ---------------------------------------------------------------- PACT (Playwright)

class PactWip:
    """One logged-in PACT browser session. Screen steps wait for the owner's screenshots."""

    def __init__(self, dry, shot_dir=SHOT_DIR):
        self.dry, self.shot_dir = dry, shot_dir
        self.pw = self.browser = self.page = None

    # -- session ---------------------------------------------------------
    def open(self):
        from playwright.sync_api import sync_playwright   # imported here so tests need no Playwright
        url = (os.environ.get("PACT_URL") or "").strip()
        if not url:
            raise SystemExit("PACT_URL is not set in the .env")
        self.host = urlparse(url).hostname
        self.pw = sync_playwright().start()
        self.browser = self.pw.chromium.launch(headless=True)
        ctx = self.browser.new_context(viewport={"width": 1440, "height": 900})
        ctx.route("**/*", self._guard)
        self.page = ctx.new_page()
        self.page.goto(url, wait_until="domcontentloaded")
        self.login(*robot_credentials())
        return self

    def _guard(self, route):
        host = urlparse(route.request.url).hostname
        if host and host != self.host:
            log("guard: blocked", route.request.method, host)
            return route.abort()
        return route.continue_()

    def close(self):
        for f in (lambda: self.browser and self.browser.close(), lambda: self.pw and self.pw.stop()):
            try:
                f()
            except Exception:
                pass

    def shot(self, name):
        try:
            os.makedirs(self.shot_dir, exist_ok=True)
            p = os.path.join(self.shot_dir, "%s-%s.png" % (datetime.datetime.now().strftime("%Y%m%d-%H%M%S"), name))
            self.page.screenshot(path=p, full_page=True)
            return p
        except Exception as e:
            log("screenshot failed:", e)
            return None

    # -- PACT screens (need the owner's screenshots; do not guess) ---------
    def login(self, user, password):
        raise NotImplementedError("PACT login screen for the robot user: waiting for screenshots")

    def find_by_ref(self, ref):
        """Return {"doc": "RFP...", "qty": n} for the voucher whose Remarks has `ref`, else None."""
        raise NotImplementedError("finding an existing RFP by ref: waiting for screenshots")

    def create(self, row):
        """Fill a new WIP receipt for the row (job, batch, qty, ref in Remarks).
        Dry: fill + screenshot, never Save, return None. Armed: Save, return the RFP number."""
        raise NotImplementedError("new WIP receipt (RFP) screen: waiting for screenshots")

    def edit(self, doc, qty):
        """Open voucher `doc`, set its qty. Dry: screenshot only. Armed: Save."""
        raise NotImplementedError("editing an RFP: waiting for screenshots")


# ---------------------------------------------------------------- one row

def process(row, pact):
    """Reconcile one claimed queue row with PACT. Returns (status, note, doc, qty)."""
    want = float(row["qty"])
    found = None
    if row.get("pact_doc"):
        found = {"doc": row["pact_doc"], "qty": row.get("pact_qty")}
    else:
        found = pact.find_by_ref(row["ref"])          # Retry / stale: was it saved already?
    if found:
        have = found.get("qty")
        if have is not None and float(have) == want:
            return ("done", "already in PACT as %s" % found["doc"], found["doc"], want)
        pact.edit(found["doc"], want)
        return ("done", "edited %s to %s" % (found["doc"], fmt(want)), found["doc"], want)
    doc = pact.create(row)
    if not doc:
        raise RuntimeError("PACT did not show an RFP number after Save")
    return ("done", "saved as %s" % doc, doc, want)


def fmt(n):
    return str(int(n)) if float(n).is_integer() else str(n)


def run_once(row_id=None, pact_factory=None):
    dry = not armed()
    robot_credentials()                                   # refuse early without the robot login
    if not dry:
        reset_stale()
    row = next_pending(row_id)
    if not row:
        log("nothing pending")
        return "idle"
    log("%s row %s %s %s batch %s qty %s" % ("DRY RUN" if dry else "ARMED", row["id"], row["ref"],
                                              row.get("job_name") or row.get("job_key"), row["batch"], row["qty"]))
    factory = pact_factory or (lambda: PactWip(dry).open())
    if dry:
        # Dry run: no claim, no status change; just exercise the screens (no Save).
        pact = factory()
        try:
            res = process(row, pact)
            log("dry run result (nothing saved):", res)
        finally:
            pact.close()
        return "dry"
    held = claim(row)
    if not held:
        log("row %s was taken by someone else" % row["id"])
        return "lost"
    pact = None
    try:
        pact = factory()
        status, note, doc, qty = process(held, pact)
        finish(held, status, note, doc, qty)
        log("row", held["id"], status, note)
        return status
    except Exception as e:
        note = "%s: %s" % (type(e).__name__, e)
        log("row", held["id"], "FAILED", note)
        log(traceback.format_exc())
        if pact and getattr(pact, "page", None):
            pact.shot("failed-%s" % held["id"])
        finish(held, "failed", note)
        return "failed"
    finally:
        if pact:
            pact.close()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--id", type=int)
    ap.add_argument("--status", action="store_true")
    a = ap.parse_args(argv)
    if not js.SB_URL or not js.SB_KEY:
        raise SystemExit("SUPABASE_URL / SUPABASE_SERVICE_KEY missing")
    if a.status:
        print(json.dumps({"armed": armed(), "counts": counts()}))
        return 0
    if a.once or a.id:
        run_once(a.id)
        return 0
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
