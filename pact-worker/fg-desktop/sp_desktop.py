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
    FD.Stop = Stop
    return FD


def run_pact(row, out_dir, log):
    """TEST RUN of one challan: receipt form opened, job found by Pending List Search, Link Info
    read (every stage), Close, draft closed without saving. Returns a result dict or raises Stop."""
    try:
        with open(FORM_FILE, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        text = ""
    key, form = form_of(text)
    if key == "ssp-look":   # 2026-12-14: look at PACT's own Stock Secondary Packing screen (nothing typed or saved)
        return look_ssp(row, out_dir, log, form)
    import wip_desktop as W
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
