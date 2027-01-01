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

2026-12-14: PACT's own Process Flow report shows that a carton job is closed by a Stock Secondary
Packing voucher (SSP-26-27/NNNN), not by an FG receipt, and PACT's menu has a "Stock Secondary
Packing" screen in the same drop-down as the FG receipt form. The TEST RUN therefore walks THAT
screen by default (form key "ssp"): job found by Pending List Search, Link Info read, Close, draft
closed without saving, exactly as the 2026-12-12 walk did on the receipt forms (sp-form.txt = fg /
wip still gives those).

sp-form.txt = ssp-look gives a LOOK at the screen instead (first run 2026-12-14, DASH-SP-215):
    1. the blank form: picture, every field and button, the screen text;
    2. its Pending List Search with the product part of the job name pasted (search by name, never
       scroll): picture and rows, then Cancel (the Search window's Ok is never pressed);
    3. the last saved voucher (Previous arrow): picture, fields with their values;
    4. PACT's own sticker for that saved voucher: the "Barcode" button (never "Save & Barcode");
       PACT's Print window is recorded and, only when the box prints to "Microsoft Print to PDF",
       saved as ssp-label.pdf (no paper), else closed with Cancel;
    5. the screen closed without saving ("No" to a save question).
A look presses only Previous and Barcode on the form (look_may_press). It types nothing into a
voucher, and never presses Save / Post / Submit / Approve / Delete. Owner 2026-12-14: "Please start
with a no-save test and a print preview, then one real voucher with me watching."

What that first look found (voucher 26-27/4514, Posted): header Doc Date, Doc No, Narration, Link =
Jobs with a Pending List (Search lists every job of the product, "Linked NO", no balance column),
Batch Allocation * (e.g. "Batch 1"), Location; lines Product Alias Code / Product Code / Stages /
Product Name / ManualBatch (a lot number, e.g. FNO827/12122601.) / Units Carton / Qty / Production
Order / UnitPrice / Warehouse / Gross / Production Batch / Ref No / Job No. One voucher can hold a
job line and lines without a job. The toolbar has Save & Barcode, New, Post, Post & Print; a posted
voucher has NO plain "Barcode" button (the FG receipt form has one), so PACT's own sticker for it
was not seen. Recording 1500 elements twice took 5 of the run's 7 minutes: the cap is now 300.

JOB TEST (owner 2026-12-14: "Yes, build it" = the next no-save step, "bring the job's line into a
draft, read it, then discard it"; "Use job A003770 (Paneer Bhurji Samosa Apni Mandi), Batch 1,
quantity 1. Do not save or post anything, and keep Secondary posting OFF."). The dashboard's test
command carries only a ref (DASH-SP-<number>), and a challan entered just for a test would stay in
the queue. So a test can name the PACT job itself, with no challan:
    DASH-SP-9 S JJJJJJ BB QQQQ      14 digits: 9, step, job number, batch, quantity
    S = 1   the walk to Link Info, then Close (as a challan's test run)
    S = 2   the walk, then Link Info's "Add Rows" and "Ok" (the same two presses the FG robot's own
            no-save test makes on its form: they bring the line into the draft and save nothing),
            the draft read as PACT filled it (line 1 of the grid with every column, the header
            boxes, Doc No), and the draft closed WITHOUT saving
    e.g. DASH-SP-92003770010001 = step 2 on job A003770, Batch 1, quantity 1.
The job's name and date come from the job list (pact_jobs_cache, read only). The queue is not read,
nothing is claimed, nothing is typed into the draft (the quantity is not entered: what follows Qty
is for the owner's recording), and a job-test ref is never saved. A challan's own test run still
stops at Link Info with Close. One thing changes for both: "nothing left to receive" is now told
from Link Info's Qty / Recieved / Balance read under their own headers (LI_HEADS), because this
screen's columns differ from the FG form's and a lone 0 is often not read from the screen.

    python sp_desktop.py --ref DASH-SP-123          test run: nothing claimed, nothing saved
    python sp_desktop.py --ref DASH-SP-92003770010001   job test (no challan), nothing saved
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
# Unlocked 2026-12-23 (owner: "if i put in our dashboard ... i want to hit AWS desktop same as the FG"): staff's PACT
# steps are built in (lot window, consumption window, second Post) and one watched voucher was posted by the robot
# on 22 Dec (SSP-26-27/4591 + ISP2-26-27/10000). Queue rows are still saved only while the arm file ARM_SP_DESKTOP
# exists on the box (kill switch: rename or delete it). To lock again: SAVE_READY = False.
SAVE_READY = True
NOT_READY = ("Secondary Packing robot: the save steps are not built yet (test run only, waiting for the "
             "owner's PACT recording); nothing claimed, typed or saved")
# The PACT screen of a test run. Owner 2026-12-11: "Receipt From Production on the carton job"; PACT's
# own report (2026-12-12/14) shows the carton job closed by a Stock Secondary Packing voucher, so the
# default is now that screen (ssp): the same walk as on the receipt forms. A file sp-form.txt
# (ssp | ssp-look | fg | wip) in the robot folder switches it without new code; ssp-look = the look
# at the screen (see the module text). A test run saves nothing on any of them.
FORMS = {
    "ssp": {"title": "Stock Secondary Packing", "menu": "Stock Secondary Packing"},
    "ssp-look": {"title": "Stock Secondary Packing", "menu": "Stock Secondary Packing"},
    "fg": {"title": "FG Receipt from Production", "menu": "FG Receipt from Production"},
    "wip": {"title": "Receipts From Production - WIP", "menu": "Receipts From Production - WIP"},
}
DEFAULT_FORM = "ssp"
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
    """Pure, tested. Content of sp-form.txt -> (key, form). Empty / missing -> ssp (PACT's Stock
    Secondary Packing screen). Anything else stops."""
    k = str(text or "").strip().lower() or DEFAULT_FORM
    if k not in FORMS:
        raise Stop("sp-form.txt says %r (use ssp, ssp-look, fg or wip); nothing done" % k)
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


# ---------------------------------------------------------------- job test (no challan): pure helpers (tested)
JOB_TEST_RE = re.compile(r"^DASH-SP-9([1-8])(\d{6})(\d{2})(\d{4})$")   # 7 / 8 (2026-12-19): as 3 / 5, the Warehouse left as PACT fills it (staff way)
JOB_CACHE = "pact_jobs_cache"
SSP_FORM = "ssp"   # the only screen a job test's step 2 (line into a draft) runs on


def job_test(ref):
    """Pure, tested. A job-test ref -> {"job_code", "batch", "qty", "line"}; any other ref -> None.
    "line" is True for step 2 (the job's line brought into a draft, read, draft closed unsaved)."""
    m = JOB_TEST_RE.match(str(ref or "").strip())
    if not m:
        return None
    batch, qty = int(m.group(3)), int(m.group(4))
    if not (1 <= batch <= 99 and 1 <= qty <= 9999):
        raise Stop("job test ref %r: bad batch or quantity; nothing done" % ref)
    if m.group(1) in "458" and not (m.group(2) in WATCHED_JOBS and qty <= 2):
        raise Stop("job test step 4/5/8 (watched save) is allowed only on job %s with at most 2 cartons "
                   "(owner 2026-12-16 / 12-18); nothing done" % " or ".join("A" + j for j in sorted(WATCHED_JOBS)))
    return {"job_code": "A" + m.group(2), "batch": batch, "qty": qty, "line": m.group(1) in "2345678",
            "fill": m.group(1) in "345678", "save_add": m.group(1) == "4", "watched_post": m.group(1) in "58",
            "redo_check": m.group(1) == "6", "keep_warehouse": m.group(1) in "78"}


def job_test_ref(job_code, batch, qty, line=True, fill=False):
    """Pure, tested. ("A003770", 1, 1) -> "DASH-SP-92003770010001" (see the module text);
    fill=True -> step 3 "DASH-SP-93..." (the draft line filled by FG's rules, closed unsaved)."""
    m = re.fullmatch(r"A(\d{6})", str(job_code or "").strip().upper())
    if not m or not (1 <= int(batch) <= 99 and 1 <= int(qty) <= 9999):
        raise Stop("no job-test ref for job %r, batch %r, quantity %r" % (job_code, batch, qty))
    return "DASH-SP-9%s%s%02d%04d" % ("3" if fill else "2" if line else "1", m.group(1), int(batch), int(qty))


def job_test_row(ref, t, cache_rows):
    """Pure, tested. The job list's rows for the job code -> the row a test run walks (the shape of a
    queue row). Exactly one job with a name, else stop: the robot never picks between two."""
    rows = [r for r in (cache_rows or []) if isinstance(r, dict)
            and str(r.get("job_code") or "").strip().upper() == t["job_code"] and str(r.get("name") or "").strip()]
    if len(rows) != 1:
        raise Stop("job test %s: %d job(s) with code %s in the job list (expected 1); nothing done"
                   % (ref, len(rows), t["job_code"]))
    return {"ref": ref, "kind": "sp", "job_name": str(rows[0]["name"]).strip(), "batch": t["batch"],
            "qty": t["qty"], "production_date": str(rows[0].get("production_date") or ""), "job_test": True,
            "challan_date": t.get("challan_date") or "", "fill": bool(t.get("fill")),
            "save_add": bool(t.get("save_add")), "watched_post": bool(t.get("watched_post")),
            "redo_check": bool(t.get("redo_check")), "keep_warehouse": bool(t.get("keep_warehouse"))}


def _one_line(s):
    return re.sub(r"\s+", " ", str(s or "")).strip()


# PACT's Search window (Pending List). The FG robot accepts the row with the job's code only when
# the first 10 letters of the name shown are exactly the job's. On 2026-12-14 the screen reader gave
# "PANEER BHIJRJI SAMOSA APNI M..." for PANEER BHURJI ...: one letter misread, run stopped. Here the
# code must still be on exactly one row, and the name may differ by a misread letter or two.
NAME_READ = {}   # this run's Search row, when its name was accepted with a misread letter (for the log / result)
NAME_LIKE = 0.85


def _name_key(s):
    return re.sub(r"[^A-Z0-9]", "", str(s or "").upper()).translate(str.maketrans("OIL", "011"))


def name_like(job, shown):
    """Pure, tested. The job's name and the (cut-off) name the Search row shows -> how alike their
    first letters are, 0..1: 1.0 = the FG robot's rule holds (first 10 letters equal). The row's
    text ends at PACT's "..." (the Production date follows it). Fewer than 8 letters = 0."""
    import difflib
    want, got = _name_key(job), _name_key(re.split(r"\.{2,}|\u2026", str(shown or ""))[0])
    if want and want[:10] == got[:10]:
        return 1.0
    n = min(len(want), len(got), 24)
    if n < 8 or want[:4] != got[:4]:
        return 0.0
    return round(difflib.SequenceMatcher(None, want[:n], got[:n]).ratio(), 3)


OK_WAIT = 30.0        # 30 Dec DASH-SP-1247: the Search window's Ok stays grey while PACT is busy after the row click
SEARCH_RECT = []      # the Search window rect of this run (set by search_pick_sp), for a re-read
SEARCH_WAIT = 15.0    # 16 Dec 11:56 / 12:03: with the 17 Dec jobs loaded, PACT took longer than FG's fixed
                      # 2.5 s to filter the list; the code was not shown yet (2a picture: list unfiltered)


def code_strip_box(R, header_y):
    """Pure, tested. The Search window's Code column below the header, as a screen box (left, top, right, bottom).
    30 Dec DASH-SP-1245 / 1247 (Lal Mirch Paratha, A004449): the reader read the whole window (at 2x) with the
    name but WITHOUT the code, every time; the Code column alone read at 3x gives "A004449" (5 of 5 pictures)."""
    W = R.right - R.left
    return (int(R.left + 0.15 * W), int(max(header_y, R.top)), int(R.left + 0.50 * W), int(R.bottom - 40))


def _hit_with_strip(D, R, lines, code, job, header_y):
    """The whole-window read first; when it has no row with the code, the Code column read again alone and
    enlarged, its words added to the same lines. The checks stay: exactly one row, name like the job. Reads only."""
    try:
        return _search_hit_sp(lines, code, job, header_y)
    except Stop as e:
        if "shows 0 rows" not in str(e):
            raise
    strip = D.ocr(*code_strip_box(R, header_y), scale=3)
    hit = _search_hit_sp(list(lines) + list(strip), code, job, header_y)
    NAME_READ["code_strip"] = True
    return hit


def search_hit_sp(lines, code, job, header_y):
    """No row with the code yet: the Code column is read again alone (enlarged), then the Search window every
    second (up to SEARCH_WAIT s) while PACT filters the list; then the check below decides. Reads only."""
    try:
        return _search_hit_sp(lines, code, job, header_y)
    except Stop as e:
        if not SEARCH_RECT or "shows 0 rows" not in str(e):
            raise
    import desk_lib as D
    R = SEARCH_RECT[-1]
    try:
        return _hit_with_strip(D, R, lines, code, job, header_y)
    except Stop as e:
        if "shows 0 rows" not in str(e):
            raise
    t0 = time.time()
    while time.time() - t0 < SEARCH_WAIT:
        time.sleep(1.0)
        lines = D.ocr_rect(R)
        try:
            hit = _hit_with_strip(D, R, lines, code, job, header_y)
            NAME_READ["waited_s"] = round(time.time() - t0 + 2.5, 1)
            return hit
        except Stop as e:
            if "shows 0 rows" not in str(e):
                raise
    raise Stop("Search shows 0 rows with code %s (expected 1), also after %d s more" % (code, SEARCH_WAIT))


def wrap_search_pick(orig):
    """FD.search_pick_job, noting the Search window first (so search_hit_sp can read it again)."""
    if getattr(orig, "sp_wrapped", False):
        return orig

    def search_pick_sp(w, dlg, code, job, out_dir, log):
        try:
            SEARCH_RECT[:] = [dlg.rectangle()]
        except Exception:
            SEARCH_RECT[:] = []
        return orig(w, dlg, code, job, out_dir, log)
    search_pick_sp.sp_wrapped = True
    return search_pick_sp


def make_open_form(FD, orig, wait_s=240):
    """Secondary's form open. 23 Dec 09:45 / 09:59 (DASH-SP-97004240): PACT did not answer the robot's questions
    for more than 5 s while the Stock Secondary Packing form loaded; the run stopped with "PACT window not found"
    although the form did open. Here the robot waits (nothing pressed) until PACT answers again; the form's tab
    already open is used as it is, else the open is tried once more."""
    def open_sp(w, log):
        BUSY = getattr(FD, "PACT_BUSY", None) or (LookupError,)
        try:
            return orig(w, log)
        except BUSY as e:
            log("PACT not answering while the form opens (%s): waiting, nothing pressed" % type(e).__name__)
        D, t0 = FD.D, time.time()

        def tabs():
            try:
                return [D.screen_tabs(w)]
            except BUSY:
                return None
        got = D.wait_until(tabs, wait_s, 2.0)
        if not got:
            raise Stop("PACT did not answer for %d s while the form opened (nothing typed, nothing saved)" % wait_s)
        log("PACT answers again after %d s" % (time.time() - t0))
        mine = [t for t, title, sel in got[0] if title == FD.FORM["title"]]
        if not mine:
            return orig(w, log)
        if len(mine) > 1:
            raise Stop("%d %s tabs are open after the wait: left for a person (nothing saved)" % (len(mine), FD.FORM["title"]))
        form = mine[0]
        try:
            if not form.is_selected():
                form.select(); FD.nap(1.0)
        except BUSY:
            pass

        def pending_list():
            try:
                return D.by_id(form, "typeslst", "List")
            except BUSY:
                return None
        lst = D.wait_until(pending_list, 60, 1.0)
        if not lst:
            raise Stop("Pending List not found on the form after the wait (nothing saved)")
        log("form open (its tab was already there after the wait)")
        return form, lst
    open_sp.sp_wrapped = True
    return open_sp


def pact_health_text(started, now, pact_mb, used_pct, total_mb):
    """Pure, tested. The log line about PACT's own state: how long it has been open and the box's memory."""
    hours = (now - started) / 3600.0
    age = "%.1f days" % (hours / 24) if hours >= 48 else "%.1f h" % hours
    return "PACT open since %s UTC (%s), uses %d MB; box memory %d%% of %d MB used" % (
        time.strftime("%d %b %H:%M", time.gmtime(started)), age, pact_mb, used_pct, total_mb)


def pact_health(title="PACT RevenU"):
    """Read only, a few milliseconds (Windows calls, no UIA): since when PACT is open and how full the memory is.
    23 Dec: dev-2 (4 GB) was 97% full with PACT at 2.4 GB and PACT stopped answering the robot. None if unknown."""
    import ctypes
    from ctypes import wintypes as W
    u, k = ctypes.WinDLL("user32"), ctypes.WinDLL("kernel32")
    pids = []

    @ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
    def each(h, _):
        buf = ctypes.create_unicode_buffer(200)
        u.GetWindowTextW(W.HWND(h), buf, 200)
        if buf.value.startswith(title) and u.IsWindowVisible(W.HWND(h)):
            pid = W.DWORD()
            u.GetWindowThreadProcessId(W.HWND(h), ctypes.byref(pid))
            pids.append(pid.value)
        return True
    u.EnumWindows(each, 0)

    class MEM(ctypes.Structure):
        _fields_ = [("size", W.DWORD), ("load", W.DWORD)] + [(n, ctypes.c_uint64) for n in
                    ("total", "avail", "tpage", "apage", "tvirt", "avirt", "ext")]

    class PMC(ctypes.Structure):
        _fields_ = [("cb", W.DWORD), ("faults", W.DWORD)] + [(n, ctypes.c_size_t) for n in
                    ("peak", "ws", "a", "b", "c", "d", "pagefile", "peakpage")]
    mem = MEM(); mem.size = ctypes.sizeof(MEM)
    if not pids or not k.GlobalMemoryStatusEx(ctypes.byref(mem)):
        return None
    k.OpenProcess.restype = W.HANDLE
    h = k.OpenProcess(0x1000, False, pids[0])   # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return None
    h = W.HANDLE(h)
    try:
        t = [W.FILETIME() for _ in range(4)]
        pmc = PMC(); pmc.cb = ctypes.sizeof(PMC)
        if not k.GetProcessTimes(h, *[ctypes.byref(x) for x in t]) or \
                not k.K32GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
            return None
        started = ((t[0].dwHighDateTime << 32) + t[0].dwLowDateTime) / 1e7 - 11644473600
        return pact_health_text(started, time.time(), pmc.ws // 2**20, mem.load, mem.total // 2**20)
    finally:
        k.CloseHandle(h)


def log_health(log):
    try:
        got = pact_health()
        log(got or "PACT's start time and memory not read")
    except Exception as e:
        log("PACT's start time and memory not read (%s)" % e)


def row_highlighted(rgb):
    """Pure, tested. Mean colour of an empty strip of a Search row -> True when PACT shows the row selected
    (its yellow band), False when the strip is still white."""
    try:
        return min(float(v) for v in rgb) < 235
    except Exception:
        return False


def strip_colour(box):
    from PIL import ImageGrab, ImageStat
    img = ImageGrab.grab(bbox=tuple(int(v) for v in box), all_screens=True).convert("RGB")
    return tuple(round(v) for v in ImageStat.Stat(img).mean)


def make_search_pick(FD):
    """Secondary's own Search pick (FG's search_pick_job, same steps). 23 Dec DASH-SP-97004240 09:39: the list was
    filtered and the row found, but the click came while PACT was still busy: the row was not selected, Ok picked
    nothing and the run waited 2 minutes for a Link Info that never came. Here the row's yellow band is checked
    after the click and the click repeated (up to 4 times) before Ok. Selection only: nothing is saved."""
    def search_pick_sp(w, dlg, code, job, out_dir, log):
        D = FD.D
        R = dlg.rectangle()
        SEARCH_RECT[:] = [R]
        lines = D.ocr_rect(R)
        hdr = D.find_text(lines, r"Linked")
        if not D.find_text(lines, r"Detailed") or not hdr:
            raise Stop("Search window not recognised: " + " | ".join(l["text"] for l in lines)[:200])
        box = (R.left + (R.right - R.left) * 0.80, hdr["y"] - 34 + hdr["h"] / 2)
        D.click(*box); time.sleep(0.4)
        FD.paste(job); time.sleep(0.3)
        D.keys("^f")
        FD.nap(2.5)
        lines = D.ocr_rect(R)
        D.shot(os.path.join(out_dir, "2a-search-typed.jpg"), R)
        top = hdr["y"] + hdr["h"]
        wd = FD.search_hit(lines, code, job, top)
        picked, col = False, None
        for n in range(1, 5):
            D.click(*D.center(wd)); time.sleep(0.8)
            try:
                col = strip_colour((wd["x"] + wd["w"] + 20, wd["y"] + 2, wd["x"] + wd["w"] + 80, wd["y"] + wd["h"] - 2))
            except Exception as e:
                log("Search: the row's colour not read (%s): going on as before" % e)
                break
            if row_highlighted(col):
                picked = True
                break
            log("Search: row %s not selected by click %d (strip colour %s): PACT busy, clicking again" % (code, n, col))
            time.sleep(1.5)
            wd = FD.search_hit(D.ocr_rect(R), code, job, top)
        D.shot(os.path.join(out_dir, "2b-search-row-picked.jpg"), R)
        if col is not None and not picked:
            log("Search: row %s still not shown selected after 4 clicks (colour %s); Ok pressed as before" % (code, col))
        # 30 Dec DASH-SP-1247: right after the row click PACT showed Ok greyed out (busy) and the reader did not see
        # it: the run stopped. Now Ok is read again every second (up to OK_WAIT s) until PACT shows it; nothing is
        # pressed meanwhile.
        t_ok = time.time()
        while True:
            ok = next((wd2 for l in D.ocr(R.left + (R.right - R.left) // 2, R.top, R.right, R.top + 90) for wd2 in l["words"]
                       if re.fullmatch(r"[O0]k", wd2["text"].strip(), re.I)), None)
            if ok or time.time() - t_ok >= OK_WAIT:
                break
            time.sleep(1.0)
        if not ok:
            raise Stop("Search window: Ok button not read, also after %d s" % OK_WAIT)
        if time.time() - t_ok > 0.5:
            log("Search: Ok shown after %.0f s (PACT was busy)" % (time.time() - t_ok))
        log("Search: job %s picked%s, pressing the Search window's Ok (selection only)"
            % (code, " (row shown selected)" if picked else ""))
        D.click(*D.center(ok))
        busy = []
        BUSY = getattr(FD, "PACT_BUSY", Exception)

        def link_info_open():
            try:
                ds = D.dialogs(w)
                if not ds:
                    return None
                t = " ".join(l["text"] for l in D.ocr_rect(ds[0].rectangle()))
            except BUSY as e:
                if not busy:
                    busy.append(time.time())
                    log("PACT not answering while Link Info loads: waiting (%s)" % type(e).__name__)
                return None
            return ds[0] if re.search(r"Stages", t) else None
        li = D.wait_until(link_info_open, 120, 1.0)
        if busy:
            log("PACT answers again after %d s" % (time.time() - busy[0]))
        if not li:
            raise Stop("Link Info did not open after the Search pick")
        return li
    search_pick_sp.sp_wrapped = True
    return search_pick_sp


JOB_LOOK = str.maketrans("OQDIL|SBZ", "000111582")


def _job_key(text):
    """Pure, tested. 30 Dec DASH-SP-1245 (Lal Mirch Paratha, A004449): the row was on the screen in the run's own
    picture but its code was never matched in 15 s of reads. A job code as the screen reader may return it, with
    the characters it mixes up (O/Q/D = 0, I/L/| = 1, S = 5, B = 8, Z = 2) counted as one (as FG's job_code_key)."""
    return re.sub(r"[^A-Z0-9]", "", str(text or "").upper()).translate(JOB_LOOK)


def _code_words(line):
    """Pure, tested. The words of one screen line that may hold the job code: each word, and two neighbouring
    words joined (the reader can split "A004449" into "A00 4449"). -> [(word box, text)]"""
    ws = line["words"]
    out = [(wd, wd["text"]) for wd in ws]
    for a, b in zip(ws, ws[1:]):
        if b["x"] - (a["x"] + a["w"]) < max(a["h"], b["h"]):
            out.append(({"text": a["text"] + b["text"], "x": a["x"], "y": min(a["y"], b["y"]),
                         "w": b["x"] + b["w"] - a["x"], "h": max(a["h"], b["h"])}, a["text"] + b["text"]))
    return out


def _search_hit_sp(lines, code, job, header_y):
    """Pure, tested. As fg_desktop.search_hit: the Search window's screen lines -> the one row whose
    Code is `code` (its word box), and the name on that row must be the job's. Differs only in
    the name check (name_like): a misread letter does not stop the run, another product does."""
    NAME_READ.clear()
    hits = []
    want = _job_key(code)
    for l in lines:
        if l["y"] <= header_y:
            continue
        for wd, text in _code_words(l):
            if want and _job_key(text) == want:
                cy = wd["y"] + wd["h"] / 2
                right = sorted((x for l2 in lines for x in l2["words"]
                                if abs(x["y"] + x["h"] / 2 - cy) < 7 and x["x"] > wd["x"] + wd["w"]), key=lambda x: x["x"])
                hits.append((wd, " ".join(x["text"] for x in right)))
    if len(hits) != 1:
        raise Stop("Search shows %d rows with code %s (expected 1)" % (len(hits), code))
    wd, name = hits[0]
    like = name_like(job, name)
    if like < NAME_LIKE:
        raise Stop("Search row %s name %r does not start like the job %r" % (code, name, job))
    if like < 1.0:
        NAME_READ.update(code=code, shown=name, like=like)
    return wd


# Link Info on the Stock Secondary Packing screen (seen 2026-12-14, job A003855): columns
#   # | tick | Product Code | Product Name | QOH | Qty | Recieved | Balance | Yield/Reci.. | Units
# The screen reader often drops a lone "0" (that run read "117 117" for Qty 117, Recieved 117,
# Balance 0). By word order alone "25 25" could be Recieved 25 / Balance 0 or Recieved 0 /
# Balance 25, so the numbers are placed under their headers by position instead.
LI_HEADS = (("QOH", r"[QO0][O0]H"), ("Qty", r"Qty"), ("Recieved", r"Rec[ei]{2}ved"), ("Balance", r"Balance"),
            ("Yield", r"Yield.*"))
LI_NUM = r"-?[\d,]+(\.\d+)?"
NUMS = {}   # this run's Link Info numbers of the ticked item (for the result)


def _code_key(s):
    return re.sub(r"[^A-Z0-9]", "", str(s or "").upper()).replace("O", "0")


def link_info_numbers(words, code, note=None):
    """Pure, tested. Link Info's screen words [{"text", "x", "y", "w", "h"}] and the ticked item's
    code -> {"Qty": 25.0, "Recieved": .., "Balance": 25.0} as PACT shows them on that item's row. PACT writes
    a number at the LEFT edge of its column and the header in the MIDDLE, so a number belongs to
    the first header whose middle is right of the number's left edge (and left of it: the header
    before). A column whose number was not read is left out; {} when the headers or the row are
    not found.
    The headers are the ones on QOH's line (the lower grid has a Qty of its own). QOH, Recieved and
    Balance must be read. The short word "Qty" was not read on 2026-12-14 08:42 UTC: its column is
    the one between QOH and Recieved, so its header is then placed half-way between those two
    (said in `note`); the caller's check Qty = Recieved + Balance still has to hold."""
    words = [wd for wd in words or () if str(wd.get("text") or "").strip()]
    mid = lambda wd: wd["x"] + wd["w"] / 2.0
    rx = dict(LI_HEADS)
    qoh = [wd for wd in words if re.fullmatch(rx["QOH"], wd["text"].strip(), re.I)]
    if not qoh:
        return {}   # QOH's header is the left limit of the Qty column: without it a number of the name could pass as Qty
    qoh = min(qoh, key=lambda wd: wd["y"])                  # the upper grid's header line
    on_line = lambda name: next((wd for wd in sorted(words, key=lambda wd: wd["x"]) if abs(wd["y"] - qoh["y"]) < 10
                                 and wd["x"] > qoh["x"] and re.fullmatch(rx[name], wd["text"].strip(), re.I)), None)
    rec, bal, qty, yld = on_line("Recieved"), on_line("Balance"), on_line("Qty"), on_line("Yield")
    if not (rec and bal and mid(qoh) < mid(rec) < mid(bal)):
        return {}
    if qty and not (mid(qoh) < mid(qty) < mid(rec)):
        return {}
    if not qty and note is not None:
        note.append("the header 'Qty' was not read: its column is taken as the one between QOH and Recieved")
    heads = [("QOH", mid(qoh), qoh["y"]), ("Qty", mid(qty) if qty else (mid(qoh) + mid(rec)) / 2.0, qoh["y"]),
             ("Recieved", mid(rec), rec["y"]), ("Balance", mid(bal), bal["y"])]
    if yld and mid(yld) > mid(bal):
        heads.append(("Yield", mid(yld), yld["y"]))
    head_y = max(y for _, _, y in heads)
    rows = [wd for wd in words if wd["y"] > head_y and _code_key(wd["text"]) == _code_key(code)]
    if not rows:
        return {}
    row = min(rows, key=lambda wd: wd["y"])                 # the upper grid's row (Add Rows copies it below)
    cy = row["y"] + row["h"] / 2.0
    heads.sort(key=lambda h: h[1])
    out = {}
    for wd in sorted(words, key=lambda wd: wd["x"]):
        t = wd["text"].strip()
        if abs(wd["y"] + wd["h"] / 2.0 - cy) >= 8 or wd["x"] <= row["x"] or not re.fullmatch(LI_NUM, t):
            continue
        before = None
        for name, mid, _ in heads:
            if wd["x"] <= mid:
                if (before is None or wd["x"] > before) and name not in out:
                    out[name] = float(t.replace(",", ""))
                break
            before = mid
    out.pop("Yield", None)
    out.pop("QOH", None)   # only a limit here: a number inside the product name can land under it
    return out


def sp_used_up(nums):
    """Pure, tested. Link Info numbers of the ticked item -> (qty, received) as text when PACT has
    nothing left to receive, None when a balance is left. An unread Recieved or Balance counts as 0
    only when the numbers then add up (Qty = Recieved + Balance); anything else stops: no guess."""
    qty = (nums or {}).get("Qty")
    if qty is None or qty <= 0:
        raise Stop("Link Info: the item's Qty / Recieved / Balance were not read from the screen (%s); "
                   "nothing brought into a draft, nothing saved" % json.dumps(nums or {}))
    rec, bal = nums.get("Recieved") or 0.0, nums.get("Balance") or 0.0
    if abs(rec + bal - qty) > 1e-6:
        # 22 Dec: "9.0000" read as 90000 (the dot lost; PACT shows 4 decimals). Taken /10000 only when the
        # numbers then add up exactly; any other mismatch still stops.
        fix = sorted({(r, b) for r in (rec, rec / 1e4) for b in (bal, bal / 1e4) if abs(r + b - qty) <= 1e-6})   # 1 Jan DASH-SP-1398: Recieved 0 = 0/10000, one pair not two
        if len(fix) == 1:
            rec, bal = fix[0]
    if abs(rec + bal - qty) > 1e-6 and not (bal == 0 and rec > qty):
        raise Stop("Link Info numbers do not add up (Qty %g, Recieved %g, Balance %g); nothing brought into a "
                   "draft, nothing saved" % (qty, rec, bal))
    return ("%g" % qty, "%g" % rec) if bal <= 0 else None


def numbers_note(nums):
    """Pure, tested. {"Qty": 25, "Balance": 25} -> "PACT shows Qty 25, received 0, balance 25"."""
    if not nums or nums.get("Qty") is None:
        return "PACT's Qty / received / balance not read"
    return "PACT shows Qty %g, received %g, balance %g" % (nums["Qty"], nums.get("Recieved") or 0, nums.get("Balance") or 0)


def line_from_cells(heads, cells):
    """Pure, tested. Column headers [(left, name)] and one grid row's cells [(left, text)] ->
    {column: text} for the filled cells. A cell belongs to the header that starts at the same x;
    PACT's hidden cells (no place on screen) and empty cells are left out."""
    named = [(hx, _one_line(t)) for hx, t in heads or () if _one_line(t)]
    out = {}
    for x, text in cells or ():
        text = _one_line(text)
        name = next((t for hx, t in named if abs(hx - x) <= 2), None)
        if text and name and name not in out:
            out[name] = text
    return out


HEAD_LABELS = ("Doc Date", "Narration", "Batch Allocation", "Location", "MaterialCost", "OverHeadCost",
               "TotalCost", "TotalPrecQty", "UnitCost", "TotalRecQty")


def head_values(labels, boxes):
    """Pure, tested. The form's labels [(text, left, top, right, bottom)] and its boxes
    [(kind, value, left, top)] -> {label: value of the box right below it}. "" = the box is there
    and empty. PACT's inner type names (System.Data..., PACT.COMMON...) are not values."""
    out = {}
    for text, L, T, R, B in labels or ():
        name = re.sub(r"\s*\*$", "", _one_line(text))
        if name not in HEAD_LABELS or name in out:
            continue
        near = [(kind, _one_line(v)) for kind, v, l, t in boxes or () if abs(l - L) < 25 and B - 5 <= t <= B + 40]
        if not near:
            continue
        real = [(k, v) for k, v in near if v and not re.match(r"(System|PACT)\.", v)]
        out[name] = ([v for k, v in real if k == "Edit"] or [v for _, v in real] or [""])[0]
    return out


NOTE_COLS = ("Product Code", "Stages", "Units", "Qty", "ManualBatch", "BatchNo", "Mfg.Date", "Exp.Date",
             "Warehouse", "UnitPrice")


def draft_note(draft):
    """Pure, tested. What a job test read from the draft -> one line for the result."""
    draft = draft or {}
    line = draft.get("line") or {}
    if not line:
        return "the line was not read from the draft"
    parts = []
    filled = ["%s %s" % (c, line[c]) for c in NOTE_COLS if line.get(c)]
    if filled:
        parts.append("PACT filled: " + ", ".join(filled))
    empty = [c for c in NOTE_COLS if not line.get(c)]
    if empty:
        parts.append("left empty: " + ", ".join(empty))
    head = draft.get("head") or {}
    if "Batch Allocation" in head:
        parts.append("Batch Allocation box: %s" % (head["Batch Allocation"] or "empty"))
    if draft.get("pop_up"):
        parts.append("a pop-up came after Ok and was closed without Ok / Save: %s" % str(draft["pop_up"])[:80])
    return "; ".join(parts)


# ---------------------------------------------------------------- the voucher's own fields (owner 2026-12-16): pure helpers (tested)
# Owner 2026-12-16: "Use FG's rules, I'll tell you the warehouse". So, as on the FG receipt:
#   Mfg.Date = the challan date, Exp.Date = Mfg + 364 days (fg_desktop.FG_EXPIRY_DAYS),
#   Batch Allocation = "Batch N" of the job, lot no (ManualBatch) in PACT's FG form
#   <alias code>/<DDMMYY><BB> (e.g. FNO668/11122601), alias = the SSP line's own Product Alias Code.
#   Qty = the challan's cartons (PACT puts the whole balance there by itself).
# Warehouse: the owner names it; until then WAREHOUSE is "" and the field is left as PACT has it
# (a save run refuses to start without it).
SP_EXPIRY_DAYS = 364
# Owner 2026-12-16 "Yes, I'll watch now": ONE real Stock Secondary Packing voucher on job A003770 (<= 2 cartons),
# with the owner watching, as job test step 5 (DASH-SP-95003770BBQQQQ). The queue stays locked (SAVE_READY False,
# no arm file). After it ran (posted or not, once anything was pressed) this file is left so it never runs again.
# The first watched run (13:14 UTC) ended at "Duplicate batch number"; owner "Yes, add a dot" -> one more watched run.
WATCHED_ONCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "SP_WATCHED_VOUCHER_DONE_5")   # 4th (18 Dec 11:50): Post -> Packing Material Consumptions "Batch Number not defined at row 1"   # 3rd (17 Dec 05:12): every lot-window Save & Add "Duplicate" -> staff way   # 2nd run 13:33: Save & Add not found on the 2-dot try
WRITES_SP = []   # what a watched test wrote in PACT (step 4 only)
WAREHOUSE = "Ante cold room warehouse"   # exact PACT name (BatchWise stock report); owner 2026-12-16 (PACT name starts so: "Ante cold room w..." on SSP 4514)


def sp_lot(alias, iso_date, batch):
    """Pure, tested. ("FNO1233", "2026-12-16", 1) -> "FNO1233/16122601"."""
    a = re.sub(r"\s+", "", str(alias or "")).upper()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(iso_date or ""))
    if not re.fullmatch(r"[A-Z0-9]{3,12}", a):
        raise Stop("lot no: the line's Product Alias Code %r is not a code; nothing typed" % alias)
    if not m or not (isinstance(batch, int) and 1 <= batch <= 99):
        raise Stop("lot no: bad date %r or batch %r; nothing typed" % (iso_date, batch))
    return "%s/%s%s%s%02d" % (a, m.group(3), m.group(2), m.group(1)[2:], batch)


def sp_fill_plan(line, row):
    """Pure, tested. The draft line as PACT filled it + the challan row -> [(column, value)] in the
    order they are typed. Stops when the line is not the job's (no alias) or the qty is more than
    PACT's balance on the line."""
    import datetime as dt
    alias = (line or {}).get("Product Alias Code")
    # Owner 2026-12-16 "Inside pack's date SAME AS PREVIOUS DATE": Mfg = the inside pack's FG date,
    # Exp = Mfg + 364 (as that FG lot). Without an inside lot: the challan date (FG rule).
    date = str(row.get("lot_mfg") or row.get("challan_date") or row.get("production_date") or "")
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", date)
    if not m:
        raise Stop("challan date %r is not a date; nothing typed" % date)
    d = dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    qty = float(row["qty"])
    bal = _num((line or {}).get("Qty"))
    if bal is not None and qty > bal + 1e-9:
        raise Stop("challan %g cartons is more than PACT's balance %g on the line; nothing typed" % (qty, bal))
    f = lambda x: x.strftime("%d/%m/%Y")
    if not str(alias or "").strip():
        raise Stop("draft line has no Product Alias Code: not the job's line; nothing typed")
    lot = row.get("inside_lot")
    if lot:
        lot = str(lot) + "." * int(row.get("lot_dots") or 0)
    if not lot:   # owner 2026-12-16: never a made-up lot
        raise Stop("no Batch No from the FG receipt of the product inside: no lot typed, stopped, nothing saved")
    plan = [("Qty", "%g" % qty), ("ManualBatch", lot),
            ("Mfg.Date", f(d)), ("Exp.Date", f(d + dt.timedelta(days=SP_EXPIRY_DAYS)))]
    if WAREHOUSE:
        plan.append(("Warehouse", WAREHOUSE))
    return plan


DATE_IN_NAME = re.compile(r"(\d{2})-(\d{2})-(\d{4})")


WATCHED_JOBS = {"003770", "003969"}   # owner 2026-12-18 "Yes, run it with Aloo Sabji, I'll watch": A003969 (no PMC window)


def _words(t):   # "Created by AI - TOMATO ..." (FG jobs the dashboard made) -> the job's own words
    t = re.sub(r"^\s*created\s+by\s+ai\s*-\s*", "", str(t or ""), flags=re.I)
    return [w for w in re.split(r"[^A-Z]+", t.upper()) if w]


FG_MAP_FILE = "_robot/sp/fg-map.json"   # written by the dashboard (/api/sp-fg-map, src/lib/sp-fg-map.ts)


def fg_pick(data, carton_job, batch):
    """Pure, tested. Owner 2026-12-28 ("manual mapping of fg if it is not autofetch"): the FG receipt staff chose on
    the Secondary page for this carton job + batch, from fg-map.json -> {"fg_job", "fg_batch"} or None. The key is the
    carton job name (trimmed, one space, upper case) + "|" + batch, as the dashboard writes it. A pick that names a
    carton job, or has no job / batch, is no pick."""
    if not isinstance(data, dict):
        return None
    key = "%s|%d" % (re.sub(r"\s+", " ", str(carton_job or "").strip()).upper(), int(batch or 0))
    p = data.get(key)
    if not isinstance(p, dict):
        return None
    job = re.sub(r"\s+", " ", str(p.get("fg_job") or "").strip())
    try:
        b = int(p.get("fg_batch") or 0)
    except (TypeError, ValueError):
        return None
    if not job or b < 1 or re.search(r"CARTON|SECOND", job.upper()):
        return None
    return {"fg_job": job, "fg_batch": b}


def inside_lot(carton_job, batch, fg_rows, pick=None):
    """Pure, tested. Owner 2026-12-16 step 1 (read from PACT's own data): staff give a carton the FG lot
    of the packs INSIDE it (SSP 4514: Egg Curry carton -> FNO827/12122601 = FGRN 8619 Egg Curry 1 Kg,
    12 Dec, Batch 1). Carton job name + batch + FG receipt rows (pact_fg_receipts) -> (lot, row).
    The inside job: same date in its name, same batch, its name starts with the carton name's first
    three words, NOT a carton job. Exactly one FG product, else Stop. Lot = alias (FG->FN) / DDMMYY + batch."""
    m = DATE_IN_NAME.search(str(carton_job or ""))
    if not m:
        raise Stop("carton job name has no date (dd-mm-yyyy): inside FG lot not found; nothing typed")
    date = m.group(0)
    key = _words(carton_job)[:3]
    hits = []
    one = lambda t: re.sub(r"\s+", " ", str(t or "").strip())
    for r in fg_rows or ():
        name = str(r.get("job_name") or "")
        if re.search(r"CARTON|SECOND", name.upper()):
            continue
        if pick:   # owner 2026-12-28: the FG receipt chosen by hand on the Secondary page, exactly that job + batch;
            # only WHICH receipt is chosen: its Batch No below is still read from PACT, never typed or made up
            if one(name) == one(pick.get("fg_job")) and int(r.get("batch_no") or 0) == int(pick.get("fg_batch") or 0):
                hits.append(r)
            continue
        if date not in name or int(r.get("batch_no") or 0) != int(batch):
            continue
        if _words(name)[:3] == key:
            hits.append(r)
    codes = sorted({str(h.get("product_code") or "").upper() for h in hits})
    if len(codes) != 1:
        if pick:
            raise Stop("the FG receipt chosen by hand for %r batch %s (%s, batch %s): %d FG product(s) found in PACT's FG "
                       "receipts (%s); nothing typed" % (str(carton_job)[:60], batch, str(pick.get("fg_job"))[:60],
                                                        pick.get("fg_batch"), len(codes), ", ".join(codes) or "none"))
        raise Stop("inside FG lot for %r batch %s: %d FG product(s) found (%s); nothing typed"
                   % (str(carton_job)[:60], batch, len(codes), ", ".join(codes) or "none"))
    code = codes[0]
    hit = hits[0]
    # Owner 2026-12-16: "use the same Batch No as the FG receipt of that product. Never create or guess a
    # new lot. Stop and show the reason if it does not match." So the lot is ONLY the Batch No read from
    # that FG receipt; no lot is ever built from the code and the date.
    lots = [str(x.get("lot") if isinstance(x, dict) else x).strip() for x in (hit.get("lots") or ())]
    if hit.get("lot"):
        lots.append(str(hit["lot"]).strip())
    lots = sorted({x for x in lots if x and x not in ("-", "None")})
    docs = ", ".join(str(e.get("doc")) for e in hit.get("entries") or ()) or "?"
    if len(lots) != 1:
        miss = Stop("Batch No of the FG receipt of %s (%s, %s, batch %s) %s: no lot typed, stopped, nothing saved"
                    % (code, hit.get("product_name") or "", docs, batch,
                       "is not in PACT's BatchWise stock (not synced yet, or none left) and the FG robot's own "
                       "report of that receipt has no Batch No for it" if not lots
                       else "is not one: %s" % ", ".join(lots)))
        miss.no_lot = not lots   # only this stop may be answered by a fresh stock list (see fresh_lot_or_stop)
        raise miss
    mfgs = {stock_date(x.get("mfg")) for x in hit.get("stock") or () if str(x.get("batch") or "").strip() == lots[0]}
    mfgs.discard(None)
    if len(mfgs) > 1:
        raise Stop("FG receipt Batch No %s has more than one Mfg date in PACT (%s): stopped, nothing saved" % (lots[0], sorted(mfgs)))
    return lots[0], hit, (mfgs.pop() if mfgs else "%s-%s-%s" % (m.group(3), m.group(2), m.group(1)))


MON = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}


def stock_date(t):
    """Pure, tested. BatchWise stock dates "07/Dec/2026" (or 07/12/2026) -> "2026-12-07", else None."""
    m = re.match(r"^\s*(\d{1,2})[/-]([A-Za-z]{3}|\d{1,2})[/-](\d{4})", str(t or ""))
    if not m:
        return None
    mo = MON.get(m.group(2).lower()) if m.group(2).isalpha() else int(m.group(2))
    return "%s-%02d-%02d" % (m.group(3), mo, int(m.group(1))) if mo else None


def add_stock_lots(fg_rows, stock):
    """Pure, tested. The real Batch No of each FG receipt from PACT's BatchWise Stock Analysis
    (inventory_snapshots, synced from PACT): stock lines of the same product AND the same FGRN voucher.
    Owner 2026-12-16: the lot is never made up, so a receipt without such a line gets no lot."""
    by = {}
    for x in stock or ():
        k = (str(x.get("code") or "").strip().upper(), str(x.get("doc") or "").strip().upper())
        by.setdefault(k, []).append(x)
    for r in fg_rows or ():
        code = str(r.get("product_code") or "").strip().upper()
        hits = [x for e in r.get("entries") or () for x in by.get((code, str(e.get("doc") or "").strip().upper()), ())]
        r["lots"] = sorted({str(x.get("batch") or "").strip() for x in hits} - {"", "-", "\u2014"})
        r["stock"] = [{k: x.get(k) for k in ("batch", "doc", "mfg", "exp", "warehouse")} for x in hits][:6]
    return fg_rows


def report_lot(report, code, dates, batch):
    """Pure, tested. Owner 2026-12-26 ("the batch is not created by robot and entry failed"): the stock list had not
    been synced since 12:38, so every carton of a product received after that stopped with "not in PACT's BatchWise
    stock". The FG robot itself keeps the Batch No it made in PACT in its run report (writes: "lot <no>", "post").
    report = that report.json, code = the FG product code (exact, from PACT), dates = ISO dates the lot may carry (the
    job's date, the receipt's date), batch = the job batch. -> the lot spelled with the exact code, else None.
    The report's lot is a screen read (O/0 alike), so it only counts when it reads as <code>/<DDMMYY><BB> (or with
    FN for FG, PACT's alias); nothing is made up: no report, no "post", another number -> None (the run stops)."""
    code = re.sub(r"\s+", "", str(code or "")).upper()
    writes = [str(x) for x in (report or {}).get("writes") or ()]
    if "post" not in writes or not re.fullmatch(r"F[GN][A-Z0-9]{1,10}", code):
        return None
    fold = lambda t: re.sub(r"[\s.]+", "", str(t or "").upper()).translate(str.maketrans("OCDQIL|", "0000111"))
    seen = {fold(x[4:].split(" qty ")[0]) for x in writes if x.startswith("lot ")} - {""}
    if len(seen) != 1:
        return None
    got = seen.pop()
    try:
        bb = "%02d" % int(batch)
    except (TypeError, ValueError):
        return None
    for d in dates or ():
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(d or ""))
        if not m:
            continue
        tail = "%s%s%s%s" % (m.group(3), m.group(2), m.group(1)[2:], bb)
        for head in (code, ("FN" if code[:2] == "FG" else "FG") + code[2:]):
            if fold(head + "/" + tail) == got:
                return "%s/%s" % (head, tail)
    return None


def inside_rows(carton_job, batch, fg_rows):
    """Pure, tested. The FG receipt rows of the packs inside a carton job (inside_lot's own rule)."""
    m = DATE_IN_NAME.search(str(carton_job or ""))
    if not m:
        return []
    key = _words(carton_job)[:3]
    out = []
    for r in fg_rows or ():
        name = str(r.get("job_name") or "")
        if m.group(0) not in name or re.search(r"CARTON|SECOND", name.upper()):
            continue
        try:
            same = int(r.get("batch_no") or 0) == int(batch)
        except (TypeError, ValueError):
            same = False
        if same and _words(name)[:3] == key:
            out.append(r)
    return out


def report_lots(js, carton_job, batch, fg_rows, log, read=None):
    """The inside packs' FG receipts that PACT's synced stock list does not show yet: their Batch No from the FG
    robot's run report of that very receipt (fg_pact_queue row with the same FGRN number, done). Read only."""
    from urllib.parse import quote
    if read is None:
        import fg_desktop as FD
        read = lambda ref: FD.report_json(js, ref)
    dm = DATE_IN_NAME.search(str(carton_job or ""))
    for r in inside_rows(carton_job, batch, fg_rows):
        if r.get("lots") or r.get("lot"):
            continue
        found, rows, dates = {}, {}, ["%s-%s-%s" % (dm.group(3), dm.group(2), dm.group(1))] if dm else []
        for e in r.get("entries") or ():
            dates.append(str(e.get("date") or ""))
            num = re.sub(r"^FGRN-", "", str(e.get("doc") or "").strip().upper())
            if re.fullmatch(r"[0-9]{2}-[0-9]{2}/[0-9]+", num):
                for q in js.sb("GET", "fg_pact_queue?select=ref,batch,status&status=eq.done&pact_doc=eq.%s" % quote(num, safe="")) or []:
                    rows[str(q.get("ref") or "")] = q
        # 26 Dec: Aloo Samosa's latest receipt (DASH-FG-883) left no report; an earlier receipt of the SAME job and
        # batch carries the same Batch No, so the job's other posted receipts are asked too. All must agree.
        if r.get("job_name"):
            for q in js.sb("GET", "fg_pact_queue?select=ref,batch,status&status=eq.done&pact_doc=not.is.null&job_name=eq.%s"
                           % quote(str(r["job_name"]), safe="")) or []:
                rows[str(q.get("ref") or "")] = q
        for ref, q in sorted(rows.items()):
            try:
                same = int(q.get("batch") or 0) == int(batch)
            except (TypeError, ValueError):
                same = False
            if not same or not re.fullmatch(r"DASH-FG-\d+", ref):
                continue
            lot = report_lot(read(ref), r.get("product_code"), dates, batch)
            log("FG receipt of %s batch %s is not in the synced stock list; the FG robot's report of %s gives lot %s"
                % (r.get("product_code"), batch, ref, lot))
            if lot:
                found[lot] = ref
        if len(found) == 1:
            r["lots"] = list(found)
            r["lot_from"] = "FG robot's run report %s (PACT's stock list not synced yet)" % list(found.values())[0]
    return fg_rows


PM_WAREHOUSE = "De-Canting Area"   # PACT's Packing Material Consumptions window after Post takes the inside packs from here
DECANT_FRESH_S = 30 * 60           # a stock sync this recent may stop a run before PACT is touched


def decanting_stock(stock, code, lot):
    """Pure, tested. BatchWise stock lines -> {"qty": inside packs of this product + lot in De-Canting Area,
    "elsewhere": {warehouse: qty}} (owner 2026-12-19: staff move the inside packs to De-Canting Area before
    Secondary; without that PACT says 'Batch Number not defined at row 1' and does not post)."""
    code, lot = str(code or "").strip().upper(), str(lot or "").strip().upper()
    out = {"qty": 0.0, "elsewhere": {}}
    for x in stock or ():
        if str(x.get("code") or "").strip().upper() != code or str(x.get("batch") or "").strip().upper() != lot:
            continue
        q, wh = _num(x.get("qty")) or 0.0, str(x.get("warehouse") or "").strip()
        if wh.lower() == PM_WAREHOUSE.lower():
            out["qty"] += q
        else:
            out["elsewhere"][wh] = out["elsewhere"].get(wh, 0.0) + q
    return out


def decanting_reason(d, name, lot, synced_at):
    """Pure, tested. The line shown to staff when the inside packs are not in De-Canting Area, else None."""
    if not d or d.get("qty", 0) > 0:
        return None
    where = ", ".join("%s (%s)" % (w, ("%f" % q).rstrip("0").rstrip(".")) for w, q in sorted(d.get("elsewhere", {}).items())) or "no stock found"
    return ("inside packs not transferred to %s yet: %s lot %s has no stock there in PACT (stock read %s; it is in: %s). "
            "Transfer them in PACT first" % (PM_WAREHOUSE, name or "the inside product", lot, str(synced_at)[:16], where))


def sync_age_s(synced_at, now_ts):
    """Pure, tested. Seconds since a snapshot's synced_at (ISO), or None when it cannot be read."""
    import datetime as _dt
    try:
        return now_ts - _dt.datetime.fromisoformat(str(synced_at).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


# ---------------------------------------------------------------- a fresh stock list after a miss
# Owner 2026-12-26 ("Build step 2"): PACT's stock list (inventory_snapshots) is copied from PACT only when someone
# presses the Inventory sync on the main dashboard, mostly in the morning; cartons entered later stopped with "not in
# PACT's BatchWise stock" (10 of 35 challans in a week). After such a miss the robot now asks for ONE copy itself:
# the SAME pact_jobs row that button makes (src/app/api/sync-inventory), run by the always-on AWS worker
# (scripts/sync-inventory.js, about 30 s). It waits for it WITHOUT touching PACT, looks again, and then
#   - lot found  -> the challan goes back to pending and the watcher starts it again at once (Later). It is NOT posted
#                   in the run that waited: a posting run takes 335-407 s of the box's 420 s (DASH-SP-862, -615), so a
#                   wait in front of it would get the run killed in the middle of PACT;
#   - not found, no list came, the sync failed -> stops exactly as before, with what was tried added to the reason.
# Nothing else changes: a challan whose lot is found the first time never reaches this code.

class Later(Stop):
    """Not a failure: the challan goes back to pending and runs again in a fresh run (nothing was done in PACT)."""


STOCK_OFF_FILE = "SP_STOCK_ASK_OFF"   # this file beside the robot = it never asks for a stock sync (as before 26 Dec)
STOCK_WAIT_S = 100     # s the run waits for the fresh list (17 syncs on 26 Dec: 23-119 s, median 32 s)
STOCK_POLL_S = 5
STOCK_FRESH_S = 180    # a list this young is not asked for again (Retry pressed many times = one sync, not many)
STOCK_NOTE = "PACT stock list refreshed"   # note of a challan sent back to pending; such a challan never asks twice
STOCK_JOB = "sync:inventory"


def _ts(iso):
    import datetime as _dt
    try:
        return _dt.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def stock_ask_refusal(asked_before, switched_off, age_s):
    """Pure, tested. Why the robot does NOT ask for a fresh stock list after a miss, or None (= it asks)."""
    if switched_off:
        return "asking for a fresh stock list is switched off on the robot box"
    if asked_before:
        return "a fresh stock list was already read for this challan"
    if age_s is not None and 0 <= age_s < STOCK_FRESH_S:
        return "the stock list was read from PACT only %d s ago" % age_s
    return None


def stock_at(js):
    """synced_at of the newest ok stock snapshot whose lines carry "doc" (the FGRN voucher), else None."""
    probe = js.sb("GET", "inventory_snapshots?select=synced_at,probe:data->0&status=eq.ok&order=synced_at.desc&limit=8") or []
    return next((p.get("synced_at") for p in probe if isinstance(p.get("probe"), dict) and "doc" in p["probe"]), None)


def ask_stock_sync(js, log):
    """One stock sync for the AWS worker, the same row the dashboard's Inventory sync button makes. Never a second
    one while one is queued or running (the worker's own rule). -> that job's id."""
    from urllib.parse import quote
    import uuid
    pend = js.sb("GET", "pact_jobs?select=id,status&invoice=eq.%s&status=in.(queued,processing)&order=created_at.desc&limit=1"
                 % quote(STOCK_JOB, safe="")) or []
    if pend:
        log("a stock sync is already %s (%s): waiting for that one" % (pend[0].get("status"), pend[0].get("id")))
        return str(pend[0].get("id"))
    jid = str(uuid.uuid4())
    js.sb("POST", "pact_jobs", body={"id": jid, "invoice": STOCK_JOB, "status": "queued", "dry_run": False,
                                     "payload": {"__sync": "inventory"}}, headers={"Prefer": "return=minimal"})
    log("asked the AWS worker for a fresh PACT stock list (pact_jobs %s)" % jid)
    return jid


def wait_stock_sync(js, jid, had_at, log, sleep=time.sleep, clock=time.time):
    """Waits for a stock snapshot newer than had_at; PACT is not touched. -> (its synced_at, None) or (None, why not).
    A sync that fails at PACT's login (2 of 17 on 26 Dec) is asked for once more while there is time."""
    from urllib.parse import quote
    t0, had, asks = clock(), _ts(had_at) or 0, 1
    while clock() - t0 < STOCK_WAIT_S:
        sleep(STOCK_POLL_S)
        at = stock_at(js)
        if at and (_ts(at) or 0) > had:
            log("fresh PACT stock list synced at %s (%d s after asking)" % (at, clock() - t0))
            return at, None
        job = (js.sb("GET", "pact_jobs?select=status,error&id=eq.%s" % quote(str(jid), safe="")) or [{}])[0]
        if job.get("status") == "failed":
            why = "the stock sync from PACT failed (%s)" % str(job.get("error") or "no reason given")[:120]
            if asks >= 2 or clock() - t0 > STOCK_WAIT_S - 45:
                return None, why
            log("%s: asked once more" % why)
            jid, asks = ask_stock_sync(js, log), asks + 1
    return None, "no fresh stock list came from PACT in %d s" % STOCK_WAIT_S


def release_row(js, row, note):
    """processing -> pending (only while still processing): the watcher starts the challan again in a fresh run."""
    js.sb("PATCH", "%s?id=eq.%d&status=eq.processing" % (QUEUE, int(row["id"])),
          body={"status": "pending", "note": str(note or "")[:900], "updated_at": now_iso()})


def _num(s):
    try:
        return float(str(s).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def cell_shows(col, shown, want):
    """Pure, tested. Does the read-back cell show what was typed? Dates by their digits (PACT may
    show 16/12/2026 or 16-12-2026 or with a time), numbers by value, text exactly (case / spaces aside)."""
    if col.endswith("Date"):
        a = re.sub(r"\D", "", str(shown or ""))
        return re.sub(r"\D", "", want) in a
    if col == "Qty":
        a = _num(shown)
        return a is not None and abs(a - float(want)) < 1e-6
    return re.sub(r"\s+", "", str(shown or "")).upper() == re.sub(r"\s+", "", want).upper()


def split_lines(lines, gap=30):
    """Pure, tested. OCR lines cut where the words are far apart: the lot window's "Batch Number *"
    and "Manufactury Date *" sit on one row and were read as ONE line (16 Dec 09:18), so a label
    looked for at the start of a line was not found. Each part keeps x, y, w, h, text, words."""
    out = []
    for l in lines or ():
        ws = sorted(l.get("words") or (), key=lambda wd: wd["x"])
        if not ws:
            out.append(l)
            continue
        part = [ws[0]]
        for wd in ws[1:]:
            if wd["x"] - (part[-1]["x"] + part[-1]["w"]) > gap:
                out.append(_part(part)); part = [wd]
            else:
                part.append(wd)
        out.append(_part(part))
    return out


def _part(ws):
    x = min(w["x"] for w in ws); y = min(w["y"] for w in ws)
    return {"text": " ".join(w["text"] for w in ws), "x": x, "y": y,
            "w": max(w["x"] + w["w"] for w in ws) - x, "h": max(w["y"] + w["h"] for w in ws) - y, "words": list(ws)}


def batch_box_label(lines):
    """Pure, tested. The lot window's "Batch Number *" BOX label (the top one: the search drop-down
    and the grid header say "Batch Number" too, lower down), else None."""
    c = [l for l in lines or () if re.match(r"^\s*Batch\s*Number\s*\*", str(l.get("text") or ""), re.I)]
    if not c:
        c = [l for l in lines or () if re.fullmatch(r"\s*Batch\s*Number\s*", str(l.get("text") or ""), re.I)]
    return min(c, key=lambda l: l["y"]) if c else None


def lot_seen(text, want):
    """Pure, tested. Does a screen read of the Batch Number box show the lot no? (O/0, I/1 alike.)"""
    look = lambda t: re.sub(r"[\s.]+", "", str(t or "").upper().translate(str.maketrans("OCDQIL|", "0000111")))
    return bool(text) and bool(want) and look(want) in look(text)


MB_LOOK = str.maketrans("OQDCIL|ZSB3", "00001112588")   # the product code part only: B, 3 and 8 read alike there


def manualbatch_shows(text, want):
    """Pure, tested. The line's ManualBatch cell right after the robot pasted the lot into it: does the screen read
    show that lot? As lot_seen, or (1 Jan DASH-SP-1418: F1B048/31122601 was read "Fl 3048/31122601", 1 as l and B as
    3) the same date + batch digits after "/" and a code before it of the same length that is the wanted one once
    look-alike characters are read alike (O Q D C = 0, I L | = 1, Z = 2, S = 5, B 3 = 8). The digits after "/"
    are never read loosely, so another day's or another batch's lot does not pass."""
    if lot_seen(text, want):
        return True
    w = re.fullmatch(r"([A-Z0-9]{3,10})/(\d{8})", re.sub(r"[\s.]+", "", str(want or "").upper()))
    if not w:
        return False
    t = re.sub(r"\s+", "", str(text or "").upper())
    basic = str.maketrans("OCDQIL|", "0000111")
    for m in re.finditer(r"(?=([A-Z0-9|]{%d})/([0-9OCDQIL|]{8})(?![0-9]))" % len(w.group(1)), t):
        if m.group(2).translate(basic) == w.group(2) and m.group(1).translate(MB_LOOK) == w.group(1).translate(MB_LOOK):
            return True
    return False


def lot_box_shows(text, want):
    """Pure, tested. The greyed lot window box (faint for OCR) shows the lot: exact (O/0 alike), or the
    same date+batch part after "/" and a code before it that starts as the wanted one (FN..., or FG...: 26 Dec
    DASH-SP-891, the box showed FGO834/26122601. and was read as "FGC834/26122601.", so the run stopped)."""
    if lot_seen(text, want):
        return True
    m = re.search(r"([A-Z0-9]{3,10})\s*/\s*(\d{8})", str(text or "").upper())
    w = re.search(r"/(\d{8})\.*$", str(want or "").strip())   # the wanted lot may carry dots (owner: add a dot)
    head = re.sub(r"\s+", "", str(want or "")).upper()[:2]
    return bool(m and w and m.group(2) == w.group(1) and head in ("FN", "FG") and m.group(1).startswith(head))


def lot_dates_open(lines):
    """Pure, tested. True when the lot window shows its date BOX labels ("Manufactury Date"), not
    only the grid's cut header "Manufactu..." (seen 2026-12-16: Add Batch folded)."""
    return any(re.match(r"^\s*Manufactury\s*Date", str(l.get("text") or ""), re.I) for l in lines or ())


CODE_WORD = re.compile(r"^[A-Z][A-Z0-9]{1,4}\d{2,}$")


def row1_from_ocr(lines):
    """Pure, tested. Screen OCR lines of the SSP form -> {"alias": (text, x, y), "qty": (text, x, y)}
    for grid line 1, from the header words "Alias" and "Qty" (one screen read in place of the
    UIA read of every column, which took 96 s on 2026-12-16). Missing parts are left out."""
    words = [wd for l in lines or () for wd in l.get("words") or ()]
    al = [wd for wd in words if wd["text"].strip() == "Alias"]
    if not al:
        return {}
    hy, hh = al[0]["y"], al[0]["h"]
    head = [wd for wd in words if abs(wd["y"] - hy) < 8]
    band = sorted([wd for wd in words if hy + hh + 2 < wd["y"] < hy + hh + 34], key=lambda wd: wd["x"])
    out = {}
    codes = [wd for wd in band if CODE_WORD.match(wd["text"].strip().upper())]
    if codes:
        c = codes[0]
        out["alias"] = (c["text"].strip(), c["x"] + c["w"] / 2, c["y"] + c["h"] / 2)
    mh = next((wd for wd in head if re.fullmatch(r"Manual\s*Batch|ManualBatch", wd["text"].strip(), re.I)), None)
    if mh and band:
        ry = sum(wd["y"] + wd["h"] / 2 for wd in band) / len(band)
        out["manual"] = ("", mh["x"] + mh["w"] / 2, ry)
    nm = next((wd for wd in head if wd["text"].strip() == "Name"), None)   # the "Name" of "Product Name"
    nh = nm and max((wd for wd in head if wd["text"].strip() == "Product" and wd["x"] < nm["x"]),
                    key=lambda wd: wd["x"], default=None)
    if nh and band:   # "Product Name" (read-only cell): a safe place to click to leave an edited cell
        ry = sum(wd["y"] + wd["h"] / 2 for wd in band) / len(band)
        out["name"] = ("", nh["x"] + 40, ry)
    od = next((wd for wd in head if wd["text"].strip() == "Order"), None)   # "Production Order" (not "Production Batch")
    if od and band:
        ry = sum(wd["y"] + wd["h"] / 2 for wd in band) / len(band)
        out["order"] = ("", od["x"] + od["w"] / 2 - 25, ry)
    wh = next((wd for wd in head if wd["text"].strip() == "Warehouse"), None)
    if wh and band:
        ry = sum(wd["y"] + wd["h"] / 2 for wd in band) / len(band)
        out["warehouse"] = ("", wh["x"] + wh["w"] / 2, ry)
    qh = next((wd for wd in head if wd["text"].strip() == "Qty"), None)
    if qh:
        cx = qh["x"] + qh["w"] / 2
        nums = [wd for wd in band if re.fullmatch(r"[\d,]+(\.\d+)?", wd["text"].strip()) and abs(wd["x"] + wd["w"] / 2 - cx) < 80]
        if nums:
            n = min(nums, key=lambda wd: abs(wd["x"] + wd["w"] / 2 - cx))
            out["qty"] = (n["text"].strip(), n["x"] + n["w"] / 2, n["y"] + n["h"] / 2)
    return out


def warehouse_hit(lines, want=None):
    """Pure, tested. OCR lines of the Warehouse drop list -> the one line whose text starts with the
    owner's warehouse (case and spaces ignored), else None. Two different such names -> None."""
    key = re.sub(r"\s+", "", str(want or WAREHOUSE).lower())
    hits = [l for l in lines or () if key and re.sub(r"\s+", "", str(l.get("text") or "").lower()).startswith(key)]
    names = {re.sub(r"\s+", " ", l["text"].strip().lower()) for l in hits}
    return hits[0] if len(names) == 1 else None


def warehouse_shows(text, want=None):
    """Pure, tested. The Warehouse cell read shows the owner's warehouse (cut names "Ante cold room w..." too)."""
    key = re.sub(r"\s+", "", str(want or WAREHOUSE).lower())
    # 18 Dec 11:44: the cell read "2.9320 Ante cold roc" (last letter cut by the column edge): the name's first 10
    # letters ("antecoldro") are enough to tell it from every other warehouse in PACT's list
    return bool(key) and key[:10] in re.sub(r"\s+", "", str(text or "").lower())


def fill_note(fill):
    """Pure, tested. A step-3 fill result -> one line."""
    fill = fill or {}
    ok = [c for c, v in (fill.get("cells") or {}).items() if v.get("ok")]
    bad = ["%s (typed %s, PACT shows %r)" % (c, v.get("typed"), v.get("shown"))
           for c, v in (fill.get("cells") or {}).items() if not v.get("ok")]
    parts = ["typed and read back: " + (", ".join(ok) or "none")]
    if bad:
        parts.append("NOT as typed: " + "; ".join(bad))
    if "proposed_lot" in fill:
        parts.append("lot no PACT proposes %s (%s FG rule %s)" % (fill.get("proposed_lot") or "not read",
                     "same as" if fill.get("lot_as_rule") else "differs from", fill.get("expected_lot")))
    if fill.get("save_add_pressed"):
        parts.append("WATCHED Save & Add pressed once; PACT then showed %s; lot window after: %s"
                     % (fill.get("after_save_add"), fill.get("after_lot_read")))
    if fill.get("lot_dates"):
        parts.append("lot dates: " + ", ".join("%s %s" % kv for kv in fill["lot_dates"].items()))
    ba = fill.get("batch_allocation")
    if ba:
        parts.append("Batch Allocation %s" % ba)
    wh = fill.get("warehouse") or {}
    parts.append("Warehouse %s" % (("left as PACT has it (cell shows %r)" % wh.get("shown")) if wh.get("ok") and wh.get("kept")
                                   else ("%s set (cell shows %r)" % (wh.get("picked"), wh.get("shown"))) if wh.get("ok")
                                   else "NOT set (%s; list read %s)" % (wh.get("why") or "cell read differs", wh.get("list"))))
    return "; ".join(parts)


# ---------------------------------------------------------------- look at Stock Secondary Packing: pure helpers (tested)
LOOK_PRESS = ("previous", "barcode")   # the only buttons of the voucher form a look presses
LOOK_LIMIT = 240                        # seconds: the sticker step is not started later than this
PDF_NAME = "ssp-label.pdf"
LOOK_FILE = "ssp-look.json"


def look_may_press(label):
    """Pure, tested. A look presses exactly "Previous" and "Barcode" on the voucher form, nothing else
    (never Save & Barcode, Save, Post, Post & Print, Submit, Approve, Revise, New, Delete)."""
    return re.sub(r"\s+", " ", str(label or "").strip().lower()) in LOOK_PRESS


def is_saved_badge(badge):
    """Pure, tested. The [word] PACT shows next to the form title: a saved voucher is anything read
    that is not Draft. Not read ("") is not a saved voucher: Barcode is then not pressed."""
    b = str(badge or "").strip().lower()
    return bool(b) and b != "draft"


def layout_window(ocr_text):
    """Pure, tested. Screen text of a PACT pop-up -> the Print Layout name when it is PACT's Print
    window (it has a "Print Layout" drop-down), "" when the name is not read, None for any other window."""
    t = str(ocr_text or "")
    m = re.search(r"Print\s*Layout", t, re.I)
    if not m:
        return None
    rest = re.sub(r"\b(OK|0K|Cancel|Close|Print)\b", " ", t[m.end():], flags=re.I)
    return re.sub(r"\s+", " ", re.sub(r"[|:*]+", " ", rest)).strip()[:60]


def search_text(job_name):
    """Pure, tested. What a look pastes into the Pending List Search: the product part of the job
    name (up to the first bracket), so every pending job of that product shows with its balance."""
    s = re.sub(r"\s+", " ", str(job_name or "")).strip()
    head = s.split("(")[0].strip(" -")
    return head if len(head) >= 4 else s


def screen_rows(lines, below=0):
    """Pure, tested. Screen-read cells ({"text","x","y"}) -> one text per screen row under y=below,
    top to bottom, cells left to right, joined with " | "."""
    cells = [l for l in (lines or []) if l.get("y", 0) > below and str(l.get("text") or "").strip()]
    cells.sort(key=lambda l: (l["y"], l["x"]))
    rows = []
    for c in cells:
        if rows and abs(c["y"] - rows[-1]["y"]) < 9:
            rows[-1]["cells"].append(c)
        else:
            rows.append({"y": c["y"], "cells": [c]})
    return [" | ".join(str(c["text"]).strip() for c in sorted(r["cells"], key=lambda c: c["x"])) for r in rows]


def field_list(elements, cap=80):
    """Pure, tested. Recorded elements -> the boxes of the voucher that have an id: what a person
    fills ([{id, type, value}]), for the result line; the full record is in ssp-look.json."""
    out = []
    for e in elements or []:
        if e.get("type") in ("Edit", "ComboBox") and e.get("id"):
            out.append({"id": e["id"], "type": e["type"], "value": str(e.get("value") or e.get("name") or "")[:80]})
            if len(out) >= cap:
                break
    return out


def look_note(look):
    """Pure, tested. One line for the dashboard from what the look found."""
    look = look or {}
    parts = ["look only at PACT's '%s' screen" % (look.get("form_title") or FORMS["ssp"]["title"])]
    s = look.get("search") or {}
    if s.get("error"):
        parts.append("Pending List search not done (%s)" % str(s["error"])[:90])
    elif "rows" in s:
        parts.append("Pending List search '%s': %d row(s)" % (s.get("searched") or "", len(s["rows"])))
    lv = look.get("last") or {}
    if lv.get("doc"):
        parts.append("last saved voucher %s [%s]" % (lv["doc"], lv.get("badge") or "?"))
    elif lv.get("error"):
        parts.append("saved voucher not reached (%s)" % str(lv["error"])[:90])
    st = look.get("sticker") or {}
    if st.get("pages"):
        parts.append("PACT's own sticker (layout '%s') saved as PDF: %d page(s), no paper" % (st.get("layout") or "?", st["pages"]))
    elif st.get("error"):
        parts.append("sticker not seen (%s)" % str(st["error"])[:90])
    elif st.get("layout") is not None:
        parts.append("PACT Print window (layout '%s') closed with Cancel: %s" % (st.get("layout") or "?", st.get("note") or "nothing printed"))
    parts.append("nothing typed into a voucher, nothing saved")
    return "; ".join(parts)


# ---------------------------------------------------------------- look at Stock Secondary Packing: PACT steps

def _help(el):
    try:
        return (el.element_info.element.CurrentHelpText or "").strip()
    except Exception:
        return ""


def _text(el):
    for get in ("window_text", "get_value"):
        try:
            v = getattr(el, get)()
            if v:
                return str(v).strip()
        except Exception:
            pass
    return ""


def open_ssp(w, D, form, nap, log):
    """PRODUCTION ribbon > "Receipts From Production - WIP" drop-down > the form's menu item: the
    same drop-down the FG robot opens its form from (PACT menu map 2026-12-11). -> (tab element, title)."""
    from pywinauto.uia_defines import IUIA
    dll = IUIA().UIA_dll
    before = [tt for _, tt, _ in D.screen_tabs(w)]
    tab = next((t for t in w.descendants(control_type="TabItem")
                if t.element_info.class_name == "RibbonTab" and t.window_text() == "PRODUCTION"), None)
    if tab is None:
        raise Stop("PRODUCTION ribbon tab not found; nothing opened")
    tab.select(); nap(1.5)
    split = next((b for b in w.descendants() if b.element_info.class_name == "RibbonSplitButton"
                  and _help(b) == "Receipts From Production - WIP"), None)
    if split is None:
        raise Stop("ribbon drop-down 'Receipts From Production - WIP' not found; nothing opened")
    split.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
        dll.IUIAutomationExpandCollapsePattern).Expand()
    nap(1.5)
    item = D.wait_until(lambda: next((m for m in w.descendants(control_type="MenuItem")
                                      if m.window_text() == form["menu"]), None), 10)
    if not item:
        D.keys("{ESC}")
        raise Stop("menu item %r not found; nothing opened" % form["menu"])
    try:
        item.invoke()
    except Exception:   # the ribbon menu item has no Invoke pattern on this PACT: click it (as the FG robot)
        r = item.rectangle()
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    got = D.wait_until(lambda: next(((t, title) for t, title, sel in D.screen_tabs(w)
                                     if sel and (title == form["title"] or title not in before)), None), 30)
    if not got:
        raise Stop("the '%s' screen did not open" % form["title"])
    nap(2.5)
    log("screen open: %r" % got[1])
    return got


def record_screen(scope, w, D, X, out_dir, name, log, cap=300):
    """Picture of PACT + its screen text + the screen's elements (boxes with their values)."""
    R = w.rectangle()
    D.shot(os.path.join(out_dir, name + ".jpg"), R)
    ocr = [{"text": l["text"], "x": l["x"], "y": l["y"]} for l in D.ocr_rect(R)]
    try:
        found = scope.descendants()
    except Exception:
        found = [d for d in w.descendants() if not (d.element_info.class_name or "").startswith("Ribbon")]
    els = []
    for d in found:
        e = X.element_row(d)
        if e.get("type") in ("Edit", "ComboBox"):
            for get in ("get_value", "selected_text"):
                try:
                    v = getattr(d, get)()
                    if v not in (None, ""):
                        e["value"] = str(v)[:120]
                        break
                except Exception:
                    pass
        els.append(e)
        if len(els) >= cap:
            break
    log("%s: %d elements, %d screen lines read" % (name, len(els), len(ocr)))
    return {"ocr": ocr, "elements": els}


def close_popups(w, D, log, tries=3):
    """PACT pop-ups closed with Esc, then with their Cancel / Close. Ok / Yes / Save are never pressed.
    True when none is left."""
    for n in range(tries):
        ds = D.dialogs(w)
        if not ds:
            return True
        if n == 0:
            D.keys("{ESC}")
        else:
            c = D.find_text(D.ocr_rect(ds[0].rectangle()), r"Cancel|Close")
            if c:
                log("pop-up closed with %r" % c["text"])
                D.click(*D.center(c))
            else:
                D.keys("{ESC}")
        time.sleep(1.5)
    return not D.dialogs(w)


def search_look(w, form_el, row, D, FD, out_dir, log):
    """The form's Pending List link -> PACT's Search window; the product part of the job name pasted
    (search by name, never scroll), Ctrl+F, rows read. The caller closes the window with Esc / Cancel:
    the Search window's Ok is never pressed in a look."""
    out = {}
    link = next((d for d in form_el.descendants() if (d.window_text() or "").strip() == "Pending List"), None)
    if link is None:
        out["error"] = "no 'Pending List' link on this screen"
        return out
    r = link.rectangle()
    D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    dlg = D.wait_until(lambda: D.dialogs(w), 15)
    if not dlg:
        out["error"] = "no Search window after clicking Pending List"
        return out
    FD.nap(1.0)
    R = dlg[0].rectangle()
    lines = D.ocr_rect(R)
    D.shot(os.path.join(out_dir, "2-search-open.jpg"), R)
    hdr = D.find_text(lines, r"Linked")
    if not D.find_text(lines, r"Detailed") or not hdr:
        out["error"] = "Search window not recognised: " + " | ".join(l["text"] for l in lines)[:200]
        return out
    text = search_text(row.get("job_name"))
    # search text box: right part of the filter row, ~34 px above the "Linked" column header (as the FG robot)
    D.click(R.left + (R.right - R.left) * 0.80, hdr["y"] - 34 + hdr["h"] / 2); time.sleep(0.4)
    FD.paste(text); time.sleep(0.3)
    D.keys("^f")
    FD.nap(2.5)
    lines = D.ocr_rect(R)
    D.shot(os.path.join(out_dir, "3-search-typed.jpg"), R)
    out["searched"] = text
    out["header"] = screen_rows([l for l in lines if abs(l["y"] - hdr["y"]) < 9])
    out["rows"] = screen_rows(lines, below=hdr["y"] + hdr["h"])[:40]
    log("Pending List search %r: %d row(s) read" % (text, len(out["rows"])))
    return out


def last_saved(w, form_el, D, X, log, tries=5):
    """Previous arrow from the blank draft to the last saved voucher (read only). Stops at the first
    voucher whose badge is not Draft; a badge that cannot be read stops the walk at once."""
    out = {"steps": []}
    vno = D.by_id(form_el, "txtVoucherNo", "Edit") or D.by_id(w, "txtVoucherNo", "Edit")
    prev = D.by_id(form_el, "btnPrev", "Button") or D.by_id(w, "btnPrev", "Button")
    if vno is None or prev is None:
        out["error"] = "Doc No box / Previous arrow not found on this screen"
        return out
    if not look_may_press(_help(prev)):
        out["error"] = "the arrow button is named %r, not Previous: not pressed" % _help(prev)
        return out
    R = w.rectangle()
    out["draft_doc"] = _text(vno)
    for n in range(tries):
        r = prev.rectangle()
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
        time.sleep(3)
        if D.dialogs(w):   # leaving the blank draft may ask to save it: "No" only
            lines = D.ocr_rect(D.dialogs(w)[0].rectangle())
            text = " | ".join(l["text"] for l in lines)
            no = D.find_text(lines, r"No")
            if no and re.search(r"save|changes|discard|lost", text, re.I):
                D.click(*D.center(no)); time.sleep(3)
                log("question after Previous answered No (nothing saved): " + text[:200])
            if D.dialogs(w):
                out["error"] = "PACT asked something after Previous: " + text[:200]
                return out
        head = " | ".join(l["text"] for l in D.ocr(R.left, R.top + 140, R.left + 900, R.top + 240))
        doc, badge = _text(vno), X.badge_of(head)
        out["steps"].append({"doc": doc, "badge": badge})
        log("Previous %d: doc %s, badge %r" % (n + 1, doc, badge))
        if is_saved_badge(badge):
            out.update(doc=doc, badge=badge)
            return out
        if not badge:
            out.update(shown_doc=doc, error="voucher %s is shown but its status word was not read" % (doc or "?"))
            return out
    out["error"] = "no saved voucher within %d Previous presses" % tries
    return out


def sticker_look(w, form_el, D, X, out_dir, log, deadline):
    """PACT's own sticker for the saved voucher on screen: Barcode (never Save & Barcode) -> PACT's
    Print window recorded -> saved as a PDF only when the box prints to Microsoft Print to PDF (no
    paper), else Cancel. Every window it opened is closed with Cancel / Close / Esc."""
    out = {}
    try:
        import win32print
        out["default_printer"] = win32print.GetDefaultPrinter()
    except Exception as e:
        out["default_printer"] = "not read (%s)" % type(e).__name__
    try:
        buttons = form_el.descendants(control_type="Button")
    except Exception:
        buttons = w.descendants(control_type="Button")
    bc = next((b for b in buttons if _help(b) == "Barcode"), None)
    if bc is None or not look_may_press(_help(bc)):
        out["error"] = "no Barcode button on this screen"
        return out
    before = set(X._top_windows())
    r = bc.rectangle()
    log("pressing Barcode on the saved voucher (PACT's own sticker print window)")
    D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    time.sleep(5)
    D.shot(os.path.join(out_dir, "6-after-barcode.jpg"))   # whole screen
    wins = [("pact", x) for x in D.dialogs(w)] + [("new", x) for h, x in X._top_windows().items() if h not in before]
    out["windows"] = []
    lay = None
    for i, (kind, x) in enumerate(wins):
        rec = X._record_window(x, D, out_dir, "7-window-%d" % (i + 1), log)
        rec["kind"] = kind
        out["windows"].append(rec)
        name = layout_window(" | ".join(l["text"] for l in rec["ocr"]))
        if kind == "pact" and name is not None and lay is None:
            lay, out["layout"] = x, name
    if not wins:
        out["error"] = "Barcode opened no window"
    elif lay is None:
        out["error"] = "the window after Barcode is not PACT's Print window; nothing pressed in it but Cancel / Close"
    elif out.get("default_printer") != X.PDF_PRINTER:
        out["note"] = "the box prints to %r, not %s: OK not pressed" % (out.get("default_printer"), X.PDF_PRINTER)
    elif time.time() > deadline:
        out["note"] = "time limit reached: OK not pressed"
    else:
        pdf = X.print_to_pdf(w, lay, D, out_dir, log)   # writes fg-label.pdf in out_dir
        src = os.path.join(out_dir, "fg-label.pdf")
        if pdf.get("file") and os.path.exists(src):
            os.replace(src, os.path.join(out_dir, PDF_NAME))
            pdf["file"] = PDF_NAME
        out["pdf"] = pdf
        if pdf.get("pages"):
            out["pages"] = pdf["pages"]
        if pdf.get("error"):
            out["error"] = pdf["error"]
    left = []
    for _ in range(4):   # close what opened, innermost first, without printing
        left = list(D.dialogs(w)) + [x for h, x in X._top_windows().items() if h not in before]
        if not left:
            break
        X._close_window(left[-1], D, log)
    else:
        left = list(D.dialogs(w)) + [x for h, x in X._top_windows().items() if h not in before]
    out["closed"] = not left
    if left:
        out["error"] = "a window opened by Barcode is still open; left for a person (only Cancel / Close / Esc were tried)"
        log(out["error"])
    return out


def look_ssp(row, out_dir, log, form):
    """TEST RUN = a LOOK at PACT's Stock Secondary Packing screen (see the module text). Returns a
    result dict or raises Stop. The full record is written to ssp-look.json in the run folder."""
    import fg_desktop as FD
    import wip_desktop as W
    import pact_explore as X
    D = FD.D
    t0 = time.time()
    res = {"form": form["title"]}
    look = {"ref": row.get("ref"), "job": row.get("job_name")}
    w, title = None, None
    try:
        log("TEST RUN (look only): PACT's '%s' screen. Nothing is typed into a voucher and nothing is saved. "
            "Challan %s, job %s" % (form["title"], row.get("ref"), row.get("job_name")))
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
        why = X.close_tab(w, D, form["title"], out_dir, log)   # one left from an earlier look
        if why and "not found" not in why:
            raise Stop(why)
        D.shot(os.path.join(out_dir, "0-start.jpg"), w.rectangle())
        form_el, title = open_ssp(w, D, form, FD.nap, log)
        look["form_title"] = title
        blank = record_screen(form_el, w, D, X, out_dir, "1-blank-form", log)
        look["blank"] = blank
        look["buttons"] = sorted({e["help"] for e in blank["elements"] if e.get("type") == "Button" and e.get("help")})
        look["has_pending_list"] = any(e.get("id") == "typeslst" for e in blank["elements"])
        try:
            look["search"] = search_look(w, form_el, row, D, FD, out_dir, log)
        except Exception as e:
            look["search"] = {"error": "%s: %s" % (type(e).__name__, e)}
        if not close_popups(w, D, log):
            raise Stop("a PACT pop-up stayed open after the Pending List look; left for a person "
                       "(only Esc / Cancel were tried, nothing saved)")
        try:
            look["last"] = last_saved(w, form_el, D, X, log)
        except Exception as e:
            look["last"] = {"error": "%s: %s" % (type(e).__name__, e)}
        if D.dialogs(w):
            raise Stop("PACT asked something after the Previous arrow; left open for a person (nothing saved)")
        if look["last"].get("doc") or look["last"].get("shown_doc"):
            saved = record_screen(form_el, w, D, X, out_dir, "5-saved-voucher", log)
            look["saved"] = saved
            look["fields"] = field_list(saved["elements"])
        if look["last"].get("doc"):
            try:
                look["sticker"] = sticker_look(w, form_el, D, X, out_dir, log, t0 + LOOK_LIMIT)
            except Exception as e:
                look["sticker"] = {"error": "%s: %s" % (type(e).__name__, e)}
        res.update(ok=True, status="checked", note=look_note(look))
        return res
    except Stop as e:
        e.res = res
        raise
    finally:
        st = look.get("sticker") or {}
        res["look"] = {"form_title": look.get("form_title"), "buttons": look.get("buttons"),
                       "has_pending_list": look.get("has_pending_list"),
                       "search": look.get("search"), "last": look.get("last"), "fields": look.get("fields"),
                       "sticker": {k: st.get(k) for k in ("default_printer", "layout", "pages", "note", "error", "closed") if k in st}}
        try:
            with open(os.path.join(out_dir, LOOK_FILE), "w", encoding="utf-8") as f:
                f.write(json.dumps(look, default=str))
        except OSError:
            pass
        try:
            if w is not None:
                close_popups(w, D, log)
                D.shot(os.path.join(out_dir, "8-end.jpg"), w.rectangle())
                if D.dialogs(w):
                    res["left_open"] = "a PACT pop-up is still open: left for a person"
                    log(res["left_open"])
                elif title:
                    why = X.close_tab(w, D, title, out_dir, log)   # "No" to a save question, nothing else
                    if why and "not found" not in why:
                        res["left_open"] = why
                        log(why)
                    D.shot(os.path.join(out_dir, "9-closed.jpg"), w.rectangle())
        except Exception as e:
            log("cleanup: %s" % e)
        try:
            D.flush_shots()
        except Exception:
            pass


# ---------------------------------------------------------------- PACT screens

def fd(form):
    """The FG robot's PACT steps, set to this form (one robot per process: nothing else uses them)."""
    import fg_desktop as FD
    FD.FORM = dict(form)
    FD.STAGE_PICK = pick_sp_stage
    FD.STAGE_OCR_FIX = True      # keep the Stages list picture and what was read from it
    FD.STAGE_ONLY = None         # read every stage: the test run is how the owner sees what PACT offers
    FD.PAST_LINK_INFO = False    # never Add Rows / Ok here
    FD.search_hit = search_hit_sp   # the Search row: code on exactly one row, name alike (a misread letter is not a stop)
    if getattr(FD.search_pick_job, "__module__", "") == "fg_desktop":
        FD.search_pick_job = make_search_pick(FD)   # Secondary's own pick: the row is checked selected before Ok
    else:   # already Secondary's, or a test's stand-in: only the Search window is noted
        FD.search_pick_job = wrap_search_pick(FD.search_pick_job)
    FD.Stop = Stop
    if getattr(FD.open_fg_receipt, "__module__", "") == "fg_desktop":   # FG's own function only (not a test's stand-in)
        FD.open_fg_receipt = make_open_form(FD, FD.open_fg_receipt)
        try:   # PACT busy for a few seconds is normal on this box: 5 s (pywinauto's own) was too short
            from pywinauto.timings import Timings
            Timings.window_find_timeout = max(Timings.window_find_timeout, 20)
        except Exception:
            pass
    if hasattr(FD, "paste") and not getattr(FD, "_sp_typed", False):   # 23 Dec DASH-SP-610: no clipboard (see typed_keys)
        FD._sp_paste_clip = FD.paste
        FD.paste = lambda text, *a, **k: sp_clip_paste(FD, text)   # owner 23 Dec "apply copy and paste": checked clipboard
        FD._sp_typed = True
    return FD


def sp_batch_allocation(w, FD, batch, out_dir, log):
    """Owner 23 Dec "work fast": the Batch Allocation box found from one screen read (its label), as FG's fast
    flow does, instead of a search through the whole PACT window (16 s; 105 s once PACT was slow). The list is
    then read and the entry clicked exactly as before. Label not read -> the old search."""
    try:
        ba = FD.D.find_text(FD.form_map(w), r"Batch\s*Allocation")
    except Exception:
        ba = None
    at = (ba["x"] + 40, ba["y"] + ba["h"] + 12) if ba else None
    return FD.set_batch_allocation(w, batch, out_dir, log, at=at)


def sp_narration(w, FD, ref, out_dir, log):
    """Owner 23 Dec "work fast": Narration "Entered by AI - <challan>" pasted into the box under the label read on
    the screen (FG's fast flow), read back after; the box not found there -> the old search (set_narration)."""
    want = narration_text(ref)
    try:
        lab = FD.D.find_text(FD.form_map(w), r"Narration")
    except Exception:
        lab = None
    box = None
    for dy in ((14, 20, 8, 26) if lab else ()):
        box = FD.edit_at(lab["x"] + 40, lab["y"] + lab["h"] + dy)
        if box is not None:
            break
    if box is None:
        return FD.set_narration(w, ref, out_dir, log)
    r = box.rectangle()
    FD.D.click(r.left + 40, (r.top + r.bottom) / 2); time.sleep(0.3)
    FD.paste(want)
    FD.D.keys("{TAB}"); time.sleep(0.3)
    got = FD._value(box)
    log("Narration pasted, box shows %r" % got)
    if want not in got:
        raise Stop("Narration shows %r, expected %r (nothing saved)" % (got, want))
    return want


def sp_clip_paste(FD, text):
    """The one box that needs a real paste: the consumption window's Warehouse (23 Dec DASH-SP-610: typed letter by
    letter, PACT's auto-complete box cleared it on Tab; pasted at once on 22 Dec it was taken). The clipboard is set
    and checked just before Ctrl+V (a viewer's remote screen may change it); the caller reads the box back after."""
    import win32clipboard
    for _ in range(3):
        win32clipboard.OpenClipboard()
        try:
            win32clipboard.EmptyClipboard()
            win32clipboard.SetClipboardText(text, win32clipboard.CF_UNICODETEXT)
        finally:
            win32clipboard.CloseClipboard()
        if FD.clip_has(text):
            FD.D.keys("^a^v")
            # 23 Dec DASH-SP-97004240: Ctrl+F sent 0.3 s after the paste did not filter PACT's Search list (the row
            # click then ticked nothing and Link Info never opened) -> give PACT a moment to take the pasted text
            time.sleep(1.0)
            return "pasted (clipboard checked)"
        time.sleep(0.4)
    FD.D.keys(typed_keys(text))
    return "typed (clipboard kept changing)"


def typed_keys(text):
    """Pure, tested. Text -> keys for pywinauto's send_keys, typed key by key (spaces and its special signs escaped).
    23 Dec DASH-SP-610: while a person had dev-2 open in the browser's remote screen, that screen's clipboard replaced
    the robot's: the pasted Narration came out empty and the run stopped before Post. Secondary types instead."""
    out = []
    for c in str(text or ""):
        if c == " ":
            out.append("{SPACE}")
        elif c in "+^%~(){}[]":
            out.append("{%s}" % c)
        elif c == "\n":
            out.append("{ENTER}")
        else:
            out.append(c)
    return "".join(out)


def grid_lines(form_el, w, FD, D, log, most=3):
    """The voucher grid's first lines as PACT shows them: [{column: text}] (UIA, read only). Every
    column is read, also those right of the visible part (BatchNo, Mfg.Date, Exp.Date ...)."""
    grid = None
    for root in (form_el, w):
        try:
            grid = D.by_id(root, "GrdBody", "DataGrid")
        except Exception:
            grid = None
        if grid is not None:
            break
    if grid is None:
        log("voucher grid (GrdBody) not found: line 1 read with the FG robot's reader")
        line, _ = FD.line_one(w)
        return [line] if line else []
    heads, rows = FD._grid_parts(grid)
    seen = [r for r in rows if r.rectangle().bottom > r.rectangle().top] or rows
    out = []
    for r in sorted(seen, key=lambda r: r.rectangle().top)[:most]:
        cells = []
        for c in r.children():
            try:
                cells.append((c.rectangle().left, c.window_text()))
            except Exception:
                pass
        line = line_from_cells(heads, cells)
        if set(line) - {"#"}:
            out.append(line)
    return out


def head_read(root, log):
    """The form's header boxes by their labels (UIA, read only): Doc Date, Narration, Batch
    Allocation, Location and the cost boxes."""
    try:
        labels = []
        for d in root.descendants(control_type="Text"):
            r = d.rectangle()
            labels.append((d.window_text(), r.left, r.top, r.right, r.bottom))
        boxes = []
        for kind in ("Edit", "ComboBox"):
            for d in root.descendants(control_type=kind):
                r = d.rectangle()
                boxes.append((kind, _text(d), r.left, r.top))
        return head_values(labels, boxes)
    except Exception as e:
        log("header boxes not read: %s" % e)
        return {}


def draft_look(look, w, form_el, FD, D, out_dir, log, fast=False):
    """Job test step 2, after Link Info's Add Rows / Ok: the draft as PACT filled it, into `look`.
    Picture, the grid's first lines (every column), the header boxes, Doc No and status. Read only:
    nothing is typed, no button of the voucher is pressed. A pop-up PACT opens after Ok is kept
    (picture + text) and closed with Esc / Cancel / Close, never with Ok / Yes / Save."""
    look["pressed"] = ["Add Rows (Link Info)", "Ok (Link Info)"]
    FD.nap(2.0)
    ds = D.dialogs(w)
    if ds:
        R = ds[0].rectangle()
        D.shot(os.path.join(out_dir, "3c-pop-up-after-ok.jpg"), R)
        look["pop_up"] = " | ".join(l["text"] for l in D.ocr_rect(R))[:600]
        log("after Link Info's Ok PACT shows a pop-up: %s" % look["pop_up"][:300])
        if not close_popups(w, D, log):
            raise Stop("after Link Info's Ok PACT shows a pop-up that Esc / Cancel / Close did not close (%s); "
                       "left for a person, nothing saved" % look["pop_up"][:160])
    D.shot(os.path.join(out_dir, "3d-draft-line.jpg"), w.rectangle())
    t = time.time()
    if not fast:   # owner 23 Dec (speed): the filled run reads Doc No / status just before Post, not here (~15 s)
        try:
            look["doc"] = FD.doc_state(w)
        except Exception as e:
            log("Doc No / status not read: %s" % e)
    secs = {"doc": round(time.time() - t, 1)}; t = time.time()
    if fast:   # step 3: line 1's alias code and Qty from one screen read (the full read took 96 s)
        got = row1_from_ocr(D.ocr_rect(w.rectangle()))
        secs["screen read of line 1"] = round(time.time() - t, 1)
        look["row1_at"] = got
        if "alias" in got and "qty" in got:
            look["lines"] = [{"Product Alias Code": got["alias"][0], "Qty": got["qty"][0]}]
            look["line"] = look["lines"][0]
            look["secs"] = secs
            log("draft line 1 by one screen read (%.1f s): %s" % (secs["screen read of line 1"], json.dumps(got)))
            return look
        log("line 1 not found by the screen read (%s): full read" % json.dumps(got))
        t = time.time()
    look["lines"] = grid_lines(form_el, w, FD, D, log)
    look["line"] = look["lines"][0] if look["lines"] else {}
    secs["grid"] = round(time.time() - t, 1); t = time.time()
    look["head"] = head_read(form_el, log)
    secs["header"] = round(time.time() - t, 1); t = time.time()
    try:
        look["screen"] = [l["text"] for l in D.ocr_rect(w.rectangle())][:140]
    except Exception as e:
        log("screen text not read: %s" % e)
    secs["screen OCR"] = round(time.time() - t, 1)
    look["secs"] = secs
    log("draft read took (s): %s" % json.dumps(secs))
    log("draft line as PACT filled it: %s" % json.dumps(look["line"]))
    log("header boxes: %s; doc %s" % (json.dumps(look["head"]), json.dumps(look.get("doc"))))
    return look


def used_up_reader(w, D, line, log):
    """-> the question asked right after ticking the item ("is anything left to receive?"),
    answered for THIS screen from the numbers under their headers (see LI_HEADS), in place of the
    FG form's word-order rule. The numbers are kept in NUMS for the result. When they
    cannot be read: a job test's step 2 stops (no line is brought into a draft on a guess); the
    walk goes on to its Close as before."""
    def used(words):
        code = str((list(words or [])[:1] or [""])[0])
        nums, boxes = {}, []
        for scale in (2, 3):   # a second look, enlarged more, when the first gives no Qty
            said = []
            try:
                boxes = [wd for l in D.ocr_rect(D.dialogs(w)[0].rectangle(), scale=scale) for wd in l.get("words") or ()]
                nums = link_info_numbers(boxes, code, said)
            except Exception as e:
                log("Link Info numbers not read: %s" % e)
            for s in said:
                log("Link Info: " + s)
            if nums.get("Qty") is not None:
                break
        NUMS.clear()
        NUMS.update(nums)
        log("Link Info numbers of %s by position: %s" % (code, json.dumps(nums)))
        if not nums:   # for the next look at it: what the screen reader gave
            try:
                log("Link Info words read: %s" % " ".join(str(wd.get("text")) for wd in boxes)[:500])
            except Exception:
                pass
        try:
            return sp_used_up(nums)
        except Stop:
            if line:
                raise
            return None
    return used


def stages_offered(shown, listed):
    """Pure, tested. The stage written in the Stages box and the entries read from its open list ->
    the stages PACT offers, in order, each once. The selected entry is white on blue in the list
    and is often not read there: the box's own text stands for it."""
    out = []
    for name in list(listed or ()) + [shown]:
        if name and name not in out:
            out.append(name)
    return sorted(out, key=lambda n: int(re.sub(r"\D", "", n) or 0))


def link_yield_now(words):
    """Pure, tested. A Link Info row's words (OCR) -> the number in its last numeric cell (Yield/Received, the qty
    PACT brings into the draft), None when no number is read."""
    last = None
    for wd in words or ():
        t = str(wd).strip().replace(",", "")
        try:
            last = float(t)
        except ValueError:
            pass
    return last


def link_info_ssp(w, dlg, FD, D, out_dir, log, line, qty=None):
    """Link Info on the Stock Secondary Packing screen, read as fg_desktop.link_info reads it (same
    places, same helpers) with one difference. That step re-opens the Stages list for every stage
    and looks for the entry in it; on this screen PACT has the job's only stage already selected,
    the selected entry is white on blue, and on 2026-12-14 08:33 UTC it was not read: run stopped.
    Here the list is opened ONCE, only to see which stages PACT offers, and closed with Esc. With
    exactly one stage, already selected, the grid on screen is that stage's: its one item is
    ticked, its Qty / Recieved / Balance are read by position, then
        line=False: Close (nothing brought into the draft);
        line=True:  Add Rows, the row seen in the lower grid, Ok  (the same presses as the FG
                    robot's own no-save test; they bring the line into the draft and save nothing).
    More than one stage, no stage selected, more than one item, nothing left, numbers not read:
    stop. -> {"stage", "item", "by_stage", "shot"[, "accepted"]}"""
    nap = FD.nap
    R = dlg.rectangle()
    lines = D.ocr_rect(R)
    hdr = D.find_text(lines, r"Stages")
    code_hdr = FD.upper_code_header(lines, R)
    close_btn = D.find_text(lines, r"Close")
    if not (hdr and code_hdr and close_btn):
        raise Stop("Link Info layout not recognised (OCR): " + " | ".join(l["text"] for l in lines)[:300])
    stage_box = (hdr["x"] + 60, hdr["y"] + hdr["h"] + 12)            # the box under the "Stages" label
    grid_top = code_hdr["y"] + code_hdr["h"] + 4
    grid_bottom = R.top + (R.bottom - R.top) * 0.38 + 120
    lower = [l for l in lines if re.search(r"\bBom\b", l["text"]) and l["y"] > grid_top]
    if lower:
        grid_bottom = min(l["y"] for l in lower) - 6
    log("Link Info read: stages box at %s, grid %d..%d" % (stage_box, grid_top, grid_bottom))

    def box_text():   # what the Stages box itself says (black on white)
        got = D.ocr(int(hdr["x"] - 20), int(stage_box[1] - 13), int(hdr["x"] + 190), int(stage_box[1] + 13))
        return next((n for n in (FD.stage_name(l["text"]) for l in got) if n), None)
    shown = box_text()
    D.click(*stage_box); nap(1.2)
    pop = D.ocr(int(hdr["x"] - 20), int(stage_box[1] + 8), int(hdr["x"] + 260), int(stage_box[1] + 220))
    D.shot(os.path.join(out_dir, "2c-stages-list.jpg"), R)
    D.keys("{ESC}"); nap(0.8)                                         # closes the list only
    if not D.dialogs(w):                                              # the list had not opened: Esc closed Link Info itself
        raise Stop("Link Info closed when its Stages list was closed with Esc: nothing ticked, nothing brought "
                   "into a draft, nothing saved")
    listed = [n for n in (FD.stage_name(l["text"]) for l in pop) if n]
    offered = stages_offered(shown, listed)
    log("Stages box says %r; its list reads %s; stages offered: %s" % (shown, listed, ", ".join(offered) or "none"))
    if not offered:
        raise Stop("no Stage read in Link Info: " + " | ".join(l["text"] for l in pop)[:200])
    if len(offered) > 1 or shown != offered[0]:
        SEEN.clear()
        SEEN.update({n: [] for n in offered})
        raise Stop("Link Info read, nothing ticked: PACT offers %s and has %s selected. The owner says which stage "
                   "the carton receipt uses (nothing saved)" % (", ".join(offered), shown or "no stage"))
    stage = offered[0]
    g = D.ocr(R.left, int(grid_top), R.right, int(grid_bottom))
    rows = FD.grid_rows(g, grid_top, grid_bottom, code_hdr["x"] - 25, code_hdr["x"] + 90)
    by_stage = {stage: [r["words"] for r in rows]}
    log("rows by stage: " + json.dumps(by_stage))
    pick_sp_stage(by_stage)                                           # exactly one item, else stop (and SEEN for the result)
    code = rows[0]["words"][0]
    D.click(code_hdr["x"] - 28, rows[0]["y"]); nap(1.0)               # the tick box, left of Product Code
    shot = D.shot(os.path.join(out_dir, "3-link-info-fg-item-ticked.jpg"), R)
    log("stage %s, item %s ticked" % (stage, code))
    used = FD.link_info_used_up(rows[0]["words"])                     # this screen's reader (used_up_reader)
    out = {"stage": stage, "item": rows[0]["words"], "by_stage": by_stage, "shot": shot}

    def close():
        D.click(close_btn["x"] + close_btn["w"] / 2, close_btn["y"] - 20)   # the icon above the label
        if not D.wait_until(lambda: not D.dialogs(w), 6):
            D.keys("{ESC}")
            if not D.wait_until(lambda: not D.dialogs(w), 6):
                log("Link Info still open after Close + Esc")
    if used:
        close()
        raise Stop("PACT already has %s of %s received for this batch (item %s): nothing left to receive; "
                   "nothing saved. Press Sync from PACT; do not Retry" % (used[1], used[0], code))
    if not line:
        close()
        return out
    # 21 Dec: staff's carton vouchers come in with the Qty already the challan's (no Qty typed, so PACT's lot window
    # never opens and PACT makes the carton lot itself from ManualBatch + "."). The robot typed 2 over PACT's 43 on the
    # line, the lot window opened and was closed unsaved, and Post ended "Batch Number not defined at row 1". So the
    # challan's cartons go into Link Info's Yield/Received (the qty PACT brings), as the FG robot does on a full batch.
    if qty is not None:
        now = link_yield_now(rows[0]["words"])
        if now is None or abs(now - float(qty)) > 1e-9:
            if not FD.yield_received_look(lines, code_hdr["y"], R, rows[0]["y"], grid_top, grid_bottom, qty, out_dir, log):
                close()
                raise Stop("Link Info: the challan's %g cartons were not taken in Yield/Received (it shows %s); "
                           "nothing brought into a draft, nothing saved" % (float(qty), now))
            out["yield_typed"] = float(qty)
            log("Link Info: Yield/Received %s -> %g (the challan's cartons; PACT brings this qty)" % (now, float(qty)))
    add = D.find_text(lines, r"Add")
    if not add:
        raise Stop("Link Info: 'Add Rows' not read; nothing brought into a draft")
    D.click(add["x"] + 20, add["y"] - 16); nap(2.0)                   # the icon above "Add Rows"
    low = D.ocr(R.left, int(grid_bottom), R.right, R.bottom - 60)
    if not any(_code_key(code) in _code_key(l["text"]) for l in low):
        raise Stop("Link Info: item %s not seen in the lower grid after Add Rows; nothing brought into a draft" % code)
    D.shot(os.path.join(out_dir, "3b-link-info-rows-added.jpg"), R)
    ok = next((wd for l in D.ocr(R.left, R.bottom - 80, R.right, R.bottom) for wd in l["words"]
               if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I)), None)
    if not ok:
        raise Stop("Link Info: Ok not read; nothing brought into a draft")
    log("Link Info: Add Rows done, pressing Ok (brings the line into the draft; saves nothing)")
    D.click(ok["x"] + ok["w"] / 2, ok["y"] - 20)
    if not D.wait_until(lambda: not D.dialogs(w), 15):
        raise Stop("Link Info still open after Ok")
    return dict(out, accepted=True)


def _grid_of(form_el, w, D):
    for root in (form_el, w):
        try:
            g = D.by_id(root, "GrdBody", "DataGrid")
        except Exception:
            g = None
        if g is not None:
            return g
    return None


def _row1_cell(grid, FD, col):
    """Row 1's cell under header `col` (UIA), its rectangle, and the grid's visible rectangle."""
    heads, rows = FD._grid_parts(grid)
    if not rows:
        return None, None
    r1 = min(rows, key=lambda r: r.rectangle().top)
    hx = next((x for x, t in heads if _one_line(t) == col), None)
    if hx is None:
        return None, None
    c = next((c for c in r1.children() if abs(c.rectangle().left - hx) <= 2), None)
    return c, (c.rectangle() if c is not None else None)


def clip_text():
    import win32clipboard
    try:
        win32clipboard.OpenClipboard()
        try:
            return win32clipboard.GetClipboardData(win32clipboard.CF_UNICODETEXT)
        finally:
            win32clipboard.CloseClipboard()
    except Exception:
        return ""


def clip_empty():
    import win32clipboard
    try:
        win32clipboard.OpenClipboard()
        try:
            win32clipboard.EmptyClipboard()
        finally:
            win32clipboard.CloseClipboard()
    except Exception:
        pass


def alias_from_clip(text, ocr_alias):
    """Pure, tested. Clipboard after Ctrl+C on line 1's alias cell -> the alias, exactly as PACT has
    it, else None. It must read like the screen's alias apart from O/0 and I/1 (the screen read
    cannot tell them apart)."""
    look = lambda t: str(t or "").upper().translate(str.maketrans("O0I1L", "00111"))
    for tok in re.split(r"[\t\r\n]+", str(text or "")):
        tok = tok.strip()
        if CODE_WORD.match(tok.upper()) and look(tok) == look(ocr_alias):
            return tok.upper()
    return None


def steady_rect(dlg, FD, most=4.0):
    """The window's outline once it stops changing (two reads 0.3 s apart the same)."""
    end = time.time() + most
    r = dlg.rectangle()
    while time.time() < end:
        FD.nap(0.3)
        n = dlg.rectangle()
        if (n.left, n.top, n.right, n.bottom) == (r.left, r.top, r.right, r.bottom):
            return n
        r = n
    return r


def exact_alias(w, form_el, FD, D, row, log):
    """Line 1's Product Alias Code exactly: the cell clicked (its place from the screen read), Ctrl+C,
    clipboard read. Else UIA of that one cell. Read only."""
    at = None   # Ctrl+C on the cell gave nothing (16 Dec); the one-cell UIA read below is exact
    if at:
        clip_empty()   # emptied first (no key pressed), so an old text is never taken
        D.click(at[1], at[2]); FD.nap(0.3)
        D.keys("^c"); time.sleep(0.4)
        got = alias_from_clip(clip_text(), at[0])
        log("alias by Ctrl+C: %r (screen read %r)" % (got, at[0]))
        if got:
            return got
    grid = _grid_of(form_el, w, D)
    if grid is not None:
        c, _ = _row1_cell(grid, FD, "Product Alias Code")
        if c is not None:
            got = str(c.window_text() or "").strip().upper()
            log("alias by UIA: %r" % got)
            if CODE_WORD.match(got):
                return got
    return None


def set_warehouse(w, FD, D, row, out_dir, log):
    """Line 1's Warehouse (owner 2026-12-16 "Ante cold room"): click the cell, open its list, pick the
    one line starting "Ante cold room", read the cell back. A screen change only (no Save). Any doubt:
    Esc, the cell left as PACT has it, and the result says so (the draft is still closed unsaved)."""
    at = (row.get("_row1_at") or {}).get("warehouse")
    if not at:
        log("Warehouse column not found on the screen: left as PACT has it")
        return {"ok": False, "why": "column not found"}
    x, y = int(at[1]), int(at[2])
    if row.get("keep_warehouse") or STAFF_22DEC:
        # 2026-12-19: staff leave the Warehouse PACT fills (SSP 4535: B2B Cold Room 2) and Post saves at once; both
        # watched runs with "Ante cold room" typed here ended in PACT's Packing Material Consumptions window
        # ("Batch Number not defined at row 1"). Job-test steps 7 / 8: the cell is only read, never touched.
        strip = " ".join(l["text"] for l in D.ocr(x - 90, y - 12, x + 90, y + 12, scale=3)).strip()
        log("Warehouse left as PACT has it: cell shows %r" % strip)
        return {"ok": bool(re.search(r"[A-Za-z]{3}", strip)), "kept": True, "picked": None, "shown": strip,
                "why": "" if strip else "PACT shows no Warehouse on the line"}
    D.click(x, y); FD.nap(0.4)
    D.keys("%{DOWN}"); FD.nap(1.0)
    box = (x - 250, y + 8, x + 650, y + 420)
    lines = split_lines(D.ocr(*box))
    D.shot(os.path.join(out_dir, "3g-warehouse-list.jpg"), w.rectangle())
    hit = warehouse_hit(lines)
    if not hit:   # a search-as-you-type list: the first words typed, then read again
        FD.paste(WAREHOUSE); FD.nap(1.0)
        lines = split_lines(D.ocr(*box))
        D.shot(os.path.join(out_dir, "3g-warehouse-list-typed.jpg"), w.rectangle())
        hit = warehouse_hit(lines)
    seen = [l["text"] for l in lines][:25]
    if not hit:
        D.keys("{ESC}"); FD.nap(0.5)
        log("Warehouse list: %r has no single '%s' line: Esc, left as PACT has it" % (seen, WAREHOUSE))
        return {"ok": False, "why": "not in the list", "list": seen}
    D.click(hit["x"] + 20, hit["y"] + hit["h"] / 2); FD.nap(0.6)   # OCR gives screen positions (18 Dec: the box corner
                                                                  # was added on top, the click fell below the grid)
    D.keys("{TAB}"); FD.nap(0.6)
    strip = " ".join(l["text"] for l in D.ocr(x - 70, y - 12, x + 70, y + 12, scale=3))
    if not warehouse_shows(strip, "Ante cold room"):
        # 16 Dec 11:59: still in edit, the cell showed its END ("m warehouse"). Leave the cell by a click on
        # the line's Product Name (read-only), then read the cell again from its left edge.
        pn = (row.get("_row1_at") or {}).get("name")
        if pn:
            D.click(pn[1], pn[2]); FD.nap(0.6)
        strip = " ".join(l["text"] for l in D.ocr(x - 60, y - 12, x + 110, y + 12, scale=3))
    D.shot(os.path.join(out_dir, "3g2-warehouse-set.jpg"), w.rectangle())
    ok = warehouse_shows(strip, "Ante cold room")
    log("Warehouse picked %r, cell shows %r: %s" % (hit["text"], strip, "OK" if ok else "NOT SEEN"))
    return {"ok": ok, "picked": hit["text"], "shown": strip, "list": seen}


def staff_fill(w, form_el, FD, D, row, plan, out, out_dir, log, tick):
    """The staff way (recording 17 Dec): Qty left as PACT has it when it is already the challan's; else pasted, and
    a lot window that opens is closed WITHOUT saving (staff never use it). Then Warehouse, Batch Allocation
    (finish_fill). Nothing is saved here."""
    out["staff_way"] = True
    at = (row.get("_row1_at") or {}).get("qty")
    if at and cell_shows("Qty", at[0], plan["Qty"]) and not STAFF_22DEC:
        out["qty_step"] = "left as PACT has it (%s)" % at[0]
        log("Qty: PACT already shows %s = the challan's %s: not typed (no lot window)" % (at[0], plan["Qty"]))
    else:
        if not at:
            raise Stop("Qty cell of line 1 not found on the screen: nothing typed after ManualBatch, nothing saved")
        D.click(at[1], at[2]); FD.nap(0.3)
        D.keys("{F2}"); time.sleep(0.2)
        D.keys("^a"); time.sleep(0.1)
        pn = (row.get("_row1_at") or {}).get("name")
        if STAFF_22DEC and pn and re.fullmatch(r"\d+", plan["Qty"]):
            # staff 22 Dec (3 frames a second): the number typed, then a click on the line's Product Name (another,
            # read-only cell) ends the edit; no Tab. The robot's paste + Tab opened PACT's lot window both times.
            D.keys(plan["Qty"]); time.sleep(0.4)
            D.click(pn[1], pn[2]); FD.nap(0.6)
        else:
            FD.paste(plan["Qty"]); time.sleep(0.2)
            D.keys("{TAB}")
        dlg = D.wait_until(lambda: D.dialogs(w), 8)
        if dlg and STAFF_22DEC:
            out["qty_step"] = lot_existing(w, dlg[0], FD, D, row, plan, out, out_dir, log)
        elif STAFF_22DEC and row.get("really"):
            raise Stop("no lot window after Qty %s (staff's way needs it for the line's lot): NOT posted" % plan["Qty"])
        elif dlg:
            R = steady_rect(dlg[0], FD)
            D.shot(os.path.join(out_dir, "3e-lot-window.jpg"), R)
            close_lot_window(w, D, R, out_dir, log)
            out["qty_step"] = "typed %s; PACT's lot window closed without saving (staff never use it)" % plan["Qty"]
        else:
            out["qty_step"] = "typed %s; no lot window" % plan["Qty"]
        log("Qty: %s" % out["qty_step"])
    tick("Qty")
    return finish_fill(w, FD, D, row, plan, out, out_dir, log, tick)


def fill_draft(w, form_el, FD, D, row, line, out_dir, log, tick):
    """Job test step 3 (NO SAVE). Seen 2026-12-16 (DASH-SP-93003770010002): the Qty pasted on the SSP
    line opens PACT's lot window "Generate Batch Numbers", the FG receipt's own window, with its
    "Add Batch" part folded. So the lot is made the FG way: Qty pasted -> lot window -> Add Batch
    opened (a screen change) -> Manufactury / Expiry Date by the FG robot's own step (FG's rules,
    owner 2026-12-16) -> the lot window READ by the FG robot's own reader with really=False (lot
    no PACT proposes, "Added X of Y", buttons located, nothing pressed) -> window closed WITHOUT
    saving -> Batch Allocation "Batch N" (FG robot's step) -> line + header read. No voucher
    button, no Save & Add, no Save; the caller closes the draft without saving."""
    out = {"cells": {}}
    alias = exact_alias(w, form_el, FD, D, row, log)
    if alias:
        line = dict(line or {}, **{"Product Alias Code": alias})
    else:
        raise Stop("the line's Product Alias Code was not read exactly (O and 0 look alike on screen): "
                   "no lot no typed, nothing saved")
    out["alias"] = alias
    tick("alias read exactly")
    plan = dict(sp_fill_plan(line, row))
    want_lot = plan["ManualBatch"]
    out["expected_lot"] = want_lot
    out["dates"] = [plan["Mfg.Date"], plan["Exp.Date"]]
    log("FG rules (owner 2026-12-16): qty %s, Mfg %s, Exp %s, lot expected %s"
        % (plan["Qty"], plan["Mfg.Date"], plan["Exp.Date"], want_lot))
    if STAFF_22DEC:   # staff 22 Dec: Batch Allocation first, before ManualBatch and Qty
        try:
            sp_batch_allocation(w, FD, int(row["batch"]), out_dir, log)
        except Exception as e:
            raise Stop("Batch Allocation Batch %s not chosen (%s): nothing typed on the line, nothing saved" % (row["batch"], e))
        out["batch_allocation"] = "Batch %d chosen" % int(row["batch"])
        tick("Batch Allocation (first, as staff)")
    mb = (row.get("_row1_at") or {}).get("manual")
    if not mb:
        raise Stop("ManualBatch column not found on the screen: no lot typed, nothing saved")
    # Step 2 (owner 2026-12-16): the inside product's FG lot into the line's ManualBatch BEFORE Qty, so the
    # lot window (opened by Qty) can carry it (its greyed Batch Number box showed "." = empty ManualBatch).
    D.click(mb[1], mb[2]); FD.nap(0.3)
    D.keys("{F2}"); time.sleep(0.2)
    D.keys("^a"); time.sleep(0.1)   # a second try (one more dot): the old lot is replaced, not added to
    FD.paste(want_lot); time.sleep(0.2)
    D.keys("{TAB}"); FD.nap(0.6)
    if D.dialogs(w):
        R0 = D.dialogs(w)[0].rectangle()
        said = " | ".join(l["text"] for l in D.ocr_rect(R0))[:300]
        D.shot(os.path.join(out_dir, "3e0-pop-up-after-manualbatch.jpg"), R0)
        raise Stop("PACT answered ManualBatch %s with a pop-up: %s (nothing saved)" % (want_lot, said))
    strip = ""
    for scale in (3, 2, 4):   # 1 Jan DASH-SP-1418: one read gave "Fl 3048" for F1B048; read again at another size first
        strip = " ".join(l["text"] for l in D.ocr(int(mb[1]) - 120, int(mb[2]) - 12, int(mb[1]) + 160, int(mb[2]) + 12, scale=scale))
        if lot_seen(strip, want_lot):
            break
    if not lot_seen(strip, want_lot) and manualbatch_shows(strip, want_lot):
        log("ManualBatch read as %r: the pasted lot %s with look-alike characters (same digits after '/')" % (strip, want_lot))
    out["cells"]["ManualBatch"] = {"typed": want_lot, "shown": strip, "ok": manualbatch_shows(strip, want_lot)}
    if not out["cells"]["ManualBatch"]["ok"]:
        raise Stop("ManualBatch shows %r, not the FG receipt's Batch No %s: stopped, nothing saved" % (strip, want_lot))
    D.shot(os.path.join(out_dir, "3d2-manualbatch.jpg"), w.rectangle())
    log("ManualBatch pasted %s, screen shows %r" % (want_lot, strip))
    tick("ManualBatch")
    if STAFF_WAY:
        return staff_fill(w, form_el, FD, D, row, plan, out, out_dir, log, tick)
    at = (row.get("_row1_at") or {}).get("qty")
    if at:
        D.click(at[1], at[2]); FD.nap(0.3)
    else:
        grid = _grid_of(form_el, w, D)
        if grid is None:
            raise Stop("voucher grid (GrdBody) not found: nothing typed")
        c, r = _row1_cell(grid, FD, "Qty")
        if c is None:
            raise Stop("Qty cell of line 1 not found: nothing typed")
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2); FD.nap(0.3)
    D.keys("{F2}"); time.sleep(0.2)
    FD.paste(plan["Qty"]); time.sleep(0.2)
    D.keys("{TAB}")
    dlg = D.wait_until(lambda: D.dialogs(w), 10)
    tick("Qty pasted, lot window open" if dlg else "Qty pasted, no lot window")
    if not dlg:
        c, r = _row1_cell(grid, FD, "Qty")
        out["cells"]["Qty"] = {"typed": plan["Qty"], "shown": c.window_text() if c else None, "ok": False}
        raise Stop("no lot window after Qty %s (line shows %r): stopped, nothing saved" % (plan["Qty"], out["cells"]["Qty"]["shown"]))
    dlg = dlg[0]
    R = steady_rect(dlg, FD)   # 16 Dec 09:51: read while still opening (top part missing)
    lines = split_lines(D.ocr_rect(R))
    if not lot_dates_open(lines):
        ab = D.find_text(lines, r"Add\s*Batch")
        if not ab:
            D.shot(os.path.join(out_dir, "3e-lot-window.jpg"), R)
            raise Stop("lot window: neither the date boxes nor 'Add Batch' read: stopped, nothing saved")
        x, y = D.center(ab)
        D.click(ab["x"] - 10, y); FD.nap(0.6)      # the fold icon left of the words
        R = steady_rect(dlg, FD)                        # the window grows when Add Batch opens (16 Dec 09:13)
        lines = split_lines(D.ocr_rect(R))
        if not lot_dates_open(lines):
            D.click(x, y); FD.nap(0.6)             # else the words themselves
            R = steady_rect(dlg, FD)
            lines = split_lines(D.ocr_rect(R))
        if not lot_dates_open(lines):
            for sc in (2, 3):   # small bold labels: a closer look before deciding
                lines = split_lines(D.ocr_rect(R, scale=sc))
                if lot_dates_open(lines):
                    break
        log("lot window read (rect %s): %s" % ((R.left, R.top, R.right, R.bottom),
            json.dumps([(l["text"], l["x"], l["y"]) for l in lines])[:1500]))
        if not lot_dates_open(lines):
            D.shot(os.path.join(out_dir, "3e-lot-window.jpg"), R)
            raise Stop("lot window: 'Add Batch' did not open its date boxes: stopped, nothing saved")
        log("lot window: Add Batch opened")
    D.shot(os.path.join(out_dir, "3e-lot-window.jpg"), R)
    out["lot_window"] = [l["text"] for l in lines][:60]
    tick("lot window read")
    out["lot_window_first"] = [l["text"] for l in lines][:40]
    out["save_add_first"] = save_add_from_lines(lines)   # read before the dates: the label is clear then
    out["first_rect"] = tuple(R) if not hasattr(R, "left") else (R.left, R.top, R.right, R.bottom)
    log("lot window first read: Save & Add at %s, window %s, lines with Save: %s" % (
        out["save_add_first"], out["first_rect"], [(l["text"], l["x"], l["y"], l["w"]) for l in lines if "save" in l["text"].lower()]))
    shown_dates = [l["text"] for l in lines if re.search(r"\d{2}/\d{2}/\d{4}", l["text"])]
    if shown_dates:   # PACT took them from the existing lot: kept as PACT shows them
        out["lot_dates"] = {"shown by PACT": shown_dates}
        log("lot window: dates already shown by PACT %s: not typed" % shown_dates)
    else:
        out["lot_dates"] = FD.fill_lot_dates(dlg, lines, (plan["Mfg.Date"], plan["Exp.Date"]), out_dir, log)
    tick("lot dates")
    # Seen 16 Dec 09:13: on this screen PACT leaves the Batch Number box EMPTY (the FG receipt fills it).
    # Then the lot no by FG's rule is pasted into it (a screen change; nothing is written before Save & Add).
    R = dlg.rectangle()
    lines = split_lines(D.ocr_rect(R))
    box = batch_box_label(lines)
    if box is not None:
        bx, by = box["x"], box["y"] + box["h"]
        near = [l["text"] for l in lines if bx - 6 <= l["x"] <= bx + 500 and by - 2 <= l["y"] <= by + 26]
        # 16 Dec 11:28 (step 2): the box is greyed and copies the line's ManualBatch (PACT adds a "."); it takes
        # no typing. Its grey text is faint for OCR ("FNOUO/07122601." for FNO840/07122601), so it is checked
        # loosely here; the exact check is the ManualBatch cell read before Qty.
        strip = " ".join(near)
        ok = lot_box_shows(strip, want_lot)
        D.shot(os.path.join(out_dir, "3e2-lot-box.jpg"), R)
        log("lot window Batch Number box shows %r (from ManualBatch %s): %s" % (strip, want_lot, "OK" if ok else "NOT SEEN"))
        out["lot_typed"] = want_lot
        out["proposed_lot"] = strip if ok else None
        out["lot_as_rule"] = ok
        tick("lot box read")
    else:
        log("lot window: 'Batch Number *' box label not read")
    st = {}
    try:   # one screen read of the window: counts "Added X of Y", Save & Add / Save located (never pressed)
        st = FD.lot_read(dlg)
        out["lot_read"] = {"counts": st.get("counts"), "rows": [r[0] for r in st.get("rows") or ()],
                           "save_add_at": st.get("save_add"), "save_at": st.get("save")}
    except FD.Stop as e:
        out["lot_read"] = {"stopped": str(e)}
    if "proposed_lot" not in out:   # PACT filled the box itself (as on the FG receipt)
        got = (st.get("box_lots") or [None])[0] if isinstance(out["lot_read"], dict) and "stopped" not in out["lot_read"] else None
        out["proposed_lot"] = got
        out["lot_as_rule"] = lot_seen(got, want_lot)
    log("lot window: %s; lot no %r vs FG rule %s: %s" % (json.dumps(out["lot_read"]), out.get("proposed_lot"), want_lot,
        "same" if out["lot_as_rule"] else "DIFFERENT"))
    if not (out.get("lot_read") or {}).get("save_add_at") and isinstance(out.get("lot_read"), dict):
        R2 = dlg.rectangle()   # same reason as in sp_save_lot: focus on Save & Add hides its label
        D.click(R2.left + 120, R2.top + 18); FD.nap(0.6)
        try:
            st = FD.lot_read(dlg)
            st["save_add"] = st.get("save_add") or save_add_from_lines(st.get("lines")) or same_place(out, dlg)
            out["lot_read"].update(save_add_at=st.get("save_add"), save_at=st.get("save") or out["lot_read"].get("save_at"))
            log("lot window read again after a click on its title: Save & Add at %s" % (st.get("save_add"),))
        except FD.Stop as e:
            log("lot window read again: %s" % e)
    tick("lot window read back (nothing pressed)")
    if not out["lot_as_rule"]:
        raise Stop("lot window shows Batch No %r, not the FG receipt's %s: stopped, nothing saved"
                   % (out.get("proposed_lot"), want_lot))
    if row.get("save_add"):
        # Owner 2026-12-16 "Try one watched save": job test step 4 ONLY (A003770, <= 2 cartons). The lot
        # window's Save & Add is pressed ONCE to see what PACT does with an empty Batch Number box. It may
        # write a lot record (FG's SetQuickBatch). The window's Save, the voucher's Save / Post are never pressed.
        at = (out["lot_read"] or {}).get("save_add_at")
        if not at:
            raise Stop("Save & Add not located on the lot window: not pressed, nothing saved")
        before = len(D.dialogs(w))
        D.click(*at)
        out["save_add_pressed"] = True
        WRITES_SP.append("lot window Save & Add (A003770, owner's watched test)")
        log("WATCHED TEST: lot window Save & Add pressed once at %s" % (at,))
        FD.nap(2.0)
        ds = D.dialogs(w)
        D.shot(os.path.join(out_dir, "3h-after-save-add.jpg"), w.rectangle())
        msgs = []
        for d in ds:
            try:
                msgs.append(" | ".join(l["text"] for l in D.ocr_rect(d.rectangle()))[:500])
            except Exception:
                pass
        out["after_save_add"] = msgs
        log("after Save & Add: %d window(s): %s" % (len(ds), json.dumps(msgs)[:1500]))
        if len(ds) > before:   # PACT's answer on top of the lot window: shown, closed with Esc / OK only
            top = ds[-1]
            D.shot(os.path.join(out_dir, "3h2-pact-answer.jpg"), top.rectangle())
            lines2 = D.ocr_rect(top.rectangle())
            ok = D.find_text(lines2, r"^\s*(OK|Ok)\s*$")
            if ok:
                D.click(*D.center(ok))
            else:
                D.keys("{ESC}")
            FD.nap(1.0)
        R = steady_rect(dlg, FD)
        D.shot(os.path.join(out_dir, "3h3-lot-window-after.jpg"), R)
        try:
            st2 = FD.lot_read(dlg)
            out["after_lot_read"] = {"box_lots": st2.get("box_lots"), "rows": [r[0] for r in st2.get("rows") or ()],
                                     "counts": st2.get("counts"), "text": st2.get("text", "")[:800]}
        except Exception as e:
            out["after_lot_read"] = {"error": str(e)}
        log("lot window after Save & Add: %s" % json.dumps(out["after_lot_read"])[:1500])
        tick("watched Save & Add")
    if row.get("really"):   # a real (armed) run: the lot is saved; the window is closed by its Save
        lr = out.get("lot_read") or {}
        if too_late_to_save():
            close_lot_window(w, D, dlg.rectangle(), out_dir, log)
            raise Stop("PACT is slow today: %.0f s gone before the lot save (limit %d s, the box stops a run at 420 s); "
                       "nothing saved, try again" % (time.time() - RUN_T0, SAVE_LATEST))
        try:
            out["lot_save"] = sp_save_lot(w, dlg, FD, D, want_lot, out_dir, log, at=(lr.get("save_add_at"), lr.get("save_at")))
        except DuplicateLot:
            close_lot_window(w, D, dlg.rectangle(), out_dir, log)
            raise
        tick("lot saved")
        return finish_fill(w, FD, D, row, plan, out, out_dir, log, tick)
    close_lot_window(w, D, R, out_dir, log)
    tick("lot window closed")
    if row.get("redo_check") and not row.get("lot_dots"):   # job test step 6: one more round with a dot, no save
        raise DuplicateLot("redo check (no save): the lot window is opened again with one more dot")
    return finish_fill(w, FD, D, row, plan, out, out_dir, log, tick)


