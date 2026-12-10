"""FG queue watcher for the PACT desktop robot (AWS box, C:\\pact-fg).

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
- the watcher never retries a failed row by itself; only the website Retry puts it back.
"""
import datetime
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ARM_FILE = os.environ.get("FG_DESK_ARM_FILE", os.path.join(HERE, "ARM_FG_DESKTOP"))
POLL = 15
RUN_TIMEOUT = 420
LOG = os.path.join(HERE, "fg-watch.log")
LAST = os.path.join(HERE, "desktop-shots", "last.json")
PY = sys.executable.replace("pythonw.exe", "python.exe")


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
    sb("PATCH", "fg_pact_queue?ref=eq.%s&status=eq.%s" % (ref, only_status),
       {"status": "failed", "note": note, "finished_at": now_iso()})


def run_one(row):
    ref = row["ref"]
    if not pact_running():
        log("%s: PACT desktop not open -> failed (nothing done)" % ref)
        fail(ref, "PACT desktop app is not open on the AWS box: open and log in to PACT there, then press Retry (nothing done)", "pending")
        return
    try:
        ensure_desktop()
    except Exception as e:
        log("ensure_desktop error: %r" % (e,))
    log("%s: start (%s batch %s qty %s)" % (ref, row.get("job_name"), row.get("batch"), row.get("qty")))
    t0 = time.time()
    try:
        p = subprocess.run([PY, os.path.join(HERE, "fg_desktop.py"), "--save", "--ref", ref], cwd=HERE,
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
        except ValueError:
            log("%s: end in %.0fs, no result line; stderr: %s" % (ref, time.time() - t0, (p.stderr or "")[-500:]))
    except subprocess.TimeoutExpired:
        log("%s: robot killed after %ss" % (ref, RUN_TIMEOUT))
    # a row still "processing" here means the robot died or was killed mid-run
    st = (sb("GET", "fg_pact_queue?select=status&ref=eq.%s" % ref) or [{}])[0].get("status")
    if st == "processing":
        log("%s: left processing -> failed" % ref)
        fail(ref, "PACT robot stopped mid-run: check PACT on the AWS box (an unsaved draft may be open), then press Retry", "processing")


def single_instance():
    """2026-12-10 Lightsail box: an old watcher from the EC2 copy and the new task ran together; both
    took the same challan and one marked it failed. A named Windows mutex allows only one watcher."""
    import ctypes
    k = ctypes.windll.kernel32
    h = k.CreateMutexW(None, False, r"Global\PactFgDesktopWatcher")
    if k.GetLastError() == 183:   # ERROR_ALREADY_EXISTS
        log("another FG watcher is already running: this one exits (pid %s)" % os.getpid())
        sys.exit(0)
    return h


def main():
    _mutex = single_instance()
    log("watcher start (pid %s, poll %ss, arm file %s)" % (os.getpid(), POLL, ARM_FILE))
    idle_said = False
    while True:
        try:
            if not os.path.exists(ARM_FILE):
                if not idle_said:
                    log("arm file missing: paused (nothing posted)")
                    idle_said = True
                time.sleep(POLL)
                continue
            if idle_said:
                log("arm file present: running")
                idle_said = False
            row = pick(sb("GET", "fg_pact_queue?select=id,ref,status,job_name,batch,qty&status=eq.pending&order=id.asc&limit=5"))
            if row:
                run_one(row)
                continue
        except Exception as e:  # network blip etc.: log and keep watching
            log("error: %r" % (e,))
        time.sleep(POLL)


if __name__ == "__main__":
    main()
