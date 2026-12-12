"""Secondary Packing (carton) challans -> PACT desktop, on the Lightsail box (module "sp").

Owner 2026-12-11: staff post a Secondary Packing challan as a Receipt From Production on the
carton (secondary) job; the robot runs as its own Windows user (pact-sp, folder C:\\pact-sp,
module.txt = sp) on the FG box. Owner 2026-12-12: "copy the FG robot's structure ... never guess a
value ... a no-save test mode first ... paste values instead of typing, no fixed waits".

Watcher (fg_watch.py, module sp) runs one challan at a time from sp_pact_queue:
    sp_desktop.py --save --ref DASH-SP-<id>

STATE 2026-12-12: only the TEST RUN is built. It opens the receipt form, finds the job by Pending
List Search (paste, never scroll), opens Link Info, reads every stage and its items, then presses
Close. Nothing is ticked into a voucher, typed or saved, and the queue row is not changed.
The SAVE run is locked (SAVE_READY = False): which Link Info stage / item, the lot dates and what
follows Post are the owner's to show (screen recording); the robot does not guess them.

    python sp_desktop.py --ref DASH-SP-123          test run: nothing claimed, nothing saved
    python sp_desktop.py --ref DASH-SP-123 --save   refused until the save steps are built
The last stdout line is one JSON result (the watcher reads it).
"""
import argparse
import json
import os
import re
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

ARM_FILE = os.environ.get("SP_DESK_ARM_FILE", os.path.join(HERE, "ARM_SP_DESKTOP"))
QUEUE = "sp_pact_queue"
REF_RE = re.compile(r"^DASH-SP-\d+$")
SAVE_READY = False
NOT_READY = ("Secondary Packing robot: the save steps are not built yet (test run only, waiting for the "
             "owner's PACT recording); nothing claimed, typed or saved")
# The receipt form staff use. Owner 2026-12-11: "Receipt From Production on the carton job"; PACT's
# menu has two such forms, so a file sp-form.txt (fg | wip) in the robot folder can switch it without
# new code. Default = the FG receipt form. A test run saves nothing on either.
FORMS = {
    "fg": {"title": "FG Receipt from Production", "menu": "FG Receipt from Production"},
    "wip": {"title": "Receipts From Production - WIP", "menu": "Receipts From Production - WIP"},
}
FORM_FILE = os.path.join(HERE, "sp-form.txt")


class Stop(Exception):
    """A planned stop with a clear reason (nothing more is done in PACT)."""


# ---------------------------------------------------------------- pure helpers (tested)

def valid_ref(ref):
    """Pure, tested. Only Secondary Packing challan refs (never an FG / WIP ref)."""
    ref = str(ref or "").strip()
    if not REF_RE.match(ref):
        raise Stop("bad Secondary Packing challan ref %r" % ref)
    return ref


def valid_row(row):
    """Pure, tested. A sp_pact_queue row the robot may walk: ref, job name, batch 1..99, qty, date."""
    if not isinstance(row, dict):
        raise Stop("queue row is not an object")
    valid_ref(row.get("ref"))
    if str(row.get("kind") or "sp") != "sp":
        raise Stop("queue row %s is not a Secondary Packing row (kind %r)" % (row.get("ref"), row.get("kind")))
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


def form_of(text):
    """Pure, tested. Content of sp-form.txt -> (key, form). Empty / missing -> fg. Anything else stops."""
    k = str(text or "").strip().lower() or "fg"
    if k not in FORMS:
        raise Stop("sp-form.txt says %r (use fg or wip); nothing done" % k)
    return k, dict(FORMS[k])


def narration_text(ref):
    """Pure, tested. Same wording as the FG and WIP robots."""
    return "Entered by AI - %s" % valid_ref(ref)


def save_refusal(ready, armed, status):
    """Pure, tested. Reason a --save run must not start (nothing claimed), else None."""
    if not ready:
        return NOT_READY
    if not armed:
        return "not armed: %s does not exist (nothing done)" % os.path.basename(ARM_FILE)
    if status != "pending":
        return "queue row is %s, not pending (nothing done)" % status
    return None


SEEN = {}   # last Link Info read of this run: stage name -> rows (for the result, also when the walk stops)


def pick_sp_stage(by_stage):
    """Pure, tested. Link Info rows by stage -> the stage to tick in a TEST run. The owner has not
    said which stage / item a carton receipt uses, so the robot ticks only when PACT leaves no
    choice: exactly one stage lists exactly one item. Anything else stops and shows what PACT offers."""
    SEEN.clear()
    SEEN.update(by_stage or {})
    full = [(k, v) for k, v in (by_stage or {}).items() if v]
    if len(full) == 1 and len(full[0][1]) == 1 and full[0][1][0]:
        return full[0][0]
    raise Stop("Link Info read, nothing ticked: PACT offers %s. The owner says which stage and item the "
               "carton receipt uses (nothing saved)" % stage_summary(by_stage))