def close_word(lines):
    """Pure, tested. The "Close" (or "Cancel") label of a window: a whole line, else the WORD inside a joined line
    ("Save Close": 18 Dec 13:06, Aloo Sabji's lot window, its two icons read as one line). The one furthest right."""
    hit = [l for l in lines or () if re.fullmatch(r"\s*(Close|Cancel)\s*", str(l.get("text") or ""), re.I)]
    if not hit:
        hit = [wd for l in lines or () for wd in l.get("words") or () if re.fullmatch(r"\s*(Close|Cancel)\s*", str(wd.get("text") or ""), re.I)]
    return max(hit, key=lambda x: x["x"]) if hit else None


def close_lot_window(w, D, R, out_dir, log):
    """Lot window closed WITHOUT saving: ONE click on the icon above Close, then wait. 16 Dec 09:30: a second
    click at the same place (window already gone) landed on PACT's own screen and the draft tab was gone."""
    lines = split_lines(D.ocr_rect(R))
    cl = close_word(lines)
    if cl:
        D.click(cl["x"] + cl["w"] / 2, cl["y"] - 20)
        D.wait_until(lambda: not D.dialogs(w), 12)
    if D.dialogs(w):
        D.keys("{ESC}"); D.wait_until(lambda: not D.dialogs(w), 8)
    if D.dialogs(w):
        raise Stop("lot window did not close (nothing saved; left for a person)")
    log("lot window closed without saving")
    if not any(t == "Stock Secondary Packing" for _, t, _ in D.screen_tabs(w)):
        D.shot(os.path.join(out_dir, "3g-after-lot-close.jpg"), w.rectangle())
        raise Stop("after the lot window closed, the Stock Secondary Packing draft tab is not open any more "
                   "(nothing was saved: no save button was pressed); stopped")


