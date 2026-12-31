"""Read-only walk of a PACT desktop screen, to build a module's robot without anyone driving PACT
(owner 2026-12-10: Material Return robot, walked "on a new MR box"; Claude has no RDP / Chrome there).

Started by the dashboard bar's "Explore PACT" button (watcher command "explore"), or by hand:
    python pact_explore.py --module mr
It:
  1. maps the PACT ribbon: every tab, its buttons and the menu items under each drop-down button;
  2. opens the module's screen from that map (mr: "Material Return to Store", sp: Secondary Packing);
  3. records the open form: every UI element (type, name, id, position), the OCR text and screenshots;
  4. closes the form WITHOUT saving ("No" to a save question; anything else -> stops and says so);
  5. uploads report.json + screenshots to the private bucket fg-robot at _robot/<module>/explore/<time>/.
It never types into a field, never presses Save / Post / Ok / Delete, and reads no queue.

FG only (owner 2026-12-11 "print sticker through PACT, same as PACT"): after recording the blank form it
also looks at PACT's own sticker print. It steps back with the Previous arrow to the latest saved FG
receipt (no typing), presses the "Barcode" button (never "Save & Barcode"), records every window that
opens (elements, OCR, screenshots, the default printer) and closes them with Cancel / Close / No / Esc
only. It never presses Print, Ok or Yes in them.
Owner 2026-12-11 "Yes, print to PDF": when the window is PACT's Print window (Print Layout "FG Label") and
the box's default printer is "Microsoft Print to PDF", it presses OK once and saves PACT's FG Label as
fg-label.pdf (uploaded with the report), so the exact PACT sticker and its page count are seen.
Nothing goes to a paper printer: with any other default printer OK is not pressed.
"""
import argparse
import json
import os
import re
import sys
import time
import traceback
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

TARGETS = {   # module -> menu item text to open (first match wins)
    "mr": [r"^Material\s*Return\s*to\s*Store", r"Material\s*Return"],
    # owner 2026-12-11: a Secondary Packing challan is a Receipt From Production on the carton job
    "sp": [r"^Receipts?\s*From\s*Production\s*-\s*WIP$", r"^Receipts?\s*From\s*Production$"],
    "fg": [r"^FG\s*Receipt\s*from\s*Production$"],
    "wip": [r"^Receipts?\s*From\s*Production\s*-\s*WIP$"],   # 2026-12-11 WIP-ROBOT-PLAN.md
}
MAX_ELEMENTS = 3000
CLOSE_RX = re.compile(r"^(cancel|close|no|exit|x)$", re.I)          # the only buttons pressed in a Barcode window
NEVER_RX = re.compile(r"print|ok|0k|yes|save|post|submit|approve|delete", re.I)


def close_choice(buttons):
    """Pure, tested. [(name, help)] of a window's buttons -> index of the one to press to close it without
    printing (Cancel / Close / No / Exit / X), or None. A button whose text also says print/ok/yes/save is never chosen."""
    for i, (name, help_) in enumerate(buttons):
        for t in (name, help_):
            t = (t or "").strip()
            if t and CLOSE_RX.match(t) and not NEVER_RX.search(t.replace("No", "")):
                return i
    return None


PDF_PRINTER = "Microsoft Print to PDF"


# PACT's sticker layouts in the Print window's "Print Layout" drop-down, in PACT's order (owner screenshot
# 2026-12-17). Owner: "ask me which sticker I want ... then print that sticker" -> the dashboard keeps the
# choice in fg_print_jobs.sticker_layout and the robot picks it here. The drop-down's items have no UIA names
# (all "PACT.COMMON.ComboBoxItems"), so the choice is made by keys (Home, Down x position) and CHECKED by OCR.
LAYOUTS = ["AllSure Label", "FG Label", "Manufacture For", "Small Label", "Sticker_Small"]
DEFAULT_LAYOUT = "FG Label"
LAYOUT_RX = {
    "AllSure Label": r"All\s*Sure\s*Label",
    "FG Label": r"F\s*G\s*Label",
    "Manufacture For": r"Manufactur\w*\s*For",
    "Small Label": r"Small\s*Label",
    "Sticker_Small": r"Sticker\s*[_\-\s.]?\s*Small",
}


def layout_shown(ocr_text):
    """Pure, tested. OCR of the Print Layout box -> the layout it shows, or None (none / more than one)."""
    t = ocr_text or ""
    hits = [n for n in LAYOUTS if re.search(LAYOUT_RX[n], t, re.I)]
    return hits[0] if len(hits) == 1 else None


def is_print_window(ocr_text):
    """Pure, tested. PACT's Barcode window: 'Print' with a 'Print Layout' drop-down showing one of PACT's
    sticker layouts (PACT may open on the layout picked last time, not always FG Label)."""
    t = ocr_text or ""
    return bool(re.search(r"Print\s*Layout", t, re.I) and any(re.search(r, t, re.I) for r in LAYOUT_RX.values()))


def choose_layout(lay, layout, D, log):
    """Set PACT's Print Layout drop-down to `layout` and check it by OCR. Returns None when the box shows it,
    else the reason (the caller closes the window: nothing printed). Only keys and one click on the box."""
    if layout not in LAYOUTS:
        return "unknown sticker layout %r" % (layout,)
    combo = None
    for c in lay.descendants(control_type="ComboBox"):
        r = c.rectangle()
        if r.right - r.left > 40 and r.bottom - r.top > 8:
            combo = c
            break
    if combo is None:
        return "Print Layout box not found in PACT's Print window"
    R = combo.rectangle()

    def shown():
        return layout_shown(" | ".join(l["text"] for l in D.ocr(R.left - 2, R.top - 2, R.right + 2, R.bottom + 2)))
    now = shown()
    if now == layout:
        log("sticker layout: PACT already shows %s" % layout)
        return None
    log("sticker layout: PACT shows %s, choosing %s" % (now, layout))
    for attempt in range(2):
        D.click((R.left + R.right) / 2, (R.top + R.bottom) / 2)
        time.sleep(1.0)
        D.keys("{HOME}" + "{DOWN}" * LAYOUTS.index(layout) + "{ENTER}")
        time.sleep(1.2)
        now = shown()
        if now == layout:
            log("sticker layout: %s chosen (checked on screen)" % layout)
            return None
        log("sticker layout: box shows %r after try %d" % (now, attempt + 1))
    return "PACT's Print Layout box shows %r, not %s: no sticker printed" % (now, layout)


def is_positions_window(ocr_text):
    """Pure, tested. PACT's small 'Print Barcode Positions' question (Row / Column) that some layouts ask."""
    t = ocr_text or ""
    return bool(re.search(r"Barcode\s+Positions", t, re.I) and re.search(r"\bRow\b", t, re.I) and re.search(r"\bColumn\b", t, re.I))


# Owner 2026-12-24 and again 2026-12-26: "if choose the Allsure option [PACT] gives column 1 and row 1, then I want
# row 2 column 1". Only for the layouts named here does the robot type Row / Column in PACT's "Print Barcode
# Positions" window before its OK; every other layout keeps PACT's own values, as before.
POSITIONS = {"AllSure Label": (2, 1)}   # layout -> (Row, Column)


def positions_for(layout):
    """Pure, tested. The (Row, Column) to type in 'Print Barcode Positions' for this layout, or None = PACT's own."""
    return POSITIONS.get(layout)


def _edit_text(e):
    try:
        v = e.iface_value.CurrentValue
        if v is not None:
            return str(v).strip()
    except Exception:
        pass
    return (e.window_text() or "").strip()


def set_positions(x, want, D, log):
    """Type Row and Column into the two boxes of 'Print Barcode Positions' (txtRowPos / txtColPos) and check that
    both show them. Row is typed, then the Column box is clicked, then Tab: PACT takes a box's value when the
    cursor leaves it. -> (ok, what the boxes show). On a miss PACT's first values are typed back."""
    boxes = {}
    for c in x.descendants(control_type="Edit"):
        if c.element_info.automation_id in ("txtRowPos", "txtColPos"):
            boxes[c.element_info.automation_id] = c
    if len(boxes) != 2:
        return False, None
    row, col = boxes["txtRowPos"], boxes["txtColPos"]
    first = (_edit_text(row), _edit_text(col))

    def type_in(e, val):
        r = e.rectangle()
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2); time.sleep(0.3)
        D.keys("^a"); D.keys(str(val)); time.sleep(0.3)

    def put(vals):
        type_in(row, vals[0])
        type_in(col, vals[1])
        D.keys("{TAB}"); time.sleep(0.4)
        return (_edit_text(row), _edit_text(col))
    shown = put(want)
    if shown == (str(want[0]), str(want[1])):
        return True, shown
    log("'Print Barcode Positions': the boxes show Row %r / Column %r after typing %s / %s; typing PACT's first values back"
        % (shown[0], shown[1], want[0], want[1]))
    if all(re.fullmatch(r"\d{1,2}", v or "") for v in first):
        shown = put(first)
    return False, shown


def pop_ups(w, D, before):
    """PACT's own pop-ups and the top windows opened since `before`. 2026-12-26 14:47 (FGRN 9299, AllSure): PACT was
    slow, its main window could not be looked up for some seconds just as 'Print Barcode Positions' opened, and that
    error ended the print step with the window left open. A lookup that fails now only means 'not yet': each of the
    two lists is read on its own (the Positions window is a top window, it does not need PACT's main window)."""
    out = []
    try:
        out += list(D.dialogs(w))
    except Exception:
        pass
    try:
        out += [x for h, x in _top_windows().items() if h not in before]
    except Exception:
        pass
    return out