def stage_summary(by_stage):
    """Pure, tested. {"Stage 1": [[code, name..]], ..} -> "Stage 1: WP0075 | Stage 2: FG0061, RM0393" """
    parts = []
    for k, rows in (by_stage or {}).items():
        codes = [str(r[0]) for r in rows if r]
        parts.append("%s: %s" % (k, ", ".join(codes) if codes else "no items"))
    return " | ".join(parts) if parts else "no stages"


def report_path(ref, stamp):
    """Pure, tested. Storage folder (bucket fg-robot) for one run's report: only SP refs."""
    return "_robot/sp/runs/%s-%s" % (valid_ref(ref), re.sub(r"[^0-9-]", "", str(stamp)) or "0")


# ---------------------------------------------------------------- PACT screens

def fd(form):
    """The FG robot's PACT steps, set to this form (one robot per process: nothing else uses them)."""
    import fg_desktop as FD
    FD.FORM = dict(form)
    FD.STAGE_PICK = pick_sp_stage
    FD.STAGE_OCR_FIX = True      # keep the Stages list picture and what was read from it
    FD.STAGE_ONLY = None         # read every stage: the test run is how the owner sees what PACT offers
    FD.PAST_LINK_INFO = False    # never Add Rows / Ok here
    FD.Stop = Stop
    return FD


def run_pact(row, out_dir, log):
    """TEST RUN of one challan: receipt form opened, job found by Pending List Search, Link Info
    read (every stage), Close, draft closed without saving. Returns a result dict or raises Stop."""
    import wip_desktop as W
    try:
        key, form = form_of(open(FORM_FILE, encoding="utf-8").read())
    except OSError:
        key, form = form_of("")
    FD = fd(form)
    D = FD.D
    res = {"form": form["title"]}
    w = None
    try:
        log("TEST RUN: nothing will be saved in PACT. Challan %s, job %s, batch %s, qty %s; form '%s'"
            % (row.get("ref"), row.get("job_name"), row.get("batch"), row.get("qty"), form["title"]))
        w = D.pact_window()
        try:
            res["window"] = W.show_pact(w, FD.nap, log)
        except W.Stop as e:
            raise Stop(str(e))
        if D.dialogs(w):
            t = " ".join(l["text"] for l in D.ocr_rect(D.dialogs(w)[0].rectangle()))
            if re.search(r"Stages|Detailed", t):
                D.keys("{ESC}"); FD.nap(1.5)   # Link Info / Search left from an earlier run: Esc = cancel
        if D.dialogs(w):
            raise Stop("a PACT pop-up is already open; close it first")
        FD.close_fg_tabs(w)
        D.shot(os.path.join(out_dir, "0-start.jpg"), w.rectangle())
        form_el, lst = FD.open_fg_receipt(w, log)
        D.shot(os.path.join(out_dir, "1-sp-draft.jpg"), w.rectangle())
        code = FD.job_code(row["job_name"])
        log("PACT job code " + code)
        dlg = FD.open_pending_search(w, form_el, log)   # owner: search by name, never scroll
        D.shot(os.path.join(out_dir, "2-search-open.jpg"), dlg.rectangle())
        dlg = FD.search_pick_job(w, dlg, code, row["job_name"], out_dir, log)
        D.shot(os.path.join(out_dir, "2-link-info-open.jpg"), dlg.rectangle())
        try:
            li = FD.link_info(w, dlg, out_dir, log)
        finally:
            res["by_stage"] = dict(SEEN)
        res.update(stage=li["stage"], item=li["item"], ok=True, status="checked",
                   note="test run: job found on '%s'; Link Info offers %s; %s item %s ticked, then Close; nothing saved"
                   % (form["title"], stage_summary(li["by_stage"]), li["stage"], li["item"][0] if li.get("item") else "?"))
        return res
    except Stop as e:
        if SEEN:   # the walk reached Link Info: say what PACT offers there, whatever stopped it
            res["by_stage"] = dict(SEEN)
        e.res = res
        raise
    finally:
        try:
            if w is not None:
                if D.dialogs(w):
                    c = D.find_text(D.ocr_rect(D.dialogs(w)[0].rectangle()), r"Close|Cancel")
                    if c:
                        FD.press(*D.center(c), label=c["text"]); FD.nap(1.5)
                D.shot(os.path.join(out_dir, "4-end.jpg"), w.rectangle())
                if not D.dialogs(w):
                    FD.close_fg_tabs(w)   # unsaved draft: closed with "No" to a save question
                    D.shot(os.path.join(out_dir, "5-draft-closed.jpg"), w.rectangle())
                else:
                    log("a PACT pop-up is still open: draft left for a person")
        except Exception as e:
            log("cleanup: %s" % e)
        try:
            D.flush_shots()
        except Exception:
            pass