def finish_fill(w, FD, D, row, plan, out, out_dir, log, tick):
    """After the lot window: Warehouse, Batch Allocation, one screen read of line 1. In a real run
    anything not as wanted stops here, BEFORE Post (the lot record may already be saved)."""
    if not any(t == "Stock Secondary Packing" for _, t, _ in D.screen_tabs(w)):
        raise Stop("the Stock Secondary Packing draft tab is not open after the lot window; stopped before Post")
    out["warehouse"] = set_warehouse(w, FD, D, row, out_dir, log)
    tick("Warehouse")
    shown = (row1_from_ocr(D.ocr_rect(w.rectangle())).get("qty") or [None])[0]
    out["cells"]["Qty"] = {"typed": plan["Qty"], "shown": shown, "ok": cell_shows("Qty", shown, plan["Qty"])}
    if STAFF_22DEC and str(out.get("batch_allocation") or "").endswith("chosen"):
        pass   # chosen first, as staff do; not chosen a second time
    else:
      try:
        sp_batch_allocation(w, FD, int(row["batch"]), out_dir, log)
        out["batch_allocation"] = "Batch %d chosen" % int(row["batch"])
      except Exception as e:
        out["batch_allocation"] = "not chosen: %s" % e
        log("Batch Allocation: %s" % e)
        if row.get("really"):
            raise Stop("Batch Allocation Batch %s not chosen (%s): stopped before Post" % (row["batch"], e))
      tick("Batch Allocation")
    D.shot(os.path.join(out_dir, "3f-draft-filled.jpg"), w.rectangle())
    got = row1_from_ocr(D.ocr_rect(w.rectangle()))   # one screen read (the UIA read took 135 s)
    out["lines"] = [{"Qty": (got.get("qty") or [None])[0]}]
    out["head"] = {}
    tick("filled draft read")
    log("line after the test: %s; header %s" % (json.dumps((out["lines"] or [{}])[0]), json.dumps(out["head"])))
    why = pre_post_problem_sp(out, plan)
    out["pre_post_problem"] = why
    if row.get("really") and why:
        raise Stop("before Post: %s; NOT posted" % why)
    return out