def positions_windows(w, D, before):
    """The open 'Print Barcode Positions' windows (PACT's own pop-ups and new top windows)."""
    out = []
    for x in pop_ups(w, D, before):
        try:
            if is_positions_window(" | ".join(l["text"] for l in D.ocr_rect(x.rectangle()))):
                out.append(x)
        except Exception:
            pass
    return out


def answer_positions(w, D, before, chosen, log, res):
    """PACT's 'Print Barcode Positions' question, if it is open: Row / Column typed for the layouts in POSITIONS
    (owner 2026-12-26), then its OK. -> True when OK was pressed. Used by both print steps: 2026-12-26 13:20 the
    print straight to a screen had no answer for this window, so PACT waited on it and every later FG run found
    'a pop-up is already open' (FGRN 9301 stickers twice, then DASH-FG-840)."""
    for x in positions_windows(w, D, before):
        try:
            xb, xn = _buttons(x)
            k = ok_choice(xn)
            if k is None:
                continue
            want = positions_for(chosen)
            if want:
                done, shown = False, None
                for _ in range(2):   # a slow PACT can miss the first typing: once more before OK
                    try:
                        done, shown = set_positions(x, want, D, log)
                    except Exception as e:
                        done, shown = False, "not typed (%s)" % type(e).__name__
                    if done:
                        break
                    time.sleep(1.0)
                res["positions"] = {"layout": chosen, "want": list(want), "set": bool(done), "shown": shown}
                log("PACT asks 'Print Barcode Positions' (%s): Row %s / Column %s %s; OK pressed" % (
                    chosen, want[0], want[1], "typed and checked" if done else "NOT taken (boxes show %s)" % (shown,)))
            else:
                log("PACT asks 'Print Barcode Positions': OK pressed with PACT's own Row / Column")
            _press(xb[k], D)
            positions_closed(w, D, before, log)
            return True
        except Exception:
            pass
    return False


def positions_closed(w, D, before, log):
    """After OK: the window must be gone, so that PACT goes on to the Windows Print window. Still there after 3 s ->
    its OK is clicked with the mouse (once more after that); the Row / Column typed stay as they are."""
    for n in range(3):
        end = time.time() + 3.0
        left = positions_windows(w, D, before)
        while left and time.time() < end:
            time.sleep(0.5)
            left = positions_windows(w, D, before)
        if not left:
            return True
        if n == 2:
            break
        try:
            xb, xn = _buttons(left[0])
            k = ok_choice(xn)
            r = xb[k].rectangle()
            log("'Print Barcode Positions' still open after OK: OK clicked again")
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
        except Exception:
            pass
    log("'Print Barcode Positions' did not close after OK")
    return False


def pact_popups(w):
    """Top windows of the PACT program other than its main window (its Popup windows, the Windows Print window)."""
    try:
        main = w.wrapper_object() if hasattr(w, "wrapper_object") else w
        pid, mh = main.process_id(), main.handle
    except Exception:
        return []
    out = []
    for h, x in _top_windows().items():
        try:
            r = x.rectangle()
            if h != mh and x.process_id() == pid and r.right - r.left > 60 and r.bottom - r.top > 60:
                out.append(x)
        except Exception:
            pass
    return out


def close_print_leftovers(w, D, log):
    """Before a run types anything: a 'Print Barcode Positions' window or a Windows Print window left open by an
    earlier print is closed with its Cancel (nothing is printed or saved by Cancel). 2026-12-26: a left-open
    Positions window took the Enter of the next receipt number as its OK and a print window then stayed open
    (FGRN 9313). Only these two print windows are ever closed here. -> how many were closed."""
    n = 0
    for x in pact_popups(w):
        try:
            if is_positions_window(" | ".join(l["text"] for l in D.ocr_rect(x.rectangle()))):
                what = "'Print Barcode Positions'"
            elif any(c.element_info.automation_id == "1139" for c in x.descendants(control_type="ComboBox")):
                what = "Windows Print"
            else:
                continue
            log("a %s window was left open by an earlier print: closing it with Cancel (nothing printed)" % what)
            _close_window(x, D, log)
            n += 1
        except Exception:
            pass
    return n


def cancel_positions(w, D, before, log):
    """A 'Print Barcode Positions' window still open after a print step gave up: closed with its Cancel, so it
    does not block the next run. Nothing is printed by Cancel."""
    for x in positions_windows(w, D, before):
        log("'Print Barcode Positions' is still open: closing it with Cancel (nothing printed)")
        _close_window(x, D, log)


def ok_choice(buttons):
    """Pure, tested. [(name, help)] -> index of the button that is exactly OK (also OCR's 0K), else None."""
    for i, (name, help_) in enumerate(buttons):
        if any(re.fullmatch(r"\s*[o0]k\s*", t or "", re.I) for t in (name, help_)):
            return i
    return None


def pact_state_text(tasklist_csv, session_text, sid, titles):
    """Pure, tested. Plain words for why PACT's main window is not found. tasklist_csv = `tasklist /V /FO CSV
    /NH` rows of PACT.VIEW.exe; session_text = `query session`; sid = this program's Windows session id;
    titles = the visible top-level window titles of this session."""
    import csv
    import io
    import re
    procs = []
    for r in csv.reader(io.StringIO(tasklist_csv or "")):
        if len(r) >= 9 and r[0].upper().startswith("PACT.VIEW"):
            procs.append({"pid": r[1], "session": r[3], "status": r[5], "title": r[8]})
    st = None
    for line in (session_text or "").splitlines():
        parts = line.lstrip(">").split()
        for i, q in enumerate(parts):
            if q == str(sid) and i + 1 < len(parts):
                st = parts[i + 1]
    seen = "; windows on this screen: " + (", ".join(t[:40] for t in (titles or [])[:8]) or "none")
    where = " (robot's Windows session %s is %s)" % (sid, st or "unknown")
    if not procs:
        return "PACT is not open on the box." + where + seen
    mine = [q for q in procs if str(q["session"]) == str(sid)]
    if not mine:
        return ("PACT is open under another Windows sign-in (session %s), not the robot's: close it there and open it "
                "in the robot's sign-in." % ", ".join(sorted({q["session"] for q in procs}))) + where + seen
    if len(mine) > 1:
        return ("PACT is open %d times on the box (%s): close all of them and open PACT once."
                % (len(mine), ", ".join("%s %s" % (q["status"], q["title"][:30]) for q in mine))) + where + seen
    q = mine[0]
    if q["status"].lower().startswith("not"):
        return ("PACT is frozen (Windows says Not Responding): end it in Task Manager and open it again."
                + where + seen)
    if not re.match(r"PACT RevenU", q["title"] or ""):
        return ("PACT is open but not on its main screen (it shows \"%s\"): finish the PACT login."
                % (q["title"] or "no window")) + where + seen
    return ("PACT is open and Windows says it is running (\"%s\"), but its window did not answer the robot in 15 s."
            % q["title"][:40]) + where + seen


def pact_state():
    """Read only, never raises: asks Windows (tasklist, query session, window titles) why PACT's main window
    is not found. Nothing in PACT is touched."""
    import ctypes
    import os
    import subprocess
    try:
        sid = ctypes.c_ulong()
        ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(sid))
        tl = subprocess.run(["tasklist", "/V", "/FO", "CSV", "/NH", "/FI", "IMAGENAME eq PACT.VIEW.exe"],
                            capture_output=True, text=True, timeout=40, creationflags=0x08000000).stdout
        qs = subprocess.run(["query", "session"], capture_output=True, text=True, timeout=20,
                            creationflags=0x08000000).stdout
        titles = []
        u = ctypes.windll.user32

        def each(h, _):
            if u.IsWindowVisible(h):
                b = ctypes.create_unicode_buffer(200)
                u.GetWindowTextW(h, b, 200)
                if b.value.strip() and b.value not in ("Program Manager",):
                    titles.append(b.value.strip())
            return True
        u.EnumWindows(ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)(each), 0)
        return pact_state_text(tl, qs, sid.value, titles)
    except Exception as e:
        return "the box could not say why (%s)" % (str(e)[:120],)


def pdf_blank(data):
    """Pure, tested. A 'Microsoft Print to PDF' file with no font and no picture on it = PACT printed nothing
    (DASH-FG-519 / 522: 780 bytes for Sticker_Small)."""
    return b"/Font" not in (data or b"") and b"/XObject" not in (data or b"")


def blank_reason(layout):
    """Pure, tested. Why PACT's page is empty, in words staff can act on."""
    if re.search(r"small", layout or "", re.I):
        return ("PACT made a blank page for sticker type %s: it prints the number in Box_LabelQty on the receipt line, "
                "and that is empty. Choose FG Label, or fill Box_LabelQty in PACT" % layout)
    return "PACT made a blank page for sticker type %s: choose another type" % layout


def pdf_pages(data):
    """Pure, tested. Page count of a PDF (the /Type /Page objects)."""
    return len(re.findall(rb"/Type\s*/Page(?![s\w])", data or b""))


def badge_of(ocr_text):
    """Pure, tested. OCR of the form's title area -> "Draft" / "Posted" / ... (the word in [brackets]) or ""."""
    m = re.search(r"\[\s*([A-Za-z]+)\s*\]", ocr_text or "")
    return m.group(1).capitalize() if m else ""
BUCKET = "fg-robot"


def existing_tab(open_titles, patterns):
    """Pure, tested. The already-open screen tab matching the target, else None."""
    return pick_target([t for t in open_titles if t], patterns)


def pick_target(names, patterns):
    """Pure, tested. Menu item names -> the first name matching the first pattern that matches any."""
    for p in patterns:
        for n in names:
            if re.search(p, str(n or "").strip(), re.I):
                return n
    return None


