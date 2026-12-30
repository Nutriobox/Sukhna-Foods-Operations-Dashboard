"""Queue watcher for the PACT desktop robots (AWS boxes, C:\\pact-<module>).

Module (module.txt, see ROBOTS): fg reads fg_pact_queue and runs fg_desktop.py; sp (Secondary Packing,
owner 2026-12-10) reads sp_pact_queue and runs sp_desktop.py with its own arm file ARM_SP_DESKTOP;
wip reads wip_pact_queue and runs wip_desktop.py (ARM_WIP_DESKTOP), only while the handover switch
wip_robot_settings.poster = "aws" (the office Chrome robot posts while it is "office").
The text below describes FG; SP works the same way (no receipt-number confirm step).

Owner 2026-12-09: "yes build the watcher and turn it on". Every POLL seconds it takes the oldest
pending row of fg_pact_queue (website "Submit & Print" / Retry) and runs
    fg_desktop.py --save --ref <ref>
one challan at a time. fg_desktop.py claims the row, posts in PACT and marks it done / failed with
a note the website shows.

Kill switch: rename or delete C:\\pact-fg\\ARM_FG_DESKTOP -> the watcher idles (posts nothing) and
fg_desktop.py refuses to save. Put the file back to resume.

Safety:
- PACT desktop (PACT.VIEW.exe) not running -> the row is failed with "open PACT on the AWS box,
  then press Retry" (nothing claimed or typed).
- a robot run is killed after RUN_TIMEOUT; a row left "processing" by a crashed/killed run is
  failed with a note, so it never sits forever and is never posted twice by the watcher.
- the watcher retries a failed row by itself only for screen-reading slips before any lot was made
  (robot_admin.auto_retryable, at most robot_admin.AUTO_MAX times); everything else waits for the
  website Retry.

Dashboard control (owner 2026-12-10, robot_admin.py): a status heartbeat every HEARTBEAT seconds
(also during a run), and Restart / Update / Roll back commands from the dashboard, run between challans.
`fg_watch.py --check` only imports everything and exits 0 (used after an update).
"""
import datetime
import json
import os
import subprocess
import sys
import threading
import time

import robot_admin as RA

HERE = os.path.dirname(os.path.abspath(__file__))

# module (module.txt) -> its own queue, robot script and arm file (owner 2026-12-10: one box + robot per
# module). A module not listed here (mr until its robot is built) reads no queue.
ROBOTS = {
    # fg dry_args (2026-12-15): the FG test run is the no-save check (rate, narration, lot window read,
    # Post button found; nothing pressed), not the short test that stops at Link Info.
    "fg": {"queue": "fg_pact_queue", "script": "fg_desktop.py", "arm": "ARM_FG_DESKTOP", "dry_args": ["--check-save"]},
    "sp": {"queue": "sp_pact_queue", "script": "sp_desktop.py", "arm": "ARM_SP_DESKTOP"},
    # 2026-12-11 (WIP-ROBOT-PLAN.md): WIP challans move from the office Chrome robot to this box. Both
    # read wip_pact_queue, so this one claims only while wip_robot_settings.poster = "aws" (handover).
    # Owner 2026-12-11: WIP shares the FG Windows user's PACT ("shares": "fg"); the two watchers take turns
    # through the PACT turn lock below.
    "wip": {"queue": "wip_pact_queue", "script": "wip_desktop.py", "arm": "ARM_WIP_DESKTOP", "poster": "aws",
            "shares": "fg"},
}


def poster_of(rows):
    """Pure, tested. Same rule as wip_agent.poster_of: wip_robot_settings rows -> "office" | "aws";
    no row / no poster column -> "office"; None (not readable) -> None (nobody posts this round)."""
    if rows is None:
        return None
    if not rows or "poster" not in rows[0]:
        return "office"
    return str(rows[0].get("poster") or "office").strip().lower()


def may_post(robot, poster):
    """Pure, tested. True when this module's robot may claim queue rows: modules without a handover
    switch always; the wip module only while the switch names it."""
    want = (robot or {}).get("poster")
    return not want or poster == want


TURN_MUTEX = r"Global\PactDesktopTurn"   # one robot at a time drives the PACT window of this Windows user
SHARE_MAX_AGE = 120                      # s: the sharing module's heartbeat must be this fresh


def turn_got(code):
    """Pure, tested. WaitForSingleObject result -> True when this watcher now owns the PACT turn
    (0 = got it, 0x80 = the other watcher died holding it; 0x102 = timeout, 0xFFFFFFFF = error)."""
    return code in (0, 0x80)


def partner_ready(status, now_ts):
    """Pure, tested. A module sharing PACT with another one ("shares") posts only while that one's watcher
    is online and has the turn lock (status pact_turn); an older watcher without the lock would drive PACT
    at the same time."""
    import datetime as _dt
    if not isinstance(status, dict) or not status.get("pact_turn"):
        return False
    try:
        seen = _dt.datetime.fromisoformat(str(status.get("last_seen"))).timestamp()
    except ValueError:
        return False
    return 0 <= now_ts - seen <= SHARE_MAX_AGE


class PactTurn:
    """with PactTurn(wait) as got: ... -> the PACT window is ours while got is True (named Windows mutex,
    shared by every watcher of this box). The FG and WIP watchers of one Windows user take turns."""

    def __init__(self, wait):
        self.wait, self.h, self.got = wait, None, False

    def __enter__(self):
        import ctypes
        k = ctypes.windll.kernel32
        self.h = k.CreateMutexW(None, False, TURN_MUTEX)
        self.got = bool(self.h) and turn_got(k.WaitForSingleObject(self.h, int(self.wait * 1000)) & 0xFFFFFFFF)
        return self.got

    def __exit__(self, *exc):
        import ctypes
        k = ctypes.windll.kernel32
        if self.got:
            k.ReleaseMutex(self.h)
        if self.h:
            k.CloseHandle(self.h)
        return False