PMC_WAREHOUSE = "Ante cold room warehouse"   # owner 2026-12-19: "for secondary carton packing material consumption is Ante cold room"


def pmc_label(parts, top, bottom):
    """Pure, tested. OCR line parts of the Packing Material Consumptions window -> its header label "Warehouse *"
    (upper half of the window, exactly one), else None."""
    hits = [l for l in parts or () if re.fullmatch(r"\s*Warehouse\s*[*\u2022.:]?\s*", str(l.get("text") or ""), re.I)
            and l.get("y", 0) < top + (bottom - top) * 0.55]
    return hits[0] if len(hits) == 1 else None


def pmc_num(t):
    """Pure, tested. A grid number as PACT writes it ("11,93,120.00", "-16,000.00", a long dash for minus) -> float, else None."""
    m = re.fullmatch(r"\s*([-\u2212\u2013\u2014])?\s*(\d[\d,]*(?:\.\d+)?)\s*", str(t or ""))
    if not m:
        return None
    try:
        return (-1 if m.group(1) else 1) * float(m.group(2).replace(",", ""))
    except ValueError:
        return None


def pmc_var_column(words):
    """Pure, tested. OCR words of the consumption window -> the VarQty numbers of its rows, top to bottom, WITHOUT the
    totals line under the grid (the lowest number). Read by the column alone, not by the product code: 19 Dec the
    first row's code cell had the focus box and was not read as a code, so the row was missed. [] when the header is
    not read once."""
    hdr = [wd for wd in words or () if re.fullmatch(r"Var\s*Qty", str(wd.get("text") or "").strip(), re.I)]
    if len(hdr) != 1:
        return []
    h = hdr[0]
    right = h["x"] + h["w"]
    cells = sorted((wd for wd in words if wd["y"] > h["y"] + h["h"] and pmc_num(wd["text"]) is not None
                    and abs((wd["x"] + wd["w"]) - right) <= 40), key=lambda wd: wd["y"])
    vals = [pmc_num(wd["text"]) for wd in cells]
    return vals[:-1] if len(vals) >= 2 else []