def element_row(d):
    try:
        r = d.rectangle()
        ei = d.element_info
        try:
            help_ = ei.element.CurrentHelpText or ""
        except Exception:
            help_ = ""
        return {"type": ei.control_type, "name": (d.window_text() or "")[:120], "id": ei.automation_id or "",
                "class": ei.class_name or "", "help": help_[:120], "rect": [r.left, r.top, r.right, r.bottom]}
    except Exception as e:
        return {"error": repr(e)[:120]}


def ribbon_map(w, D, log, deadline):
    from pywinauto.uia_defines import IUIA
    dll = IUIA().UIA_dll
    out = []
    tabs = [t for t in w.descendants(control_type="TabItem") if t.element_info.class_name == "RibbonTab"]
    for t in tabs:
        if time.time() > deadline:
            log("ribbon map: time limit reached")
            break
        name = t.window_text()
        try:
            t.select(); time.sleep(1.2)
        except Exception as e:
            out.append({"tab": name, "error": repr(e)[:200]})
            continue
        entry = {"tab": name, "buttons": [], "menus": {}}
        for b in w.descendants():
            cls = b.element_info.class_name or ""
            if not cls.startswith("Ribbon") or cls in ("RibbonTab", "RibbonTabHeader"):
                continue
            try:
                help_ = b.element_info.element.CurrentHelpText or ""
            except Exception:
                help_ = ""
            label = (b.window_text() or help_ or "").strip()
            if cls in ("RibbonButton", "RibbonSplitButton", "RibbonMenuButton") and label:
                entry["buttons"].append({"class": cls, "label": label})
            if cls in ("RibbonSplitButton", "RibbonMenuButton") and label:
                try:
                    b.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
                        dll.IUIAutomationExpandCollapsePattern).Expand()
                    time.sleep(0.8)
                    items = [m.window_text() for m in w.descendants(control_type="MenuItem") if m.window_text()]
                    entry["menus"][label] = items
                    D.keys("{ESC}"); time.sleep(0.4)
                except Exception as e:
                    entry["menus"][label] = ["(not opened: %r)" % (e,)]
        log("ribbon tab %s: %d buttons, %d drop-downs" % (name, len(entry["buttons"]), len(entry["menus"])))
        out.append(entry)
    return out


def open_from_ribbon(w, D, rmap, target, log):
    from pywinauto.uia_defines import IUIA
    dll = IUIA().UIA_dll
    for e in rmap:
        for label, items in (e.get("menus") or {}).items():
            if target in items:
                tab = next(t for t in w.descendants(control_type="TabItem")
                           if t.element_info.class_name == "RibbonTab" and t.window_text() == e["tab"])
                tab.select(); time.sleep(1.2)
                btn = next(b for b in w.descendants() if (b.element_info.class_name or "") in ("RibbonSplitButton", "RibbonMenuButton")
                           and ((b.window_text() or "").strip() == label
                                or (b.element_info.element.CurrentHelpText or "").strip() == label))
                btn.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
                    dll.IUIAutomationExpandCollapsePattern).Expand()
                time.sleep(1.0)
                item = D.wait_until(lambda: next((m for m in w.descendants(control_type="MenuItem") if m.window_text() == target), None), 10)
                if not item:
                    return None
                log("opening %r (ribbon %s > %s)" % (target, e["tab"], label))
                try:
                    item.invoke()
                except Exception:
                    r = item.rectangle()
                    D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
                return e["tab"], label
    for e in rmap:   # a plain ribbon button with that label
        if any(b["label"] == target for b in e.get("buttons") or []):
            tab = next(t for t in w.descendants(control_type="TabItem")
                       if t.element_info.class_name == "RibbonTab" and t.window_text() == e["tab"])
            tab.select(); time.sleep(1.2)
            b = next(b for b in w.descendants() if (b.window_text() or "").strip() == target
                     and (b.element_info.class_name or "").startswith("Ribbon"))
            log("opening %r (ribbon %s button)" % (target, e["tab"]))
            r = b.rectangle()
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
            return e["tab"], target
    return None


def _top_windows():
    from pywinauto import Desktop
    out = {}
    for x in Desktop(backend="uia").windows():
        try:
            out[x.handle] = x
        except Exception:
            pass
    return out


def _record_window(x, D, out_dir, name, log):
    r = x.rectangle()
    D.shot(os.path.join(out_dir, name + ".jpg"), r)
    els = []
    for d in x.descendants():
        els.append(element_row(d))
        if len(els) >= 400:
            break
    lines = D.ocr_rect(r)
    try:
        title = x.window_text()
    except Exception:
        title = ""
    log("window %r %s: %d elements, OCR: %s" % (title, name, len(els), " | ".join(l["text"] for l in lines)[:300]))
    return {"title": title, "rect": [r.left, r.top, r.right, r.bottom], "elements": els,
            "ocr": [{"text": l["text"], "x": l["x"], "y": l["y"]} for l in lines]}


def _close_window(x, D, log):
    btns = [b for b in x.descendants(control_type="Button")]
    names = []
    for b in btns:
        try:
            names.append(((b.window_text() or "").strip(), (b.element_info.element.CurrentHelpText or "").strip()))
        except Exception:
            names.append(("", ""))
    # 2026-12-19: PACT's Search window also has a hidden toolbar button "Close" (no size); clicking it did nothing
    # and the window stayed open. Only buttons that are on screen are used.
    shown = [k for k, b in enumerate(btns) if b.rectangle().right - b.rectangle().left > 4 and b.rectangle().bottom - b.rectangle().top > 4]
    i = close_choice([names[k] for k in shown])
    if i is not None:
        i = shown[i]
        r = btns[i].rectangle()
        log("closing with %r" % (names[i],))
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    else:
        # 2026-12-21: PACT's Barcode (Print Qty) window has icon buttons with no names: Esc did not close it.
        # Its OK / Cancel words sit under the icons -> click 20 px above the word "Cancel" (or "Close").
        cb = None
        try:
            lines = D.ocr_rect(x.rectangle())
            cb = D.find_text(lines, r"Cancel") or D.find_text(lines, r"Close")
        except Exception:
            cb = None
        if cb:
            log("closing with the %r icon (found by OCR)" % cb["text"])
            D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20)
        else:
            log("no Cancel / Close button: pressing Esc")
            try:
                x.set_focus()
            except Exception:
                pass
            D.keys("{ESC}")
    time.sleep(1.5)


def _buttons(x):
    btns = list(x.descendants(control_type="Button"))
    names = []
    for b in btns:
        try:
            names.append(((b.window_text() or "").strip(), (b.element_info.element.CurrentHelpText or "").strip()))
        except Exception:
            names.append(("", ""))
    return btns, names


def _press(b, D):
    try:
        b.invoke()
    except Exception:
        r = b.rectangle()
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)


def print_to_pdf(w, lay, D, out_dir, log, name="fg-label.pdf"):
    """PACT Print window -> OK -> the 'Save Print Output As' window -> `name` (fg-label.pdf) in out_dir."""
    res = {}
    btns, names = _buttons(lay)
    i = ok_choice(names)
    if i is None:
        res["error"] = "OK button not found in the Print window"
        return res
    before = set(_top_windows())
    pdf = os.path.join(out_dir, name)
    try:   # the layout chosen in the Print window, read before its OK: decides Row / Column further down
        chosen = layout_shown(" | ".join(l["text"] for l in D.ocr_rect(lay.rectangle())))
    except Exception:
        chosen = None
    log("pressing OK in PACT's Print window (FG Label), default printer %s" % PDF_PRINTER)
    _press(btns[i], D)

    def save_window():
        for x in list(D.dialogs(w)) + [x for h, x in _top_windows().items() if h not in before]:
            try:
                edits = [e for e in x.descendants(control_type="Edit") if e.element_info.automation_id == "1001"]
                if edits:
                    return x, edits[0]
            except Exception:
                pass
        return None
    def print_dialog():   # Windows' own Print window (printer, Number of copies) comes first
        for x in list(D.dialogs(w)) + [x for h, x in _top_windows().items() if h not in before]:
            try:
                if any(c.element_info.automation_id == "1139" for c in x.descendants(control_type="ComboBox")):
                    return x
            except Exception:
                pass
        return None
    asked = []
    def positions_ok():
        # 2026-12-19 sample of "AllSure Label": PACT first asks "Print Barcode Positions" (Row, Column = where on the
        # label sheet to start). Answered once, see answer_positions().
        return answer_positions(w, D, before, chosen, log, res)
    def next_window():
        got = print_dialog() or save_window()
        if not got and not asked and positions_ok():
            asked.append(1)
        return got
    pd = D.wait_until(next_window, 60, 1.0)
    if pd is not None and not isinstance(pd, tuple):
        res["print_window"] = _record_window(pd, D, out_dir, "6-print-window", log)
        printer = next((c.window_text() for c in pd.descendants(control_type="ComboBox")
                        if c.element_info.automation_id == "1139"), "")
        try:
            printer = printer or pd.child_window(auto_id="1139", control_type="ComboBox").selected_text()
        except Exception:
            pass
        ocr = " | ".join(l["text"] for l in res["print_window"]["ocr"])
        if PDF_PRINTER.lower() not in (str(printer) + " " + ocr).lower():
            res["error"] = "Windows Print window shows printer %r, not %s: closed with Cancel, nothing printed" % (printer, PDF_PRINTER)
            _close_window(pd, D, log)
            return res
        pb, pn = _buttons(pd)
        j = next((k for k, (n, h) in enumerate(pn) if n.strip().lower() == "ok"), None)
        if j is None:
            res["error"] = "OK not found in the Windows Print window"
            _close_window(pd, D, log)
            return res
        log("Windows Print window: printer %s, copies as PACT set them; OK pressed" % PDF_PRINTER)
        _press(pb[j], D)
    got = D.wait_until(save_window, 60, 1.0)
    if not got:
        res["error"] = "no 'Save Print Output As' window within 60 s after OK"
        res["windows"] = [_record_window(x, D, out_dir, "6-after-ok-%d" % (k + 1), log)
                          for k, x in enumerate(list(D.dialogs(w)) + [x for h, x in _top_windows().items() if h not in before])]
        return res
    x, edit = got
    res["save_window"] = _record_window(x, D, out_dir, "6-save-as", log)
    edit.set_edit_text(pdf)
    time.sleep(0.5)
    sb, sn = _buttons(x)
    k = next((j for j, (n, h) in enumerate(sn) if n.strip().lower() == "save"), None)
    if k is None:
        res["error"] = "Save button not found in the Save Print Output As window"
        return res
    _press(sb[k], D)
    log("Save pressed: %s" % pdf)
    size = D.wait_until(lambda: os.path.exists(pdf) and os.path.getsize(pdf) > 0 and os.path.getsize(pdf), 90, 1.0)
    time.sleep(3)   # let the spooler finish writing
    if not size:
        res["error"] = "%s was not written within 90 s" % name
        return res
    data = open(pdf, "rb").read()
    res.update({"file": name, "bytes": len(data), "pages": pdf_pages(data), "blank": pdf_blank(data)})
    log("PACT FG Label saved: %d bytes, %d page(s)" % (len(data), res["pages"]))
    time.sleep(2)
    D.shot(os.path.join(out_dir, "7-after-pdf.jpg"))
    return res


