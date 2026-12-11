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
# FG robot (owner 2026-12-07, AWS desktop): WIP_KIND=fg takes rows from its own table
# fg_pact_queue (sql/fg_pact_queue.sql) and wip_post.js saves them as "FG Receipt from
# Production". Without WIP_KIND everything below is exactly the WIP robot.
FG        = os.environ.get("WIP_KIND") == "fg"
QUEUE     = "fg_pact_queue" if FG else "wip_pact_queue"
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
        with open(os.path.join(LOG_DIR, "fg_agent.log" if FG else "wip_agent.log"), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def armed():
    return os.path.exists(ARM_FILE)


def robot_credentials():
    """PACT login for the robot: the worker's existing PACT_USER (owner's choice 2026-12-04).
    wip_post.js (lib/job-pmr.js login) reads the same variables from the .env."""
    if os.environ.get("WIP_CHROME_CDP"):
        # Local mode (owner 2026-12-04): the robot works in a tab of the owner's own Chrome window
        # (start-pact-chrome.bat) and uses the PACT login remembered there; no password in any file.
        return None, None
    u = (os.environ.get("PACT_USER") or "").strip()
    p = os.environ.get("PACT_PASSWORD") or os.environ.get("PACT_PASS") or ""
    if not u or not p:
        raise SystemExit("PACT_USER / PACT_PASS are not set in the .env; the WIP robot will not start.")
    return u, p


# ---------------------------------------------------------------- queue (Supabase)

def reset_stale():
    """processing rows older than STALE_MIN -> failed, NOT pending: the robot may have died after
    PACT saved the RFP, and it cannot search PACT by ref, so a person checks PACT before Retry
    (a retry also skips a batch that has a hand-entered RFP, via hand_entered)."""
    cut = iso(utcnow() - datetime.timedelta(minutes=STALE_MIN))
    # quote(): the "+00:00" offset must be %2B in a URL, a raw "+" arrives as a space (HTTP 400).
    from urllib.parse import quote
    rows = js.sb("PATCH", "%s?status=eq.processing&started_at=lt.%s" % (QUEUE, quote(cut, safe="")),
                 body={"status": "failed", "finished_at": iso(), "updated_at": iso(),
                       "note": "robot stopped mid-way: check PACT for this challan before pressing Retry"},
                 headers={"Prefer": "return=representation"})
    if rows:
        log("stale -> failed:", [r.get("id") for r in rows])
    return rows or []


WAIT_MIN = int(os.environ.get("WIP_WAIT_MIN", "15"))   # job not yet in PACT's pending list: try again after this
WAITING = "waiting:"
# Material issue not posted in PACT yet (no MaterialCost): try again every MATERIAL_WAIT_MIN, at most
# MATERIAL_TRIES times in all, then Failed (lot-tracked items make a lot record at Link Info each try).
MATERIAL_NOTE = "material issue not posted in PACT yet (no MaterialCost); trying again by itself"
MATERIAL_WAIT_MIN = int(os.environ.get("WIP_MATERIAL_WAIT_MIN", "30"))
MATERIAL_TRIES = int(os.environ.get("WIP_MATERIAL_TRIES", "12"))


def next_pending(row_id=None):
    if row_id:
        rows = js.sb("GET", "%s?select=*&id=eq.%d&status=eq.pending" % (QUEUE, int(row_id)))
        return rows[0] if rows else None
    cut = iso(utcnow() - datetime.timedelta(minutes=WAIT_MIN))
    mcut = iso(utcnow() - datetime.timedelta(minutes=MATERIAL_WAIT_MIN))
    rows = js.sb("GET", "%s?select=*&status=eq.pending&order=id.asc" % QUEUE) or []
    for r in rows:   # rows waiting for PACT are skipped until their wait has passed
        note = str(r.get("note") or "")
        if note.startswith(WAITING) and str(r.get("updated_at") or "") > (mcut if MATERIAL_NOTE in note else cut):
            continue
        return r
    return None


def back_to_pending(row, note):
    js.sb("PATCH", "%s?id=eq.%d&status=eq.processing" % (QUEUE, int(row["id"])),
          body={"status": "pending", "note": (WAITING + " " + note)[:MAX_NOTE], "updated_at": iso()},
          headers={"Prefer": "return=minimal"})


def claim(row, by=None):
    """pending -> processing, only if still pending. Returns the claimed row or None.
    by = "aws" from the Lightsail desktop robot (wip_desktop.py): kept in claimed_by
    (sql/wip_robot_handover.sql). The office robot sends none, so it also works before that SQL."""
    body = {"status": "processing", "started_at": iso(), "updated_at": iso(),
            "attempts": int(row.get("attempts") or 0) + 1}
    if by:
        body["claimed_by"] = by
    rows = js.sb("PATCH", "%s?id=eq.%d&status=eq.pending" % (QUEUE, int(row["id"])),
                 body=body, headers={"Prefer": "return=representation"})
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


def doc_no(doc):
    """'RFP-26-27/10102', '26-27/10102', '10102' -> '10102' (compare RFP numbers in any format)."""
    import re
    m = re.search(r"(\d+)\s*$", str(doc or ""))
    return m.group(1) if m else ""


BY_HAND = "entered by hand"


def hand_entered(row):
    """Owner 2026-12-04 ("Skip if already entered", then "Skip, don't post"), narrowed 2026-12-05
    to hand RFPs newer than the challan (see below): staff still enter
    RFPs in PACT by hand, often one RFP for the whole batch while the page gets part challans
    (Chilli Lime Batch 1: hand RFP-26-27/10103 = 97,000 Gms, page challan 500). So if PACT has ANY
    RFP for this job + batch that the robot did not save itself, the batch is in PACT by hand:
    return those RFP numbers and post nothing. Source: public.pact_wip_receipts, read from PACT's
    "List of Receipt From Production - WIP" every 30 min by reports_sync.py."""
    name = (row.get("job_name") or "").strip()
    if not name:
        return None
    if FG:   # FG receipts by hand: PACT "List of FG Receipt From Productions" (reports_sync.py, fg)
        rows = js.sb("GET", "pact_fg_receipts?select=job_name,entries&batch_no=eq.%d" % int(row["batch"])) or []
    else:
        rows = js.sb("GET", "pact_wip_receipts?select=job_name,entries&stage=eq.Stage%%201&batch_no=eq.%d"
                     % int(row["batch"])) or []
    # Owner 2026-12-05 ("Yes, change and post"): only a hand RFP that is NEWER than the challan
    # means "already entered by hand". An older hand RFP (Chilli Lime 10103 at 1:46 PM, challan 3
    # at 7:16 PM) is the earlier batch entry; the new challan is an extra and is posted.
    # "seen" = first time reports_sync saw the RFP (up to 30 min after it was made), so a
    # borderline case counts as newer = skipped (never a double post). No time known = newer.
    made = str(row.get("created_at") or "")
    docs = []
    for r in rows:
        if (r.get("job_name") or "").strip().upper() == name.upper():
            docs += [e.get("doc") for e in (r.get("entries") or [])
                     if doc_no(e.get("doc")) and not (made and e.get("seen") and str(e["seen"]) < made)]
    if not docs:
        return None
    # RFPs the robot saved itself (rows linked to a hand RFP carry BY_HAND in their note).
    linked = js.sb("GET", "%s?select=id,pact_doc,note&pact_doc=not.is.null&batch=eq.%d" % (QUEUE, int(row["batch"]))) or []
    robot = {doc_no(q.get("pact_doc")) for q in linked if BY_HAND not in str(q.get("note") or "")}
    hand = [d for d in docs if doc_no(d) not in robot]
    return hand or None


def show_window_setting():
    """WIP page switch "PACT robot window: Show / Hide" (owner 2026-12-04), table
    wip_robot_settings (sql/wip_robot_settings.sql). "1" = visible window, left open if PACT stops
    the entry; "0" = off-screen. "" (table missing / unreadable) = old behaviour (tab in the PACT window)."""
    try:
        rows = js.sb("GET", "wip_robot_settings?id=eq.1&select=show_window") or []
        if rows:
            return "1" if rows[0].get("show_window") else "0"
    except Exception as e:
        log("robot window setting not readable (%s); using the PACT window" % str(e)[:120])
    return ""


ME = "office"   # this robot's name in wip_robot_settings.poster (sql/wip_robot_handover.sql)


def poster_of(rows):
    """Pure, tested. wip_robot_settings rows -> the robot that may post WIP challans ("office" | "aws").
    No row, or no poster column yet (SQL not run) -> "office" (the old behaviour). None (could not read)
    -> None: then nobody claims this round, so a blip never lets the office robot post while poster = aws."""
    if rows is None:
        return None
    if not rows or "poster" not in rows[0]:
        return "office"
    return str(rows[0].get("poster") or "office").strip().lower()


def poster_setting():
    """Handover switch (2026-12-11, fg-desktop/WIP-ROBOT-PLAN.md): who posts WIP challans in PACT."""
    if FG:
        return ME   # the FG queue has no handover switch
    try:
        return poster_of(js.sb("GET", "wip_robot_settings?id=eq.1&select=*"))
    except Exception as e:
        log("handover switch not readable (%s); not posting this round" % str(e)[:120])
        return None


def counts():
    out = {}
    for r in js.sb("GET", "%s?select=status" % QUEUE) or []:
        out[r["status"]] = out.get(r["status"], 0) + 1
    return out


# ---------------------------------------------------------------- PACT (Playwright)

class NotPending(Exception):
    """The job is not in PACT's Pending List yet (material not issued): try again later."""


class DryRun(Exception):
    """Dry run finished: the form was filled and screenshotted, nothing was posted."""


NODE_POSTER = os.environ.get("WIP_POSTER", os.path.join(HERE, "wip_post.js"))


class PactWip:
    """PACT steps run by wip_post.js (Node Playwright; Python Playwright is not on the box).
    One Node run = one PACT login = one challan, behind the guard profile 'wip-rfp'."""

    def __init__(self, dry):
        self.dry, self.page, self.last = dry, None, None

    def open(self):
        robot_credentials()
        return self

    def close(self):
        pass

    def shot(self, name):
        return (self.last or {}).get("shot")

    def find_by_ref(self, ref):
        # PACT has no search by Narration on this form; duplicates are prevented by pact_doc on the
        # queue row, by hand_entered(), and by stale rows going to "failed" (see reset_stale).
        return None

    def create(self, row):
        return self._run(row)

    def _run(self, row, edit_doc=None, qty=None):
        try:
            return self._run1(row, edit_doc, qty)
        except ChromeGone as e:
            # 2026-12-05 rows 15 + 19: the robot Chrome quit by itself seconds after it was opened,
            # before PACT's form was reached (nothing saved). Reopen it and run this challan once more.
            log("PACT Chrome closed before login (%s); reopening it and trying once more" % e)
            open_chrome()
            try:
                return self._run1(row, edit_doc, qty)
            except ChromeGone as e2:
                raise RuntimeError("PACT Chrome closed by itself twice before login (%s); nothing saved" % e2)

    def _run1(self, row, edit_doc=None, qty=None):
        import subprocess, tempfile
        payload = {k: row.get(k) for k in ("ref", "job_name", "batch", "qty")}
        payload["production_date"] = str(row.get("production_date") or "")[:10]
        if edit_doc:
            payload["edit_doc"] = edit_doc
            payload["qty"] = qty
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
            json.dump(payload, f, default=str)
            row_file = f.name
        try:
            cmd = [js.NODE_BIN, NODE_POSTER]
            env_file = os.environ.get("PACT_ENV_FILE") or os.environ.get("JOBS_SYNC_ENV")
            if env_file and os.path.exists(env_file):
                cmd = [js.NODE_BIN, "--env-file=" + env_file, NODE_POSTER]
            env = dict(os.environ, WIP_ROW_FILE=row_file, WIP_ARMED="" if self.dry else "1",
                       WIP_SHOW_WINDOW=show_window_setting())
            proc = subprocess.run(cmd, cwd=HERE, capture_output=True, text=True, timeout=600, env=env)
        finally:
            os.unlink(row_file)
        for line in (proc.stderr or "").strip().splitlines()[-40:]:
            log("  pact:", line)
        out = (proc.stdout or "").strip()
        res = json.loads(out) if out.startswith("{") else {"ok": False, "error": (proc.stderr or "no output").strip()[-300:]}
        self.last = res
        if not res.get("ok"):
            err = res.get("error") or "wip_post.js failed"
            # Owner 2026-12-04 ("auto-wait"): no MaterialCost = material issue not posted in PACT yet.
            # Not a failure: wait and try again by itself (see next_pending / MATERIAL_TRIES).
            if "no MaterialCost" in err:
                raise NotPending(MATERIAL_NOTE)
            if res.get("before_login") and chrome_gone_error(err):
                raise ChromeGone(err)
            raise RuntimeError(err)
        if res.get("status") == "not_pending":
            raise NotPending(res.get("note") or "job not in PACT pending list yet")
        if res.get("status") == "dry":
            raise DryRun("%s; screenshot %s" % (res.get("note") or "form filled, nothing posted", res.get("shot")))
        return res.get("doc")

    def edit(self, doc, qty, row=None):
        # Owner 2026-12-04: same way as the RFP 10121 fix. wip_post.js opens the robot's own voucher
        # (narration must carry this ref), sets the new qty and re-posts THAT voucher only.
        if row is None:
            raise RuntimeError("qty changed after it was posted as %s; change the RFP in PACT by hand" % doc)
        got = self._run(row, edit_doc=doc, qty=qty)
        if got and doc_no(got) != doc_no(doc):
            raise RuntimeError("POSTED? check PACT: edit of %s came back as %s" % (doc, got))
        return got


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
        pact.edit(found["doc"], want, row)
        return ("done", "edited %s to %s" % (found["doc"], fmt(want)), found["doc"], want)
    # Owner 2026-12-04 evening (replaces "post every challan"): when staff already made an RFP for
    # this job + batch by hand, do NOT post; link the challan to that RFP so the page shows it.
    manual = hand_entered(row)
    if manual:
        log("batch already has hand-made RFP %s in PACT; not posting this challan" % ", ".join(manual))
        return ("done", "%s in PACT as %s; not posted by the robot" % (BY_HAND, ", ".join(manual)), manual[0], None)
    doc = pact.create(row)
    if not doc:
        raise RuntimeError("PACT did not show an RFP number after Save")
    return ("done", "saved as %s" % doc, doc, want)


def fmt(n):
    return str(int(n)) if float(n).is_integer() else str(n)



# ---------------------------------------------------------------- PACT Chrome on demand
# Owner 2026-12-05: "Chrome should not remain open all the time. It should open only when I click
# the Submit button and close automatically after the submission process is completed."
# The robot Chrome (start-pact-chrome.bat) is opened only when a submitted challan is due, and
# closed again (close-pact-chrome.js) once no more challans are due right now.
CHROME_CDP = os.environ.get("WIP_CHROME_CDP") or "http://127.0.0.1:9222"


def chrome_up():
    import urllib.request
    try:
        with urllib.request.urlopen(CHROME_CDP.rstrip("/") + "/json/version", timeout=3) as r:
            return r.status == 200
    except Exception:
        return False


class ChromeGone(Exception):
    """The robot Chrome went away before PACT's form was opened (nothing saved)."""


def chrome_gone_error(err):
    e = str(err)
    return ("ECONNREFUSED" in e or "has been closed" in e or "Browser closed" in e
            or "socket hang up" in e or "fetch failed" in e)


def open_chrome(sleep=None):
    import subprocess, time
    sleep = sleep or time.sleep
    if chrome_up():
        return
    for attempt in (1, 2):
        log("opening the PACT Chrome window for this challan" + (" (again)" if attempt == 2 else ""))
        # No inherited handles: Chrome outlives this run and would keep the loop's files locked.
        subprocess.Popen(["cmd", "/c", os.path.join(HERE, "start-pact-chrome.bat")], cwd=HERE,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         close_fds=True)
        for _ in range(30):
            sleep(1)
            if chrome_up():
                break
        else:
            raise RuntimeError("PACT Chrome window did not open (start-pact-chrome.bat)")
        # 2026-12-05 rows 15 + 19: Chrome answered and then quit by itself 1-5 s later. Use it only
        # once it is still there after the first page has had time to load.
        sleep(5)
        if chrome_up():
            return
        log("PACT Chrome quit by itself right after opening")
    raise RuntimeError("PACT Chrome quit by itself right after opening, twice (start-pact-chrome.bat)")


def close_chrome():
    import subprocess
    if not chrome_up():
        return
    try:
        p = subprocess.run([js.NODE_BIN, os.path.join(HERE, "close-pact-chrome.js")], cwd=HERE,
                           capture_output=True, text=True, timeout=60,
                           env=dict(os.environ, WIP_CHROME_CDP=CHROME_CDP))
        log((p.stdout or p.stderr or "PACT Chrome close: no answer").strip().splitlines()[-1])
    except Exception as e:
        log("PACT Chrome close failed: %s" % e)


def after_run(result):
    """Close the robot Chrome once the work is done and nothing else is due right now. Left open
    when the "Show" switch is on and the entry failed, so the owner can see where PACT stopped."""
    if result == "idle":
        return
    if result == "failed" and show_window_setting() == "1":
        log("robot window left open (Show is on and the entry failed)")
        return
    if next_pending():
        return   # the next challan is due: keep the window for it
    close_chrome()


def manual_note(reason):
    if reason == MATERIAL_NOTE or "MaterialCost" in reason:
        return "no MaterialCost in PACT: post the material issue (SIP) in PACT, then press Retry"
    return "%s: check PACT, then press Retry" % reason


def fail_waiting():
    """Owner 2026-12-05 ("Manual Retry Only"): challans still waiting from the old auto-retry rule
    become Failed with their reason, so they wait for Retry instead of being tried again."""
    rows = js.sb("GET", "%s?select=id,note&status=eq.pending&note=like.%s*" % (QUEUE, WAITING)) or []
    for r in rows:
        reason = str(r.get("note") or "")[len(WAITING):].strip()
        js.sb("PATCH", "%s?id=eq.%d&status=eq.pending" % (QUEUE, int(r["id"])),
              body={"status": "failed", "finished_at": iso(), "updated_at": iso(), "note": manual_note(reason)[:MAX_NOTE]},
              headers={"Prefer": "return=minimal"})
        log("row", r["id"], "was waiting -> FAILED (manual Retry only)")
    return [r["id"] for r in rows]


def run_once(row_id=None, pact_factory=None):
    dry = not armed()
    robot_credentials()                                   # refuse early without the robot login
    poster = poster_setting()
    if poster != ME:
        # WIP posting handed to the AWS robot (or the switch could not be read): this robot neither
        # claims, resets nor test-runs anything, so the two robots never work on the same challan.
        log("WIP challans are posted by the %s robot (wip_robot_settings.poster); office robot idle" % (poster or "?"))
        return "idle"
    if not dry:
        reset_stale()
        fail_waiting()
    row = next_pending(row_id)
    if not row:
        log("nothing pending")
        return "idle"
    log("%s row %s %s %s batch %s qty %s" % ("DRY RUN" if dry else "ARMED", row["id"], row["ref"],
                                              row.get("job_name") or row.get("job_key"), row["batch"], row["qty"]))
    factory = pact_factory or (lambda: (open_chrome(), PactWip(dry).open())[1])
    if dry:
        # Dry run: no claim, no status change; just exercise the screens (no Post).
        pact = factory()
        try:
            res = process(row, pact)
            log("dry run result (nothing saved):", res)
        except (DryRun, NotPending) as e:
            log("dry run result (nothing saved): %s: %s" % (type(e).__name__, e))
        except Exception as e:   # a test run never changes the queue; report the stop in one line
            log("dry run stopped (nothing saved): %s" % e)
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
    except NotPending as e:
        # Owner 2026-12-05 ("Manual Retry Only"): nothing is tried again by itself. The challan is
        # Failed with the reason; the person fixes PACT (or the qty with Edit) and presses Retry.
        note = manual_note(str(e))
        finish(held, "failed", note)
        log("row", held["id"], "FAILED", note)
        return "failed"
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
        after_run(run_once(a.id))
        return 0
    ap.print_help()
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        # run-wip-local.bat sends the console to nul, so a crash goes to the log file.
        log("robot crashed:\n" + traceback.format_exc())
        sys.exit(1)