def pmc_ready(rows, col=None):
    """Pure, tested. The consumption window's rows -> the reason NOT to press Ok, else None. rows = [(product code,
    VarQty or None)] by code (FG's reader), col = every VarQty number read in the column. Only a number READ below
    zero stops (PACT has no stock of that row in this warehouse and gives it no batch: "Batch Number not defined at
    row 1", three times on 19 Dec with De-Canting Area). A number the screen reader missed does not stop: PACT checks
    stock itself at Ok, and on 19 Dec two runs were cancelled with all four rows in stock on the screen."""
    bad = [c for c, v in rows or () if v is not None and v < 0]
    if bad:
        return "no stock in %s for %s" % (PMC_WAREHOUSE, ", ".join(bad))
    neg = [v for v in col or () if v is not None and v < 0]
    if neg:
        return "a VarQty below zero (%s) in the consumption window: no stock in %s" % (", ".join("%g" % v for v in neg), PMC_WAREHOUSE)
    return None


PMC_CANCELLED = []   # this run's clean cancels of the consumption window (the one-try lock is not used up by them)


class _PmcAbort(Exception):
    """Not a Stop on purpose: FG's packing step retries its Batch Allocation on a Stop; this one must pass through."""


def sp_packing_ok(FD, D, orig, w, pk, batch, out_dir, log):
    """Secondary only. PACT's Packing Material Consumptions window opens after Post on De-Canting Area (the FG robot's
    warehouse); a carton's packs, box, labels and tape are consumed from Ante cold room (owner 2026-12-19; PACT's stock
    shows it: FGO618, RM0443, RM0270, RM0135 go down there with every carton voucher). So: header Warehouse -> Ante
    cold room, every row read with stock, THEN FG's own packing step (Batch Allocation, Ok). Anything not read as
    wanted: Cancel, the draft closed unsaved, NOT posted (nothing is left open for a person)."""
    def cancel(why, win=None):
        R = (win or pk).rectangle()
        words = [wd for l in D.ocr_rect(R) for wd in l["words"]]
        top = R.top + (R.bottom - R.top) * 0.25
        cs = [wd for wd in words if wd["text"].strip().lower() == "cancel" and wd["y"] < top]
        if len(cs) != 1:
            raise Stop("check PACT: consumption window Cancel not read once (%d); left open. %s" % (len(cs), why))
        FD.press(cs[0]["x"] + cs[0]["w"] / 2, cs[0]["y"] - 12, label="Cancel"); FD.nap(2.0)
        if not D.dialogs(w):
            FD.close_fg_tabs(w)
            PMC_CANCELLED.append(why)   # Cancel pressed and the draft closed: nothing can have been saved
            log("consumption window cancelled, draft closed without saving")
        raise FD.NotPosted("NOT posted: %s (Cancel pressed, nothing saved)" % why)

    R = pk.rectangle()
    D.shot(os.path.join(out_dir, "11b-consumption-window.jpg"), R)
    if CONSUMED:   # the consumption voucher is saved: never a second consumption for the same cartons
        cancel("PACT asked for the consumption again although %s is saved for these cartons" % CONSUMED[-1])
    lab = pmc_label(split_lines(D.ocr_rect(R)), R.top, R.bottom)
    if not lab:
        cancel("the consumption window's Warehouse label was not read")
    combo = FD.combo_at(lab["x"] + 80, lab["y"] + lab["h"] + 12)
    if combo is None:
        cancel("the consumption window's Warehouse box was not found under its label")
    cl, ct, cr, cb = FD._rect(combo)
    D.click(cl + 40, (ct + cb) / 2); FD.nap(0.5)
    from pywinauto.uia_defines import IUIA
    dll = IUIA().UIA_dll
    try:
        combo.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
            dll.IUIAutomationExpandCollapsePattern).Expand()
    except Exception as e:
        log("consumption Warehouse: Expand failed (%s), clicking the arrow" % e)
        D.click(cr - 8, (ct + cb) / 2)
    FD.nap(1.5)
    how = sp_clip_paste(FD, PMC_WAREHOUSE); FD.nap(1.2)
    pop = split_lines(D.ocr(int(cl), int(cb + 2), int(cl + 430), int(cb + 240)))
    D.shot(os.path.join(out_dir, "11b-consumption-warehouse-list.jpg"), R)
    hit = warehouse_hit(pop, PMC_WAREHOUSE)
    log("consumption Warehouse: %r %s; list reads %s" % (PMC_WAREHOUSE, how, [l["text"] for l in pop][:12]))
    if hit:
        D.click(hit["x"] + 20, hit["y"] + hit["h"] / 2); FD.nap(1.2)
    D.keys("{TAB}"); FD.nap(4.0)

    def problem(when):
        """The reason not to go on (Warehouse box not Ante cold room, or a row without stock), else None."""
        shown = " ".join(l["text"] for sc in (3, 4) for l in D.ocr(int(cl) - 2, int(ct) - 5, int(cr) - 18, int(cb) + 5, scale=sc))
        try:
            sel = FD._selection(combo, dll)
            shown += " " + (sel[0] if sel else "") + " " + " ".join(d.window_text() for d in combo.descendants(control_type="Text"))
        except Exception:
            pass
        Rn = pk.rectangle()
        words = [wd for l in D.ocr_rect(Rn) for wd in l["words"]]
        rows, col = FD.packing_var_rows(words), pmc_var_column(words)
        hdr = [wd for wd in words if re.fullmatch(r"Var\s*Qty", wd["text"].strip(), re.I)]
        if len(hdr) == 1:   # the column once more, zoomed, with FG's tolerant number reader (a number split in two is joined)
            h = hdr[0]
            try:
                band = D.ocr(int(h["x"] - 80), int(h["y"] + h["h"] + 2), int(h["x"] + h["w"] + 14), int(Rn.bottom - 4), scale=3)
                col = col + [n for l in band for n in [FD.var_num(wd["text"]) for wd in FD.join_close(l["words"])] if n is not None]
            except Exception as e:
                log("consumption window: zoomed VarQty read failed (%r)" % (e,))
        D.shot(os.path.join(out_dir, "11b-consumption-%s.jpg" % when), Rn)
        log("consumption window %s: Warehouse shows %r, VarQty by code %s, column reads %s" % (when, shown.strip()[:60], rows, col))
        if not warehouse_shows(shown, PMC_WAREHOUSE):
            return "the consumption window's Warehouse shows %r, not %s" % (shown.strip()[:60], PMC_WAREHOUSE)
        return pmc_ready(rows, col)

    why = problem("warehouse-set")
    if why:
        cancel(why)
    # FG's own step picks the Batch Allocation and presses Ok. Checked once more right after the batch is picked
    # (PACT reloads the rows then): never an Ok on a row without stock.
    real_set = FD.set_batch_allocation

    def set_and_check(*a, **k):
        # 23 Dec DASH-SP-97004240: the paste-into-list way (search=True) left PACT not answering UIA for a minute,
        # twice, and saved no time (15.4 s vs 16.1 s) -> the list is read as before
        out = real_set(*a, **k)
        FD.nap(3.0)
        again = problem("batch-set")
        if again:
            raise _PmcAbort(again)
        return out

    FD.set_batch_allocation = set_and_check
    try:
        out = orig(w, pk, batch, out_dir, log)
    except _PmcAbort as e:
        cancel(str(e))
    finally:
        FD.set_batch_allocation = real_set
    # 21 Dec (DASH-SP-98…, 12:23): after this Ok PACT filled the lot columns but kept the window open, and FG's rule
    # "form still Draft after the packing Ok: press Post again" then clicked into this window (nothing was saved).
    # Secondary: watch the window here; FG's re-Post never runs while it is open.
    left = pmc_after_ok(w, FD, D, pk, out_dir, log)
    if left:
        cancel(left)
    # 22 Dec (DASH-SP-98…, 05:14): the window closed after this Ok, the form stayed a Draft; FG's "Post again" then
    # reopened it already filled (Ante cold room, Batch 1, a lot on every row) and nobody pressed its Ok: nothing
    # was saved. Secondary: Post again here and press the refilled window's Ok once, after checking it.
    pmc_repost(w, FD, D, out_dir, log, cancel)
    return out


PMC_LOT_RE = re.compile(r"[A-Z]{2}[A-Z0-9O]{3,5}/\d{4,}")


def pmc_second_ready(text, rows, lots):
    """Pure, tested. The consumption window as PACT reopens it on the 2nd Post (its whole OCR text, FG's VarQty rows,
    the number of lot cells read) -> None when it may be Ok'd, else the reason: Warehouse Ante cold room, Batch 1,
    every row read with VarQty >= 0, and a lot (BatchNo) shown for every row."""
    if not warehouse_shows(text, PMC_WAREHOUSE):
        return "the reopened consumption window does not show %s" % PMC_WAREHOUSE
    if not re.search(r"Batch\s*1(?!\d)", text):
        return "the reopened consumption window does not show Batch 1"
    if not rows:
        return "the reopened consumption window's rows were not read"
    bad = [(c, v) for c, v in rows if v is None or v < 0]
    if bad:
        return "the reopened consumption window has rows without stock or not read: %s" % bad
    if lots < len(rows):
        return "the reopened consumption window shows lots on %d of %d rows" % (lots, len(rows))
    return None


def pmc_repost(w, FD, D, out_dir, log, cancel):
    """After the consumption window closed on its Ok while the carton form is still a Draft: press Post once more
    (the staff order: Batch, Ok, Post); PACT reopens the window filled -> checked -> its Ok once -> watched.
    Returns when PACT has nothing more for the robot (FG's post loop then reads the result)."""
    FD.nap(3.0)
    if D.dialogs(w):
        return   # a message: FG's post loop answers or stops on it
    st = FD.doc_state(w, badge_only=True)
    if not (st.get("badge") or "").startswith("Draft"):
        return
    before2 = FD.doc_state(w)
    how, x, y = FD.post_button(w)
    log("Secondary: form still Draft after the consumption Ok: Post pressed again (%s at %d,%d); form %s" % (how, x, y, before2))
    FD.press(x, y, label="Post")

    def saved_now():
        # 22 Dec 13:20 UTC (SSP-26-27/4591): this 2nd Post SAVED the voucher; PACT cleared the form to the next number
        # (a new Draft). FG's loop then saw "Draft" and wanted a 3rd Post (refused by the press limit).
        try:
            now = FD.doc_state(w)
            if FD.new_draft_after_post(before2, now, FD.line_one_empty(w)):
                SAVED_SEEN.append(dict(before2))
                log("2nd Post: PACT saved the voucher (form moved on from %s to %s, line 1 blank): no more Post"
                    % (before2.get("no"), now.get("no")))
                return True
        except Exception as e:
            log("2nd Post: saved check not read (%r)" % (e,))
        return False

    pk2, t0 = None, time.time()
    while time.time() - t0 < 30:
        FD.nap(2.0)
        try:
            ds = D.dialogs(w)
        except Exception as e:
            log("2nd Post: PACT not answering (%r), waiting" % (e,))
            continue
        if ds:
            pk2 = ds[-1]
            break
        st = FD.doc_state(w, badge_only=True)
        if not (st.get("badge") or "").startswith("Draft"):
            log("2nd Post: form now %r" % st.get("badge"))
            return
        if saved_now():
            return
    if pk2 is None:
        return
    FD.nap(2.0)
    R = pk2.rectangle()
    lines = D.ocr_rect(R)
    text = " | ".join(l["text"] for l in lines)
    D.shot(os.path.join(out_dir, "11f-reopened-window.jpg"), R)
    if not re.search(r"Packing\s*Material\s*Consumptions", text, re.I):
        log("2nd Post: PACT shows %s" % text[:300])
        return   # not the consumption window: FG's post loop handles it
    words = [wd for l in lines for wd in l["words"]]
    rows = FD.packing_var_rows(words)
    lots = sum(1 for wd in words if PMC_LOT_RE.match(wd["text"].strip()))
    log("2nd Post: consumption window reopened: VarQty %s, lots read %d; %s" % (rows, lots, text[:400]))
    why = pmc_second_ready(text, rows, lots)
    if why:
        cancel(why, pk2)
    top = R.top + (R.bottom - R.top) * 0.25
    oks = [wd for wd in words if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I) and wd["y"] < top]
    if len(oks) != 1:
        cancel("the reopened consumption window's Ok was not read once (%d)" % len(oks), pk2)
    FD.press(oks[0]["x"] + oks[0]["w"] / 2, oks[0]["y"] - 12, label="Ok")
    FD.WRITES.append("packing ok 2")
    log("2nd Post: reopened consumption window checked (Ante, Batch 1, lots on all rows): Ok pressed")
    left = pmc_after_ok(w, FD, D, pk2, out_dir, log)
    if left:
        cancel(left, pk2)
    FD.nap(3.0)
    if not D.dialogs(w):
        st = FD.doc_state(w)
        log("after the 2nd consumption Ok: form %s" % (st,))
        D.shot(os.path.join(out_dir, "11g-after-second-ok.jpg"), w.rectangle())
        saved_now()


PMC_OK_WAIT = 45.0     # s the consumption window may stay open after Ok before the robot cancels it


def pmc_after_ok(w, FD, D, pk, out_dir, log, wait=None):
    """After the consumption window's Ok. None = the window closed (or another PACT message came up: FG's post loop
    answers or stops on it); else the reason to Cancel (the window stayed open and PACT answers). While PACT does not
    answer (saving) nothing is pressed and the wait goes on (up to 3 min, as for FG)."""
    t0, n, last = time.time(), 0, ""
    end = t0 + (PMC_OK_WAIT if wait is None else wait)
    while True:
        FD.nap(2.0)
        try:
            ds = D.dialogs(w)
            texts = []
            for d in ds:
                R = d.rectangle()
                texts.append(" | ".join(l["text"] for l in D.ocr(R.left, R.top, R.right, R.top + int((R.bottom - R.top) * 0.3))))
        except Exception as e:
            if time.time() - t0 > 180:
                return "PACT did not answer for 3 min after the consumption Ok"
            log("consumption Ok: PACT not answering (%r), waiting, nothing pressed" % (e,))
            end = max(end, time.time() + 10)
            continue
        open_pmc = [t for t in texts if re.search(r"Packing\s*Material\s*Consumptions", t, re.I)]
        if not open_pmc:
            log("consumption window closed after Ok (%d s)%s" % (time.time() - t0, (": " + " || ".join(texts)[:200]) if texts else ""))
            return None
        if len(texts) > len(open_pmc):
            log("consumption Ok: PACT shows a message over the window: %s" % " || ".join(texts)[:300])
            D.shot(os.path.join(out_dir, "11e-after-ok-message.jpg"), ds[-1].rectangle())
            return None
        if n < 8:
            D.shot(os.path.join(out_dir, "11e-after-ok-%d.jpg" % n), pk.rectangle()); n += 1
        if open_pmc[0] != last:
            log("consumption window still open after Ok (%d s): %s" % (time.time() - t0, open_pmc[0][:240]))
            last = open_pmc[0]
        if time.time() > end:
            R = pk.rectangle()
            whole = " | ".join(l["text"] for l in D.ocr_rect(R))
            D.shot(os.path.join(out_dir, "11e-after-ok-final.jpg"), R)
            log("consumption window after Ok, whole text: %s" % whole[:900])
            return "PACT kept the consumption window open %d s after Ok (did not take it)" % (time.time() - t0)


def pmc_refused_cleanup(w, FD, D, err, log):
    """After a real Post that ended without a voucher number: when the carton form is still a Draft and PACT's
    consumption window is still open, PACT did not take the consumption (it closes that window when it does). Then:
    Cancel, the draft closed unsaved -> the reason to report ("NOT posted ..."), else None (nothing touched)."""
    if '"badge": "Draft"' not in str(err):
        return None
    ds = D.dialogs(w)
    if not ds:
        return None
    R = ds[-1].rectangle()
    lines = D.ocr_rect(R)
    text = " | ".join(l["text"] for l in lines)
    if not re.search(r"Packing\s*Material\s*Consumptions", text, re.I):
        return None
    top = R.top + (R.bottom - R.top) * 0.25
    cs = [wd for l in lines for wd in l["words"] if wd["text"].strip().lower() == "cancel" and wd["y"] < top]
    if len(cs) != 1:
        return None
    FD.press(cs[0]["x"] + cs[0]["w"] / 2, cs[0]["y"] - 12, label="Cancel"); FD.nap(2.0)
    if D.dialogs(w):
        return None
    FD.close_fg_tabs(w)
    PMC_CANCELLED.append("refused after Ok")
    log("PACT kept its consumption window open after Ok (not accepted): Cancel pressed, draft closed without saving")
    return "NOT posted: PACT did not accept the consumption window (%s); Cancel pressed, draft closed, nothing saved" % text[:160]


# ---------------------------------------------------------------- consumption voucher first (staff's order)
# 22 Dec 2026 (owner: "fix it, make it work like FG"): PACT's Process Flow shows every carton job of the staff with its own
# Packing Material Consumptions voucher (ISP2-26-27/9834 for the 19-12 Aloo Sabji job: packs, boxes, labels, tape) next to
# the Stock Secondary Packing voucher (SSP-26-27/4564); the staff's recording of SSP 4535 shows Post -> "Saving
# Document" -> saved, no consumption window. Without that voucher PACT opens the consumption window inside the carton
# Post and the carton voucher then fails "Batch Number not defined at row 1" (7 tries, 19-22 Dec). So the robot posts the
# consumption voucher FIRST: Packing Material Consumptions, Pending List -> the carton job, Link Info "Remaining Qty" =
# the challan's cartons (PACT works out packs / boxes / labels / tape: 2 cartons -> 16000 g, 4, 2, 0.1, seen 22 Dec),
# Select All, Add Rows, Ok, Warehouse Ante cold room, Batch Allocation, Post. Then the carton voucher as before.
PMC_FORM = {"title": "Packing Material Consumptions", "menu": "Packing Material Consumptions"}
CONSUMED_DIR = os.path.join(HERE, "sp-consumed")   # one file per challan whose consumption voucher PACT saved
SAVED_SEEN = []   # this run: the carton form's state before the 2nd Post, once PACT is seen to have saved the voucher
CONSUMED = []   # this run: the consumption voucher saved for the challan (PACT must not ask for it again)


def consumed_doc(ref, folder=None):
    """The consumption voucher saved earlier for this challan (a retry must not consume twice), else None."""
    try:
        with open(os.path.join(folder or CONSUMED_DIR, re.sub(r"[^A-Za-z0-9_-]", "_", str(ref)) + ".txt"), encoding="utf-8") as f:
            return f.read().strip() or None
    except OSError:
        return None


def note_consumed(ref, doc, folder=None):
    d = folder or CONSUMED_DIR
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, re.sub(r"[^A-Za-z0-9_-]", "_", str(ref)) + ".txt"), "w", encoding="utf-8") as f:
        f.write(str(doc))


def cell_num(t):
    """Pure, tested. A Link Info cell as read: a number, also when PACT cut it at the cell edge ("360,000.0000(",
    "344,000.0000I") -> float, else None. Text with letters before or inside the number is not a number."""
    m = re.fullmatch(r"\s*(-?\d[\d,]*(?:\.\d*)?)[(\[{|Il!]?\s*", str(t or ""))
    if not m:
        return None
    try:
        return float(m.group(1).replace(",", "").rstrip(".") or "x")
    except ValueError:
        return None


PMC_LINK_COLS = ["QOH", "Qty", "Wastage", "NetQty", "Issued", "Balance", "Yield"]   # Link Info's number columns, in order


def pmc_link_rows(words, code_re=None):
    """Pure, tested. OCR words of the consumption form's Link Info -> [{code, qty, issued, yield}] of the upper grid.
    Every row shows the 7 number columns QOH, Qty, Wastage, Net Qty, Issued, Balance, Yield/Iss (0 is written as 0):
    the row's last 7 numbers right of its code are taken in that order (a number read in the product name comes
    before them); fewer than 7 -> the row's values are None (not guessed). [] when the 'Issued' header is not read."""
    code_re = code_re or re.compile(r"[A-Z]{2}[0-9O]{3,5}")
    ws = list(words or ())
    iss = [wd for wd in ws if re.fullmatch(r"Issued", wd["text"].strip(), re.I)]
    if len(iss) != 1:
        return []
    hy = iss[0]["y"] + iss[0]["h"] / 2.0
    rows = []
    for c in sorted((wd for wd in ws if code_re.fullmatch(wd["text"].strip()) and wd["y"] > hy + 6), key=lambda wd: wd["y"]):
        if rows and abs(c["y"] - rows[-1]["_y"]) < 6:
            continue
        cy = c["y"] + c["h"] / 2.0
        nums = [cell_num(wd["text"]) for wd in sorted(ws, key=lambda x: x["x"])
                if abs(wd["y"] + wd["h"] / 2.0 - cy) <= 8 and wd["x"] > c["x"] + c["w"] and cell_num(wd["text"]) is not None]
        vals = dict(zip(PMC_LINK_COLS, nums[-7:])) if len(nums) >= 7 else {}
        rows.append({"code": c["text"].strip(), "qty": vals.get("Qty"), "issued": vals.get("Issued"),
                     "yield": vals.get("Yield"), "_y": c["y"], "_x": c["x"]})
    return rows


def pmc_link_check(rem_before, rem_after, cartons):
    """Pure, tested. Link Info's Remaining Qty box (read through Windows' control data) before and after the challan's
    cartons were typed -> None when PACT took them (PACT itself then works out packs / boxes / labels / tape in the job's
    proportion: 2 cartons -> 16000 g, 4, 2, 0.1 on 22 Dec), else the reason."""
    if rem_after is None or abs(rem_after - float(cartons)) > 1e-6:
        return "Link Info's Remaining Qty shows %s, not the challan's %g cartons" % (rem_after, cartons)
    if rem_before is not None and float(cartons) > rem_before + 1e-6:
        return "the challan's %g cartons are more than the job's %g remaining" % (cartons, rem_before)
    return None


def pmc_form_rows(lines, codes):
    """Pure, tested. The consumption form's grid lines ({column: text}, Windows' control data) and Link Info's product
    codes -> ([(code, Qty, VarQty)], reason or None): one line per Link Info row, each with a Qty above zero."""
    got = []
    for ln in lines or ():
        code = (ln.get("Product Code") or "").strip()
        if not code:
            continue
        got.append((code, cell_num(ln.get("Qty")), cell_num(ln.get("VarQty"))))
    if len(got) != len(codes):
        return got, "the consumption form shows %d lines, Link Info had %d" % (len(got), len(codes))
    bad = [c for c, q, v in got if not q or q <= 0]
    if bad:
        return got, "no Qty on the consumption form for %s" % ", ".join(bad)
    return got, None


def pmc_form_ready(text, rows, n_link):
    """Pure, tested. The consumption form before Post (whole OCR text, FG's VarQty rows) -> None, else the reason."""
    if not warehouse_shows(text, PMC_WAREHOUSE):
        return "the consumption form's Warehouse is not %s" % PMC_WAREHOUSE
    if len(rows) != n_link:
        return "the consumption form shows %d rows, Link Info had %d" % (len(rows), n_link)
    return pmc_ready(rows)


def consumption_saved(before, now):
    """Pure, tested. The consumption form's Doc No state before Post and now ({prefix, no, badge}) -> the saved voucher
    ("ISP2-26-27/9957") when PACT moved on to a new Draft with a higher number, else None."""
    try:
        b, n = int(str((before or {}).get("no") or "")), int(str((now or {}).get("no") or ""))
    except ValueError:
        return None
    if n > b and str((now or {}).get("badge") or "").startswith("Draft"):
        return "ISP2-%s%d" % ((before or {}).get("prefix") or "26-27/", b)
    return None