# ---- Step 4 of the screen sticker plan (owner 2026-12-18 "yes build step 4 first"): PACT prints the sticker to a
# DRIVER printer whose port is a file (TE244-FG-BIG / TE244-FG-SMALL on the box), so the file holds the exact
# bytes PACT would send to a TSC TE244. The server's screen_out_watch.py sends that file to the screen.
SCREEN_PRINTERS = r"C:\pact-fg\screen-printers.json"   # missing = step 4 off (nothing changes)


def screen_printers_conf(d):
    """Pure, tested. screen-printers.json -> {"big": {printer, layout, file}, "small": {...}} with only complete,
    known entries, or {} . A layout must be one of PACT's; the file must be a .prn path."""
    out = {}
    for kind in ("big", "small"):
        e = (d or {}).get(kind) if isinstance(d, dict) else None
        if not isinstance(e, dict):
            continue
        p, l, f = str(e.get("printer") or "").strip(), str(e.get("layout") or "").strip(), str(e.get("file") or "").strip()
        if p and l in LAYOUTS and f.lower().endswith(".prn"):
            out[kind] = {"printer": p, "layout": l, "file": f}
    return out


def load_screen_printers(path=SCREEN_PRINTERS):
    try:
        return screen_printers_conf(json.load(open(path, encoding="utf-8")))
    except Exception:
        return {}


def printer_shown(text, printer):
    """Pure, tested. The Windows Print window's printer box text shows exactly this printer (case ignored)."""
    return str(text or "").strip().lower() == str(printer or "").strip().lower()


def tspl_prints(data):
    """Pure, tested. Number of TSPL PRINT commands (one per sticker PACT printed) in a driver file."""
    return len(re.findall(rb"(?:^|\n)PRINT\s+\d", data or b""))


def file_sig(path):
    try:
        st = os.stat(path)
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def print_to_driver(w, lay, D, out_dir, log, printer, out_file, timeout=120):
    """PACT Print window -> OK -> Windows Print window: pick `printer` (checked: the box must then show it, else
    Cancel and nothing printed) -> OK -> wait until the printer's port file `out_file` has been written again.
    The default printer (Microsoft Print to PDF) is not changed. However the step ends without a print (an error
    in its answer, or an error raised), a 'Print Barcode Positions' window is not left open."""
    try:
        before_all = set(_top_windows())
    except Exception:
        before_all = set()
    res = None
    try:
        res = _print_to_driver(w, lay, D, out_dir, log, printer, out_file, timeout)
        return res
    finally:
        if res is None or (res.get("error") and not res.get("sent")):
            try:
                cancel_positions(w, D, before_all, log)
            except Exception:
                pass


# owner 31 Dec 2026 (FGRN 9458: "Windows Print window shows printer 'not read (error)'"): the printer box of the Windows
# Print window can answer with a Windows error while the window is still loading. The FG robot (fg_desktop / fg_watch,
# where receipt reprints run) waits and reads it again; the Secondary robot (sp_desktop) keeps one try, as before.
PRINTER_TRIES = 3 if os.path.basename(sys.argv[0] or "").lower().startswith(("fg_desktop", "fg_watch", "fg_receipt_print")) else 1


def _pick_printer(pd, printer, log, tries=None, sleep=None):
    """Chooses `printer` in the Windows Print window's printer box (id 1139); returns the name it then shows, or
    'not read (<error>)'. Tested with stand-ins."""
    sleep = sleep or time.sleep
    tries = tries or PRINTER_TRIES
    shown = "not read"
    for n in range(tries):
        try:
            combo = next(c for c in pd.descendants(control_type="ComboBox") if c.element_info.automation_id == "1139")
            # owner 2026-12-21 (photo: two blank rows; DASH-FG-575: PACT sent 104.1 x 152.4 mm though the printer is set to
            # 104.1 x 50): PACT keeps the page of an earlier print. Choosing another printer and then this one again makes
            # the Windows Print window load this printer's own page. The check below still stops any other printer.
            try:
                other = next((t for t in combo.texts() if t and not printer_shown(t, printer)), None)
                if other:
                    combo.select(other)
                    sleep(1.0)
            except Exception:
                other = True
            if other or not printer_shown(combo.selected_text(), printer):
                combo.select(printer)
                sleep(1.0)
            shown = combo.selected_text()
            if printer_shown(shown, printer) or n + 1 >= tries:
                return shown
            log("Windows Print window shows %r (try %d): choosing %s again" % (shown, n + 1, printer))
        except Exception as e:
            shown = "not read (%s)" % type(e).__name__
            if n + 1 >= tries:
                return shown
            log("Windows Print window printer box not read (%s, try %d): waiting and trying again" % (type(e).__name__, n + 1))
        sleep(1.5)
    return shown


def _print_to_driver(w, lay, D, out_dir, log, printer, out_file, timeout=120):
    res = {"printer": printer}
    btns, names = _buttons(lay)
    i = ok_choice(names)
    if i is None:
        res["error"] = "OK button not found in the Print window"
        return res
    before_win = set(_top_windows())
    before = file_sig(out_file) if out_file else None
    try:   # the layout chosen in the Print window, read before its OK: decides Row / Column further down
        chosen = layout_shown(" | ".join(l["text"] for l in D.ocr_rect(lay.rectangle())))
    except Exception:
        chosen = None
    _press(btns[i], D)

    def print_dialog():
        for x in pop_ups(w, D, before_win):
            try:
                if any(c.element_info.automation_id == "1139" for c in x.descendants(control_type="ComboBox")):
                    return x
            except Exception:
                pass
        return None
    asked = []

    def next_window():
        got = print_dialog()
        if got is None and not asked and answer_positions(w, D, before_win, chosen, log, res):
            asked.append(1)   # PACT's Row / Column question answered once; the Windows Print window comes next
        return got
    pd = D.wait_until(next_window, 60, 1.0)
    if pd is None:
        res["error"] = "the Windows Print window (printer choice) did not open"
        return res
    shown = _pick_printer(pd, printer, log)
    if not printer_shown(shown, printer):
        res["error"] = "Windows Print window shows printer %r, not %s: closed with Cancel, nothing printed" % (shown, printer)
        _close_window(pd, D, log)
        return res
    pb, pn = _buttons(pd)
    j = next((k for k, (n, h) in enumerate(pn) if n.strip().lower() == "ok"), None)
    if j is None:
        res["error"] = "OK not found in the Windows Print window"
        _close_window(pd, D, log)
        return res
    log("Windows Print window: printer %s chosen and checked; OK pressed" % printer)
    _press(pb[j], D)
    res["sent"] = True   # from here the job may print: a caller must not print it again another way
    if out_file is None:
        # 2026-12-21 (step 5): a network printer (Raw TCP port to a screen over Tailscale): no file to wait for.
        # Wait until Windows has the job and then until its queue is empty again.
        q = queue_watch(printer, timeout)
        res.update(q)
        if q.get("error"):
            res["error"] = q["error"]
        else:
            log("PACT sticker sent to %s (Windows queue empty again after %.0f s)" % (printer, q.get("seconds", 0)))
        return res

    def written():
        s = file_sig(out_file)
        return s if s and s != before and s[1] > 0 else None
    s1 = D.wait_until(written, timeout, 1.0)
    if not s1:
        res["error"] = "%s was not written within %d s (printer port not this file?)" % (out_file, timeout)
        return res
    for _ in range(30):   # the spooler may still be writing: wait until size and time stop changing
        time.sleep(2)
        s2 = file_sig(out_file)
        if s2 == s1:
            break
        s1 = s2
    data = open(out_file, "rb").read()
    res.update({"file": out_file, "bytes": len(data), "prints": tspl_prints(data)})
    log("PACT sticker printed to %s: %d bytes, %d sticker print(s)" % (printer, len(data), res["prints"]))
    return res