# ---------------------------------------------------------------- runs

def queue():
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    import jobs_sync as js
    return js


def load_row(js, ref):
    rows = js.sb("GET", "%s?select=*&ref=eq.%s" % (QUEUE, valid_ref(ref))) or []
    if len(rows) != 1:
        raise Stop("queue row %s: %d found" % (ref, len(rows)))
    return rows[0]


def new_run_dir(ref):
    out_dir = os.path.join(HERE, "desktop-shots", "sp-%s-%s" % (ref, time.strftime("%Y%m%d-%H%M%S")))
    os.makedirs(out_dir, exist_ok=True)
    notes = []

    def log(m):
        notes.append(time.strftime("%H:%M:%S ") + m)
        try:
            with open(os.path.join(out_dir, "log.txt"), "a", encoding="utf-8") as f:
                f.write(notes[-1] + "\n")
        except OSError:
            pass
    return out_dir, log, notes


def upload_run(js, ref, res, out_dir, log):
    """Best effort (never changes the result): result.json + the run's screenshots, shrunk, to
    fg-robot/_robot/sp/runs/<ref>-<stamp>/ so "What the robot saw" works without the box."""
    import urllib.request
    try:
        folder = report_path(ref, "-".join(os.path.basename(out_dir).rsplit("-", 2)[1:]))

        def put(name, data, ctype):
            req = urllib.request.Request("%s/storage/v1/object/fg-robot/%s/%s" % (js.SB_URL, folder, name),
                                         data=data, method="POST",
                                         headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                                  "Content-Type": ctype, "x-upsert": "true"})
            urllib.request.urlopen(req, timeout=30).read()
        n = 0
        for name in sorted(os.listdir(out_dir)):
            if name.lower().endswith(".jpg") and n < 30:
                from PIL import Image
                import io as _io
                im = Image.open(os.path.join(out_dir, name)).convert("RGB")
                im.thumbnail((1600, 1600))
                b = _io.BytesIO(); im.save(b, "JPEG", quality=72)
                put(name, b.getvalue(), "image/jpeg")
                n += 1
        put("result.json", json.dumps(res, default=str, indent=1).encode("utf-8"), "application/json")
        log("run report uploaded to fg-robot/%s (%d screenshots)" % (folder, n))
        res["report"] = folder
    except Exception as e:
        log("run report upload failed (result unchanged): %s" % e)


def finish_run(res, notes, out_dir):
    res["log"] = notes[-60:]
    res["dir"] = out_dir
    try:
        with open(os.path.join(out_dir, "result.json"), "w", encoding="utf-8") as f:
            f.write(json.dumps(res, indent=1, default=str))
    except OSError:
        pass
    print(json.dumps(res, default=str))
    return 0 if res.get("ok") else 1


def test_main(ref):
    """Test run (no save): nothing claimed, queue untouched, stops at Link Info (Close)."""
    out_dir, log, notes = new_run_dir(ref)
    res = {"ok": False, "mode": "check", "saved": False, "ref": ref, "writes": []}
    js = None
    try:
        js = queue()
        row = valid_row(load_row(js, ref))
        res.update(run_pact(row, out_dir, log))
    except Stop as e:
        res.update(getattr(e, "res", {}) or {})
        res["error"] = str(e)
        res["note"] = str(e)
        log("stopped: %s" % e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
    if js is not None:
        res["log"] = notes[-60:]
        upload_run(js, ref, res, out_dir, log)
    return finish_run(res, notes, out_dir)


def save_main(ref):
    """Real run. Locked until the save steps are built: nothing is claimed, the queue row stays as it is."""
    out_dir, log, notes = new_run_dir(ref)
    res = {"ok": False, "mode": "save", "saved": False, "ref": ref, "writes": []}
    try:
        valid_ref(ref)
        why = save_refusal(SAVE_READY, os.path.exists(ARM_FILE), None)
        res["not_ready"] = why == NOT_READY
        raise Stop(why or NOT_READY)
    except Stop as e:
        res["error"] = str(e)
        log(str(e))
    return finish_run(res, notes, out_dir)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    ap.add_argument("--save", action="store_true")
    a = ap.parse_args(argv)
    return save_main(a.ref) if a.save else test_main(a.ref)


if __name__ == "__main__":
    sys.exit(main())