def open_flow_form(w, FD, D, title, log):
    """A form from PACT's Flows screen: click the tile whose label ends the title (one click opens it, 22 Dec)."""
    last = title.split()[-1]
    first = title.split()[0]
    for t, tt, sel in D.screen_tabs(w):
        if tt == title:   # one left from an earlier run: closed ("No" to saving) so only the new draft is open
            FD.close_fg_tabs(w)
            break
    for t, tt, sel in D.screen_tabs(w):
        if tt.strip().lower() == "flows" and not sel:
            t.select(); FD.nap(1.5)
    R = w.rectangle()
    words = [wd for l in D.ocr_rect(R) for wd in l["words"]]
    ends = [wd for wd in words if wd["text"].strip().lower() == last.lower()]
    hits = [e for e in ends if any(wd["text"].strip().lower() == first.lower() and abs(wd["x"] + wd["w"] / 2 - (e["x"] + e["w"] / 2)) < 40
                                   and 0 < e["y"] - wd["y"] < 50 for wd in words)]
    if len(hits) != 1:
        raise Stop("'%s' not found once on the Flows screen (%d)" % (title, len(hits)))
    e = hits[0]
    top = min(wd["y"] for wd in words if wd["text"].strip().lower() == first.lower()
              and abs(wd["x"] + wd["w"] / 2 - (e["x"] + e["w"] / 2)) < 40 and 0 < e["y"] - wd["y"] < 50)
    D.click(e["x"] + e["w"] / 2, top + 5)
    form = D.wait_until(lambda: next((t for t, tt, sel in D.screen_tabs(w) if tt == title and sel), None), 30)
    if not form:
        raise Stop("%s form did not open" % title)
    FD.nap(2.0)
    log("%s draft open" % title)
    return form


def pmc_header_warehouse(FD, D, R, out_dir, log, tag):
    """Header Warehouse of the consumption form / window -> Ante cold room (as sp_packing_ok). Reason or None."""
    lab = pmc_label(split_lines(D.ocr_rect(R)), R.top, R.bottom)
    if not lab:
        return "the consumption Warehouse label was not read"
    combo = FD.combo_at(lab["x"] + 80, lab["y"] + lab["h"] + 12)
    if combo is None:
        return "the consumption Warehouse box was not found under its label"
    cl, ct, cr, cb = FD._rect(combo)
    D.click(cl + 40, (ct + cb) / 2); FD.nap(0.5)
    from pywinauto.uia_defines import IUIA
    dll = IUIA().UIA_dll
    try:
        combo.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
            dll.IUIAutomationExpandCollapsePattern).Expand()
    except Exception as e:
        log("consumption Warehouse: Expand failed (%s), clicking the arrow" % e)
        D.click(cr - 8, (ct + cb) / 2)
    FD.nap(1.5)
    how = sp_clip_paste(FD, PMC_WAREHOUSE); FD.nap(1.2)
    pop = split_lines(D.ocr(int(cl), int(cb + 2), int(cl + 430), int(cb + 240)))
    D.shot(os.path.join(out_dir, "%s-warehouse-list.jpg" % tag), R)
    hit = warehouse_hit(pop, PMC_WAREHOUSE)
    log("consumption Warehouse: %r %s; list reads %s" % (PMC_WAREHOUSE, how, [l["text"] for l in pop][:12]))
    if hit:
        D.click(hit["x"] + 20, hit["y"] + hit["h"] / 2); FD.nap(1.2)
    D.keys("{TAB}"); FD.nap(4.0)
    return None


def link_box_num(FD, D, r, log):
    """The number in the box under a Link Info header label (Remaining Qty): Windows' control data, else None."""
    el = FD.edit_at(r["x"] + 30, r["y"] + r["h"] + 12)
    if el is None:
        log("Link Info: no text box under %r" % r["text"])
        return None
    t = ""
    try:
        t = el.get_value()
    except Exception:
        try:
            t = el.window_text()
        except Exception:
            t = ""
    return cell_num(t)


def pmc_link_info(w, dlg, FD, D, cartons, out_dir, log, job_name=""):
    """The consumption form's Link Info for the carton job: Remaining Qty = cartons, checked, Select All, Add Rows, Ok."""
    R = dlg.rectangle()
    words = [wd for l in D.ocr_rect(R) for wd in l["words"]]
    D.shot(os.path.join(out_dir, "1c2-link-info.jpg"), R)
    rem = [wd for wd in words if re.fullmatch(r"Remaining", wd["text"].strip(), re.I)]
    if len(rem) != 1:
        raise Stop("consumption Link Info: 'Remaining Qty' not read once")
    r = rem[0]
    rem_before = link_box_num(FD, D, r, log)
    D.click(r["x"] + 30, r["y"] + r["h"] + 12); FD.nap(0.4)
    D.keys("^a"); FD.nap(0.2)
    how = FD.paste_once("%g" % float(cartons)); FD.nap(0.4)
    D.keys("{TAB}"); FD.nap(3.0)
    rem_after = link_box_num(FD, D, r, log)
    words = [wd for l in D.ocr_rect(R) for wd in l["words"]]
    rows = pmc_link_rows(words, FD.PACK_CODE_RE)
    D.shot(os.path.join(out_dir, "1c3-link-info-cartons.jpg"), R)
    for x in rows:
        cy = x["_y"] + 5
        log("consumption Link Info row %s reads: %s" % (x["code"], " | ".join(
            wd["text"] for wd in sorted(words, key=lambda q: q["x"]) if abs(wd["y"] + wd["h"] / 2.0 - cy) <= 8)[:300]))
    log("consumption Link Info: Remaining Qty %s -> %s (%g %s); rows %s"
        % (rem_before, rem_after, float(cartons), how, [x["code"] for x in rows]))
    if not rows:
        raise Stop("consumption voucher not started: Link Info rows were not read (nothing saved)")
    why = pmc_link_check(rem_before, rem_after, cartons)
    if why:
        raise Stop("consumption voucher not started: %s (nothing saved)" % why)
    # 22 Dec no-save run: a click on "Select All" ticked nothing; the FG robot ticks the row's own box ("√" column,
    # about 17 px left of the row's product code), so every row is ticked that way.
    for x in rows:
        cw = [wd for wd in words if wd["text"].strip() == x["code"] and abs(wd["y"] - x["_y"]) < 4]
        cx = (cw[0]["x"] if cw else x.get("_x", 0)) - 17
        D.click(cx, x["_y"] + (cw[0]["h"] / 2 if cw else 6)); FD.nap(0.6)
    D.shot(os.path.join(out_dir, "1c3b-link-info-ticked.jpg"), R)
    add = [wd for wd in words if re.fullmatch(r"Add", wd["text"].strip(), re.I)]
    if len(add) != 1:
        raise Stop("consumption Link Info: 'Add Rows' not read once (%d)" % len(add))
    D.click(add[0]["x"] + 20, add[0]["y"] - 16); FD.nap(2.0)
    low_top = max(x["_y"] for x in rows) + 20
    low = [wd for l in D.ocr(R.left, int(low_top), R.right, R.bottom - 50) for wd in l["words"]]
    got = sum(1 for wd in low if FD.PACK_CODE_RE.fullmatch(wd["text"].strip()))
    D.shot(os.path.join(out_dir, "1c4-link-info-rows-added.jpg"), R)
    if got < len(rows):
        raise Stop("consumption Link Info: %d of %d rows in the lower grid after ticking + Add Rows (nothing saved)" % (got, len(rows)))
    ok = next((wd for l in D.ocr(R.left, R.bottom - 80, R.right, R.bottom) for wd in l["words"]
               if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I)), None)
    if not ok:
        raise Stop("consumption Link Info: Ok not read")
    D.click(ok["x"] + ok["w"] / 2, ok["y"] - 20)
    if not D.wait_until(lambda: not D.dialogs(w), 20):
        raise Stop("consumption Link Info still open after Ok")
    FD.nap(2.0)
    return rows


def consume_first(w, FD, D, row, out_dir, log, tick, really):
    """Staff's first voucher for a carton challan: Packing Material Consumptions for the challan's cartons, from Ante cold
    room, Batch N, posted (really) or checked and closed unsaved. Returns {doc | checked | skipped}."""
    ref = row.get("ref")
    done = consumed_doc(ref)
    if done:
        CONSUMED.append(done)
        log("consumption voucher %s already saved for %s: not made again" % (done, ref))
        return {"doc": done, "skipped": True}
    cartons = float(row.get("qty") or 0)
    if cartons <= 0:
        raise Stop("challan has no cartons")
    keep = FD.FORM
    FD.FORM = dict(PMC_FORM)
    posted = False
    try:
        form_el = open_flow_form(w, FD, D, PMC_FORM["title"], log)
        D.shot(os.path.join(out_dir, "1c1-consumption-draft.jpg"), w.rectangle())
        tick("consumption form open")
        code = FD.job_code(row["job_name"])
        dlg = FD.open_pending_search(w, form_el, log)
        dlg = FD.search_pick_job(w, dlg, code, row["job_name"], out_dir, log)
        tick("consumption: job picked")
        rows = pmc_link_info(w, dlg, FD, D, cartons, out_dir, log, row.get("job_name"))
        tick("consumption: Link Info done")
        FD.set_narration(w, ref, out_dir, log)   # "Entered by AI - <challan>", as on the carton voucher
        R = w.rectangle()
        why = pmc_header_warehouse(FD, D, R, out_dir, log, "1c5")
        if why:
            raise Stop("consumption voucher not posted: %s (nothing saved)" % why)
        FD.set_batch_allocation(w, row.get("batch") or 1, out_dir, log)
        FD.nap(3.0)
        lines = D.ocr_rect(R)
        text = " | ".join(l["text"] for l in lines)
        got, why = pmc_form_rows(grid_lines(form_el, w, FD, D, log, most=12), [x["code"] for x in rows])
        D.shot(os.path.join(out_dir, "1c6-consumption-filled.jpg"), R)
        log("consumption form filled (code, Qty, VarQty): %s; %s" % (got, text[:300]))
        why = why or pmc_form_ready(text, [(c, v) for c, q, v in got], len(rows))
        if why:
            raise Stop("consumption voucher not posted: %s (nothing saved)" % why)
        if not really:
            log("consumption voucher checked (no save): %d rows, Ante cold room, Batch %s; closing it unsaved"
                % (len(rows), row.get("batch") or 1))
            return {"checked": True, "rows": [(x["code"], x["yield"]) for x in rows]}
        FD.ALLOWED["post"] = FD.ALLOWED.get("post", 0) + 1
        before = FD.doc_state(w)
        log("consumption voucher before Post: %s" % (before,))
        how, x, y = FD.post_button(w)
        log("consumption voucher: Post (%s at %d,%d)" % (how, x, y))
        FD.press(x, y, label="Post")
        posted = True
        WRITES_SP.append("consumption post")
        doc, t0 = None, time.time()
        while time.time() - t0 < 90 and not doc:
            FD.nap(2.0)
            try:
                ds = D.dialogs(w)
            except Exception:
                continue
            if ds:
                t = " | ".join(l["text"] for l in D.ocr_rect(ds[-1].rectangle()))
                D.shot(os.path.join(out_dir, "1c7-after-post-message.jpg"), ds[-1].rectangle())
                doc = FD.saved_doc(t)
                if not doc:
                    raise Stop("POSTED? check PACT: the consumption voucher's Post showed %s; carton voucher not started" % t[:300])
                break
            band = " | ".join(l["text"] for l in D.ocr(R.left, R.top, R.right, R.top + int((R.bottom - R.top) * 0.4)))
            doc = FD.saved_doc(band)
            if not doc and time.time() - t0 > 4:
                # 22 Dec (ISP2-26-27/9957): PACT saved, cleared the form to a new blank draft with the next number,
                # and its short "Saved as" note was gone before it was read
                doc = consumption_saved(before, FD.doc_state(w))
                if doc:
                    log("consumption form cleared to the next number: saved as %s" % doc)
        D.shot(os.path.join(out_dir, "1c7-after-post.jpg"), R)
        if not doc:
            raise Stop("POSTED? check PACT: no consumption voucher number read after Post; carton voucher not started")
        note_consumed(ref, doc)
        CONSUMED.append(doc)
        log("consumption voucher saved: %s" % doc)
        tick("consumption posted")
        return {"doc": doc}
    finally:
        try:
            if not D.dialogs(w):
                FD.close_fg_tabs(w)   # the saved voucher's next blank draft / the unsaved checked one ("No" to saving)
            elif not posted:
                close_popups(w, D, log)
                if not D.dialogs(w):
                    FD.close_fg_tabs(w)
        except Exception as e:
            log("closing the consumption form: %s" % e)
        FD.FORM = keep


def post_step(w, FD, D, row, out_dir, log, tick):
    """Narration "Entered by AI - <ref>" (as FG / WIP), then Post. A no-save run only finds the Post
    button (nothing pressed); an armed run presses it once (FG's post_receipt: a confirm gets Yes once,
    'Saved as SSP-26-27/NNNN' gets Ok) and must end with PACT's voucher number."""
    out = {}
    try:
        sp_narration(w, FD, row["ref"], out_dir, log)
        out["narration"] = narration_text(row["ref"])
    except Exception as e:
        if row.get("really"):
            raise Stop("narration not typed (%s): NOT posted" % e)
        out["narration"] = "not typed: %s" % e
    tick("narration")
    orig = FD.packing_ok   # FG's file is not changed: only this Secondary run sees the Secondary consumption step
    real_press = FD.press
    SAVED_SEEN[:] = []
    if row.get("really"):
        FD.packing_ok = lambda w_, pk, b_, od, lg: sp_packing_ok(FD, D, orig, w_, pk, b_, od, lg)

        def press_unless_saved(x, y, label):
            if SAVED_SEEN and re.sub(r"\s+", " ", str(label or "")).strip().lower() == "post":
                log("Post NOT pressed again: PACT already saved this voucher (the form shows the next number)")
                return
            return real_press(x, y, label=label)
        FD.press = press_unless_saved
    try:
        try:
            p = FD.post_receipt(w, out_dir, log, bool(row.get("really")), batch=int(row["batch"]))
        finally:
            FD.packing_ok = orig
            FD.press = real_press
    except Exception as e:
        if row.get("really"):
            why = None
            try:
                why = pmc_refused_cleanup(w, FD, D, e, log)
            except Exception as e2:
                log("clean-up after the refused Post failed: %r" % (e2,))
            if why:
                raise FD.NotPosted(why)
            raise
        out["post"] = "Post button not found: %s" % e
        log("no-save: %s" % out["post"])
        tick("Post located")
        return out
    out.update({k: p.get(k) for k in ("before", "post_at", "doc", "doc_range", "messages", "after") if k in p})
    if row.get("really"):
        WRITES_SP.append("post")
        if not p.get("doc"):
            raise Stop("POSTED? check PACT: no SSP voucher number read after Post")
        log("POSTED: %s" % p["doc"])
        try:   # owner 2026-12-23 "build the stickers for secondary same as FG": never changes the post
            out["sticker"] = sp_sticker(w, FD, D, p["doc"], row, out_dir, log)
        except Exception as e:
            out["sticker"] = {"ok": False, "error": str(e)[:300]}
            log("carton sticker NOT made (the voucher stays posted): %s" % out["sticker"]["error"])
        try:   # read only: which sticker buttons PACT shows now (the SSP has no plain Barcode button)
            R = w.rectangle()
            D.shot(os.path.join(out_dir, "13-after-post-toolbar.jpg"), (R.left, R.top, R.right, R.top + 260))
            out["toolbar_after_post"] = [l["text"] for l in D.ocr(R.left, R.top, R.right, R.top + 260)][:60]
            log("toolbar after Post: %s" % out["toolbar_after_post"])
        except Exception as e:
            log("toolbar read: %s" % e)
    tick("Post" if row.get("really") else "Post located (not pressed)")
    return out


# ---------------------------------------------------------------- carton stickers (owner 2026-12-23)
# "build the stickers for secondary same as FG". Seen by hand on dev-2 (posted SSP-26-27/4594, 55 cartons): the posted
# voucher's toolbar has a small arrow at its right end; it opens a panel of more buttons, one of them "Barcode". Barcode ->
# PACT's Print window (Print Layout: Allsure Label / Large Label / Small Label; Large Label is the default) -> OK ->
# Windows Print (Microsoft Print to PDF on the box) -> one page per carton: product, batch no, date of manufacturing, net /
# gross weight, QR, "No of Primary Boxes". Same as FG after that: when this box has the sticker printer and a screen is
# named in _robot/sp/stickers.json, PACT prints straight into that screen's print queue (FG's label_paper route);
# otherwise the PDF (ssp-label.pdf) is kept with the run's report. The sticker never changes the post.
SP_STICKER_CONF = "_robot/sp/stickers.json"   # {"device": "<screen id>", "layout": "Large Label", "printer": "SF-Landi-Label"}
SP_LAYOUTS = ("Allsure Label", "Large Label", "Small Label")   # PACT's list order on the carton voucher (seen 23 Dec)
SP_DEFAULT_LAYOUT = "Large Label"


def sp_sticker_conf(doc):
    """Pure, tested. stickers.json -> {"device", "layout", "printer"} cleaned; a layout PACT does not offer = Large Label."""
    d = doc if isinstance(doc, dict) else {}
    lay = str(d.get("layout") or "").strip()
    return {"device": str(d.get("device") or "").strip(),
            "layout": lay if lay in SP_LAYOUTS else SP_DEFAULT_LAYOUT,
            "printer": str(d.get("printer") or "SF-Landi-Label").strip()}


def doc_number(doc):
    """Pure, tested. "SSP-26-27/4591" -> "4591"."""
    m = re.search(r"(\d+)\s*$", str(doc or ""))
    return m.group(1) if m else ""


def toolbar_more_point(controls, post_x, post_y):
    """Pure, tested. [(type, x, y, w, h)] of the form's controls -> the middle of the small "more buttons" arrow. Seen on
    dev-2 23 Dec: it is a ComboBox right after "Post & Print" (Post at 1508, Post & Print at 1552, ComboBox at 1594,145
    21 x 45). The nearest ComboBox right of Post on Post's height; None if none."""
    c = [b for b in controls or () if b[0] == "ComboBox" and b[1] > post_x + 5 and b[2] <= post_y <= b[2] + b[4] + 10
         and b[3] <= 40]
    if not c:
        return None
    b = min(c, key=lambda b: b[1])
    return (b[1] + b[3] / 2.0, b[2] + b[4] / 2.0)


def sp_open_posted(w, FD, D, num, log):
    """The posted voucher `num` on the form (Doc No typed, PACT's two questions answered Yes, as FG). Raises Stop."""
    import pact_explore as PX
    vno = D.by_id(w, "txtVoucherNo", "Edit")
    if not vno:
        raise Stop("Doc No box not found")
    R = w.rectangle()

    def state():
        head = " | ".join(l["text"] for l in D.ocr(R.left, R.top + 140, R.left + 900, R.top + 240))
        return (vno.window_text() or "").strip(), PX.badge_of(head)
    cur, badge = state()
    if not (cur == num and badge == "Posted"):
        why = PX.open_by_number(w, D, vno, num, log)
        if why and not viewer_only(why):
            raise Stop("voucher %s not opened by number: %s" % (num, why))
        FD.nap(2.0)
        close_posted_viewers(w, FD, D, log)
        cur, badge = state()
    if cur != num or badge != "Posted":
        raise Stop("voucher %s not shown as posted (form shows %s %s)" % (num, cur, badge or "?"))
    log("sticker: posted voucher %s on screen" % num)


def is_posted_viewer(text):
    """Pure, tested. 23 Dec (sticker test on SSP 4594): opening a posted carton voucher by number also opens its
    consumption voucher, already POSTED, as a window (ISP2 10007). It only shows a saved document; Cancel closes it."""
    t = str(text or "")
    return bool(re.search(r"Packing\s*Material\s*Consumptions", t, re.I) and re.search(r"\[?\s*Posted\s*\]?", t, re.I)
                and not re.search(r"\[\s*Draft\s*\]|Draft\b", t, re.I))


def viewer_only(why):
    """Pure, tested. open_by_number's note when only that posted viewer is open (it is closed right after)."""
    return bool(re.search(r"still open after opening", str(why or ""), re.I))


def close_posted_viewers(w, FD, D, log):
    """Closes posted consumption viewers with their Cancel. Any other PACT window: Stop (left for a person)."""
    for _ in range(3):
        ds = D.dialogs(w)
        if not ds:
            return
        x = ds[-1]
        R = x.rectangle()
        lines = D.ocr_rect(R)
        text = " | ".join(l["text"] for l in lines)
        if not is_posted_viewer(text):
            raise Stop("PACT window open after opening the voucher: %s" % text[:150])
        top = R.top + (R.bottom - R.top) * 0.3
        cs = [wd for l in lines for wd in l["words"] if wd["text"].strip().lower() == "cancel" and wd["y"] < top]
        if len(cs) != 1:
            raise Stop("posted consumption viewer: Cancel not read once (%d)" % len(cs))
        D.click(cs[0]["x"] + cs[0]["w"] / 2, cs[0]["y"] - 14)
        log("sticker: the voucher's posted consumption viewer closed with Cancel (it only shows a saved document)")
        FD.nap(2.0)
    if D.dialogs(w):
        raise Stop("a PACT window stayed open after Cancel")


def barcode_label(lines):
    """Pure, tested. OCR lines of the more-buttons panel -> the one word "Barcode" (its icon is just above), else None."""
    hits = [wd for l in lines or () for wd in (l.get("words") or ()) if wd["text"].strip().lower() == "barcode"]
    return hits[0] if len(hits) == 1 else None


def sp_print_window_text(t):
    """Pure, tested. PACT's carton Print window: "Print Layout" with one of the carton layouts."""
    t = str(t or "")
    return bool(re.search(r"Print\s*Layout", t, re.I) and re.search(r"(Allsure|Large|Small)\s*Label", t, re.I))


def sp_layout_shown(t):
    """Pure, tested. OCR of the Print Layout box -> the carton layout it shows, else None."""
    for name in SP_LAYOUTS:
        if re.search(name.split()[0] + r"\s*Label", str(t or ""), re.I):
            return name
    return None


def press_named(x, names, D):
    """Presses the button of window x whose name / help is exactly one of `names` (UIA, on screen). True if pressed."""
    for b in x.descendants(control_type="Button"):
        try:
            nm = {(b.window_text() or "").strip().lower(), (b.element_info.element.CurrentHelpText or "").strip().lower()}
            r = b.rectangle()
        except Exception:
            continue
        if nm & set(names) and r.width() > 4 and r.height() > 4:
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
            return True
    return False


def sp_print_window(w, FD, D, layout, out_dir, log, printer=None):
    """After Barcode: PACT's Print window -> `layout` -> OK -> Windows Print -> PDF (FG's print_to_pdf) or the screen's
    printer (FG's print_to_driver). Raises Stop; the window is closed with its own Cancel on a problem."""
    import pact_explore as PX

    def find():
        for x in D.dialogs(w):
            try:
                if sp_print_window_text(" | ".join(l["text"] for l in D.ocr_rect(x.rectangle()))):
                    return x
            except Exception:
                continue
        return None
    lay = D.wait_until(find, 60, 1.0)
    if lay is None:
        raise Stop("PACT's Print window (%s) did not open" % layout)
    if not printer:
        try:
            import win32print
            if win32print.GetDefaultPrinter() != PX.PDF_PRINTER:
                press_named(lay, ("cancel",), D)
                raise Stop("default printer is not %s: no sticker made" % PX.PDF_PRINTER)
        except ImportError:
            pass
    combo = next((c for c in lay.descendants(control_type="ComboBox")
                  if c.rectangle().width() > 40 and c.rectangle().height() > 8), None)
    if combo is None:
        press_named(lay, ("cancel",), D)
        raise Stop("Print Layout box not found in PACT's Print window")
    R = combo.rectangle()
    shown = lambda: sp_layout_shown(" ".join(l["text"] for l in D.ocr(R.left - 2, R.top - 2, R.right + 2, R.bottom + 2, scale=3)))
    now = shown()
    for attempt in range(2):
        if now == layout:
            break
        D.click((R.left + R.right) / 2, (R.top + R.bottom) / 2); time.sleep(1.0)
        D.keys("{HOME}" + "{DOWN}" * SP_LAYOUTS.index(layout) + "{ENTER}"); time.sleep(1.2)
        now = shown()
        log("sticker layout: box shows %r after try %d" % (now, attempt + 1))
    if now != layout:
        press_named(lay, ("cancel",), D)
        raise Stop("PACT's Print Layout shows %r, not %s: no sticker printed" % (now, layout))
    log("sticker layout: %s" % layout)
    if printer:
        try:
            import label_paper
            printer = label_paper.printer_for(printer, layout, log)
        except Exception as e:
            log("label page size not set: %r" % (e,))
        res = PX.print_to_driver(w, lay, D, out_dir, log, printer, None)
    else:
        res = PX.print_to_pdf(w, lay, D, out_dir, log, name="fg-label.pdf")
    if res.get("error"):
        raise Stop(res["error"])
    return res


def safe_close(w, FD, D, log):
    """Closes what a sticker step left open: posted consumption viewers with their Cancel, anything else with Esc only.
    Never clicks a button found by its label (23 Dec: a generic close clicked the panel's Cancel/Suspend icon)."""
    try:
        close_posted_viewers(w, FD, D, log)
    except Exception as e:
        log("sticker clean-up: %s" % e)
    for x in list(D.dialogs(w))[::-1]:   # PACT's carton Print window: its own Cancel (prints nothing)
        try:
            if sp_print_window_text(" | ".join(l["text"] for l in D.ocr_rect(x.rectangle()))) and press_named(x, ("cancel",), D):
                log("sticker clean-up: PACT's Print window closed with its Cancel")
                FD.nap(1.5)
        except Exception:
            pass
    for _ in range(3):
        if not D.dialogs(w):
            return
        D.keys("{ESC}"); FD.nap(1.2)
    if D.dialogs(w):
        log("sticker clean-up: a PACT window is still open (Esc only was tried): left for a person")


def sp_barcode(w, FD, D, out_dir, log):
    """Presses Barcode: on the toolbar when shown, else from the toolbar's "more buttons" panel. Raises Stop."""
    def find_bc():
        for b in w.descendants(control_type="Button"):
            try:
                if (b.element_info.element.CurrentHelpText or "").strip() == "Barcode" and b.rectangle().width() > 0:
                    return b
            except Exception:
                continue
        return None
    bc = find_bc()
    if bc is None:
        how, px, py = FD.post_button(w)
        boxes, seen = [], []
        for c in w.descendants():
            try:
                r = c.rectangle()
                if r.width() > 0 and r.height() > 0 and r.top < py + 40 and r.bottom > py - 40 and r.left > px - 200:
                    ei = c.element_info
                    boxes.append((ei.control_type, r.left, r.top, r.width(), r.height()))
                    seen.append("%s/%s/%r/%r@%d,%d,%dx%d" % (ei.control_type, ei.automation_id, ei.name,
                                (ei.element.CurrentHelpText or ""), r.left, r.top, r.width(), r.height()))
            except Exception:
                continue
        log("sticker: toolbar controls right of Post (%s at %d,%d): %s" % (how, px, py, "; ".join(seen)[:1500]))
        D.shot(os.path.join(out_dir, "14-toolbar.jpg"), w.rectangle())
        at = toolbar_more_point(boxes, px, py)
        if not at:
            raise Stop("the toolbar's more-buttons arrow was not found (no Barcode on the toolbar)")
        log("sticker: more-buttons arrow taken at %d,%d" % at)
        D.click(*at); FD.nap(1.5)
        D.shot(os.path.join(out_dir, "14a-more-buttons.jpg"), w.rectangle())
        # 23 Dec 05:19: the panel opens as its own window (Print, Print P.., Cancel/.., Contin.., Barcode, Email, ...).
        # Only its "Barcode" is ever pressed. Its "Cancel/.." icon SUSPENDS the voucher ("Are you sure you want to
        # suspend?"): nothing in this panel but Barcode is clicked; it is left with Esc.
        panels = list(D.dialogs(w))
        lines = []
        for x in panels:
            try:
                lines += D.ocr_rect(x.rectangle())
            except Exception:
                pass
        hit = barcode_label(lines)
        if not hit:
            D.keys("{ESC}"); FD.nap(1.0)
            raise Stop("Barcode not read in the toolbar's more-buttons panel (left with Esc, nothing pressed)")
        log("sticker: Barcode read in the more-buttons panel")
        D.click(hit["x"] + hit["w"] / 2, hit["y"] - 16)
        return
    r = bc.rectangle()
    D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)


def sp_sticker(w, FD, D, doc, row, out_dir, log):
    """After the SSP voucher is posted: PACT's own carton sticker, one per carton (see the text above). Never raises."""
    import pact_explore as PX
    out = {"ok": False}
    try:
        try:
            conf = sp_sticker_conf(json.loads(open(os.path.join(HERE, "sp-stickers.json"), encoding="utf-8").read()))
        except (OSError, ValueError):
            conf = sp_sticker_conf(None)
        try:
            import robot_admin as RA
            got = RA.get_json(SP_STICKER_CONF)
            if isinstance(got, dict) and got:
                conf = sp_sticker_conf(got)
        except Exception as e:
            log("sticker settings not read (%s): PDF only" % str(e)[:80])
        out["layout"] = conf["layout"]
        num = doc_number(doc)
        if not num:
            raise Stop("no voucher number")
        FD.nap(2.0)
        if D.dialogs(w):
            raise Stop("a PACT window is open after Post")
        sp_open_posted(w, FD, D, num, log)
        printer = None
        if conf["device"]:
            try:
                import win32print
                have = [x[2] for x in win32print.EnumPrinters(win32print.PRINTER_ENUM_LOCAL, None, 1)]
            except Exception:
                have = []
            if conf["printer"] in have:
                import label_paper
                label_paper.ROUTE.clear()
                label_paper.ROUTE.update(device=conf["device"], ref=str(row.get("ref") or doc), size="small" if label_paper.is_small(conf["layout"]) else "big")
                printer = conf["printer"]
                out["queue"] = {"device": conf["device"], "printer": printer}
            else:
                out["printer_missing"] = conf["printer"]
                log("sticker: printer %s is not on this box: PDF only (nothing printed at a screen)" % conf["printer"])
        log("sticker: Barcode on posted voucher %s (%s)" % (doc, conf["layout"]))
        sp_barcode(w, FD, D, out_dir, log)
        res = sp_print_window(w, FD, D, conf["layout"], out_dir, log, printer=printer)
        if res.get("blank"):
            raise Stop(PX.blank_reason(conf["layout"]))
        if not printer:
            src = os.path.join(out_dir, "fg-label.pdf")
            if os.path.exists(src):
                os.replace(src, os.path.join(out_dir, PDF_NAME))
            out["file"] = PDF_NAME
        out.update(ok=True, pages=res.get("pages"), bytes=res.get("bytes"))
        log("sticker: PACT %s made%s" % (conf["layout"], " and sent to screen %s" % conf["device"][:8] if printer else
                                         ", %s page(s) in %s" % (res.get("pages"), PDF_NAME)))
    except Exception as e:
        out["error"] = str(e)[:300]
        log("carton sticker NOT made (the voucher stays posted): %s" % out["error"])
        safe_close(w, FD, D, log)
    return out


STICKER_TEST_RE = re.compile(r"^DASH-SP-99(\d{6})0([12])0000$")   # 01 = PDF only, 02 = also to the stickers.json screen


def sticker_test_doc(ref):
    """Pure, tested. "DASH-SP-99004591010000" -> "4591" (the sticker test of a posted voucher), else None."""
    m = STICKER_TEST_RE.match(str(ref or "").strip())
    return str(int(m.group(1))) if m and int(m.group(1)) > 0 else None


def sticker_test_to_screen(ref):
    """Pure, tested. A sticker test that also prints at the screen named in stickers.json (owner's sample request)."""
    m = STICKER_TEST_RE.match(str(ref or "").strip())
    return bool(m and m.group(2) == "2")


# ---- Reprint from the Secondary page (owner 2026-12-23: "add the reprint option same as fg"). The page writes the
# request (screen, how many, which PACT layout) to _robot/sp/reprints/<ref>.json and sends the command "dry" with a ref
# that carries the voucher number and the count. The robot opens that POSTED voucher by its number, lets PACT make its own
# stickers and puts the first N in the chosen screen's queue. Nothing is typed into a voucher, saved or posted.
REPRINT_RE = re.compile(r"^DASH-SP-99(\d{6})03(\d{4})$")
REPRINT_DIR = "_robot/sp/reprints"
REPRINT_MAX_AGE = 900   # s: an older request is not printed any more


def reprint_ref(ref):
    """Pure, tested. "DASH-SP-99004578030002" -> ("4578", 2); any other ref -> None."""
    m = REPRINT_RE.match(str(ref or "").strip())
    if not m or not int(m.group(1)) or not int(m.group(2)):
        return None
    return str(int(m.group(1))), int(m.group(2))