def queue_watch(printer, timeout=120, appear=30):
    """After PACT's print OK: wait until the Windows queue of `printer` has had the job and is empty again.
    Returns {"seconds", "seen"} or {"error"}. A job still waiting after `timeout` s (printer refused it) is an error."""
    import win32print
    t0 = time.time()
    seen = False
    h = win32print.OpenPrinter(printer)
    try:
        while time.time() - t0 < timeout:
            jobs = win32print.EnumJobs(h, 0, 99, 1)
            if jobs:
                seen = True
                bad = [j for j in jobs if j.get("Status", 0) & (0x2 | 0x20 | 0x400 | 0x40)]   # error/offline/blocked/user
                if bad:
                    return {"error": "Windows shows the job on %s as failed (%s)" % (printer, bad[0].get("pStatus") or bad[0].get("Status")),
                            "seconds": time.time() - t0, "seen": True}
            elif seen or time.time() - t0 > appear:
                return {"seconds": time.time() - t0, "seen": seen}
            time.sleep(1.0)
    finally:
        win32print.ClosePrinter(h)
    return {"error": "the job on %s was still waiting after %d s" % (printer, timeout), "seconds": time.time() - t0, "seen": seen}


def probe_screen(host, port, wait=0.8):
    """2026-12-21 (step 5): is the screen's print door open AND is its printer there? The Sukhna Print Bridge accepts
    the connection and resets it at once when the printer is missing; a door that stays quiet means ready.
    Nothing is sent. Returns None when ready, else the reason."""
    import socket
    try:
        c = socket.create_connection((host, int(port)), timeout=4)
    except Exception as e:
        return "the screen's print door %s:%s does not answer (%s)" % (host, port, str(e)[:80])
    try:
        c.settimeout(wait)
        try:
            data = c.recv(1)
        except socket.timeout:
            return None
        except (ConnectionResetError, ConnectionAbortedError, OSError):
            return "the screen refused the job (its printer is not on USB or not allowed)"
        return None if data else "the screen closed the door at once (its printer is not on USB or not allowed)"
    finally:
        try:
            c.close()
        except Exception:
            pass


def direct_conf(d, device, size):
    """Pure, tested. direct-printers.json {"<device id>": {"big": {"printer", "host", "port"}, "small": {...}}} ->
    the entry for this screen and sticker size, or None (not set up = today's PDF path)."""
    e = ((d or {}).get(str(device or "")) or {}) if isinstance(d, dict) else {}
    e = e.get(size) if isinstance(e, dict) else None
    if not isinstance(e, dict):
        return None
    p, h = str(e.get("printer") or "").strip(), str(e.get("host") or "").strip()
    try:
        port = int(e.get("port"))
    except (TypeError, ValueError):
        return None
    if not p or not re.fullmatch(r"100\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}", h) or not 9100 <= port <= 9110:
        return None
    return {"printer": p, "host": h, "port": port}


OPEN_YES = r"discard\s+changes|Load\s+Document"   # the only two questions answered Yes when opening by number


YES_LOOSE = r"[YV][eao]s"   # OCR's usual misreads of the "Yes" button (Ves, Yas, Yos)