TURN_BUSY = "PACT is busy with the other robot on this box; try again in a few minutes (nothing done)"

# Owner 2026-12-16 "make it faster" (FG goes first): the Secondary Packing watcher does not START a run or
# a test while an FG challan is waiting or being posted (DASH-FG-349 waited ~4 min behind an SP test).
# A run already going is never stopped. FG and WIP do not change.
YIELD_TO_FG = ("sp",)
FG_FIRST_MAX = 900   # s: after this the SP work goes ahead anyway (an FG row stuck in 'processing')


def fg_busy_rows(rows):
    """Pure, tested. fg_pact_queue rows -> True when one is waiting or being posted."""
    return any((r or {}).get("status") in ("pending", "processing") for r in rows or [])


# ---- Screen-to-server segregation (robot_admin.scope_of): this robot's server and what it may take ----
SCOPE = dict(RA.LEGACY)
SCOPE_EVERY = 60
# Written once this folder's robot has run as a box's SECOND robot of its module (not the module's home box).
# Such a robot must never fall back to "as before": without the server file it would be a second HOME robot
# (same status folder, same commands, same challans as the real one). Removed only by a person.
SECOND_FILE = os.path.join(HERE, "SECOND-ROBOT.json")


def scope_safe(new, was_second):
    """Pure, tested. May this robot work under the scope just read? A robot that has been a second robot may not
    work under "as before" (server file missing, or this box no longer listed): it waits instead."""
    return bool((new or {}).get("server")) or not was_second


def refresh_scope(force=False):
    """Read _robot/servers.json at most every SCOPE_EVERY s. True once the scope is known (also when there is no
    file = as before). Until the first successful read nothing is reported, read or taken: a robot that does not
    know its box yet must not act as the home robot."""
    if not force and STATE.get("scope_ok") and time.time() - STATE.get("scope_at", 0) < SCOPE_EVERY:
        return True
    try:
        new = RA.load_scope()
    except Exception as e:
        if not STATE.get("scope_said"):
            log("server file not readable (%r): %s" % (e, "keeps the last one" if STATE.get("scope_ok") else "waits, nothing taken"))
            STATE["scope_said"] = True
        return bool(STATE.get("scope_ok"))
    STATE["scope_at"], STATE["scope_said"] = time.time(), False
    if not scope_safe(new, os.path.exists(SECOND_FILE)):
        if not STATE.get("second_lost_said"):
            log("this folder is a box's second %s robot, but the server file is missing or does not list this box: "
                "waits, nothing reported or taken" % RA.MODULE)
            STATE["second_lost_said"] = True
        STATE["scope_ok"] = False
        return False
    STATE["second_lost_said"] = False
    if new.get("server") and not new.get("home") and not os.path.exists(SECOND_FILE):
        try:
            with open(SECOND_FILE, "w", encoding="utf-8") as f:
                json.dump({"server": new["server"], "module": RA.MODULE, "at": now_iso()}, f)
        except OSError as e:
            log("second-robot marker not written: %r" % (e,))
    if new != SCOPE or not STATE.get("scope_ok"):
        SCOPE.clear(); SCOPE.update(new)
        RA.apply_scope(SCOPE)
        log("server scope: %s" % ("as before (no server file, or this box is not listed)" if not SCOPE.get("server") else
            "server %s, %s robot of module %s, segregation %s" % (SCOPE["server"], "home" if SCOPE["home"] else "second",
                                                                RA.MODULE, "ON" if SCOPE["enforce"] else "off")))
    STATE["scope_ok"] = True
    return True


def qfilter(module=None):
    """PostgREST filter on `server` for this robot ("" = as before, None = nothing may be taken)."""
    return RA.queue_filter(SCOPE, module)


def screen_server(device_id):
    """The server a screen (print_devices.id) is mapped to in screen_servers; None = not mapped. Cached 60 s.
    Raises when the table cannot be read."""
    if time.time() - STATE.get("screens_at", 0) > 60 or "screens" not in STATE:
        rows = sb("GET", "screen_servers?select=device_id,server") or []
        STATE["screens"] = {str(r.get("device_id") or "").lower(): r.get("server") for r in rows}
        STATE["screens_at"] = time.time()
    return STATE["screens"].get(str(device_id or "").lower())


def mine_device(device_id):
    """A print-only request from this screen: is it this robot's to do? Not sure (table unreadable) = no, this round."""
    if not SCOPE.get("server") or not SCOPE.get("enforce"):
        return RA.mine(SCOPE, None)
    try:
        return RA.mine(SCOPE, screen_server(device_id))
    except Exception as e:
        log("screen_servers not readable (%r): request left for the next round" % (e,))
        return False


def wait_for_fg(why):
    """SP only: wait (polling) while FG has a challan waiting or being posted, at most FG_FIRST_MAX s."""
    if RA.MODULE not in YIELD_TO_FG:
        return
    t0, said = time.time(), False
    while time.time() - t0 < FG_FIRST_MAX:
        try:
            # segregation on: only this server's FG challans count (the other box's FG is not this PACT's business)
            rows = sb("GET", "fg_pact_queue?select=status&status=in.(pending,processing)&limit=1" + (qfilter("fg") or "")) or []
        except Exception:
            return
        if not fg_busy_rows(rows):
            if said:
                log("FG queue clear after %d s: %s goes ahead" % (time.time() - t0, why))
            return
        if not said:
            log("FG challan waiting or posting: %s waits (FG goes first)" % why)
            said = True
        time.sleep(POLL * 2)
    log("FG still busy after %d s: %s goes ahead" % (FG_FIRST_MAX, why))