def reprint_request(doc, num, now):
    """Pure, tested. The page's request file -> {"device", "layout", "id"}; Stop when it is not exactly this reprint."""
    d = doc if isinstance(doc, dict) else {}
    if doc_number(d.get("doc")) != num or not re.fullmatch(r"SSP-\d{2}-\d{2}/\d+", str(d.get("doc") or "")):
        raise Stop("reprint request for voucher %s not found: nothing printed" % num)
    if d.get("status") != "pending":
        raise Stop("this reprint was already taken (%s): nothing printed again" % (d.get("status") or "no status"))
    try:
        age = now - float(d.get("at_s"))
    except (TypeError, ValueError):
        age = None
    if age is None or age > REPRINT_MAX_AGE:
        raise Stop("the reprint request is too old: press Reprint again")
    if not re.fullmatch(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", str(d.get("device") or "")):
        raise Stop("reprint request without a screen: nothing printed")
    if d.get("layout") not in SP_LAYOUTS:
        raise Stop("reprint request with an unknown sticker type %r: nothing printed" % d.get("layout"))
    return {"device": d["device"], "layout": d["layout"], "id": d.get("id")}


def first_labels(data, count):
    """Pure, tested. PACT's printer job (TSPL, one PRINT per carton) -> (job with only the first `count` labels, labels in
    the job). (None, n) when the job cannot be cut exactly there. Picture bytes are stepped over, never read as text."""
    import label_paper
    pos, have, cut = 0, 0, None
    while True:
        m = label_paper.PIC_RX.search(data, pos)
        end = m.start() if m else len(data)
        for x in re.finditer(rb"(?:^|(?<=\n))[ \t]*PRINT[ \t]+(\d+)(?:[ \t]*,[ \t]*(\d+))?[ \t]*(?:\r?\n|$)", data[pos:end], re.I):
            have += int(x.group(1)) * int(x.group(2) or 1)
            if have == count and cut is None:
                cut = pos + x.end()
        if not m:
            break
        pos = m.end() + int(m.group(3)) * int(m.group(4))
    return (data[:cut] if cut else None), have


def sticker_reprint(num, count, req, out_dir, log):
    """The reprint run: posted voucher `num` -> PACT's sticker -> its first `count` labels in the screen's queue."""
    import label_paper
    put, sent = label_paper.queue_job, {}

    def put_first(data, device, ref, size, log2):
        job, have = first_labels(data, count)
        if job is None:
            sent["error"] = "PACT made %d sticker(s) for this voucher, %d asked: nothing printed" % (have, count)
            raise Stop(sent["error"])
        log2("reprint: %d of the voucher's %d sticker(s)" % (count, have))
        try:
            sent["path"] = put(job, device, ref, size, log2)
        except Exception as e:
            sent["error"] = "the stickers did not reach the screen's print queue (%s)" % str(e)[:120]
            raise
        return sent["path"]
    label_paper.queue_job = put_first
    try:
        st = sticker_test(num, out_dir, log, True, conf={"device": req["device"], "layout": req["layout"],
                                                         "printer": sp_sticker_conf(None)["printer"]}, label="SSP-%s" % num)["sticker"]
        for _ in range(60):   # the relay hands the job over in its own thread
            if sent or not st.get("ok") or not st.get("queue"):
                break
            time.sleep(0.5)
    finally:
        label_paper.queue_job = put
    if not st.get("ok"):
        raise Stop(st.get("error") or "PACT made no sticker")
    if not st.get("queue"):
        raise Stop("the sticker printer is not set up on the robot computer: nothing printed")
    if not sent.get("path"):
        raise Stop(sent.get("error") or "PACT's sticker did not reach the screen's print queue: nothing printed")
    return {"sticker": st, "path": sent["path"]}


def step_log(log, tell):
    """Pure, tested. The run's log, which also tells the page (once) that the voucher is open and PACT is making its
    stickers. The page shows the step in its lock window (owner 2026-12-23). A failed tell never stops the reprint."""
    told = []

    def log2(m):
        log(m)
        if not told and str(m).startswith("sticker: Barcode on posted voucher"):
            told.append(1)
            try:
                tell("make")
            except Exception as e:
                log("reprint step not written: %s" % str(e)[:80])
    return log2


def reprint_main(ref):
    """One reprint run. The answer goes to the run's report and into the page's request file."""
    num, count = reprint_ref(ref)
    out_dir, log, notes = new_run_dir(ref)
    res = {"ok": False, "mode": "reprint", "saved": False, "ref": ref, "writes": []}
    js = doc = None
    path = "%s/%s.json" % (REPRINT_DIR, ref)
    try:
        js = queue()
        import robot_admin as RA
        got = RA.get_json(path)
        req = reprint_request(got, num, time.time())
        doc = dict(got, status="running", step="open")
        RA.put_json(path, doc)
        log("REPRINT ONLY: %d sticker(s) of posted voucher SSP %s; nothing is typed, saved or posted" % (count, num))
        res.update(sticker_reprint(num, count, req, out_dir,
                                   step_log(log, lambda s: RA.put_json(path, dict(doc, step=s)))))
        res.update(ok=True, note="reprint: %d sticker(s) of SSP %s sent to the screen" % (count, num))
    except Stop as e:
        res["error"] = res["note"] = str(e)
        log("reprint stopped: %s" % e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
    if doc is not None:
        try:
            import robot_admin as RA
            RA.put_json(path, dict(doc, status="done" if res["ok"] else "failed", file=res.get("path"),
                                   note=str(res.get("note") or res.get("error") or "")[:300], done_at=now_iso()))
        except Exception as e:
            log("reprint answer not written: %s" % e)
    if js is not None:
        res["log"] = notes[-60:]
        upload_run(js, ref, res, out_dir, log)
    return finish_run(res, notes, out_dir)


def sticker_test(num, out_dir, log, to_screen=False, conf=None, label=None):
    """Sticker test: the Stock Secondary Packing form opened, posted voucher `num` shown, Barcode -> PDF. No screen
    print (the queue is never used here), nothing typed into a voucher, nothing posted."""
    key, form = form_of("")
    FD = fd(form)
    if hasattr(FD, "ALLOWED"):
        FD.ARMED = False
        FD.ALLOWED.clear()
    D = FD.D
    w = D.pact_window()
    import wip_desktop as W
    try:
        W.show_pact(w, FD.nap, log)
    except W.Stop as e:
        raise Stop(str(e))
    if D.dialogs(w):
        safe_close(w, FD, D, log)   # left from an earlier sticker test: viewer / Print window Cancel, else Esc
        if D.dialogs(w):
            raise Stop("a PACT pop-up is already open; close it first")
    FD.close_fg_tabs(w)
    FD.open_fg_receipt(w, log)
    saved = sp_sticker_conf
    if conf:   # a reprint: the screen and layout asked on the page, not stickers.json
        globals()["sp_sticker_conf"] = lambda doc: dict(conf)
    elif not to_screen:
        globals()["sp_sticker_conf"] = lambda doc: dict(saved(doc), device="")   # PDF only in a test
    try:
        st = sp_sticker(w, FD, D, "SSP-26-27/%s" % num, {"ref": label or "SP-STICKER-SAMPLE-%s" % num}, out_dir, log)
    finally:
        globals()["sp_sticker_conf"] = saved
        try:
            FD.close_fg_tabs(w)
        except Exception as e:
            log("cleanup: %s" % e)
            safe_close(w, FD, D, log)
            try:
                FD.close_fg_tabs(w)
            except Exception as e2:
                log("cleanup again: %s" % e2)
        try:
            D.flush_shots()
        except Exception:
            pass
    return {"sticker": st}


def step3_ok(fill):
    """Pure, tested. Verdict of the no-save fill test. Staff way (no lot window, 2026-12-17): every typed cell
    read back and nothing that would stop a post. Lot-window way: the lot window showed the FG receipt's lot.
    (2026-12-19: the staff way never sets lot_as_rule, so the test always said 'not OK'.)"""
    fill = fill or {}
    cells = fill.get("cells") or {}
    if not cells or not all((v or {}).get("ok") for v in cells.values()):
        return False
    if fill.get("staff_way"):
        return not fill.get("pre_post_problem")
    return bool(fill.get("lot_as_rule"))


def pre_post_problem_sp(out, plan):
    """Pure, tested. A filled draft -> the reason it must NOT be posted, else None. Every part the
    owner set must be read back as wanted (owner 2026-12-16: stop and show the reason)."""
    cells = out.get("cells") or {}
    for c in ("ManualBatch", "Qty"):
        if not (cells.get(c) or {}).get("ok"):
            v = cells.get(c) or {}
            return "%s not read back as %s (screen shows %r)" % (c, plan.get(c), v.get("shown"))
    if out.get("staff_way"):   # no lot window, no lot dates: PACT takes them from the FG lot (as staff)
        return pre_post_rest(out, plan)
    if not out.get("lot_as_rule"):
        return "the lot window did not show the FG receipt's Batch No %s" % plan.get("ManualBatch")
    lot_dates = out.get("lot_dates") or {}
    want = [plan.get("Mfg.Date"), plan.get("Exp.Date")]
    if "shown by PACT" in lot_dates:
        seen = " ".join(lot_dates["shown by PACT"])
        dates_ok = all(d and d in seen for d in want)
    else:
        dates_ok = [lot_dates.get("Manufactury Date"), lot_dates.get("Expiry Date")] == want
    if not dates_ok:
        return "lot dates not %s / %s (lot window: %s)" % (want[0], want[1], lot_dates)
    return pre_post_rest(out, plan)


def pre_post_rest(out, plan):
    if not (out.get("warehouse") or {}).get("ok"):
        return "Warehouse %s not set (%s)" % (WAREHOUSE, (out.get("warehouse") or {}).get("why") or "cell read differs")
    if not str(out.get("batch_allocation") or "").endswith("chosen") or "not chosen" in str(out.get("batch_allocation")):
        return "Batch Allocation %s" % (out.get("batch_allocation") or "not chosen")
    q = ((out.get("lines") or [{}])[0] or {}).get("Qty")
    if not cell_shows("Qty", q, plan.get("Qty")):
        return "line 1 Qty reads %r, not %s" % (q, plan.get("Qty"))
    return None


class DuplicateLot(Stop):
    """PACT answered Save & Add with "Duplicate batch number" (no lot made), or the no-save redo check."""


# Staff recording 17 Dec (SSP-26-27/4535, Aloo Sabji): staff NEVER open the lot window. They type the inside FG lot
# as it is (no dot) in ManualBatch, choose Batch Allocation, then Post. PACT takes the lot and its dates from the
# existing FG lot. Every Save & Add in the lot window got "Duplicate". (Production Order is a list of JOBS and PACT
# already has the job there: the "Carton Secondary" seen in the recording was the end of the Aloo Sabji job's name.)
STAFF_WAY = True
# Staff recording 22 Dec 17:48 (office PC, SSP-26-27/4589, Corn and Cheese Stick 21-12, 2 cartons) read together with
# PACT's own log of that entry (the recorder shows only PACT's main window, never its pop-ups): job picked, Link Info
# left as PACT brings it (the job's remaining cartons), Batch Allocation "Batch 1" FIRST, ManualBatch = the FG lot,
# Warehouse left as PACT has it, then the line's Qty typed. Leaving the Qty cell opens the lot window ("Generate Batch
# Numbers"): there row 1's Batch Number is a LIST of the carton product's lots; the lot (FG lot + PACT's ".") is chosen,
# PACT fills its dates, the Quantity (grams, the Y of "Added: Batch Numbers X of Y") is typed, the window's Save puts
# the lot on the draft line (PACT's log: nothing written yet). Then Post -> PACT's consumption window -> Ok -> saved.
# Seen by hand on dev-2 the same evening (draft 4590, closed unsaved). Before this the robot closed the lot window
# unsaved, so Post ended in "Batch Number not defined at row 1".
STAFF_22DEC = True
LOT_ROW_DY = 25   # lot window grid: row 1's middle is this far (screen px) under the middle of the header words. The
                  # robot's uploaded pictures are shrunk (lot window 2340 px -> 1600): 17 px there = 25 px on the screen


def lot_text_is(text, lot):
    """Pure, tested. A screen read shows this lot (the FG lot; PACT adds "."). A product's lots differ in the part
    after "/" (date + number): it must be exact. The letters before "/" are often misread ("F1B038" came back as
    "Fl 3038" on 22 Dec): only their last three characters are compared (O/0, I/L/1 alike)."""
    fix = str.maketrans("OCDQIL|", "0000111")
    m = re.search(r"([A-Z0-9| ]{3,14})/\s*([0-9OCDQIL|]{6,10})", str(text or "").upper())
    w = re.fullmatch(r"([A-Z0-9]+)/([0-9]+)", str(lot or "").strip().upper())
    if not m or not w:
        return False
    if m.group(2).translate(fix) != w.group(2):
        return False
    return re.sub(r"\s+", "", m.group(1)).translate(fix)[-3:] == w.group(1).translate(fix)[-3:]


def lot_row_ok(text, lot, mfg, exp):
    """Pure, tested. The lot window's row 1 shows the carton lot AND the lot dates by the FG rules."""
    dates = re.findall(r"\d{2}/\d{2}/\d{4}", str(text or ""))
    return lot_text_is(text, lot) and bool(mfg) and bool(exp) and mfg in dates and exp in dates


def lot_row_blank(text):
    """Pure, tested. The lot window's row 1 holds no lot and no date."""
    t = str(text or "")
    return not re.search(r"/\s*[0-9OCDQIL|]{6}", t.upper()) and not re.search(r"\d{2}/\d{2}/\d{4}", t)


def qty_text(n):
    """Pure, tested. 34560.0 -> "34560"; 7680.5 -> "7680.5" (never "1e+06")."""
    return ("%.4f" % float(n)).rstrip("0").rstrip(".")


def lot_row1_text(dlg, D, st, ry):
    """Row 1 of the lot window's grid as the screen shows it, up to the Quantity column. 22 Dec 13:05: an 18 px
    strip came back empty although the row was filled; a taller strip at a few zooms, then the whole window's lines."""
    R, qh = dlg.rectangle(), st["qty_header"]
    right = int(qh["x"] + qh["w"] + 40)
    for half, sc in ((14, 3), (14, 2), (18, 4), (22, 2)):
        try:
            t = " ".join(l["text"] for l in D.ocr(int(R.left), int(ry - half), right, int(ry + half), scale=sc)).strip()
        except Exception:
            t = ""
        if re.search(r"/\s*\d{6}", t):
            return t
    near = [l for l in D.ocr_rect(R) if abs(l["y"] + l.get("h", 0) / 2.0 - ry) < 10 and l["x"] < right]
    return " ".join(l["text"] for l in sorted(near, key=lambda l: l["x"]))


def lot_grid(dlg, FD):
    """The lot window's grid as read now: (window read, the header words "Number" and "Manufactu..", row 1's y).
    The grid moves down when Add Batch is open, so this is read again after every change."""
    st = FD.lot_read(dlg)
    qh = st["qty_header"]
    words = [wd for l in st["lines"] for wd in l["words"]]
    on_head = lambda wd: abs(wd["y"] - qh["y"]) < 8
    num = [wd for wd in words if on_head(wd) and re.fullmatch(r"Number", wd["text"].strip(), re.I)]
    man = [wd for wd in words if on_head(wd) and re.match(r"Manufac", wd["text"].strip(), re.I)]
    if len(num) != 1 or len(man) != 1:
        raise Stop("lot window: the grid headers 'Batch Number' / 'Manufactu..' were not read (%d / %d); nothing chosen, "
                   "nothing saved" % (len(num), len(man)))
    return st, num[0], man[0], qh["y"] + qh["h"] / 2.0 + LOT_ROW_DY


def highlighted_row_text(D, box, log):
    """The open list's highlighted row. PACT draws it white on blue and the screen reader skips it (22 Dec 13:44: the
    lot WAS highlighted, the read missed it). The blue band is cut out, its colours turned over, and read alone."""
    try:
        import asyncio
        from PIL import Image, ImageGrab, ImageOps
        img = ImageGrab.grab(bbox=tuple(int(v) for v in box), all_screens=True).convert("RGB")
        W, H = img.size
        px = img.load()
        blue = lambda c: c[2] > 170 and c[0] < 90 and c[2] - c[0] > 90
        rows = [y for y in range(H) if sum(1 for x in range(0, W, 3) if blue(px[x, y])) > (W / 3.0) * 0.2]
        best, run = [], []
        for y in rows:
            run = run + [y] if run and y == run[-1] + 1 else [y]
            if len(run) > len(best):
                best = run
        if len(best) < 8:
            log("highlighted row: no blue band found in the open list (%d rows)" % len(best))
            return ""
        xs = [x for x in range(W) if blue(px[x, (best[0] + best[-1]) // 2])]
        band = ImageOps.invert(img.crop((min(xs), best[0], max(xs) + 1, best[-1] + 1)))
        canvas = Image.new("RGB", (band.width + 60, band.height + 40), (255, 255, 255))
        canvas.paste(band, (30, 20))
        out = []
        for sc in (3, 4, 2):
            big = canvas.resize((canvas.width * sc, canvas.height * sc), Image.LANCZOS)
            if sc != 2:   # black letters on white: the turned-over blue is a mid grey, the letters are near black
                big = big.convert("L").point(lambda v: 0 if v < 90 else 255).convert("RGB")

            async def run_ocr():
                return await D._ocr_engine().recognize_async(D._to_bitmap(big))
            out += [ln.text for ln in asyncio.run(run_ocr()).lines]
        return " | ".join(out)
    except Exception as e:
        log("highlighted row not read (%r)" % (e,))
        return ""


def lot_list_try(w, dlg, FD, D, lot, out_dir, log, tag=""):
    """Row 1's Batch Number list opened and the lot typed into it (the list jumps to a lot it has). Nothing is
    chosen yet. -> (window read, row 1's y, lot seen in the open list, the list as read)."""
    st, num, man, ry = lot_grid(dlg, FD)
    D.click(num["x"], ry); FD.nap(0.7)                                        # the cell: its list arrow shows
    D.click((num["x"] + num["w"] + man["x"]) / 2.0, ry); FD.nap(1.2)          # the arrow: the list opens
    D.keys(lot + "."); FD.nap(0.9)
    R, W = dlg.rectangle(), w.rectangle()
    shown = []
    for sc in (2, 3):
        try:
            shown += [l["text"] for l in D.ocr(int(R.left), int(ry + 9), int(man["x"] + 60), int(min(ry + 430, W.bottom - 2)), scale=sc)]
        except Exception as e:
            log("lot list read failed at zoom %s (%r)" % (sc, e))
    D.shot(os.path.join(out_dir, "3e2-lot-list-typed%s.jpg" % tag), W)
    hi = highlighted_row_text(D, (R.left, ry + 9, man["x"] + 60, min(ry + 430, W.bottom - 2)), log)
    seen = any(lot_text_is(t, lot) for t in shown) or any(lot_text_is(t, lot) for t in hi.split("|"))
    log("lot window: %s. typed in row 1's list; highlighted row reads %r; the rest of the open list reads %s: %s"
        % (lot, hi, shown[-14:], "lot IN the list" if seen else "lot NOT in the list"))
    return st, ry, seen, shown


def lot_enter_check(w, dlg, FD, D, lot, mfg, exp, st, ry, out_dir, log):
    """Enter on the open list, then row 1 must show exactly the lot and its dates (else stop: never another lot)."""
    D.keys("{ENTER}"); FD.nap(1.3)
    text = lot_row1_text(dlg, D, st, ry)
    D.shot(os.path.join(out_dir, "3e3-lot-row.jpg"), dlg.rectangle())
    ok = lot_row_ok(text, lot, mfg, exp)
    log("lot window: row 1 reads %r (want %s. with dates %s / %s): %s" % (text, lot, mfg, exp, "OK" if ok else "NOT AS WANTED"))
    if not ok:
        raise Stop("lot window: row 1 reads %r, not the carton lot %s. with dates %s / %s; nothing saved, NOT posted"
                   % (text, lot, mfg, exp))


def lot_new_fill(w, dlg, FD, D, lot, mfg, exp, out_dir, log):
    """A NEW carton lot (not in the list): Add Batch opened, its greyed Batch Number box must show the lot (PACT copies
    ManualBatch and adds "."), Manufactury / Expiry Date by the FG rules. Screen changes only; Save & Add is located,
    not pressed. -> where Save & Add is (None when not read)."""
    R = steady_rect(dlg, FD)
    lines = split_lines(D.ocr_rect(R))
    if not lot_dates_open(lines):
        ab = D.find_text(lines, r"Add\s*Batch")
        if not ab:
            raise Stop("lot window: 'Add Batch' not read; nothing saved")
        x, y = D.center(ab)
        D.click(ab["x"] - 10, y); FD.nap(0.6)          # the fold icon left of the words
        R = steady_rect(dlg, FD)
        lines = split_lines(D.ocr_rect(R))
        if not lot_dates_open(lines):
            D.click(x, y); FD.nap(0.6)
            R = steady_rect(dlg, FD)
            lines = split_lines(D.ocr_rect(R))
        for sc in (2, 3):
            if lot_dates_open(lines):
                break
            lines = split_lines(D.ocr_rect(R, scale=sc))
    if not lot_dates_open(lines):
        raise Stop("lot window: 'Add Batch' did not open its date boxes; nothing saved")
    box = batch_box_label(lines)
    if box is None:
        raise Stop("lot window: the 'Batch Number *' box of Add Batch was not read; nothing saved")
    bx, by = box["x"], box["y"] + box["h"]
    strip = " ".join(l["text"] for l in lines if bx - 6 <= l["x"] <= bx + 500 and by - 2 <= l["y"] <= by + 26)
    if not lot_box_shows(strip, lot):
        for sc in (3, 2):   # the grey text is faint
            strip = " ".join(l["text"] for l in D.ocr(int(bx) - 6, int(by) - 2, int(bx) + 500, int(by) + 26, scale=sc))
            if lot_box_shows(strip, lot):
                break
    if not lot_box_shows(strip, lot):
        raise Stop("lot window: Add Batch's Batch Number box shows %r, not %s.; nothing saved" % (strip, lot))
    have = set(re.findall(r"\d{2}/\d{2}/\d{4}", " ".join(l["text"] for l in lines)))
    if have != {mfg, exp}:
        FD.fill_lot_dates(dlg, lines, (mfg, exp), out_dir, log)
        lines = split_lines(D.ocr_rect(dlg.rectangle()))
        have = set(re.findall(r"\d{2}/\d{2}/\d{4}", " ".join(l["text"] for l in lines)))
        if not {mfg, exp} <= have:
            for sc in (2, 3):
                have |= set(re.findall(r"\d{2}/\d{2}/\d{4}", " ".join(l["text"] for l in D.ocr_rect(dlg.rectangle(), scale=sc))))
    if have != {mfg, exp}:
        raise Stop("lot window: Add Batch's dates read %s, not %s / %s; nothing saved" % (sorted(have), mfg, exp))
    # After the Expiry date's Tab the focus sits ON Save & Add: its dotted frame hides the small label from the screen
    # read (22 Dec 13:44: not found). Shift+Tab puts the focus back in the Expiry box (changes nothing); if the label
    # still is not read, the button is taken by its place (under the right end of the Expiry box, just left of the
    # "Manufactury Date" label), confirmed by a zoomed read of the words under it when they can be read.
    D.keys("+{TAB}"); FD.nap(0.6)
    st = FD.lot_read(dlg)
    at, how = st.get("save_add") or save_add_from_lines(st.get("lines")), "label read"
    if not at:
        lines = split_lines(D.ocr_rect(dlg.rectangle()))
        at = save_add_by_place(lines)
        how = "by its place"
        if at:
            zoom = " ".join(l["text"] for sc in (3, 4) for l in D.ocr(int(at[0]) - 60, int(at[1]) + 4, int(at[0]) + 60, int(at[1]) + 30, scale=sc))
            if re.search(r"Save|Add", zoom, re.I):
                how = "by its place, words under it read %r" % zoom[:40]
    D.shot(os.path.join(out_dir, "3e5-lot-add-batch.jpg"), dlg.rectangle())
    log("lot window: NEW lot %s.: Add Batch box shows %r, dates %s / %s, Save & Add at %s (%s; not pressed here)" % (lot, strip, mfg, exp, at, how))
    return at


def save_add_by_place(lines):
    """Pure, tested. The lot window with Add Batch open -> where the Save & Add icon is, from the two date labels:
    37 px under the middle of the Expiry Date box (the box middle is 12 px under its label, as FG's date step clicks
    it), 10 px left of the "Manufactury Date" label. Screen px (the uploaded pictures are shrunk by 1.46: 25 and 7 px
    there). None when a label is missing."""
    m = [l for l in lines or () if re.match(r"^\s*Manufactury\s*Date", str(l.get("text") or ""), re.I)]
    e = [l for l in lines or () if re.match(r"^\s*Expiry\s*Date\s*\*?\s*$", str(l.get("text") or ""), re.I)]
    if len(m) != 1:
        return None
    e = sorted((l for l in e if l["y"] > m[0]["y"] and l["x"] < m[0]["x"]), key=lambda l: l["y"])   # the box label is the
    if not e:                                                                                        # top one (the grid
        return None                                                                                  # header says it too)
    return (m[0]["x"] - 10.0, e[0]["y"] + e[0]["h"] + 12.0 + 37.0)


def lot_new_save_add(w, dlg, FD, D, lot, mfg, exp, at, out_dir, log):
    """Real run only. Save & Add once (PACT makes the lot record) -> ("added", window read, row 1's y) when the lot is
    listed with its dates, ("duplicate", None, None) when PACT says the lot exists (nothing made)."""
    if not at:
        raise Stop("lot window: Save & Add was not read: not pressed, nothing saved, NOT posted")
    FD.press(at[0], at[1], label="Save & Add")
    WRITES_SP.append("lot %s." % lot)
    log("lot window: Save & Add pressed for the new lot %s." % lot)
    for _ in range(30):
        FD.nap(0.5)
        ds = D.dialogs(w)
        if not ds:
            raise Stop("PACT closed the lot window by itself after Save & Add for %s.: NOT posted, a person checks" % lot)
        if len(ds) > 1:
            FD.answer_message(w, log, out_dir, "3e6-lot-added-message.jpg")
            continue
        text = " | ".join(l["text"] for l in D.ocr_rect(dlg.rectangle()))
        if re.search(r"Duplicate\s*batch", text, re.I):
            D.shot(os.path.join(out_dir, "3e6-duplicate.jpg"), dlg.rectangle())
            WRITES_SP.pop()
            log("lot window: PACT says 'Duplicate batch number': the lot %s. exists already (nothing made)" % lot)
            return "duplicate", None, None
        try:
            st, _, _, ry = lot_grid(dlg, FD)
        except (Stop, FD.Stop):
            continue
        rowt = lot_row1_text(dlg, D, st, ry)
        if lot_text_is(rowt, lot):
            D.shot(os.path.join(out_dir, "3e6-lot-added.jpg"), dlg.rectangle())
            if not lot_row_ok(rowt, lot, mfg, exp):
                raise Stop("the new lot %s. is listed but its row reads %r (dates wanted %s / %s): NOT posted, a person "
                           "checks the lot" % (lot, rowt, mfg, exp))
            log("lot window: new lot listed: %r" % rowt)
            return "added", st, ry
    raise Stop("after Save & Add the lot %s. was not seen in the lot window: NOT posted, a person checks" % lot)


def lot_existing_qty(w, dlg, FD, D, ry, st, out_dir, log):
    """Row 1's Quantity = the Y of "Added: Batch Numbers X of Y" (grams). A screen change only. -> Y."""
    need = (FD.lot_counts(dlg) or (None, None))[1]
    if not need or need <= 0:
        raise Stop("lot window: 'Added: Batch Numbers X of Y' not read; nothing saved")
    qh = st["qty_header"]
    qx, now = qh["x"] + qh["w"] / 2.0, None
    for tries in (1, 2, 3):
        D.click(qx, ry, double=(tries == 2)); time.sleep(0.5 * tries)
        if tries == 3:
            D.keys("{F2}"); time.sleep(0.3)
        D.keys(("" if tries == 1 else "^a") + qty_text(need)); time.sleep(0.2)
        D.keys("{TAB}"); FD.nap(1.0)
        now = FD.lot_counts(dlg)
        log("lot Quantity try %d: %s" % (tries, now))
        if now and now[0] == need and now[1] == need:
            D.shot(os.path.join(out_dir, "3e4-lot-qty-set.jpg"), dlg.rectangle())
            return need
    D.shot(os.path.join(out_dir, "3e4-lot-qty-set.jpg"), dlg.rectangle())
    raise Stop("lot window: Quantity is not %s (PACT shows %s); nothing saved" % (qty_text(need), now))


def lot_existing(w, dlg, FD, D, row, plan, out, out_dir, log):
    """The whole lot-window step, both ways. The carton lot (FG lot + PACT's ".") is looked up in row 1's list first:
    in the list -> chosen (staff's way for a lot PACT has). Not in the list -> a NEW lot: Add Batch, dates by the FG
    rules, Save & Add (real run only; "Duplicate batch number" = it exists after all -> chosen from the list). Then
    row 1's Quantity (grams) and the window's Save (real run). A test presses no saving button and closes the window.
    Anything not read as wanted: the window closed unsaved, stop."""
    lot, mfg, exp = plan["ManualBatch"], plan["Mfg.Date"], plan["Exp.Date"]
    really = bool(row.get("really"))
    if not re.fullmatch(r"[A-Z0-9]+/[0-9]+", str(lot or "")):
        raise Stop("lot window: %r is not a lot number the robot types; nothing saved" % lot)
    D.shot(os.path.join(out_dir, "3e-lot-window.jpg"), steady_rect(dlg, FD))
    save = None
    try:
        st, ry, seen, shown = lot_list_try(w, dlg, FD, D, lot, out_dir, log)
        if seen:
            mode = "existing"
            lot_enter_check(w, dlg, FD, D, lot, mfg, exp, st, ry, out_dir, log)
        else:
            D.keys("{ESC}"); FD.nap(0.8)          # the list closed, nothing chosen
            if not D.dialogs(w):
                raise Stop("the lot window closed when its list was left (nothing saved); NOT posted")
            text = lot_row1_text(dlg, D, st, ry)
            if not lot_row_blank(text):
                raise Stop("lot window: %s. is not in PACT's list and row 1 did not stay empty (reads %r); nothing "
                           "saved, NOT posted" % (lot, text))
            mode = "new"
            at = lot_new_fill(w, dlg, FD, D, lot, mfg, exp, out_dir, log)
            if really:
                if too_late_to_save():
                    raise Stop("PACT is slow today: %.0f s gone before the lot is made; nothing saved, try again"
                               % (time.time() - RUN_T0))
                how, st, ry = lot_new_save_add(w, dlg, FD, D, lot, mfg, exp, at, out_dir, log)
                if how == "duplicate":
                    mode = "existing (PACT said Duplicate)"
                    st, ry, seen, shown = lot_list_try(w, dlg, FD, D, lot, out_dir, log, tag="-2")
                    lot_enter_check(w, dlg, FD, D, lot, mfg, exp, st, ry, out_dir, log)
        out["lot_pick"] = {"wanted": lot + ".", "mode": mode}
        if really or mode == "existing":
            out["lot_qty"] = lot_existing_qty(w, dlg, FD, D, ry, st, out_dir, log)
        if really:
            if too_late_to_save():
                raise Stop("PACT is slow today: %.0f s gone before the lot window's Save; try again (a new lot made "
                           "in this run stays in PACT and is reused)" % (time.time() - RUN_T0))
            save = FD.lot_read(dlg)["save"] or st["save"]
            if not save:
                raise Stop("lot window: its Save was not read after the Quantity; NOT posted")
    except Exception:   # any stop or error: the lot window closed without its Save (nothing written by it)
        try:
            if D.dialogs(w):
                close_lot_window(w, D, dlg.rectangle(), out_dir, log)
        except Exception as e2:
            log("lot window not closed after the error: %s" % e2)
        raise
    if not really:
        close_lot_window(w, D, dlg.rectangle(), out_dir, log)
        if mode == "new":
            return "typed %s; NEW lot %s.: Add Batch filled (dates %s / %s), nothing pressed; window closed (test)" % (
                plan["Qty"], lot, mfg, exp)
        return "typed %s; lot %s. chosen in the lot window, quantity %s set; window closed WITHOUT its Save (test)" % (
            plan["Qty"], lot, qty_text(out["lot_qty"]))
    FD.press(save[0], save[1], label="Save")
    log("lot window Save pressed (lot %s. on the draft line, %s)" % (lot, mode))
    for _ in range(40):
        FD.nap(0.5)
        ds = D.dialogs(w)
        if not ds:
            break
        if len(ds) > 1:
            FD.answer_message(w, log, out_dir, "3e7-lot-save-message.jpg")
    if D.dialogs(w):
        raise Stop("lot window still open after its Save: NOT posted")
    out["lot_as_rule"] = True
    return "typed %s; lot %s. (%s) in the lot window, quantity %s, its Save pressed" % (plan["Qty"], lot, mode, qty_text(out["lot_qty"]))


RUN_T0 = None
SAVE_LATEST = 230   # s from the run's start: the box stops a run at 420 s (fg_watch RUN_TIMEOUT); 17 Dec 04:56 a slow
                    # PACT (Search 124 s) ran into it. No Save & Add is started this late, so a save is never cut off.
                    # (Lost by mistake on 22 Dec in 1c6be7f; DASH-SP-610 then stopped with NameError before the lot Save.)


def too_late_to_save():
    return RUN_T0 is not None and time.time() - RUN_T0 > SAVE_LATEST


LOT_DOTS_MAX = 2   # owner 2026-12-16 "Yes, add a dot": PACT shows lot + "."; on a duplicate one more "." is typed,
                   # until the box shows 3 dots (as staff: SSP lots in PACT with "." 1663, ".." 15, "..." 1)


def same_place(out, dlg):
    """The Save & Add place from the first read of the lot window, only while the window has not moved."""
    at, r0 = out.get("save_add_first"), out.get("first_rect")
    try:
        R = dlg.rectangle()
        now = (R.left, R.top, R.right, R.bottom)
    except Exception:
        return None
    # 16 Dec 13:33: the first rect was read while the window was still growing (top 369, then 301), but the
    # OCR placed the label at the same screen point both times -> the place counts while it is inside the window
    if not (at and now[0] <= at[0] <= now[2] and now[1] <= at[1] <= now[3]):
        print("same_place: first %s window then %s now %s" % (at, r0, now), file=sys.stderr)
        return None
    return at


def save_add_from_lines(lines):
    """Pure, tested. OCR lines of the lot window -> the Save & Add icon's place (20 px above the middle of its
    label), when exactly one line reads "Save & Add" in any spacing ("Save&Add", "Save & Add"). FG's lot_read
    wants "Save" and "Add" as two words; with the focus frame on the button OCR joins them (16 Dec 12:37)."""
    hits = [l for l in lines or () if re.fullmatch(r"\s*Save\s*&\s*Add\s*", str(l.get("text") or ""), re.I)]
    if len(hits) != 1:
        return None
    l = hits[0]
    return (l["x"] + l["w"] / 2, l["y"] - 20)


def sp_save_lot(w, dlg, FD, D, lot, out_dir, log, at=(None, None)):
    """Armed run only. The lot window after the dates (same steps as the FG robot's save_lot, with the
    lot KNOWN: the FG receipt's Batch No, already in the greyed box from ManualBatch): nothing listed
    yet -> Save & Add once -> exactly our lot listed -> its Quantity = Y of "Added: X of Y" -> the
    window's Save -> closed. "Duplicate batch number" or anything else stops (never a new lot guessed)."""
    st = FD.lot_read(dlg)
    if not st["save_add"]:
        # 16 Dec 12:37: after the Expiry date's Tab the focus is ON Save & Add; its dotted focus frame hides the
        # label from OCR. A click on the window's title (does nothing in PACT) moves the focus away; read again.
        R = dlg.rectangle()
        D.click(R.left + 120, R.top + 18); FD.nap(0.6)
        st = FD.lot_read(dlg)
        st["save_add"] = st["save_add"] or save_add_from_lines(st.get("lines"))
        log("lot window read again after a click on its title: Save & Add at %s" % (st["save_add"],))
    if st["rows"]:
        raise Stop("lot window already lists %s; a person checks this batch (nothing saved)" % [r[0] for r in st["rows"]])
    # 16 Dec 12:33: the read-back found both buttons, a second read 10 s later did not: that first read's places are used
    save_add = st["save_add"] or at[0]
    if not save_add or not (st["save"] or at[1]):
        raise Stop("lot window: Save & Add / Save not read (nothing saved)")
    FD.press(*save_add, label="Save & Add")
    WRITES_SP.append("lot " + lot)
    log("Save & Add pressed for lot %s" % lot)
    got = None
    for _ in range(30):
        FD.nap(0.5)
        if not D.dialogs(w):
            raise Stop("PACT closed the lot window by itself after Save & Add for %s: NOT posted, a person checks "
                       "the draft" % lot)
        if len(D.dialogs(w)) > 1:
            FD.answer_message(w, log, out_dir, "3h-lot-saved-message.jpg")
            continue
        s2 = FD.lot_read(dlg)
        if re.search(r"Duplicate\s*batch", s2["text"], re.I):
            D.shot(os.path.join(out_dir, "3h-duplicate.jpg"), dlg.rectangle())
            raise DuplicateLot("PACT says 'Duplicate batch number' for %s (box shows it with PACT's dot) on Save & Add: "
                               "no lot made" % lot)
        if s2["rows"]:
            got = s2
            break
    listed = [r[0] for r in got["rows"]] if got else []
    if len(listed) != 1 or not lot_box_shows(listed[0], lot):
        raise Stop("after Save & Add the lot window lists %s, not only %s: NOT posted" % (listed or "nothing", lot))
    counts = FD.lot_counts(dlg, got)
    need = (counts or (None, None))[1]
    if not need or need <= 0:
        raise Stop("lot window: 'Added: Batch Numbers X of Y' not read: NOT posted")
    qh = got["qty_header"]
    qx, ry = qh["x"] + qh["w"] / 2, got["rows"][0][1]["y"] + got["rows"][0][1]["h"] / 2
    done, now = False, None
    for tries in (1, 2, 3):
        D.click(qx, ry, double=(tries == 2)); time.sleep(0.5 * tries)
        if tries == 3:
            D.keys("{F2}"); time.sleep(0.3)
        if tries == 1:
            FD.paste("%g" % need)
        else:
            D.keys("^a" + "%g" % need)
        time.sleep(0.2)
        D.keys("{TAB}"); FD.nap(1.0)
        now = FD.lot_counts(dlg)
        log("lot Quantity try %d: %s" % (tries, now))
        if now and now[0] == need and now[1] == need:
            done = True
            break
    D.shot(os.path.join(out_dir, "3h-lot-qty-set.jpg"), dlg.rectangle())
    if not done:
        raise Stop("lot %s made but its Quantity is not %g (%s): NOT posted" % (lot, need, now))
    st3 = FD.lot_read(dlg)
    save = st3["save"] or st["save"] or at[1]
    if not save:
        raise Stop("lot window: Save not read after the Quantity: NOT posted")
    FD.press(*save, label="Save")
    log("lot window Save pressed")
    for _ in range(40):
        FD.nap(0.5)
        ds = D.dialogs(w)
        if not ds:
            break
        if len(ds) > 1:
            FD.answer_message(w, log, out_dir, "3h-lot-save-message.jpg")
    if D.dialogs(w):
        raise Stop("lot window still open after its Save: NOT posted")
    return {"lot": lot, "qty": need, "saved": True}


def left_open(w, D, title):
    """After a run's cleanup: what is still open in PACT from it, in words, else None."""
    try:
        if D.dialogs(w):
            return "a PACT pop-up is still open on the box (close it there with Cancel / No; nothing was saved)"
        if any(t == title for _, t, _ in D.screen_tabs(w)):
            return "the unsaved '%s' draft is still open on the box (close it there without saving)" % title
    except Exception as e:
        return "PACT's screen after the run was not read (%s)" % e
    return None


def run_pact(row, out_dir, log, line=False):
    """TEST RUN of one challan: receipt form opened, job found by Pending List Search, Link Info
    read (every stage), Close, draft closed without saving. Returns a result dict or raises Stop.
    line=True (a job test's step 2, Stock Secondary Packing screen only): Link Info is left with
    Add Rows / Ok instead of Close, the draft is read as PACT filled it, then closed without saving."""
    try:
        with open(FORM_FILE, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        text = ""
    key, form = form_of(text)
    if line and key != SSP_FORM:
        raise Stop("the draft-line test runs only on the Stock Secondary Packing screen (sp-form.txt says %s); "
                   "nothing done" % key)
    if key == "ssp-look":   # 2026-12-14: look at PACT's own Stock Secondary Packing screen (nothing typed or saved)
        return look_ssp(row, out_dir, log, form)
    import wip_desktop as W
    FD = fd(form)
    FD.PAST_LINK_INFO = bool(line)   # True only here: Add Rows / Ok of Link Info (no save), never a voucher button
    if hasattr(FD, "ALLOWED"):
        FD.ARMED = False
        FD.ALLOWED.clear()
    if row.get("really"):   # save_main (SAVE_READY + arm file) or the owner's one watched voucher: one SSP voucher's buttons, counted
        if not ((SAVE_READY and os.path.exists(ARM_FILE)) or (row.get("watched_post") and not os.path.exists(WATCHED_ONCE))):
            raise Stop("not armed: nothing saved")
        FD.arm()
        FD.ALLOWED["save & add"] = LOT_DOTS_MAX + 1   # one Save & Add per dot try (owner 2026-12-16)
    D = FD.D
    res = {"form": form["title"], "timing": []}
    t0 = [time.time(), time.time()]
    global RUN_T0
    RUN_T0 = t0[0]

    def tick(name):   # owner 2026-12-16: every step timed (seconds since the step before, and since the start)
        now = time.time()
        res["timing"].append([name, round(now - t0[1], 1), round(now - t0[0], 1)])
        log("TIME %s: %.1f s (total %.1f s)" % (name, now - t0[1], now - t0[0]))
        t0[1] = now
    w = None
    mine = False   # True once this run may have pop-ups of its own (a pop-up found at the start is not ours)
    try:
        log("TEST RUN: nothing will be saved in PACT. Challan %s, job %s, batch %s, qty %s; form '%s'%s"
            % (row.get("ref"), row.get("job_name"), row.get("batch"), row.get("qty"), form["title"],
               "; job test: the line is brought into a draft, read, and the draft closed unsaved" if line else ""))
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
        mine = True
        FD.close_fg_tabs(w)
        D.shot(os.path.join(out_dir, "0-start.jpg"), w.rectangle())
        log_health(log)
        tick("PACT ready")
        CONSUMED[:] = []
        if key == SSP_FORM and line and row.get("fill") and not STAFF_22DEC:   # 22 Dec 11:00 idea, dropped at 17:48
            res["consumption"] = consume_first(w, FD, D, row, out_dir, log, tick, bool(row.get("really")))
            if D.dialogs(w):
                raise Stop("a PACT pop-up is open after the consumption voucher; carton voucher not started")
        form_el, lst = FD.open_fg_receipt(w, log)
        D.shot(os.path.join(out_dir, "1-sp-draft.jpg"), w.rectangle())
        tick("form open")
        code = FD.job_code(row["job_name"])
        log("PACT job code " + code)
        dlg = FD.open_pending_search(w, form_el, log)   # owner: search by name, never scroll
        D.shot(os.path.join(out_dir, "2-search-open.jpg"), dlg.rectangle())
        tick("Search open")
        dlg = FD.search_pick_job(w, dlg, code, row["job_name"], out_dir, log)
        if NAME_READ:
            res["search_name"] = dict(NAME_READ)
            log("Search row %s: name read from the screen as %r, taken as the job (%d%% alike, code on one row only)"
                % (code, NAME_READ.get("shown"), round(100 * NAME_READ.get("like", 0))))
        D.shot(os.path.join(out_dir, "2-link-info-open.jpg"), dlg.rectangle())
        tick("job picked, Link Info open")
        NUMS.clear()
        if key == SSP_FORM:   # this screen's columns, read by position (the fg / wip forms keep the FG robot's rule)
            FD.link_info_used_up = used_up_reader(w, D, line, log)
        try:
            try:
                li = (link_info_ssp(w, dlg, FD, D, out_dir, log, line, qty=(row.get("qty") if line and not STAFF_22DEC else None))
                      if key == SSP_FORM
                      else FD.link_info(w, dlg, out_dir, log))
            except Stop as e:
                if not (line and re.search(r"still open after Ok", str(e)) and len(SEEN) == 1):
                    raise
                # Ok was pressed and a pop-up is open: it may be a new one PACT opened, not Link Info.
                # draft_look keeps what it is, closes it without Ok / Save, then reads the draft.
                log("%s: reading what is open" % e)
                stage = next(iter(SEEN))
                li = {"stage": stage, "item": (SEEN[stage] or [[]])[0], "by_stage": dict(SEEN), "accepted": True}
        finally:
            res["by_stage"] = dict(SEEN)
            if NUMS:
                res["link_numbers"] = dict(NUMS)
        tick("Link Info done")
        item = li["item"][0] if li.get("item") else "?"
        res.update(stage=li["stage"], item=li["item"])
        if line:
            if not li.get("accepted"):
                raise Stop("Link Info was closed without Add Rows / Ok: no line to read (nothing saved)")
            res["draft"] = {}
            draft_look(res["draft"], w, form_el, FD, D, out_dir, log, fast=bool(row.get("fill")))
            tick("draft line read")
            if row.get("fill"):
                row["_row1_at"] = res["draft"].get("row1_at")
                try:
                    for tries in range(LOT_DOTS_MAX + 1):
                        try:
                            res["fill"] = fill_draft(w, form_el, FD, D, row, res["draft"]["line"], out_dir, log, tick)
                            break
                        except DuplicateLot as e:
                            if tries == LOT_DOTS_MAX:
                                raise Stop("%s; tried the lot with %s dot(s): PACT refused each, NOT posted"
                                           % (e, ", ".join(str(n + 1) for n in range(LOT_DOTS_MAX + 1))))
                            row["lot_dots"] = tries + 1
                            res.setdefault("lot_tries", []).append(str(e))
                            log("%s -> lot typed again with %d more dot(s) (owner: 'Yes, add a dot')" % (e, row["lot_dots"]))
                    res["post"] = post_step(w, FD, D, row, out_dir, log, tick)
                finally:
                    res["writes"] = list(WRITES_SP)
                if row.get("really"):
                    return res
                res.update(ok=step3_ok(res["fill"]),
                           status="checked",
                           note="job test step 3 (no save): job found, Link Info %s item %s, %s; line brought into a "
                                "draft and filled by FG's rules: %s; draft closed without saving, nothing saved"
                           % (li["stage"], item, numbers_note(NUMS), fill_note(res["fill"])))
                return res
            res.update(ok=True, status="checked",
                       note="job test (no save): job found on '%s'; Link Info %s item %s, %s; its line brought into a "
                            "draft with Add Rows and Ok and read; %s; draft closed without saving, nothing saved"
                       % (form["title"], li["stage"], item, numbers_note(NUMS), draft_note(res["draft"])))
            return res
        res.update(ok=True, status="checked",
                   note="test run: job found on '%s'; Link Info offers %s; %s item %s ticked, then Close; nothing saved"
                   % (form["title"], stage_summary(li["by_stage"]), li["stage"], item))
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
                    R = D.dialogs(w)[0].rectangle()
                    lines = D.ocr_rect(R)
                    if line:   # a job test keeps what was open when it ended (picture + text)
                        D.shot(os.path.join(out_dir, "4a-pop-up-at-end.jpg"), R)
                        res["pop_up_at_end"] = " | ".join(l["text"] for l in lines)[:600]
                    c = D.find_text(lines, r"Close|Cancel")
                    if c:
                        FD.press(*D.center(c), label=c["text"]); FD.nap(1.5)
                    if mine and D.dialogs(w):   # still there (Link Info's buttons are icons above their
                        close_popups(w, D, log)   # labels): Esc, then its Cancel / Close; never Ok / Yes / Save
                D.shot(os.path.join(out_dir, "4-end.jpg"), w.rectangle())
                if not D.dialogs(w):
                    try:
                        FD.close_fg_tabs(w)   # unsaved draft: closed with "No" to a save question
                    except Stop as e:
                        if not line:
                            raise
                        # PACT asked something the robot does not answer: the question is cancelled
                        # (Esc / Cancel), so no pop-up blocks the other robots; the draft stays, unsaved
                        log("closing the draft: %s" % e)
                        res["close_question"] = str(e)[:300]
                        close_popups(w, D, log)
                    D.shot(os.path.join(out_dir, "5-draft-closed.jpg"), w.rectangle())
                else:
                    log("a PACT pop-up is still open: draft left for a person")
                if line:
                    why = left_open(w, D, form["title"])
                    if why:
                        res["left_open"] = why
                        res["ok"] = False
                        log("NOT CLEAN: " + why)
                    else:
                        res["draft_closed"] = True
        except Exception as e:
            log("cleanup: %s" % e)
            if line:
                res["left_open"] = "the cleanup after the job test failed (%s): look at PACT on the box" % e
                res["ok"] = False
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

        def put(name, data, ctype, timeout=30):
            req = urllib.request.Request("%s/storage/v1/object/fg-robot/%s/%s" % (js.SB_URL, folder, name),
                                         data=data, method="POST",
                                         headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                                  "Content-Type": ctype, "x-upsert": "true"})
            urllib.request.urlopen(req, timeout=timeout).read()
        n = 0
        for name in sorted(os.listdir(out_dir)):
            if name in (LOOK_FILE, PDF_NAME):   # the look's full record and PACT's own sticker (PDF)
                try:
                    put(name, open(os.path.join(out_dir, name), "rb").read(),
                        "application/pdf" if name == PDF_NAME else "application/json", 120)
                    res.setdefault("files", []).append(name)
                except Exception as e:
                    log("%s not uploaded: %s" % (name, e))
            elif name.lower().endswith(".jpg") and n < 30:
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


def read_lots(js, row, log):
    """-> (the FG receipt rows of the challan's date with their Batch Nos, the stock snapshot they were read from)."""
    from urllib.parse import quote
    dm = DATE_IN_NAME.search(row["job_name"])
    fg = js.sb("GET", "pact_fg_receipts?select=job_name,batch_no,product_code,product_name,entries&job_name=ilike.%s"
               % quote("*%s*" % (dm.group(0) if dm else "no-date"), safe="")) or []
    pick = row.get("fg_pick")
    if pick:   # chosen by hand: that FG job's receipts too (it may carry another date than the carton job)
        more = js.sb("GET", "pact_fg_receipts?select=job_name,batch_no,product_code,product_name,entries&job_name=eq.%s"
                     % quote(pick["fg_job"], safe="")) or []
        seen = {(r.get("job_name"), r.get("batch_no"), r.get("product_code")) for r in fg}
        fg += [r for r in more if (r.get("job_name"), r.get("batch_no"), r.get("product_code")) not in seen]
    # 17 Dec 04:59: two syncs write here; one has no "doc" (voucher) column, so the lot cannot be matched to the
    # FGRN. Take the latest snapshot whose lines carry "doc" (a small probe first, then that one snapshot).
    probe = js.sb("GET", "inventory_snapshots?select=synced_at,probe:data->0&status=eq.ok&order=synced_at.desc&limit=8") or []
    at = next((p.get("synced_at") for p in probe if isinstance(p.get("probe"), dict) and "doc" in p["probe"]), None)
    snap = js.sb("GET", "inventory_snapshots?select=synced_at,data&status=eq.ok&synced_at=eq.%s&limit=1"
                 % quote(str(at), safe="")) if at else []
    if not snap:
        raise Stop("PACT BatchWise stock (inventory_snapshots) not readable: Batch No not known, stopped, nothing saved")
    add_stock_lots(fg, snap[0].get("data") or [])
    try:   # owner 2026-12-26: a receipt newer than the last stock sync must not stop the carton
        report_lots(js, row["job_name"], row["batch"], fg, log)
    except Exception as e:
        log("FG robot's run reports not read (%r): only the synced stock list counts" % (e,))
    return fg, snap


def fresh_lot_or_stop(js, row, res, log, snap, miss, ask):
    """The inside FG receipt has no Batch No in the stock list (miss = that Stop). ALWAYS raises: Later when a fresh
    list from PACT has the lot (the challan then runs again from the start), else Stop with the same reason plus what
    was tried. A test run (ask False) never asks; whatever goes wrong here, the run stops as it did before."""
    why = "a test run does not ask for a fresh stock list (a real run does)" if not ask else stock_ask_refusal(
        str(row.get("note") or "").startswith(STOCK_NOTE), os.path.exists(os.path.join(HERE, STOCK_OFF_FILE)),
        sync_age_s(snap[0].get("synced_at"), time.time()))
    if why:
        log("no fresh stock list asked for: %s" % why)
        res["stock_ask"] = {"asked": False, "why": why}
        raise Stop("%s [%s]" % (miss, why))
    t0, jid, at = time.time(), None, None
    try:
        jid = ask_stock_sync(js, log)
        at, why = wait_stock_sync(js, jid, snap[0].get("synced_at"), log)
    except Exception as e:
        why = "asking PACT for a fresh stock list did not work (%s)" % str(e)[:120]
    res["stock_ask"] = {"asked": True, "job": jid, "fresh_at": at, "why": why, "waited_s": round(time.time() - t0)}
    if not at:
        log("stopped as before: %s" % why)
        raise Stop("%s [%s: press Retry in a minute]" % (miss, why))
    fg, snap = read_lots(js, row, log)
    try:
        lot = inside_lot(row["job_name"], row["batch"], fg, row.get("fg_pick"))[0]
    except Stop as e:
        if getattr(e, "no_lot", False):
            raise Stop("%s [a fresh stock list was read from PACT just now and it is still not there]" % e)
        raise
    raise Later("%s at %s IST: lot %s is in it now; posting starts again by itself (nothing done in PACT yet)"
                % (STOCK_NOTE, time.strftime("%H:%M", time.gmtime((_ts(at) or time.time()) + 5.5 * 3600)), lot))


def read_fg_map(js):
    """fg-map.json from the robot's private bucket; None = no file yet (nothing chosen). Raises when not readable."""
    import robot_admin as RA
    return RA.get_json(FG_MAP_FILE)


def prepare_lot(js, row, res, log, ask=False):
    """The lot of a carton challan: the Batch No of the FG receipt of the product inside, from PACT's
    BatchWise Stock Analysis as synced to inventory_snapshots (owner 2026-12-16). Sets row inside_lot
    and lot_mfg; anything unclear stops (never a made-up lot). ask=True (a real run only): a receipt that is
    not in the stock list yet gets one fresh list from PACT first (fresh_lot_or_stop, owner 2026-12-26)."""
    # owner 2026-12-28: an FG receipt chosen by hand on the Secondary page for this carton job + batch comes first.
    # A list that cannot be read stops the run: posting with another receipt than the chosen one is never risked.
    try:
        row["fg_pick"] = fg_pick(read_fg_map(js), row["job_name"], row["batch"])
    except Exception as e:
        raise Stop("the list of FG receipts chosen by hand (%s) was not readable (%s): stopped, nothing saved"
                   % (FG_MAP_FILE, str(e)[:100]))
    if row["fg_pick"]:
        res["fg_pick"] = row["fg_pick"]
        log("FG receipt chosen by hand on the page: %s, batch %s" % (row["fg_pick"]["fg_job"], row["fg_pick"]["fg_batch"]))
    fg, snap = read_lots(js, row, log)
    res["stock_synced_at"] = snap[0].get("synced_at")
    log("PACT BatchWise stock as synced at %s: %d lines" % (snap[0].get("synced_at"), len(snap[0].get("data") or [])))
    try:
        got = inside_lot(row["job_name"], row["batch"], fg, row.get("fg_pick"))
    except Stop as e:
        if not getattr(e, "no_lot", False):
            raise
        fresh_lot_or_stop(js, row, res, log, snap, e, ask)   # always raises
        raise
    row["inside_lot"], hit, row["lot_mfg"] = got
    res["inside_lot"] = {"lot": row["inside_lot"], "mfg": row["lot_mfg"], "fg_job": hit.get("job_name"),
                         "fg_code": hit.get("product_code"), "fg_docs": [e.get("doc") for e in hit.get("entries") or ()],
                         "pact_stock": hit.get("stock"), "lot_from": hit.get("lot_from") or "PACT's BatchWise stock"}
    log("inside FG lot: %s (%s)" % (row["inside_lot"], json.dumps(res["inside_lot"])))
    d = decanting_stock(snap[0].get("data") or [], hit.get("product_code"), row["inside_lot"])
    why = decanting_reason(d, hit.get("product_name"), row["inside_lot"], snap[0].get("synced_at"))
    res["decanting"] = dict(d, reason=why)
    # information only since 2026-12-19 evening: staff's SSP 4535 posted with nothing in De-Canting Area (PACT took the
    # packs from Ante cold room by itself); the two failed runs had the line's Warehouse changed, see set_warehouse
    log("inside packs in %s: %s (information only)" % (PM_WAREHOUSE, d["qty"]))


def claim_row(js, row):
    """pending -> processing, only while still pending (PATCH with status filter). Returns the row or None."""
    got = js.sb("PATCH", "%s?id=eq.%d&status=eq.pending" % (QUEUE, int(row["id"])),
                body={"status": "processing", "started_at": now_iso(), "attempts": int(row.get("attempts") or 0) + 1,
                      "updated_at": now_iso()}, headers={"Prefer": "return=representation"}) or []
    return got[0] if got else None


def finish_row(js, row, status, note, doc=None, qty=None):
    body = {"status": status, "note": str(note or "")[:900], "finished_at": now_iso(), "updated_at": now_iso()}
    if doc:
        body["pact_doc"] = doc
    if qty is not None:
        body["pact_qty"] = qty
    js.sb("PATCH", "%s?id=eq.%d&status=eq.processing" % (QUEUE, int(row["id"])), body=body)


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def test_main(ref):
    """Test run (no save): nothing claimed, queue untouched, stops at Link Info (Close)."""
    if reprint_ref(ref):
        return reprint_main(ref)
    out_dir, log, notes = new_run_dir(ref)
    res = {"ok": False, "mode": "check", "saved": False, "ref": ref, "writes": []}
    js = None
    try:
        js = queue()
        st = sticker_test_doc(ref)
        if st:   # owner 2026-12-23: the carton sticker of a voucher already posted, to a PDF only (nothing posted)
            res.update(sticker_test(st, out_dir, log, sticker_test_to_screen(ref)))
            sk = res["sticker"]
            raise Stop("sticker test of SSP %s: %s" % (st, (("sent to the print queue of screen %s" % sk["queue"]["device"][:8])
                                                         if sk.get("queue") else "PDF made, %s page(s)" % sk.get("pages"))
                                                        if sk.get("ok") else sk.get("error")))
        t = job_test(ref)
        if t:   # a test on the PACT job itself: no challan, the queue is not read (see the module text)
            res["job_test"] = t
            cache = js.sb("GET", "%s?select=job_code,name,production_date&job_code=eq.%s" % (JOB_CACHE, t["job_code"])) or []
            if t.get("fill"):   # no challan: the date a challan entered today would carry (IST)
                t["challan_date"] = time.strftime("%Y-%m-%d", time.gmtime(time.time() + 5.5 * 3600))
            row = valid_row(job_test_row(ref, t, cache))
            if t.get("watched_post"):
                if os.path.exists(WATCHED_ONCE):
                    raise Stop("the one watched voucher was already run (%s): nothing done"
                               % open(WATCHED_ONCE, encoding="utf-8").read().strip()[:200])
                row["really"] = True
                res["mode"] = "watched voucher (owner 2026-12-16)"
                WRITES_SP.clear()
                log("WATCHED VOUCHER: this run SAVES and POSTS one Stock Secondary Packing voucher (owner watching)")
            if t.get("fill"):
                prepare_lot(js, row, res, log)
            try:
                res.update(run_pact(row, out_dir, log, line=True) if t["line"] else run_pact(row, out_dir, log))
            finally:
                # 18 Dec 11:50: Post was pressed (FG's post_receipt notes it in its own list, not WRITES_SP) and the
                # lock was not set. A watched run now locks itself whatever happened; the next one needs the owner's OK.
                # 19 Dec: not when the robot itself pressed Cancel in the consumption window and closed the draft (nothing
                # saved for sure); every run still needs its own command from the owner.
                if t.get("watched_post") and not PMC_CANCELLED:
                    with open(WATCHED_ONCE, "w", encoding="utf-8") as f:
                        f.write("%s %s writes=%s doc=%s" % (time.strftime("%Y-%m-%d %H:%M:%S"), ref, WRITES_SP,
                                                             (res.get("post") or {}).get("doc")))
            if t.get("watched_post"):
                doc = (res.get("post") or {}).get("doc")
                res.update(ok=bool(doc), saved=bool(doc), doc=doc, writes=list(WRITES_SP),
                           note=("WATCHED VOUCHER posted as %s: lot %s, qty %s cartons" % (doc, row.get("inside_lot"), row["qty"]))
                           if doc else "WATCHED VOUCHER: POSTED? check PACT (written: %s)" % WRITES_SP)
        else:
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
    if res.get("left_open"):   # a job test that could not close what it opened says so first
        res["ok"] = False
        res["note"] = "NOT CLEAN: %s. %s" % (res["left_open"], res.get("note") or res.get("error") or "")
    if js is not None:
        res["log"] = notes[-60:]
        upload_run(js, ref, res, out_dir, log)
    return finish_run(res, notes, out_dir)


def save_main(ref):
    """Real run (armed only): pending -> processing (claim) -> lot from the FG receipt -> filled draft ->
    lot Save & Add / Save -> Post -> done with PACT's SSP number, or failed with the reason
    ("POSTED? check PACT" once anything was written). Locked while SAVE_READY is False or the arm
    file is missing: then nothing is claimed and the row stays as it is."""
    out_dir, log, notes = new_run_dir(ref)
    res = {"ok": False, "mode": "save", "saved": False, "ref": ref, "writes": []}
    js, held = None, None
    try:
        valid_ref(ref)
        if job_test(ref):
            raise Stop("%s is a job-test ref: it is never saved (nothing done)" % ref)
        why = save_refusal(SAVE_READY, os.path.exists(ARM_FILE), "pending")
        if why:   # locked: nothing read, nothing claimed
            res["not_ready"] = why == NOT_READY
            raise Stop(why)
        js = queue()
        row = load_row(js, ref)
        why = save_refusal(SAVE_READY, os.path.exists(ARM_FILE), row.get("status"))
        if why:
            res["not_ready"] = why == NOT_READY
            raise Stop(why)
        if row.get("pact_doc"):
            raise Stop("queue row %s already has PACT doc %s (nothing done)" % (ref, row["pact_doc"]))
        valid_row(row)
        held = claim_row(js, row)
        if not held:
            raise Stop("queue row %s was taken by someone else (nothing done)" % ref)
        log("claimed %s: %s batch %s qty %s" % (ref, held.get("job_name"), held.get("batch"), held.get("qty")))
        held.update(fill=True, really=True, challan_date=str(held["production_date"])[:10])
        prepare_lot(js, held, res, log, ask=True)
        WRITES_SP.clear()
        res.update(run_pact(held, out_dir, log, line=True))
        doc = (res.get("post") or {}).get("doc")
        if not doc:
            raise Stop("POSTED? check PACT: no SSP voucher number read after Post")
        res.update(ok=True, saved=True, doc=doc, status="done",
                   note="saved as %s (desktop robot), lot %s" % (doc, held.get("inside_lot")))
        finish_row(js, held, "done", res["note"], doc, float(held["qty"]))
    except Later as e:   # the fresh stock list has the lot: back to pending, the watcher starts it again at once
        res.update(error=str(e), again=True)
        log("back to pending: %s" % e)
        try:
            release_row(js, held, str(e))
            held = None
        except Exception as x:   # then it ends as failed with this note; Retry posts it (the list is fresh now)
            log("challan not sent back to pending (%s): marked failed, press Retry" % x)
    except Stop as e:
        res.update(getattr(e, "res", {}) or {})
        res["error"] = str(e)
        log("stopped: %s" % e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
    res["writes"] = list(WRITES_SP)
    if held and not res.get("ok"):
        note = res.get("error") or "stopped"
        if WRITES_SP and not note.startswith("POSTED?"):
            note = "POSTED? check PACT (written: %s): %s" % (", ".join(WRITES_SP), note)
        try:
            finish_row(js, held, "failed", note)
        except Exception as e:
            log("queue finish failed: %s" % e)
    if js is not None:
        res["log"] = notes[-60:]
        upload_run(js, ref, res, out_dir, log)
    return finish_run(res, notes, out_dir)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    ap.add_argument("--save", action="store_true")
    a = ap.parse_args(argv)
    return save_main(a.ref) if a.save else test_main(a.ref)


if __name__ == "__main__":
    sys.exit(main())