def yes_on(D, x, lines, log, patient=False, sleep=None):
    """The "Yes" of one of the two known questions (OPEN_YES) in box x, or None. patient (FG robot, owner 31 Dec 2026,
    FGRN 9455 / 9457: "Yes not read on 'Info Do you want Load Document?'": PACT drew the question before its buttons):
    read the box again up to 5 times about 1.2 s apart, accept a slightly misread Yes, and last the box's own Yes
    button found by its name. Returns a click point (x, y) or None. Not patient = exactly as before (Secondary)."""
    sleep = sleep or time.sleep
    yes = D.find_text(lines, r"Yes")
    if yes:
        return (yes["x"] + yes["w"] / 2, yes["y"] - 18)
    if not patient:
        return None
    for i in range(5):
        sleep(1.2)
        lines = D.ocr_rect(x.rectangle())
        yes = D.find_text(lines, r"Yes") or D.find_text(lines, YES_LOOSE)
        if yes:
            log("Yes read on the %d. look (%r)" % (i + 2, yes.get("text")))
            return (yes["x"] + yes["w"] / 2, yes["y"] - 18)
    # PACT's buttons carry their name in HelpText, their text is empty (31 Dec, FGRN 9458: _close_window found 'No' there)
    seen = []
    try:
        for b in x.descendants(control_type="Button"):
            text = (b.window_text() or "").strip()
            try:
                helptext = (b.element_info.element.CurrentHelpText or "").strip()
            except Exception:
                helptext = ""
            seen.append((text, helptext))
            if re.fullmatch(r"&?Yes", text, re.I) or re.fullmatch(r"&?Yes", helptext, re.I):
                r = b.rectangle()
                log("Yes not read on the box: its own Yes button used (%r / %r)" % (text, helptext))
                return ((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    except Exception as e:
        log("Yes button not found by name (%s)" % type(e).__name__)
    log("no Yes button on the box (buttons: %r)" % (seen[:6],))
    return None


def open_by_number(w, D, vno, number, log, record=None, patient=False):
    """Owner 2026-12-21 ("double click [Doc No], enter voucher no, then load document"): double-click Doc No, type the
    number, Enter; PACT asks "Do you want to discard changes?" (only the typed number) and then "Do you want Load
    Document?": both Yes. Any other question is left open and reported. Returns None when done, else the reason.
    patient: see yes_on (FG robot only)."""
    try:
        close_print_leftovers(w, D, log)   # 2026-12-26: its Enter must not land on a left-open print window
    except Exception:
        pass
    r = vno.rectangle()
    D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2, double=True); time.sleep(0.6)
    D.keys("^a"); time.sleep(0.2)
    D.keys(str(number)); time.sleep(0.3)
    D.keys("{ENTER}")
    for step in range(4):
        found = D.wait_until(lambda: D.dialogs(w) or None, 4, 0.4)
        if not found:
            break
        x = D.dialogs(w)[-1]
        lines = D.ocr_rect(x.rectangle())
        text = " ".join(l["text"] for l in lines)
        if not re.search(OPEN_YES, text, re.I):
            return "PACT asked %r after the receipt number: left open" % text[:120]
        at = yes_on(D, x, lines, log, patient)
        if not at:
            return "Yes not read on %r" % text[:80]
        log("opening receipt %s: %r -> Yes" % (number, re.search(OPEN_YES, text, re.I).group(0)))
        D.click(*at)
        time.sleep(2.0)
        if record:
            record("4-yes-%d" % (step + 1))
    return "a PACT window is still open after opening receipt %s" % number if D.dialogs(w) else None


def docno_look(D, out_dir, log, doc):
    out = {"doc": doc, "steps": []}
    if not doc:
        out["error"] = "no receipt number in explore-target.json"
        return out
    w = D.pact_window(); w.set_focus(); time.sleep(0.5)
    if D.dialogs(w):
        out["error"] = "a PACT pop-up is already open; nothing done"
        return out
    vno = D.by_id(w, "txtVoucherNo", "Edit")
    if not vno:
        out["error"] = "Doc No box not found"
        return out
    R = w.rectangle()

    def head():
        return " | ".join(l["text"] for l in D.ocr(R.left, R.top + 100, R.left + 1000, R.top + 240))

    def record(tag):
        time.sleep(2.5)
        D.shot(os.path.join(out_dir, "d-%s.jpg" % tag))
        wins = [_record_window(x, D, out_dir, "d-%s-win%d" % (tag, i + 1), log) for i, x in enumerate(D.dialogs(w))]
        st = {"tag": tag, "docno": (vno.window_text() or "").strip(), "head": head()[:300],
              "windows": [{"title": x["title"], "ocr": [o["text"] for o in x["ocr"]][:30]} for x in wins]}
        out["steps"].append(st)
        log("%s: Doc No %r, form top %r, %d window(s) %s" % (tag, st["docno"], st["head"][:120], len(wins),
                                                            [s2["ocr"][:8] for s2 in st["windows"]]))
        return st
    record("0-before")
    why = open_by_number(w, D, vno, doc, log, record)
    if why:
        out["error"] = why
    record("8-opened")
    for i in range(3):   # close what opened: Cancel / Close / No only (never Yes / OK / Save)
        if not D.dialogs(w):
            break
        x = D.dialogs(w)[-1]
        lines = D.ocr_rect(x.rectangle())
        b = D.find_text(lines, r"Cancel") or D.find_text(lines, r"Close") or D.find_text(lines, r"No")
        if b:
            log("closing a window with %r (look only)" % b["text"])
            D.click(b["x"] + b["w"] / 2, b["y"] - 18)
        else:
            D.keys("{ESC}")
        time.sleep(2)
    record("9-end")
    return out


def explore_target():
    """Owner 2026-12-11 "give one Apni Mandi": the receipt to look at can be named in the private bucket,
    _robot/fg/explore-target.json {"doc": "8582"}; none = the latest saved receipt."""
    try:
        import jobs_sync as js
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/explore-target.json" % (js.SB_URL, BUCKET),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        d = json.loads(urllib.request.urlopen(req, timeout=20).read())
        doc = str(d.get("doc") or "").strip()
        return doc if re.fullmatch(r"\d{1,7}", doc) else None
    except Exception:
        return None


def explore_driver():
    """Step 4 test without posting: explore-target.json may name a driver printer and its port file,
    {"doc": "8895", "layout": "Sticker_Small", "printer": "TE244-FG-SMALL", "file": "C:\\...\\fg-sticker.prn"}."""
    try:
        import jobs_sync as js
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/explore-target.json" % (js.SB_URL, BUCKET),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        d = json.loads(urllib.request.urlopen(req, timeout=20).read())
        p, f = str(d.get("printer") or "").strip(), str(d.get("file") or "").strip()
        return (p, f) if p and f.lower().endswith(".prn") else None
    except Exception:
        return None


def explore_layout():
    """Owner 2026-12-17 (sticker choice): explore-target.json may also name the layout to print,
    {"doc": "8895", "layout": "Small Label"}; none = PACT's usual FG Label."""
    try:
        import jobs_sync as js
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/explore-target.json" % (js.SB_URL, BUCKET),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        lay = str(json.loads(urllib.request.urlopen(req, timeout=20).read()).get("layout") or "").strip()
        return lay if lay in LAYOUTS else None
    except Exception:
        return None


def explore_look_only():
    """Owner 2026-12-21 "Yes, look only": explore-target.json {"doc": "9043", "layout": "Sticker_Small", "look": true}
    = choose the layout and record every window, but press no OK and print nothing (not even to a PDF file)."""
    try:
        import jobs_sync as js
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/explore-target.json" % (js.SB_URL, BUCKET),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        return json.loads(urllib.request.urlopen(req, timeout=20).read()).get("look") is True
    except Exception:
        return False


def receipt_cells(w, limit=4000):
    """Read only: every element of the receipt form with its text and value (grid headers and cells), to see
    which line columns PACT has (for example Box_LabelQty) and what they hold."""
    out = []
    for d in w.descendants():
        row = element_row(d)
        try:
            row["value"] = (d.iface_value.CurrentValue or "")[:120]
        except Exception:
            pass
        out.append(row)
        if len(out) >= limit:
            break
    return out


class _Done(Exception):
    pass


def recover_print(D, out_dir, log):
    """2026-12-21: PACT on the box could not be seen by the robot for two days: it was waiting on a hidden
    "Save Print Output As" window (a print to Microsoft Print to PDF that nobody answered). This gives that window a
    file name in the run's folder and presses Save, the same step the sticker print takes, so PACT can go on and the
    file shows what was printed. Nothing is typed or pressed in PACT itself. At most 3 files."""
    import ctypes
    from pywinauto import Desktop
    u = ctypes.windll.user32
    u.FindWindowW.restype = ctypes.c_void_p
    res = {"saved": []}
    for n in (1, 2, 3):
        h = u.FindWindowW(None, "Save Print Output As")
        if not h:
            break
        x = Desktop(backend="uia").window(handle=int(h)).wrapper_object()
        edits = [e for e in x.descendants(control_type="Edit") if e.element_info.automation_id == "1001"]
        sb, sn = _buttons(x)
        k = next((j for j, (nm, _h) in enumerate(sn) if nm.strip().lower() == "save"), None)
        try:
            D.shot(os.path.join(out_dir, "r%d-save-window.jpg" % n))
        except Exception:
            pass
        if not edits or k is None:
            res["error"] = "the Save Print Output As window has no file-name box or no Save button: left as it is"
            break
        pdf = os.path.join(out_dir, "stuck-print-%d.pdf" % n)
        edits[0].set_edit_text(pdf)
        time.sleep(0.5)
        _press(sb[k], D)
        log("Save Print Output As: file name given, Save pressed (%s)" % pdf)
        size = D.wait_until(lambda: os.path.exists(pdf) and os.path.getsize(pdf) > 0 and os.path.getsize(pdf), 90, 1.0)
        time.sleep(3)
        if not size:
            res["error"] = "stuck-print-%d.pdf was not written within 90 s" % n
            break
        data = open(pdf, "rb").read()
        res["saved"].append({"file": os.path.basename(pdf), "bytes": len(data), "pages": pdf_pages(data), "blank": pdf_blank(data)})
        log("the waiting print is saved: %d bytes, %d page(s)" % (len(data), pdf_pages(data)))
        time.sleep(6)
    if not res["saved"] and "error" not in res:
        res["error"] = "no Save Print Output As window was found"
    return res


def explore_shortcut():
    """Owner 2026-12-19 "ctrl+shift+l then enter the qty then ok": explore-target.json {"doc": "9009", "shortcut": true}
    = on that posted receipt press Ctrl+Shift+L on line 1 instead of the Barcode button, record what opens and close
    it with Cancel / Esc (look only: nothing typed, OK never pressed)."""
    try:
        import jobs_sync as js
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/explore-target.json" % (js.SB_URL, BUCKET),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        v = json.loads(urllib.request.urlopen(req, timeout=20).read()).get("shortcut")
        # true / "line" = line 1 clicked first; "title" = the form's title clicked first; "none" = no click
        return "line" if v is True else v if v in ("line", "title", "none", "qty", "qty_close", "recover", "docno") else False
    except Exception:
        return False


def explore_key():
    """Owner 2026-12-19 "I need to print from Ctrl Shift N": the letter of the Ctrl+Shift shortcut to try in a look
    run, explore-target.json {"key": "n"}; one letter only, default l."""
    try:
        import jobs_sync as js
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/explore-target.json" % (js.SB_URL, BUCKET),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        k = str(json.loads(urllib.request.urlopen(req, timeout=20).read()).get("key") or "l").strip().lower()
        return k if re.fullmatch(r"[a-z]", k) else "l"
    except Exception:
        return "l"


def explore_mod():
    """Owner 2026-12-21 "click on qty and enter command Alt+Shift+L ... it opens Generate Barcode, close that one,
    then Print Labels ... enter qty": explore-target.json {"mod": "alt"} = Alt+Shift+<key> instead of Ctrl+Shift."""
    try:
        import jobs_sync as js
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/explore-target.json" % (js.SB_URL, BUCKET),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        return "alt" if str(json.loads(urllib.request.urlopen(req, timeout=20).read()).get("mod") or "").lower() == "alt" else "ctrl"
    except Exception:
        return "ctrl"


def line_one_point(lines):
    """Pure, tested. OCR lines of the form -> a point inside line 1's Product Name cell (just under that column
    header), or None."""
    for l in lines or []:
        ws = l.get("words") or []
        for i, wd in enumerate(ws[:-1]):
            if wd["text"] == "Product" and ws[i + 1]["text"] == "Name":
                return (wd["x"] + wd["w"], wd["y"] + wd["h"] + 16)
    return None


def qty_cell_point(lines):
    """Pure, tested. OCR lines of the form -> a point inside line 1's Qty cell: under the grid header word "Qty"
    that sits on the same height as the header word "JobSize" (or "Units"), whatever OCR line each is in. None if
    not found."""
    words = [w for l in lines or [] for w in (l.get("words") or [])]
    marks = [w for w in words if w["text"] in ("JobSize", "Units")]
    best = None
    for w in words:
        if w["text"] != "Qty":
            continue
        if any(abs(w["y"] - m["y"]) <= 12 for m in marks):
            best = w
            break
    return (best["x"] + best["w"] / 2, best["y"] + best["h"] + 16) if best else None


def is_print_qty_window(ocr_text):
    """Pure, tested. PACT's Barcode window opened by Alt+Shift+L on the Qty cell (owner 2026-12-21): a product grid
    with Quantity and Print Qty, and Copy Qty / OK / Cancel."""
    t = ocr_text or ""
    return bool(re.search(r"Print\s*Qty", t, re.I) and re.search(r"Copy\s*Qty|Quantity", t, re.I))


def print_qty_cell(lines, code):
    """Pure, tested. OCR lines of the Barcode window + the item code -> (x, y) of line 1's Print Qty cell: x under the
    header "Print Qty", y on the row that shows the item code. None when either is not read."""
    words = [w for l in lines or [] for w in (l.get("words") or [])]
    head = None
    for i, w in enumerate(words):
        if w["text"].strip() == "Print":
            nxt = [o for o in words if o is not w and o["text"].strip() == "Qty" and abs(o["y"] - w["y"]) <= 6
                   and -8 <= o["x"] - (w["x"] + w["w"]) < 20]
            if nxt:
                q = nxt[0]
                head = (w["x"], q["x"] + q["w"], w["y"], w["h"])
                break
    if not head:
        return None
    def digits(t):   # OCR mix-ups in the number part: O->0, I/l/|->1
        t = str(t or "").strip().upper()
        return re.sub(r"\D", "", t[2:].translate(str.maketrans("OIL|", "0111")) if t[:2] in ("FG", "FN") else t)
    want = digits(code)
    rows = [w for w in words if w["y"] > head[2] + 6 and re.fullmatch(r"F[GN]O?[\dIl|]{3,}", w["text"].strip(), re.I)
            and (not want or digits(w["text"]) == want)]
    if rows:
        r = min(rows, key=lambda w: w["y"])
        return (int((head[0] + head[1]) / 2), int(r["y"] + r["h"] / 2))
    # 2026-12-22 DASH-FG-587: the reader gave FGO1297 as two words "GOI" "297" (F dropped). Then read the code from
    # the Product Code column: the words under that header on line 1, joined, leading F/G/N dropped, O->0, I/l/|->1.
    col = None
    for w in words:
        if w["text"].strip().lower() == "code" and abs(w["y"] - head[2]) <= 6:
            prod = [p for p in words if p["text"].strip().lower() == "product" and abs(p["y"] - w["y"]) <= 6
                    and -8 <= w["x"] - (p["x"] + p["w"]) < 20]
            ends = [p["x"] for p in words if p["text"].strip().lower() == "product" and abs(p["y"] - w["y"]) <= 6
                    and p["x"] > w["x"]]
            if prod and ends:
                col = (prod[0]["x"] - 25, min(ends) - 5)
                break
    if not col or not want:
        return None
    below = sorted((w for w in words if w["y"] > head[2] + 6 and col[0] <= w["x"] < col[1]), key=lambda w: w["y"])
    if not below:
        return None
    y0 = below[0]["y"]
    line = []   # the code's pieces: letters F G N O I L | and digits only, side by side (the name starts after a gap)
    for w in sorted((w for w in below if abs(w["y"] - y0) <= 6), key=lambda w: w["x"]):
        if not re.fullmatch(r"[FGNOIL|\d]+", w["text"].strip().upper()):
            break
        if line and w["x"] - (line[-1]["x"] + line[-1]["w"]) > 20:
            break
        line.append(w)
    if not line:
        return None
    text = "".join(w["text"].strip() for w in line).upper()
    got = re.sub(r"\D", "", re.sub(r"^[FGN]+", "", text).translate(str.maketrans("OIL|", "0111")))
    if got != want:
        return None
    r = line[0]
    return (int((head[0] + head[1]) / 2), int(r["y"] + r["h"] / 2))


def walk_direction(doc, target):
    """Pure, tested. Receipt on screen vs the named one -> "next" (it is older), "prev" (newer or a draft
    number past it) or "here"."""
    try:
        n, t = int(str(doc).strip()), int(str(target).strip())
    except ValueError:
        return "prev"
    return "here" if n == t else "next" if n < t else "prev"


def target_step(doc, target, badge):
    """Pure, tested. After a Previous press: "stop" (this is the receipt), "on" (keep pressing) or "past"."""
    if not target:
        return "stop" if badge and badge != "Draft" else "on"
    try:
        n, t = int(doc), int(target)
    except ValueError:
        return "on"
    if n == t:
        return "stop" if badge and badge != "Draft" else "past"
    return "past" if n < t else "on"


def barcode_look(w, D, out_dir, log):
    """See module doc: latest saved FG receipt -> Barcode -> record -> close without printing."""
    out = {"steps": []}
    target = explore_target()
    out["target_doc"] = target
    try:
        import win32print
        out["default_printer"] = win32print.GetDefaultPrinter()
    except Exception as e:
        out["default_printer"] = "not read (%s)" % type(e).__name__
    vno = D.by_id(w, "txtVoucherNo", "Edit")
    prev = D.by_id(w, "btnPrev", "Button")
    if not vno or not prev:
        raise RuntimeError("Doc No box / Previous arrow not found")
    R = w.rectangle()
    # 2026-12-18 (DASH-FG-474): the robot's kept FG tab may show an OLDER posted receipt than the one named
    # (Explore had left it at 8942; 8949 was wanted): then go forward with PACT's Next arrow instead.
    nxt = D.by_id(w, "btnNext", "Button")
    cur0 = (vno.window_text() or "").strip()
    head0 = " | ".join(l["text"] for l in D.ocr(R.left, R.top + 140, R.left + 900, R.top + 240))
    if target and walk_direction(cur0, target) == "here" and badge_of(head0) not in ("", "Draft"):
        # 2026-12-18: the kept tab already shows the receipt named: use it (stepping back first missed it)
        doc, badge, loop = cur0, badge_of(head0), 0
        log("receipt %s is already on screen (%s)" % (cur0, badge))
    elif target and nxt and walk_direction(cur0, target) == "next":
        for n in range(40):
            r = nxt.rectangle()
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
            time.sleep(3)
            if D.dialogs(w):
                raise RuntimeError("PACT asked something after Next; left open for a person")
            head = " | ".join(l["text"] for l in D.ocr(R.left, R.top + 140, R.left + 900, R.top + 240))
            doc = (vno.window_text() or "").strip()
            badge = badge_of(head)
            out["steps"].append({"doc": doc, "badge": badge, "arrow": "Next"})
            log("Next %d: doc %s, badge %r" % (n + 1, doc, badge))
            d = walk_direction(doc, target)
            if d == "here" and badge and badge != "Draft":
                break
            if d != "next":
                raise RuntimeError("receipt %s not reached with Next (now at %s %s); Barcode not pressed" % (target, doc, badge))
        else:
            raise RuntimeError("receipt %s not reached with Next; Barcode not pressed" % target)
        loop = 0
    else:
        loop = 40 if target else 6
    for n in range(loop):   # Previous: the latest saved receipt, or the named one
        r = prev.rectangle()
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
        time.sleep(3)
        if D.dialogs(w):   # leaving the blank draft may ask to save it: "No" only, as when closing a form
            q = D.dialogs(w)[0].rectangle()
            lines = D.ocr_rect(q)
            text = " | ".join(l["text"] for l in lines)
            no = D.find_text(lines, r"No")
            if no and re.search(r"save|changes|discard|lost", text, re.I):
                D.click(*D.center(no)); time.sleep(3)
                log("question after Previous answered No (nothing saved): " + text[:200])
            if D.dialogs(w):
                raise RuntimeError("PACT asked something after Previous; left open for a person: " + text[:200])
        head = " | ".join(l["text"] for l in D.ocr(R.left, R.top + 140, R.left + 900, R.top + 240))
        doc = (vno.window_text() or "").strip()
        badge = badge_of(head)
        out["steps"].append({"doc": doc, "badge": badge})
        log("Previous %d: doc %s, badge %r" % (n + 1, doc, badge))
        step = target_step(doc, target, badge)
        if step == "stop":
            break
        if step == "past":
            raise RuntimeError("receipt %s not reached (now at %s %s); Barcode not pressed" % (target, doc, badge))
    else:
        if loop:
            raise RuntimeError("receipt %s not reached with Previous; Barcode not pressed" % (target or "(saved)"))
    out["doc"], out["badge"] = doc, badge
    D.shot(os.path.join(out_dir, "3-receipt.jpg"), R)
    look_only = explore_look_only()
    if look_only:
        out["look_only"] = True
        out["receipt_cells"] = receipt_cells(w)
        log("look only: %d elements of receipt %s recorded; no OK will be pressed" % (len(out["receipt_cells"]), doc))
    bc = next((b for b in w.descendants(control_type="Button")
               if (b.element_info.element.CurrentHelpText or "").strip() == "Barcode"), None)
    if not bc:
        raise RuntimeError("Barcode button not found")
    before = set(_top_windows())
    shortcut = explore_shortcut()
    if shortcut:
        if shortcut == "line":
            pt = line_one_point(D.ocr(R.left, R.top + 200, R.right, R.top + int((R.bottom - R.top) * 0.7)))
            if not pt:
                raise RuntimeError("line 1 not found on the form; Ctrl+Shift+L not pressed")
        elif shortcut in ("qty", "qty_close"):
            # owner 2026-12-19: "when you click Qty then use the shortcut it will work"
            pt = qty_cell_point(D.ocr(R.left, R.top + 200, R.right, R.top + int((R.bottom - R.top) * 0.7)))
            if not pt:
                raise RuntimeError("line 1 Qty cell not found on the form; Ctrl+Shift+L not pressed")
        elif shortcut == "title":
            tl = D.find_text(D.ocr(R.left, R.top + 130, R.left + 700, R.top + 200), r"Receipt")
            if not tl:
                raise RuntimeError("form title not found; Ctrl+Shift+L not pressed")
            pt = D.center(tl)
        else:
            pt = None
        if pt:
            D.click(*pt); time.sleep(1.0)
        key = explore_key()
        mod = explore_mod()
        mk, mname = ("%+", "Alt") if mod == "alt" else ("^+", "Ctrl")
        log("%s, then %s+Shift+%s on %s (%s); look only" % ("clicked at %d,%d (%s)" % (pt[0], pt[1], shortcut) if pt else "no click", mname, key.upper(), doc, badge))
        D.keys(mk + key)
        if shortcut == "qty_close":
            # owner 2026-12-19: "you need to close Generate Batch No then you see qty"
            time.sleep(4)
            shut = False
            for x in D.dialogs(w):
                l2 = D.ocr_rect(x.rectangle())
                if re.search(r"Generate\s+Batch", " ".join(l["text"] for l in l2), re.I):
                    cb = D.find_text(l2, r"Close")
                    if cb:
                        log("Generate Batch Numbers opened: closed with its Close button (nothing saved)")
                        D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20)
                        time.sleep(3)
                        shut = True
                    break
            if shut and mod == "alt":
                # owner 2026-12-21: after Generate Batch Numbers is closed PACT shows Print Labels (qty, then done):
                # recorded below, nothing typed, closed with Cancel / Close
                time.sleep(3)
                D.shot(os.path.join(out_dir, "4b-after-closing-batch.jpg"))
                log("Generate Batch Numbers closed: %d PACT window(s) and %d new window(s) open now"
                    % (len(D.dialogs(w)), len([h for h in _top_windows() if h not in before])))
            elif shut and not D.dialogs(w) and not [h for h in _top_windows() if h not in before]:
                log("nothing open after closing it: Ctrl+Shift+%s pressed again" % key.upper())
                D.keys("^+" + key)
    else:
        r = bc.rectangle()
        log("pressing Barcode on %s (%s)" % (doc, badge))
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    time.sleep(5)
    D.shot(os.path.join(out_dir, "4-after-barcode.jpg"))   # whole screen
    wins = []
    for i, x in enumerate(D.dialogs(w)):
        wins.append(("pact", x))
    for h, x in _top_windows().items():
        if h not in before:
            wins.append(("new", x))
    out["windows"] = []
    for i, (kind, x) in enumerate(wins):
        rec = _record_window(x, D, out_dir, "5-window-%d" % (i + 1), log)
        rec["kind"] = kind
        out["windows"].append(rec)
    if not wins:
        log("Barcode opened no window (it may print straight away, or need a line selected)")
    if shortcut:
        out["shortcut"] = True
        wins_keep, wins = wins, []   # look only: nothing is chosen or printed; the windows are closed below
    lay = next((x for k, x in wins if k == "pact" and is_print_window(" | ".join(l["text"] for l in D.ocr_rect(x.rectangle())))), None)
    want_layout = explore_layout()
    if lay is not None and want_layout:
        out["layout"] = want_layout
        why = choose_layout(lay, want_layout, D, log)
        if why:
            out["layout_error"] = why
            lay = None          # nothing printed; the windows are closed below
        if look_only:
            time.sleep(2)
            D.shot(os.path.join(out_dir, "6-layout-chosen.jpg"))
            out["after_layout"] = [_record_window(x, D, out_dir, "6-window-%d" % (i + 1), log)
                                   for i, x in enumerate(list(D.dialogs(w)) + [x for h, x in _top_windows().items() if h not in before])]
            log("look only: %s chosen and recorded; OK not pressed, nothing printed" % want_layout)
            lay = None
    elif look_only:
        log("look only: no layout chosen; OK not pressed, nothing printed")
        lay = None
    drv = explore_driver() if lay is not None else None
    if drv and out.get("default_printer") == PDF_PRINTER:
        out["driver"] = print_to_driver(w, lay, D, out_dir, log, drv[0], drv[1])
    elif lay is not None and out.get("default_printer") == PDF_PRINTER:
        out["pdf"] = print_to_pdf(w, lay, D, out_dir, log)
    elif lay is not None:
        log("default printer is %r, not %r: OK not pressed" % (out.get("default_printer"), PDF_PRINTER))
    for _ in range(3):   # close what opened, innermost first, without printing
        left = [x for x in D.dialogs(w)] + [x for h, x in _top_windows().items() if h not in before]
        if not left:
            break
        _close_window(left[-1], D, log)
    left = [x for x in D.dialogs(w)] + [x for h, x in _top_windows().items() if h not in before]
    out["closed"] = not left
    if left:
        out["error"] = "a Barcode window is still open; left for a person (nothing pressed in it but Cancel/Close/Esc)"
        log(out["error"])
    return out


