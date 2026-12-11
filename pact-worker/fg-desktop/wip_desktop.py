"""WIP challans -> PACT desktop "Receipts From Production - WIP" (RFP), on the Lightsail box.

2026-12-11 (WIP-ROBOT-PLAN.md): the WIP robot moves from the office PC (wip_agent.py + wip_post.js,
PACT web in Chrome) to the AWS box, built like the FG desktop robot (fg_desktop.py). Watcher module
"wip" (module.txt = wip, folder C:\\pact-wip) runs
    wip_desktop.py --save --ref DASH-WIP-<id>
one challan at a time, only while wip_robot_settings.poster = "aws" and ARM_WIP_DESKTOP exists.

Queue rules are the office robot's own (wip_agent.py in WIP mode, same file the office runs):
claim pending -> processing (claimed_by = "aws"), a batch with a hand-made RFP is linked and not
posted, pact_doc already set -> "already in PACT", failed with the reason (manual Retry only).

PACT screens: the same steps the office robot does on the web form (wip_post.js), on the desktop form:
open "Receipts From Production - WIP" -> Pending List Search by job name (never scroll) -> Link Info:
Stage 1, tick the WIP item, Add Rows, Ok -> Batch Allocation "Batch N" -> Qty -> lot window
(Mfg = production date, Expiry = + 6 days; Save & Add only when no lot is listed) ->
Narration "Entered by AI - DASH-WIP-<id>" -> Post.
They are filled in from the read-only "Explore PACT" walk of the desktop WIP form (module wip);
until then SCREENS_READY is False: a test run stops at once and a save run refuses, touching nothing.

    python wip_desktop.py --ref DASH-WIP-123          test run: nothing claimed, nothing saved
    python wip_desktop.py --ref DASH-WIP-123 --save   real post (arm file + poster = aws needed)
The last stdout line is one JSON result (the watcher reads it).
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

ARM_FILE = os.environ.get("WIP_DESK_ARM_FILE", os.path.join(HERE, "ARM_WIP_DESKTOP"))
ME = "aws"                    # this robot's name in wip_robot_settings.poster / wip_pact_queue.claimed_by
WIP_EXPIRY_DAYS = 6           # owner 2026-12-04: WIP lot Expiry = production date + 6 days
REF_RE = re.compile(r"^DASH-WIP-\d+$")
SCREENS_READY = False         # True once the desktop WIP form steps are built from Explore PACT (module wip)
NOT_READY = ("WIP desktop robot: PACT screen steps not built yet (Explore PACT first); "
             "nothing claimed, typed or saved")


class Stop(Exception):
    """A planned stop with a clear reason (nothing more is done in PACT)."""


# ---------------------------------------------------------------- pure helpers (tested)

def valid_ref(ref):
    """Pure, tested. Only WIP challan refs (never an FG / SP ref)."""
    ref = str(ref or "").strip()
    if not REF_RE.match(ref):
        raise Stop("bad WIP challan ref %r" % ref)
    return ref


def valid_row(row):
    """Pure, tested. Same checks as wip_post.js validRow, on a wip_pact_queue row."""
    if not isinstance(row, dict):
        raise Stop("queue row is not an object")
    valid_ref(row.get("ref"))
    if not str(row.get("job_name") or "").strip():
        raise Stop("queue row %s has no job name" % row.get("ref"))
    b = row.get("batch")
    if not (isinstance(b, int) and not isinstance(b, bool) and 1 <= b <= 99):
        raise Stop("queue row %s: bad batch %r" % (row.get("ref"), b))
    try:
        q = float(row.get("qty"))
    except (TypeError, ValueError):
        q = 0
    if not (0 < q < 1e8):
        raise Stop("queue row %s: bad qty %r" % (row.get("ref"), row.get("qty")))
    if not re.match(r"^\d{4}-\d{2}-\d{2}", str(row.get("production_date") or "")):
        raise Stop("queue row %s: bad production date %r" % (row.get("ref"), row.get("production_date")))
    return row


def lot_dates(iso_date, days=WIP_EXPIRY_DAYS):
    """Pure, tested. Production date (YYYY-MM-DD) -> (Mfg, Expiry) as DD/MM/YYYY (PACT desktop),
    Expiry = Mfg + 6 days (owner 2026-12-04)."""
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(iso_date or ""))
    if not m:
        raise Stop("challan production date %r is not a date" % iso_date)
    d = dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    return d.strftime("%d/%m/%Y"), (d + dt.timedelta(days=int(days))).strftime("%d/%m/%Y")


def narration_text(ref):
    """Pure, tested. Same text as the office robot (wip_post.js narrationText), so both find it."""
    return "Entered by AI - %s" % valid_ref(ref)


def save_refusal(armed, poster, ready, status):
    """Pure, tested. Reason a --save run must not start (nothing claimed), else None."""
    if not ready:
        return NOT_READY
    if not armed:
        return "not armed: %s does not exist (nothing done)" % os.path.basename(ARM_FILE)
    if poster != ME:
        return "WIP challans are posted by the %s robot (wip_robot_settings.poster); nothing done" % (poster or "?")
    if status != "pending":
        return "queue row is %s, not pending (nothing done)" % status
    return None


def failure_note(err, writes):
    """Pure, tested. Queue note for a failed run: anything written in PACT is named, a pressed Post
    is always "POSTED? check PACT" (never retried by the watcher)."""
    err = str(err or "stopped")
    if "post" in (writes or []):
        return err if err.startswith("POSTED?") else "POSTED? check PACT: " + err
    if writes:
        return "%s written in PACT, RFP NOT posted: %s" % (", ".join(writes), err)
    return err


# ---------------------------------------------------------------- PACT screens

WRITES = []   # what this run has written in PACT ("lot <no>", "post"): decides the failure note


def run_pact(row, mode, out_dir, log):
    """The PACT desktop screens for one challan. mode "check" = every step up to Save & Add / Post,
    nothing pressed that writes; "save" = real post. Returns {"doc": "RFP-.."} or raises Stop."""
    if not SCREENS_READY:
        raise Stop(NOT_READY)
    raise Stop("not reached")   # built from Explore PACT (module wip); see the module docstring


class DesktopPact:
    """wip_agent.process() talks to PACT through this (find_by_ref / create / edit)."""

    def __init__(self, out_dir, log):
        self.out_dir, self.log, self.page = out_dir, log, None

    def find_by_ref(self, ref):
        return None   # like the office robot: duplicates are stopped by pact_doc + hand_entered()

    def create(self, row):
        return run_pact(row, "save", self.out_dir, self.log).get("doc")

    def edit(self, doc, qty, row=None):
        # WIP-ROBOT-PLAN.md question A: until the owner decides, a qty change after posting is done by hand.
        raise Stop("qty changed after it was posted as %s; change the RFP in PACT by hand" % doc)

    def close(self):
        pass


# ---------------------------------------------------------------- runs

def new_run_dir(ref):
    out_dir = os.path.join(HERE, "desktop-shots", "wip-%s-%s" % (ref, time.strftime("%Y%m%d-%H%M%S")))
    os.makedirs(out_dir, exist_ok=True)
    notes = []

    def log(m):
        notes.append(time.strftime("%H:%M:%S ") + m)
        try:
            open(os.path.join(out_dir, "log.txt"), "a", encoding="utf-8").write(notes[-1] + "\n")
        except OSError:
            pass
    return out_dir, log, notes


def finish_run(res, notes, out_dir):
    res["log"] = notes[-60:]
    res["dir"] = out_dir
    try:
        open(os.path.join(out_dir, "result.json"), "w", encoding="utf-8").write(json.dumps(res, indent=1, default=str))
    except OSError:
        pass
    print(json.dumps(res, default=str))
    return 0 if res.get("ok") else 1


def agent():
    """The office robot's queue rules, in WIP mode (never the FG queue)."""
    os.environ.pop("WIP_KIND", None)
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    import wip_agent as A
    if A.FG or A.QUEUE != "wip_pact_queue":
        raise Stop("wip_agent is not in WIP mode")
    return A