def robot_for(module):
    """Pure, tested. Module id -> {queue, script, arm} of its robot, or None (no robot: read no queue)."""
    return ROBOTS.get(module)


ROBOT = robot_for(RA.MODULE) or {}
QUEUE = ROBOT.get("queue")
SCRIPT = ROBOT.get("script")
ARM_FILE = os.environ.get("FG_DESK_ARM_FILE", os.path.join(HERE, ROBOT.get("arm") or "ARM_FG_DESKTOP"))
POLL = 3   # owner 2026-12-10 "starts working as soon as a challan arrives" (was 15 s)
RUN_TIMEOUT = 420
LOG = os.path.join(HERE, "fg-watch.log")
LAST = os.path.join(HERE, "desktop-shots", "last.json")
PY = sys.executable.replace("pythonw.exe", "python.exe")
HEARTBEAT = 20
LATEST_EVERY = 600
AUTO_WAIT = 20

STATE = {"started_at": None, "busy_ref": None, "busy_since": None, "last_command": None, "last_auto": None,
         "latest": None, "latest_checked": 0, "last_job": None}


def log(m):
    line = time.strftime("%Y-%m-%d %H:%M:%S ") + m
    try:
        if os.path.exists(LOG) and os.path.getsize(LOG) > 2_000_000:
            os.replace(LOG, LOG + ".1")
        open(LOG, "a", encoding="utf-8").write(line + "\n")
    except OSError:
        pass


def sb(method, path, body=None):
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    sys.path.insert(0, HERE)
    import jobs_sync as js
    return js.sb(method, path, body)


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def pick(rows):
    """Pure, tested. Oldest pending row (lowest id) from a list of queue rows, else None."""
    p = [r for r in rows or [] if r.get("status") == "pending" and r.get("ref")]
    return min(p, key=lambda r: r.get("id") or 0) if p else None


CONFIRM_TAG = "receipt number to confirm:"   # same text as fg_desktop.CONFIRM_TAG
CONFIRM_EVERY = 120   # s between checks of PACT's FG receipt list (synced from PACT every ~30 min)


def confirm_range(note):
    """Pure, tested. Queue note '... receipt number to confirm: 26-27/8553-8554 ...' -> (prefix, 8553, 8554)."""
    import re
    m = re.search(re.escape(CONFIRM_TAG) + r"\s*(\d{2}-\d{2}/)(\d+)(?:-(\d+))?", str(note or ""))
    if not m:
        return None
    lo = int(m.group(2))
    return m.group(1), lo, int(m.group(3) or lo)


def doc_num(doc):
    import re
    m = re.search(r"(\d+)\s*$", str(doc or ""))
    return int(m.group(1)) if m else None


def pick_confirmed(rng, qty, entries, taken):
    """Pure, tested. PACT FG receipt entries of the job + batch -> the one doc in the range with the
    challan qty that no other challan has; None when not exactly one."""
    _, lo, hi = rng
    hits = [e.get("doc") for e in entries or []
            if doc_num(e.get("doc")) is not None and lo <= doc_num(e.get("doc")) <= hi
            and abs(float(e.get("qty") or 0) - float(qty or 0)) < 1e-6 and doc_num(e.get("doc")) not in taken]
    return hits[0] if len(hits) == 1 else None


def held_keys(rows):
    """Pure, tested. Unconfirmed saved rows -> {(job name upper, batch)}: new challans of these wait."""
    return {((r.get("job_name") or "").strip().upper(), int(r.get("batch") or 0)) for r in rows or []}


def pick_free(rows, held):
    """Pure, tested. Oldest pending row whose job + batch is not waiting for a receipt number."""
    return pick([r for r in rows or [] if ((r.get("job_name") or "").strip().upper(), int(r.get("batch") or 0)) not in held])


# module -> PACT receipt list synced by reports_sync.py (where a saved receipt's number is looked up)
RECEIPTS = {"fg": "pact_fg_receipts?select=entries", "wip": "pact_wip_receipts?select=entries&stage=eq.Stage%201"}


def unconfirmed():
    return sb("GET", QUEUE + "?select=id,ref,job_name,batch,qty,note&status=eq.done&pact_doc=is.null"
                     "&note=like.*%s*" % CONFIRM_TAG.replace(" ", "%20").replace(":", "") + (qfilter() or "")) or []


def confirm_numbers():
    """2026-12-11 (DASH-FG-153 / 155): a receipt the robot saved whose number was not read for sure is
    'done' with a number range; fill in the exact number from PACT's FG receipt list (pact_fg_receipts)."""
    import urllib.parse
    for r in unconfirmed():
        rng = confirm_range(r.get("note"))
        if not rng:
            continue
        recs = sb("GET", "%s&batch_no=eq.%d&job_name=eq.%s"
                  % (RECEIPTS[RA.MODULE], int(r["batch"]), urllib.parse.quote(r["job_name"].strip()))) or []
        entries = [e for x in recs for e in (x.get("entries") or [])]
        taken = {doc_num(q.get("pact_doc")) for q in sb("GET", QUEUE + "?select=pact_doc&pact_doc=not.is.null&batch=eq.%d"
                                                         % int(r["batch"])) or []}
        doc = pick_confirmed(rng, r.get("qty"), entries, taken)
        if doc:
            note = r["note"].replace(CONFIRM_TAG, "receipt number confirmed from PACT:") + " -> " + doc
            sb("PATCH", QUEUE + "?id=eq.%d&status=eq.done&pact_doc=is.null" % int(r["id"]),
               {"pact_doc": doc, "note": note[:900], "updated_at": now_iso()})
            log("%s: receipt number confirmed from PACT: %s" % (r["ref"], doc))