def close_tab(w, D, title, out_dir, log):
    for t, tt, _ in D.screen_tabs(w):
        if tt == title:
            r = t.children(control_type="Button")[0].rectangle()
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
            time.sleep(1.5)
            if D.dialogs(w):
                R = D.dialogs(w)[0].rectangle()
                lines = D.ocr_rect(R)
                D.shot(os.path.join(out_dir, "close-question.jpg"), R)
                text = " | ".join(l["text"] for l in lines)
                no = D.find_text(lines, r"No")
                if no and re.search(r"save|changes|discard|lost", text, re.I):
                    D.click(*D.center(no)); time.sleep(1.5)   # "No" = close WITHOUT saving
                    log("close question answered No (nothing saved): " + text[:200])
                if D.dialogs(w):
                    return "PACT asked something when closing; left open for a person: " + text[:200]
            return None
    return "form tab %r not found to close" % title


def upload(out_dir, module, stamp, report, log):
    import jobs_sync as js
    from PIL import Image
    import io as _io

    def put(name, data, ctype):
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/%s/explore/%s/%s" % (js.SB_URL, BUCKET, module, stamp, name),
                                     data=data, method="POST",
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                              "Content-Type": ctype, "x-upsert": "true"})
        urllib.request.urlopen(req, timeout=60).read()
    report["images"] = []
    for n in sorted(os.listdir(out_dir)):
        if n.endswith(".jpg"):
            im = Image.open(os.path.join(out_dir, n)).convert("RGB")
            im.thumbnail((1900, 1900))
            b = _io.BytesIO(); im.save(b, "JPEG", quality=80)
            put(n, b.getvalue(), "image/jpeg")
            report["images"].append(n)
        elif n.endswith(".pdf"):
            put(n, open(os.path.join(out_dir, n), "rb").read(), "application/pdf")
            report.setdefault("files", []).append(n)
    put("report.json", json.dumps(report, default=str).encode("utf-8"), "application/json")
    log("uploaded to %s/_robot/%s/explore/%s/ (%d screenshots)" % (BUCKET, module, stamp, len(report["images"])))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--module", default="mr", choices=sorted(TARGETS))
    ap.add_argument("--no-upload", action="store_true")
    a = ap.parse_args()
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    import desk_lib as D
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out_dir = os.path.join(D.SHOTS, "explore-%s-%s" % (a.module, stamp))
    os.makedirs(out_dir, exist_ok=True)
    notes = []

    def log(m):
        notes.append(time.strftime("%H:%M:%S ") + m)

    report = {"module": a.module, "stamp": stamp, "ok": False, "log": notes}
    try:
        if a.module == "fg" and explore_shortcut() == "docno":
            # owner 2026-12-21 "double click [Doc No] and enter voucher no that is posted then load document then it is
            # open": look only. Double-click Doc No, type the number, Enter, record every window PACT shows (with its
            # buttons), then close what opened with Cancel / Close / No. Nothing is saved.
            report["docno"] = docno_look(D, out_dir, log, explore_target())
            report["ok"] = not report["docno"].get("error")
            if report["docno"].get("error"):
                report["error"] = report["docno"]["error"]
            raise _Done()
        if a.module == "fg" and explore_shortcut() == "recover":
            # explore-target.json {"shortcut": "recover"}: only the waiting print's save window is answered
            report["recover"] = recover_print(D, out_dir, log)
            try:
                D.shot(os.path.join(out_dir, "r-after-save.jpg"))
            except Exception:
                pass
            try:
                w = D.pact_window()
            except Exception:
                report["error"] = "PACT still does not answer. " + pact_state()
                raise _Done()
            open_now = []
            for x in D.dialogs(w):
                l2 = D.ocr_rect(x.rectangle())
                t2 = " ".join(l["text"] for l in l2)
                open_now.append(t2[:200])
                if re.search(r"Generate\s+Batch", t2, re.I):
                    cb = D.find_text(l2, r"Close")
                    if cb:   # same step as the 2026-12-19 look run: the lot window's Close icon, nothing saved
                        log("Generate Batch Numbers is open: closed with its Close button (nothing saved)")
                        D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20)
                        time.sleep(3)
                    else:
                        log("Generate Batch Numbers is open but its Close button is not on the screen: left open")
            report["open_windows"] = open_now
            report["open_tabs_before"] = [tt for _, tt, _ in D.screen_tabs(w)]
            D.shot(os.path.join(out_dir, "r-end.jpg"))
            left = [" ".join(l["text"] for l in D.ocr_rect(x.rectangle()))[:120] for x in D.dialogs(w)]
            if report["recover"].get("error"):
                report["error"] = report["recover"]["error"]
            elif left:
                report["error"] = "PACT answers again, but a window is still open: " + " / ".join(left)
            else:
                report["ok"] = True
                log("PACT answers again and no pop-up is open")
            raise _Done()
        try:
            w = D.pact_window()
        except Exception:
            raise RuntimeError("PACT's main screen was not found on the robot box; nothing was done in PACT. " + pact_state())
        w.set_focus(); time.sleep(0.5)
        D.shot(os.path.join(out_dir, "0-start.jpg"), w.rectangle())
        if D.dialogs(w):
            raise RuntimeError("a PACT pop-up is already open; nothing explored")
        report["open_tabs_before"] = [tt for _, tt, _ in D.screen_tabs(w)]
        # 2026-12-18 (DASH-FG-465 sticker): the FG robot keeps its FG Receipt tab open for the next challan; opening
        # the screen again from the ribbon then makes no new tab ("did not open"). Use the open tab, skip the ribbon
        # walk, and leave the tab open as found.
        open_tab = existing_tab(report["open_tabs_before"], TARGETS[a.module]) if a.module == "fg" else None
        if open_tab:
            t_item = next(t for t, tt, _ in D.screen_tabs(w) if tt == open_tab)
            try:
                t_item.select()
            except Exception:
                t_item.click_input()
            time.sleep(2)
            log("%r is already open (the robot keeps it): using it, no ribbon walk" % open_tab)
            report.update(target=open_tab, opened_from="already open", form_title=open_tab)
            tab = open_tab
        else:
            tab = None
        rmap = ribbon_map(w, D, log, time.time() + 300) if not tab else []
        report["ribbon"] = rmap
        if not tab:
            names = [i for e in rmap for items in (e.get("menus") or {}).values() for i in items] + \
                    [b["label"] for e in rmap for b in e.get("buttons") or []]
            target = pick_target(names, TARGETS[a.module])
            report["target"] = target
            if not target:
                raise RuntimeError("no menu item matches %s; see the ribbon map" % TARGETS[a.module])
            where = open_from_ribbon(w, D, rmap, target, log)
            report["opened_from"] = where
            before = set(report["open_tabs_before"])
            tab = D.wait_until(lambda: next((tt for _, tt, sel in D.screen_tabs(w) if sel and tt not in before), None), 30)
            if not tab:
                raise RuntimeError("the %r screen did not open" % target)
            report["form_title"] = tab
        time.sleep(3)
        R = w.rectangle()
        D.shot(os.path.join(out_dir, "1-form.jpg"), R)
        report["form_ocr"] = [{"text": l["text"], "x": l["x"], "y": l["y"]} for l in D.ocr_rect(R)]
        els = []
        for d in w.descendants():
            els.append(element_row(d))
            if len(els) >= MAX_ELEMENTS:
                break
        report["elements"] = els
        log("form %r: %d elements, %d OCR lines" % (tab, len(els), len(report["form_ocr"])))
        if a.module == "fg":
            try:
                report["barcode"] = barcode_look(w, D, out_dir, log)
            except Exception as e:
                report["barcode"] = {"error": "%s: %s" % (type(e).__name__, e)}
                log("barcode look stopped: %s" % report["barcode"]["error"])
        why = None if open_tab else close_tab(w, D, tab, out_dir, log)   # the robot's own tab stays open
        D.shot(os.path.join(out_dir, "2-end.jpg"), w.rectangle())
        if why:
            report["error"] = why
        else:
            report["ok"] = True
            log("form closed without saving")
    except _Done:
        pass
    except Exception as e:
        report["error"] = "%s: %s" % (type(e).__name__, e)
        report["trace"] = traceback.format_exc()[-1500:]
    if not a.no_upload:
        try:
            upload(out_dir, a.module, stamp, report, log)
        except Exception as e:
            log("upload failed: %r" % (e,))
    summary = {"ok": report["ok"], "module": a.module, "stamp": stamp, "target": report.get("target"),
               "form": report.get("form_title"), "error": report.get("error")}
    print(json.dumps(summary))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