def load_row(A, ref):
    rows = A.js.sb("GET", "wip_pact_queue?select=*&ref=eq.%s" % valid_ref(ref)) or []
    if len(rows) != 1:
        raise Stop("queue row %s: %d found" % (ref, len(rows)))
    return rows[0]


def test_main(ref):
    """Test run (no save): nothing claimed, queue untouched, stops before Save & Add / Post."""
    out_dir, log, notes = new_run_dir(ref)
    res = {"ok": False, "mode": "check", "saved": False, "ref": ref}
    try:
        A = agent()
        row = valid_row(load_row(A, ref))
        log("TEST RUN (no save) %s: %s batch %s qty %s, lot dates %s" % (
            ref, row["job_name"], row["batch"], row["qty"], "/".join(lot_dates(row["production_date"]))))
        res.update(run_pact(row, "check", out_dir, log))
        res.update(ok=True, status="checked", note="test run: stopped before Save & Add / Post; nothing saved")
    except Stop as e:
        res["error"] = str(e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
    return finish_run(res, notes, out_dir)


def save_main(ref):
    """Real run for one challan (same queue rules as the office robot)."""
    out_dir, log, notes = new_run_dir(ref)
    res = {"ok": False, "mode": "save", "saved": False, "ref": ref}
    held, A = None, None
    try:
        A = agent()
        row = load_row(A, ref)
        why = save_refusal(os.path.exists(ARM_FILE), A.poster_of(A.js.sb("GET", "wip_robot_settings?id=eq.1&select=*")),
                           SCREENS_READY, row.get("status"))
        if why:
            res["not_ready"] = why == NOT_READY
            raise Stop(why)
        valid_row(row)
        held = A.claim(row, by=ME)
        if not held:
            raise Stop("queue row %s was taken by someone else" % ref)
        log("claimed %s (id %s): %s batch %s qty %s" % (ref, held["id"], held.get("job_name"), held.get("batch"), held.get("qty")))
        status, note, doc, qty = A.process(held, DesktopPact(out_dir, log))
        A.finish(held, status, "%s (desktop robot)" % note, doc, qty)
        res.update(ok=True, status=status, saved=bool(doc), doc=doc, note=note)
    except Exception as e:
        stop = isinstance(e, Stop)
        res["error"] = str(e) if stop else traceback.format_exc().strip().splitlines()[-1]
        if not stop:
            log(traceback.format_exc())
        if held is not None:
            note = failure_note(res["error"], WRITES) if WRITES else A.manual_note(res["error"])
            try:
                A.finish(held, "failed", note)
            except Exception as e2:
                log("queue finish failed: %r" % (e2,))
            res["queue_note"] = note
    res["writes"] = list(WRITES)
    return finish_run(res, notes, out_dir)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    ap.add_argument("--save", action="store_true")
    a = ap.parse_args(argv)
    return save_main(a.ref) if a.save else test_main(a.ref)


if __name__ == "__main__":
    sys.exit(main())