def pact_running():
    out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq PACT.VIEW.exe", "/NH"],
                         capture_output=True, text=True, creationflags=0x08000000).stdout
    return "PACT.VIEW" in out


def session_state(text, sid):
    """Pure, tested. `query session` output -> STATE word ("Active", "Disc", "Conn") of session id `sid`."""
    for line in (text or "").splitlines():
        parts = line.lstrip(">").split()
        for i, p in enumerate(parts):
            if p == str(sid) and i + 1 < len(parts):
                return parts[i + 1]
    return None


def ensure_desktop():
    """2026-12-09 08:52 run: closing the Remote Desktop tab disconnects this session and pywinauto then has
    "no active desktop". A disconnected session is moved to the box's console (tscon), which keeps it
    live and unlocked with nobody connected. An Active session (someone watching) is left alone."""
    import ctypes
    sid = ctypes.c_ulong()
    ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(sid))
    out = subprocess.run(["query", "session"], capture_output=True, text=True, creationflags=0x08000000).stdout
    st = session_state(out, sid.value)
    if st and st.lower().startswith("disc"):
        r = subprocess.run(["tscon", str(sid.value), "/dest:console"], capture_output=True, text=True,
                           creationflags=0x08000000)
        log("session %s was %s -> tscon to console (rc %s %s)" % (sid.value, st, r.returncode, (r.stderr or r.stdout).strip()[:200]))
        time.sleep(4)


def fail(ref, note, only_status):
    sb("PATCH", "%s?ref=eq.%s&status=eq.%s" % (QUEUE, ref, only_status),
       {"status": "failed", "note": note, "finished_at": now_iso()})


WAIT_PACT_NOTE = "waiting: PACT is not open on the AWS box (it opens by itself at sign-in); this challan posts when it is (nothing done yet)"


def run_one(row):
    ref = row["ref"]
    if not pact_running():
        # owner 2026-12-18 "fix these problems by itself": nothing was done, so the challan WAITS (stays pending, clear
        # note) instead of failing and needing a Retry; it posts as soon as PACT is open again.
        if (row.get("note") or "") != WAIT_PACT_NOTE:
            log("%s: PACT desktop not open -> waits (nothing done)" % ref)
            sb("PATCH", "%s?ref=eq.%s&status=eq.pending" % (QUEUE, ref), {"note": WAIT_PACT_NOTE, "updated_at": now_iso()})
        time.sleep(30)
        return
    try:
        ensure_desktop()
    except Exception as e:
        log("ensure_desktop error: %r" % (e,))
    log("%s: start (%s batch %s qty %s)" % (ref, row.get("job_name"), row.get("batch"), row.get("qty")))
    t0 = time.time()
    try:
        p = subprocess.run([PY, os.path.join(HERE, SCRIPT), "--save", "--ref", ref], cwd=HERE,
                           capture_output=True, text=True, timeout=RUN_TIMEOUT, creationflags=0x08000000)
        out = (p.stdout or "").strip().splitlines()
        last = out[-1] if out else ""
        try:
            os.makedirs(os.path.dirname(LAST), exist_ok=True)
            open(LAST, "w", encoding="utf-8").write(last or (p.stderr or "")[-4000:])
        except OSError:
            pass
        try:
            res = json.loads(last)
            log("%s: end in %.0fs ok=%s saved=%s %s" % (ref, time.time() - t0, res.get("ok"), res.get("saved"),
                                                         res.get("doc") or res.get("error") or ""))
            if res.get("not_ready"):
                # wip_desktop.py before its PACT screens are built: nothing claimed; do not spin on the row
                time.sleep(60)
        except ValueError:
            log("%s: end in %.0fs, no result line; stderr: %s" % (ref, time.time() - t0, (p.stderr or "")[-500:]))
    except subprocess.TimeoutExpired:
        log("%s: robot killed after %ss" % (ref, RUN_TIMEOUT))
    # a row still "processing" here means the robot died or was killed mid-run
    st = (sb("GET", "%s?select=status&ref=eq.%s" % (QUEUE, ref)) or [{}])[0].get("status")
    if st == "processing":
        log("%s: left processing -> failed" % ref)
        fail(ref, "PACT robot stopped mid-run: check PACT on the AWS box (an unsaved draft may be open), then press Retry", "processing")


def receipt_entry(rows, job, batch, qty, doc, day, seen):
    """Pure, tested. Owner 2026-12-17 ("Do 1 and 2"): the FG card shows a robot-saved receipt at once
    instead of waiting for the next PACT report read. rows = this job's pact_fg_receipts rows (any batch).
    -> ("patch", row_key, fields) to add it to the batch's row, ("post", None, row) for a new row, or None
    (already there / no product code known). The next report read replaces it with PACT's own figures."""
    doc = "FGRN-" + doc if doc and not doc.upper().startswith("FGRN") else doc
    if not doc or not qty:
        return None
    mine = [r for r in rows or [] if int(r.get("batch_no") or -1) == int(batch)]
    for r in mine:
        if any((e or {}).get("doc") == doc for e in r.get("entries") or []):
            return None
    entry = {"doc": doc, "qty": qty, "date": day, "seen": seen, "by": "robot"}
    if mine:
        r = mine[0]
        return ("patch", (r["job_name"], r["batch_no"], r["product_code"]), {
            "qty": round(float(r.get("qty") or 0) + float(qty), 3), "docs": int(r.get("docs") or 0) + 1,
            "entries": (r.get("entries") or []) + [entry], "last_doc_date": max(str(r.get("last_doc_date") or ""), day)})
    other = next((r for r in rows or [] if r.get("product_code")), None)
    if not other:
        return None
    return ("post", None, {"job_name": other["job_name"], "batch_no": int(batch), "product_code": other["product_code"],
                           "product_name": other.get("product_name"), "qty": qty, "docs": 1, "last_doc_date": day,
                           "entries": [entry], "synced_at": seen})


def receipt_now(ref):
    """FG only: after a saved challan, add its receipt to pact_fg_receipts (the FG card's Punched FG)."""
    if RA.MODULE != "fg":
        return
    try:
        q = (sb("GET", "%s?select=job_name,batch,qty,pact_doc&ref=eq.%s&status=eq.done" % (QUEUE, ref)) or [{}])[0]
        if not q.get("pact_doc"):
            return
        from urllib.parse import quote
        rows = sb("GET", "pact_fg_receipts?select=job_name,batch_no,product_code,product_name,qty,docs,entries,last_doc_date"
                         "&job_name=ilike.%s" % quote(q["job_name"].strip().replace("*", ""))) or []
        ist = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=5, minutes=30)))
        act = receipt_entry(rows, q["job_name"], q["batch"], q["qty"], q["pact_doc"], ist.strftime("%Y-%m-%d"), now_iso())
        if not act:
            log("%s: receipt %s not added to the FG card (already there or no product code yet)" % (ref, q["pact_doc"]))
            return
        kind, key, body = act
        if kind == "patch":
            sb("PATCH", "pact_fg_receipts?job_name=eq.%s&batch_no=eq.%d&product_code=eq.%s"
               % (quote(key[0]), int(key[1]), quote(key[2])), body)
        else:
            sb("POST", "pact_fg_receipts", body)
        log("%s: receipt %s added to the FG card at once (%s)" % (ref, q["pact_doc"], kind))
    except Exception as e:   # never stops the robot; the next PACT report read fills it in anyway
        log("%s: receipt not added to the FG card: %s" % (ref, e))


def after_run(ref):
    """Auto-fix: a screen-reading slip before any lot was made -> back to pending (at most AUTO_MAX times)."""
    row = (sb("GET", "%s?select=status,note,pact_doc&ref=eq.%s" % (QUEUE, ref)) or [{}])[0]
    try:
        import fg_reprint
        fg_reprint.after_post(sys.modules[__name__], ref, row)
    except Exception as e:
        log("%s: print status not updated: %r" % (ref, e))
    if RA.MODULE == "fg":
        try:   # owner 2026-12-22: FG slip on the challan's own screen (off until a screen is named)
            import fg_slip
            fg_slip.after_post(sys.modules[__name__], ref, row)
        except Exception as e:
            log("%s: FG slip step error: %r" % (ref, e))
    STATE["last_job"] ={"ref": ref, "status": row.get("status"), "doc": row.get("pact_doc"), "at": now_iso()}
    if row.get("status") == "done" and row.get("pact_doc"):
        receipt_now(ref)
    if row.get("status") != "failed" or not RA.auto_retryable(row.get("note")):
        return
    n = int(RA.auto_counts().get(ref) or 0)
    if n >= RA.AUTO_MAX:
        log("%s: auto-retry limit reached (%d); waits for Retry on the website" % (ref, n))
        return
    time.sleep(AUTO_WAIT)
    n = RA.auto_bump(ref)
    note = RA.auto_note(n, row.get("note"))
    sb("PATCH", "%s?ref=eq.%s&status=eq.failed" % (QUEUE, ref),
       {"status": "pending", "note": note, "updated_at": now_iso()})
    STATE["last_auto"] = {"ref": ref, "n": n, "at": now_iso(), "why": (row.get("note") or "")[:200]}
    log("%s: %s" % (ref, note))


SELF_FILE = os.path.join(HERE, "self-check.json")   # ref -> self-checks done (at most RA.SELF_TRIES)
SELF_EVERY = 60


def self_check_rows():
    since = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
    cols = "id,ref,status,note,pact_doc,finished_at,updated_at"
    own = qfilter() or ""   # segregation on: only this server's challans are checked
    a = sb("GET", "%s?select=%s&status=eq.done&pact_doc=is.null&created_at=gte.%s&note=like.*to%%20confirm*" % (QUEUE, cols, since) + own) or []
    b = sb("GET", "%s?select=%s&status=eq.failed&pact_doc=is.null&created_at=gte.%s&note=like.POSTED*" % (QUEUE, cols, since) + own) or []
    return a + b


def self_check():
    """Owner 2026-12-18: between challans the robot looks up, by itself, a saved challan whose receipt number is not
    sure or whose run ended 'POSTED? check PACT' (fg_desktop.py --confirm: reads receipts, never posts)."""
    try:
        tries = json.load(open(SELF_FILE, encoding="utf-8"))
    except (OSError, ValueError):
        tries = {}
    row = RA.self_check_pick(self_check_rows(), tries, time.time())
    if not row or not pact_running():
        return False
    ref = row["ref"]
    tries[ref] = int(tries.get(ref) or 0) + 1
    try:
        json.dump(tries, open(SELF_FILE, "w", encoding="utf-8"))
    except OSError:
        pass
    STATE["busy_ref"], STATE["busy_since"] = ref + " (checking its receipt number)", now_iso()
    log("%s: self-check %d of %d (finds its receipt on PACT, never posts)" % (ref, tries[ref], RA.SELF_TRIES))
    try:
        with PactTurn(360) as got:
            if not got:
                return False
            p = subprocess.run([PY, os.path.join(HERE, SCRIPT), "--confirm", "--ref", ref], cwd=HERE,
                               capture_output=True, text=True, timeout=300, creationflags=0x08000000)
        out = (p.stdout or "").strip().splitlines()
        try:
            r = json.loads(out[-1]) if out else {}
        except ValueError:
            r = {}
        log("%s: self-check end: %s" % (ref, r.get("doc") or r.get("note") or r.get("error") or (p.stderr or "")[-200:]))
    except subprocess.TimeoutExpired:
        log("%s: self-check killed after 300 s (nothing was posted)" % ref)
    finally:
        STATE["busy_ref"] = STATE["busy_since"] = None
    return True


# Owner 2026-12-23 "Stop robot (safe pause, with Start)": the FG page's Stop leaves a "pause" command; the watcher
# runs commands only between challans, so the challan being posted is always finished first. While this file is
# there no challan, reprint or self-check is started; commands (Start, Update, Restart ...) still run. It stays
# through Restart / Update; Start removes it. The arm file (kill switch on the box) is a separate thing.
PAUSE_FILE = os.path.join(HERE, "PAUSED-%s.json" % RA.MODULE)


def pause_info():
    """{"at", "by"} while the robot is stopped from the dashboard, else None."""
    if not os.path.exists(PAUSE_FILE):
        return None
    try:
        d = json.load(open(PAUSE_FILE, encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def set_pause(on, doc=None):
    """Pure enough to test (writes / removes PAUSE_FILE). Returns the command's result text."""
    if on:
        was = pause_info()
        with open(PAUSE_FILE, "w", encoding="utf-8") as f:
            json.dump({"at": (was or {}).get("at") or now_iso(), "by": str((doc or {}).get("by") or "dashboard")[:60]}, f)
        return ("already stopped" if was is not None else
                "stopped: no new challan or reprint is started until Start (the robot was between challans, nothing cut off)")
    if os.path.exists(PAUSE_FILE):
        os.remove(PAUSE_FILE)
        return "started: challans and reprints are taken again"
    return "already running"


def status_doc():
    pz = pause_info()
    return {
        "robot": "lightsail", "module": RA.MODULE, "host": os.environ.get("COMPUTERNAME", ""), "pid": os.getpid(), "started_at": STATE["started_at"], "last_seen": now_iso(),
        "armed": os.path.exists(ARM_FILE), "pact_open": pact_running(), "poster": STATE.get("poster"), "pact_turn": True,
        "busy_ref": STATE["busy_ref"], "busy_since": STATE["busy_since"],
        "paused": pz is not None, "paused_at": (pz or {}).get("at"),
        "server": SCOPE.get("server"), "home": SCOPE.get("home"), "segregation": bool(SCOPE.get("enforce")),
        "version": RA.version(), "latest": STATE["latest"],
        "last_command": STATE["last_command"], "last_auto": STATE["last_auto"], "last_job": STATE["last_job"],
    }


def heartbeat_loop():
    while True:
        if not STATE.get("scope_ok"):   # not before this robot knows its own status folder
            time.sleep(2)
            continue
        try:
            if time.time() - STATE["latest_checked"] > LATEST_EVERY:
                STATE["latest_checked"] = time.time()
                try:
                    sha, when = RA.latest_sha()
                    STATE["latest"] = {"sha": sha, "date": when, "checked_at": now_iso()}
                except Exception as e:
                    log("GitHub latest check failed: %r" % (e,))
            RA.put_json(RA.STATUS_PATH, status_doc())
        except Exception as e:
            log("heartbeat error: %r" % (e,))
        time.sleep(HEARTBEAT)


def restart(mutex):
    """Start a fresh watcher (same Python, same session) and exit. The mutex is released first."""
    import ctypes
    log("restart: starting a new watcher, this one (pid %s) exits" % os.getpid())
    try:
        RA.put_json(RA.STATUS_PATH, dict(status_doc(), restarting=True))
    except Exception:
        pass
    ctypes.windll.kernel32.CloseHandle(mutex)
    subprocess.Popen([sys.executable, os.path.join(HERE, "fg_watch.py"), "--wait-mutex"], cwd=HERE,
                     creationflags=0x00000008 | 0x00000200, close_fds=True)   # DETACHED | NEW_GROUP
    os._exit(0)


CMD_RESULT = os.path.join(HERE, "last-command-result.json")


def set_command(doc):
    """Keep the last dashboard command's result on disk, so it is still reported after a restart."""
    STATE["last_command"] = doc
    try:
        json.dump(doc, open(CMD_RESULT, "w", encoding="utf-8"))
    except OSError:
        pass


def explore_cmd():
    """Read-only walk of this module's PACT screen (pact_explore.py): nothing typed or saved."""
    p = subprocess.run([PY, os.path.join(HERE, "pact_explore.py"), "--module", RA.MODULE], cwd=HERE,
                       capture_output=True, text=True, timeout=900, creationflags=0x08000000)
    out = (p.stdout or "").strip().splitlines()
    return p.returncode == 0, (out[-1] if out else "explore ended without a result: " + (p.stderr or "")[-300:])


def dry_cmd(doc):
    """Test run (no save) of one challan: nothing claimed, the queue row is not changed."""
    ref = RA.command_ref(doc, RA.MODULE)
    if not ref or not SCRIPT or not os.path.exists(os.path.join(HERE, SCRIPT)):
        return False, "test run: no challan ref for this module, or no robot script (nothing done)"
    extra = RA.sample_args(doc, RA.MODULE)   # owner 2026-12-28: the draft sample test rides on the test-run command
    if extra is False:
        return False, "test run %s: bad sample request (nothing done)" % ref
    p = subprocess.run([PY, os.path.join(HERE, SCRIPT), "--ref", ref] + (extra or list(ROBOT.get("dry_args") or [])), cwd=HERE,
                       capture_output=True, text=True, timeout=RUN_TIMEOUT, creationflags=0x08000000)
    out = (p.stdout or "").strip().splitlines()
    try:
        r = json.loads(out[-1])
        return bool(r.get("ok")), "test run %s: %s" % (ref, r.get("note") or r.get("error") or "no note")
    except (ValueError, IndexError):
        return False, "test run %s ended without a result: %s" % (ref, (p.stderr or "")[-300:])


def handle_command(mutex):
    try:
        last = open(RA.LAST_CMD_FILE, encoding="utf-8").read().strip()
    except OSError:
        last = ""
    doc = RA.get_json(RA.COMMAND_PATH)
    got = RA.new_command(doc, last)
    if not got:
        return
    cid, cmd = got
    open(RA.LAST_CMD_FILE, "w", encoding="utf-8").write(cid)   # each command runs once, even across restarts
    log("dashboard command %s (%s)" % (cmd, cid))
    set_command({"id": cid, "cmd": cmd, "at": now_iso(), "result": "running"})
    try:
        RA.put_json(RA.STATUS_PATH, status_doc())
    except Exception:
        pass
    ok, msg, again = True, "", False
    try:
        if cmd == "restart":
            msg, again = "restarted", True
        elif cmd == "pause":
            msg = set_pause(True, doc)
        elif cmd == "resume":
            msg = set_pause(False)
        elif cmd == "update":
            again, msg = RA.do_update(PY, log)
        elif cmd == "rollback":
            again, msg = RA.do_rollback(PY, log)
        elif cmd == "calibrate":
            # owner 2026-12-21: gap calibration of the screen's printer for small (50 x 50) or big (100 x 100) stickers;
            # sends only the printer's own calibration command through the screen: prints nothing, PACT is not touched.
            import label_paper
            ok, msg = label_paper.calibrate_cmd(doc, RA.get_json(label_paper.DIRECT_CONF))
        elif cmd == "netcheck":
            # owner 2026-12-21: can this box reach a screen's printer port over Tailscale? Opens the TCP connection
            # and closes it at once: no byte is sent, so nothing prints; PACT is not touched.
            tgt = RA.netcheck_target(doc)
            if not tgt:
                ok, msg = False, "netcheck: give a Tailscale address 100.x.x.x and a port 9100-9110 (nothing done)"
            else:
                import socket
                try:   # the box's own Tailscale address(es): shows whether Tailscale is up here at all
                    mine = sorted({a for a in socket.gethostbyname_ex(socket.gethostname())[2] if a.startswith("100.")})
                except Exception:
                    mine = []
                t0 = time.time()
                try:
                    socket.create_connection(tgt, timeout=8).close()
                    msg = "netcheck %s:%d reachable in %d ms (connection opened and closed, nothing sent)" % (tgt[0], tgt[1], (time.time() - t0) * 1000)
                except Exception as e:
                    ok, msg = False, "netcheck %s:%d NOT reachable after %.1f s: %s" % (tgt[0], tgt[1], time.time() - t0, str(e)[:200])
                msg += "; this box's Tailscale address: %s" % (", ".join(mine) or "none (Tailscale not up on the box)")
        elif cmd in ("explore", "dry") and ROBOT.get("shares") and not partner_ready(
                RA.get_json("_robot/%s/status.json" % ROBOT["shares"]), time.time()):
            ok, msg = False, ("the %s watcher sharing this PACT is offline or has no PACT turn lock yet "
                              "(update it first); nothing done" % ROBOT["shares"])
        elif cmd in ("explore", "dry"):
            # both drive the PACT window: only with the PACT turn (owner 2026-12-11: WIP + FG share it)
            wait_for_fg("dashboard " + cmd)
            if RA.MODULE == "fg":   # 2026-12-21: same step a real challan takes (Remote Desktop tab closed -> console)
                try:
                    ensure_desktop()
                except Exception as e:
                    log("ensure_desktop error: %r" % (e,))
            with PactTurn(RUN_TIMEOUT + 60) as got:
                if not got:
                    ok, msg = False, TURN_BUSY
                elif cmd == "explore":
                    ok, msg = explore_cmd()
                else:
                    ok, msg = dry_cmd(doc)
    except Exception as e:
        ok, msg = False, "%s failed, old code kept: %s" % (cmd, str(e)[:500])
    log("dashboard command %s: %s" % (cmd, msg))
    set_command({"id": cid, "cmd": cmd, "at": now_iso(), "ok": ok, "result": msg})
    if again:
        restart(mutex)
    try:
        RA.put_json(RA.STATUS_PATH, status_doc())
    except Exception:
        pass


def mutex_name(module):
    """Pure, tested. One watcher per module per box (owner 2026-12-10: a Windows user per module);
    fg keeps its old name so an old FG watcher and a new one still exclude each other."""
    return r"Global\PactFgDesktopWatcher" if module == "fg" else r"Global\PactDesktopWatcher-" + module


def single_instance(wait=0):
    """2026-12-10 Lightsail box: an old watcher from the EC2 copy and the new task ran together; both
    took the same challan and one marked it failed. A named Windows mutex allows only one watcher."""
    import ctypes
    k = ctypes.windll.kernel32
    t0 = time.time()
    while True:
        h = k.CreateMutexW(None, False, mutex_name(RA.MODULE))
        err = k.GetLastError()
        if err != 183 or time.time() - t0 > wait:
            break
        k.CloseHandle(h)   # --wait-mutex (restart): the old watcher is still exiting
        time.sleep(1)
    if err == 183:   # ERROR_ALREADY_EXISTS
        log("another watcher for this module is already running: this one exits (pid %s)" % os.getpid())
        sys.exit(0)
    return h


def main():
    if "--check" in sys.argv:
        print(json.dumps({"ok": True, "version": RA.version()}))
        return
    mutex = single_instance(wait=30 if "--wait-mutex" in sys.argv else 0)
    STATE["started_at"] = now_iso()
    try:
        STATE["last_command"] = json.load(open(CMD_RESULT, encoding="utf-8"))
    except (OSError, ValueError):
        pass
    log("watcher start (module %s, queue %s, pid %s, poll %ss, arm file %s, version %s)" % (RA.MODULE, QUEUE, os.getpid(), POLL, ARM_FILE,
                                                                        RA.short(RA.version().get("sha")) or "?"))
    threading.Thread(target=heartbeat_loop, daemon=True).start()
    idle_said = False
    while True:
        if not refresh_scope():   # which server is this box? Until known: no status, no command, no challan
            time.sleep(POLL)
            continue
        try:
            handle_command(mutex)
        except Exception as e:
            log("command error: %r" % (e,))
        try:
            if not QUEUE or not os.path.exists(os.path.join(HERE, SCRIPT)):
                # owner 2026-12-10 "one box per module": a module without a robot (yet) reports status
                # and takes dashboard commands, but reads no queue (and never another module's queue)
                if not idle_said:
                    log("module %s: no robot for this module yet, no queue read" % RA.MODULE)
                    idle_said = True
                time.sleep(POLL)
                continue
            if not os.path.exists(ARM_FILE):
                if not idle_said:
                    log("arm file missing: paused (nothing posted)")
                    idle_said = True
                time.sleep(POLL)
                continue
            if os.path.exists(PAUSE_FILE):
                if not STATE.get("pause_said"):
                    log("stopped from the dashboard: no challan, reprint or self-check is started until Start")
                    STATE["pause_said"] = True
                time.sleep(POLL)
                continue
            if STATE.get("pause_said"):
                log("started again from the dashboard: running")
                STATE["pause_said"] = False
            own = qfilter()
            if own is None:
                # a robot of this module on the box that is not its home, with the segregation switch off: it must
                # not take the home box's challans, so it takes nothing (status and commands still work)
                if not STATE.get("second_said"):
                    log("second %s robot on %s, segregation off: takes no challan or reprint" % (RA.MODULE, SCOPE.get("server")))
                    STATE["second_said"] = True
                time.sleep(POLL)
                continue
            STATE["second_said"] = False
            if ROBOT.get("poster"):
                try:
                    poster = poster_of(sb("GET", "wip_robot_settings?id=eq.1&select=*"))
                except Exception as e:
                    log("handover switch not readable: %r" % (e,))
                    poster = None
                STATE["poster"] = poster
                if not may_post(ROBOT, poster):
                    if not STATE.get("poster_said"):
                        log("challans are posted by the %s robot (wip_robot_settings.poster): this one waits" % (poster or "?"))
                        STATE["poster_said"] = True
                    time.sleep(POLL)
                    continue
                if STATE.get("poster_said"):
                    log("handover switch names this robot: running")
                    STATE["poster_said"] = False
            if ROBOT.get("shares"):
                part = RA.get_json("_robot/%s/status.json" % ROBOT["shares"])
                if not partner_ready(part, time.time()):
                    if not STATE.get("share_said"):
                        log("waits: the %s watcher sharing this PACT is offline or has no PACT turn lock yet "
                            "(update it first); nothing posted" % ROBOT["shares"])
                        STATE["share_said"] = True
                    time.sleep(POLL * 5)
                    continue
                STATE["share_said"] = False
            if idle_said:
                log("arm file present: running")
                idle_said = False
            # 2026-12-12 DASH-WIP-189: WIP too (a WIP receipt saved while other users posted)
            if RA.MODULE in RECEIPTS and time.time() - STATE.get("confirmed_at", 0) > CONFIRM_EVERY:
                STATE["confirmed_at"] = time.time()
                try:
                    confirm_numbers()
                except Exception as e:
                    log("receipt number check: %r" % (e,))
            held = held_keys(unconfirmed()) if RA.MODULE in RECEIPTS else set()
            pend = sb("GET", "%s?select=id,ref,status,job_name,batch,qty,note&status=eq.pending&order=id.asc&limit=20" % QUEUE + own)
            row = pick_free(pend, held)
            if not row and pick(pend) and not STATE.get("held_said"):
                log("pending challan waits: its job + batch has a saved receipt whose number is not confirmed yet")
                STATE["held_said"] = True
            if not row and RA.MODULE == "fg" and time.time() - STATE.get("reprint_at", 0) > 15:
                STATE["reprint_at"] = time.time()
                try:
                    import fg_reprint
                    if fg_reprint.watch_step(sys.modules[__name__]):
                        continue
                except Exception as e:
                    log("reprint check error: %r" % (e,))
                try:   # owner 2026-12-22: Reprint for a receipt entered by hand in PACT (print only, never posts)
                    import fg_receipt_print
                    if fg_receipt_print.watch_step(sys.modules[__name__]):
                        continue
                except Exception as e:
                    log("receipt print check error: %r" % (e,))
            if not row and RA.MODULE == "fg" and time.time() - STATE.get("self_at", 0) > SELF_EVERY:
                STATE["self_at"] = time.time()
                try:
                    if self_check():
                        continue
                except Exception as e:
                    log("self-check error: %r" % (e,))
            if row:
                STATE["held_said"] = False
                STATE["busy_ref"], STATE["busy_since"] = row["ref"], now_iso()
                try:
                    wait_for_fg(row["ref"])
                    with PactTurn(RUN_TIMEOUT + 60) as got:
                        if got:
                            run_one(row)
                        else:
                            log("%s: PACT busy with the other robot for too long; tried again next round" % row["ref"])
                finally:
                    STATE["busy_ref"] = STATE["busy_since"] = None
                after_run(row["ref"])
                continue
        except Exception as e:  # network blip etc.: log and keep watching
            log("error: %r" % (e,))
        time.sleep(POLL)


if __name__ == "__main__":
    main()
