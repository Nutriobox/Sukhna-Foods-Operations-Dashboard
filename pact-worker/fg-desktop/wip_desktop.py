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
Built 2026-12-12 from the read-only "Explore PACT" walk of the desktop WIP form (module wip): the
form has the FG receipt's layout, so fg_desktop.py's steps are used (see "PACT screens" below).
A test run stops at Link Info (item ticked, Close): Link Info Ok may already create the lot record.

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
NOT_READY = ("WIP desktop robot: PACT screen steps not built yet (Explore PACT first); "
             "nothing claimed, typed or saved")


WRITES = []   # what this run has written in PACT ("lot <no>", "post"): decides the failure note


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
#
# Explore PACT (module wip, 2026-12-12 05:11, _robot/wip/explore/20261212-051154): the desktop form
# "Receipts From Production - WIP" has the FG receipt's layout (Link = Jobs, Pending List, Stages,
# Batch Allocation*, Production Order, Extra Fields MaterialCost / OverHeadCost / TotalCost /
# UnitCost / TotalRecQty, lines grid Product Code .. Qty .. BatchNo .. Mfg.Date / Exp.Date), so the
# FG robot's steps (fg_desktop.py) are used with this form's name and the WIP rules:
#   Link Info: Stage 1 must list exactly ONE item (wip_post.js linkInfo), not the FG-code rule;
#   lot dates: Expiry = production date + 6 days; no FG last-rate check; cost: OverHeadCost empty ->
#   0, then the UnitCost click, MaterialCost and the line rate must be > 0 (wip_post.js costCalc).
# Link Info "Ok" can create the WIP lot record (wip_post.js: SetQuickBatch at Ok for lot-tracked
# items), so a test run ticks the item and presses Close; Add Rows / Ok only in a real (armed) run.

SCREENS_READY = True
WIP_FORM = {"title": "Receipts From Production - WIP", "menu": "Receipts From Production - WIP"}
WIP_LOWER_ROW_RE = r"\b[A-Z][A-Z0-9]{0,3}\d{3,}\b"   # an item code in Link Info's lower grid

# Owner 2026-12-14 "WIP is taking about 4 minutes per challan. I want it faster. Please do not change how
# WIP posts or its safety checks": the FG steps remember WHERE the lines grid is after the first read of
# line 1 (fg_desktop._FG_GRID, owner 2026-12-10 "make it faster"), but only for a grid with the FG columns
# Product Code / Qty / Stages. The WIP grid has no "Stages" column (Explore 2026-12-12 05:11: Product Code,
# Product Name, UnitSelection, YieldUnits, ManualRate, Units, Warehouse, Qty, Yield, Yield Diff, UnitPrice,
# BOM, BatchNo, Gross, Mfg.Date, Exp.Date, Ref No ...), so every read of line 1 searched the whole PACT
# window: about 12 s each, about 8 times a challan (run logs DASH-WIP-213 .. 231). With the WIP grid's own
# columns the grid is found once and then read directly. Only the place is remembered: the cells are read
# from PACT anew every time, and every check on them is the same as before.
WIP_GRID_COLS = ("Product Code", "Qty", "BatchNo", "Yield Diff")
# After Post PACT clears the form for the next draft. If the remembered grid still shows a filled line 1
# this long after the first look, it may be the old draft's grid: from then on the whole window is read
# every time, exactly as before 2026-12-14.
BLANK_RECHECK_S = 20
# 2026-12-14 DASH-WIP-232 (first challan with WIP_GRID_COLS, 279 s, log "lines grid NOT remembered"): on the
# WIP form the rows of the lines grid are not directly inside the grid. Explore 2026-12-12 05:11 lists
# DataGrid "GrdBody" > DataGridColumnHeadersPresenter (the column headers) and DataGrid > Custom
# "PART_RowsPresenter" (DataGridRowsPresenter) > DataGridRow. The FG step looks for the column headers in
# the row's parent only, finds none there, and so never remembers the grid. remember_grid looks a few
# levels higher, for the DataGrid itself.
GRID_UP = 5


def remember_grid(FD, w, cells, log):
    """Tested. After a read of line 1 (cells = its cells): remember the lines grid they sit in, so the
    next reads search that grid and not the whole PACT window. Only a DataGrid with the WIP lines columns
    (WIP_GRID_COLS) is remembered, never the window or another part. Read only; True when remembered.
    Any problem = not remembered = line 1 is read from the whole window, exactly as before."""
    if id(w) in FD._FG_GRID:
        return True
    seen = []
    try:
        el = next(iter((cells or {}).values()), None)
        if el is None:
            log("lines grid NOT remembered: line 1 has no cells to start from (whole window is read, as before)")
            return False
        el = el.parent()                                   # the row of line 1
        for _ in range(GRID_UP):
            el = el.parent() if el is not None else None
            if el is None:
                break
            cls = el.element_info.class_name or "?"
            seen.append(cls)
            if cls == "DataGrid" and FD.is_fg_grid_heads([t for _, t in FD._grid_parts(el)[0]]):
                FD._FG_GRID[id(w)] = el
                return True
    except Exception as e:
        seen.append("error %r" % (e,))
    log("lines grid NOT remembered: above the row of line 1 are %s (whole window is read, as before)" % (" > ".join(seen) or "nothing"))
    return False


# 2026-12-14 16:06, no-save test run on DASH-WIP-232 with the grid remembered: "whole PACT window 13.2 s,
# remembered grid 9.5 s". The grid alone is most of the window (10 rows x 22 cells, each cell with inner
# parts), and the FG step searches all of it twice per read (once for the column headers, once for the
# rows). grid_parts_fast asks the grid for its own parts instead: the headers presenter's headers and the
# rows presenter's rows. Same headers, same rows, nothing inside the cells is walked. Whenever that does
# not give rows and the WIP lines columns, the FG step's own search is used, as before.
NEVER_COLS = ("(no grid is remembered in this run)",)


def grid_parts_fast(FD):
    """Tested. FD._grid_parts for the WIP robot: (column headers, rows) of a remembered lines grid read
    from the grid's own parts; any other scope (the PACT window), or a grid not built as expected, goes
    to the FG step's own search."""
    plain = getattr(FD._grid_parts, "plain", FD._grid_parts)     # never a reader around a reader

    def parts(scope):
        parts.last = "search"
        try:
            if (scope.element_info.class_name or "") == "DataGrid":
                heads, rows = [], []
                for part in scope.children():
                    cls = part.element_info.class_name or ""
                    if cls == "DataGridColumnHeadersPresenter":
                        heads += [(h.rectangle().left, h.window_text()) for h in part.children()
                                  if h.element_info.class_name == "DataGridColumnHeader"]
                    elif cls == "DataGridRowsPresenter":
                        rows += [r for r in part.children() if r.element_info.class_name == "DataGridRow"]
                if rows and FD.is_fg_grid_heads([t for _, t in heads]):
                    parts.last = "direct"
                    return heads, rows
        except Exception:
            pass
        return plain(scope)
    parts.plain = plain
    parts.last = ""
    return parts


# 2026-12-14 16:17, no-save test run with grid_parts_fast: "whole PACT window 14.5 s, remembered grid searched
# 12.5 s, its rows read directly 10.3 s". Where the robot looks hardly matters: a read asks PACT some 350
# small questions (class, place and text of every header and cell, one question each, each answered by
# PACT's own screen thread). line_one_fast asks one question per part instead (the grid, its headers, its
# rows, row 1) and gets class, place and text of all the children in the same answer (UI Automation cache
# request). The text is the same text as before: the name, or what the text pattern says where a part has one.
def uia_kids(el):
    """The children of a UIA element with their class, name, place and "has a text pattern": one question
    to PACT for all of them (the plain way asks three to six questions per child)."""
    from pywinauto.uia_defines import IUIA
    u = IUIA()
    cr = u.iuia.CreateCacheRequest()
    for pid in ("UIA_NamePropertyId", "UIA_ClassNamePropertyId", "UIA_BoundingRectanglePropertyId",
                "UIA_IsTextPatternAvailablePropertyId"):
        cr.AddProperty(getattr(u.UIA_dll, pid))
    arr = el.FindAllBuildCache(u.tree_scope["children"], u.true_condition, cr)
    out = []
    for i in range(arr.Length):
        e = arr.GetElement(i)
        r = e.CachedBoundingRectangle
        out.append({"cls": e.CachedClassName or "", "name": e.CachedName or "", "left": r.left, "top": r.top,
                    "text_pattern": bool(e.GetCachedPropertyValue(u.UIA_dll.UIA_IsTextPatternAvailablePropertyId)), "el": e})
    return out


def uia_wrap(el):
    """A UIA element as the pywinauto part the FG steps click and read."""
    from pywinauto.uia_element_info import UIAElementInfo
    from pywinauto.controls.uiawrapper import UIAWrapper
    return UIAWrapper(UIAElementInfo(el))


class LazyCell:
    """Tested. A cell of line 1 as line_one hands it out. The pywinauto part behind it is made when a step
    first uses the cell (set_qty_and_lot uses "Qty"), not for all 22 cells on every read; from then on
    everything asked of the cell (its place now, a click) goes to that part, live."""

    def __init__(self, el, wrap):
        self._el, self._wrap, self._part = el, wrap, None

    def __getattr__(self, name):
        if name in ("_el", "_wrap", "_part"):
            raise AttributeError(name)
        if self._part is None:
            self._part = self._wrap(self._el)
        return getattr(self._part, name)


def snapshot_line(FD, g):
    """Tested. Row 1 of the remembered lines grid exactly as FD.line_one gives it, ({column: text},
    {column: cell}), with one question to PACT per part (grid, headers, rows, row 1). None when the grid
    is not built as expected or has no rows (then line_one reads the way it did before)."""
    kids, wrap = uia_kids, uia_wrap
    raw = getattr(getattr(g, "element_info", None), "element", None) or g

    def text(k):   # what window_text() gives: the name, unless the part has a class and a text pattern
        return k["name"] if (not k["cls"] or not k["text_pattern"]) else wrap(k["el"]).window_text()
    heads, rows = [], []
    for part in kids(raw):
        if part["cls"] == "DataGridColumnHeadersPresenter":
            heads += [(h["left"], text(h)) for h in kids(part["el"]) if h["cls"] == "DataGridColumnHeader"]
        elif part["cls"] == "DataGridRowsPresenter":
            rows += [r for r in kids(part["el"]) if r["cls"] == "DataGridRow"]
    if not rows or not FD.is_fg_grid_heads([t for _, t in heads]):
        return None
    row = min(rows, key=lambda r: r["top"])
    out, cells = {}, {}
    for c in kids(row["el"]):
        name = next((t for hx, t in heads if abs(hx - c["left"]) <= 2), None)
        if name:
            out[name] = text(c)
            cells[name] = LazyCell(c["el"], wrap)
    return out, cells


def line_one_fast(FD):
    """Tested. FD.line_one for the WIP robot: with a grid remembered, row 1 is read by snapshot_line; with
    none, or when that cannot be done, by the FG step itself, as before."""
    plain = getattr(FD.line_one, "plain", FD.line_one)           # never a reader around a reader

    def line_one(w):
        g = FD._FG_GRID.get(id(w))
        if g is not None:
            try:
                got = snapshot_line(FD, g)
            except Exception:
                got = None
            if got is not None:
                line_one.last = "one question per part"
                return got
        line_one.last = "the FG step"
        return plain(w)
    line_one.plain = plain
    line_one.last = ""
    return line_one


def old_way_for_this_run(FD, w):
    """Tested. Nothing is remembered and nothing is read the new way for the rest of this run: every read
    of line 1 searches the whole PACT window, exactly as before 2026-12-14. fd() sets the new ways again
    at the start of the next run."""
    FD._FG_GRID.pop(id(w), None)
    FD.FG_GRID_COLS = NEVER_COLS
    FD._grid_parts = getattr(FD._grid_parts, "plain", FD._grid_parts)
    FD.line_one = getattr(FD.line_one, "plain", FD.line_one)


def read_way(FD):
    """How the last read of line 1 was done, for the log."""
    last = getattr(FD.line_one, "last", "")
    if last == "one question per part":
        return last
    return "rows read directly" if getattr(FD._grid_parts, "last", "") == "direct" else "grid searched"


def check_direct_read(FD, w, line, log, first_s=0.0, clock=time.time):
    """Tested. Right after the grid is remembered in a real run: line 1 is read once more, the new way,
    and must be the line the whole-window read just gave, column for column. If a cell differs (PACT may
    still be filling the line), both reads are done once more back to back, the old one from the whole
    window, and must then be equal. Only then are the later reads done the new way; otherwise
    old_way_for_this_run. True when the new way is used."""
    plain = getattr(FD.line_one, "plain", FD.line_one)
    try:
        t = clock()
        again, _ = FD.line_one(w)
        took = clock() - t
        way = read_way(FD)
        ok = id(w) in FD._FG_GRID and isinstance(again, dict) and bool(again) and again == line
        second = ""
        if not ok and id(w) in FD._FG_GRID and isinstance(again, dict) and line and set(again) == set(line):
            changed = ", ".join("%s %r -> %r" % (k, line[k], again[k]) for k in line if again[k] != line[k])[:200]
            FD._FG_GRID.pop(id(w), None)
            line, cells = plain(w)                               # the whole window again, the old way
            if remember_grid(FD, w, cells, log):
                again, _ = FD.line_one(w)
                ok = isinstance(again, dict) and bool(again) and again == line
                second = "; a first look differed (%s), the second look matched" % changed
    except Exception as e:
        again, took, ok, way, second = "error %r" % (e,), 0.0, False, "", ""
    if ok:
        log("lines grid remembered: line 1 read again in %.1f s (%s; the first read, whole window, took %.1f s), same line%s; read this way from now on"
            % (took, way, first_s, second))
        return True
    old_way_for_this_run(FD, w)
    log("line 1 read the new way does NOT match the whole-window read (%s / %s): the whole window is read for the rest of this run, as before"
        % (json.dumps(line)[:300], json.dumps(again)[:300]))
    return False


def read_speed_probe(FD, w, log, clock=time.time):
    """Tested. Test run only, read only: how long one read of line 1 takes from the whole PACT window,
    from the remembered grid searched whole, from the grid's own rows, and with one question per part;
    and how long one small question to PACT takes. So the speed-up can be seen without posting a challan.
    Never stops a run."""
    out = {}
    fast_parts, fast_line = FD._grid_parts, FD.line_one
    plain_parts = getattr(fast_parts, "plain", fast_parts)
    plain_line = getattr(fast_line, "plain", fast_line)
    try:
        FD._FG_GRID.pop(id(w), None)
        t = clock()
        line, cells = plain_line(w)
        out["whole_s"] = round(clock() - t, 1)
        out["remembered"] = remember_grid(FD, w, cells, log)
        if not out["remembered"]:
            log("line 1 read timing: whole PACT window %.1f s; the grid was not remembered" % out["whole_s"])
            return out
        g = FD._FG_GRID[id(w)]
        FD._grid_parts = plain_parts
        t = clock()
        searched, _ = plain_line(w)
        out["grid_s"] = round(clock() - t, 1)
        FD._grid_parts = fast_parts
        t = clock()
        direct, _ = plain_line(w)
        out["direct_s"] = round(clock() - t, 1)
        t = clock()
        one, _ = fast_line(w)
        out["one_s"] = round(clock() - t, 1)
        out["one"] = getattr(fast_line, "last", "") == "one question per part"
        out["same"] = searched == line and direct == line and one == line
        log("line 1 read timing: whole PACT window %.1f s, remembered grid searched %.1f s, its rows read directly %.1f s, one question per part %.1f s%s (%s)"
            % (out["whole_s"], out["grid_s"], out["direct_s"], out["one_s"], "" if out["one"] else " [not usable here: read the FG step's way]",
               "same values" if out["same"] else "VALUES DIFFER: %r / %r / %r / %r" % (line, searched, direct, one)))
        try:
            t = clock()
            for _ in range(20):
                g.rectangle()
            out["ask_ms"] = round((clock() - t) * 50)
            log("one small question to PACT takes about %d ms; lines grid parts: %s"
                % (out["ask_ms"], ", ".join("%s (%d)" % (c.element_info.class_name or "?", len(c.children())) for c in g.children())))
        except Exception as e:
            log("lines grid parts not read: %r" % (e,))
    except Exception as e:
        log("line 1 read timing not done: %r" % (e,))
    finally:
        FD._grid_parts, FD.line_one = fast_parts, fast_line
        FD._FG_GRID.pop(id(w), None)
    return out


# Owner 2026-12-14 "WIP must finish in 2 minutes ... no fixed waits and fewer screen reads. Keep safety checks".
# DASH-WIP-234: the Qty step took 88 s of 270. The FG step waits 10 s for a lot window, and when none comes
# and line 1 already shows the challan qty it types 0, waits 6 s, types the qty again and waits 10 s more
# (an FG rule of 2026-12-09, to make PACT open the lot window; PACT makes the WIP lot at Link Info Ok).
# In all 7 past WIP runs with a lot window it was read 2-4 s after the Qty (that includes a 1.5 s pause
# and the reading), so it is up within about a second.
LOT_WAIT_S = 5


def set_qty_wip(FD, w, qty, out_dir, log, dates=None, cells=None):
    """Tested. Line 1 Qty = challan qty, for the WIP form. Typed exactly as the FG step types it (click,
    F2, paste, Tab). Then:
    - a pop-up: PACT's lot window, handled by the FG step's own lot functions, in the same order;
    - no pop-up within LOT_WAIT_S and line 1 shows the challan qty: done, nothing is typed again;
    - anything else: the FG step from its start, exactly as before.
    Post is still refused by pre_post_problem unless line 1 Qty is the challan qty."""
    D = FD.D
    q = "%g" % float(qty)
    try:
        if not (cells and "Qty" in cells and cells["Qty"].rectangle().width() > 0):
            cells = None
    except Exception:
        cells = None
    if cells is None:
        _, cells = FD.line_one(w)
    if not cells or "Qty" not in cells:
        raise Stop("FG grid line 1 / Qty cell not found")
    l, t, r, b = FD._rect(cells["Qty"])
    D.click((l + r) / 2, (t + b) / 2); FD.nap(0.5)
    D.keys("{F2}"); time.sleep(0.3)
    FD.paste(q); time.sleep(0.2)
    D.keys("{TAB}")
    log("Qty typed: " + q)
    dlg = D.wait_until(lambda: D.dialogs(w), LOT_WAIT_S)
    if not dlg:
        line, _ = FD.line_one(w)
        dlg = D.dialogs(w)                                   # a window that came up during the read
        if not dlg:
            if FD.qty_same((line or {}).get("Qty"), q):
                D.shot(os.path.join(out_dir, "8-after-qty-no-lot-window.jpg"), w.rectangle())
                log("no lot window after Qty; line 1 shows the challan qty %r: nothing typed again; line: %s"
                    % ((line or {}).get("Qty"), json.dumps(line)[:400]))
                return {"qty_typed": q, "lot_window": None, "line": line}
            log("no lot window after Qty and line 1 Qty shows %r, not %s: the Qty step is done the long way, as before"
                % ((line or {}).get("Qty"), q))
            return FD.set_qty_and_lot(w, qty, out_dir, log, dates=dates, save=True, cells=None)
    res = {"qty_typed": q}
    FD.nap(1.5)
    R = dlg[0].rectangle()
    D.shot(os.path.join(out_dir, "8-lot-window.jpg"), w.rectangle())
    D.shot(os.path.join(out_dir, "8b-lot-window-close-up.jpg"), R)
    lines = D.ocr_rect(R)
    res["lot_window"] = [x["text"] for x in lines]
    log("PACT pop-up after Qty: " + " | ".join(res["lot_window"])[:600])
    listed = FD.use_listed_lot(w, dlg[0], qty, out_dir, log, really=True) if FD.LOT_REUSE_LISTED else None
    if listed is not None:
        res["lot_save"] = listed
    else:
        if dates:
            res["lot_dates"] = FD.fill_lot_dates(dlg[0], lines, dates, out_dir, log)
        res["lot_save"] = FD.save_lot(w, dlg[0], qty, out_dir, log, really=True)
    FD.nap(1.0)
    D.shot(os.path.join(out_dir, "9-form-after-lot-saved.jpg"), w.rectangle())
    res["line"], _ = FD.line_one(w)
    log("line 1 after the lot: " + json.dumps(res["line"])[:400])
    return res


def blank_reader(FD, log, clock=time.time):
    """Tested. FD.line_one_empty for the WIP wait after Post. "Blank" still needs what it needed before
    (post_receipt: line 1 blank twice in a row AND the next Doc No); this only decides where line 1 is
    read from: the remembered grid while it answers "blank" or the wait is young, the whole window after
    BLANK_RECHECK_S of "still filled"."""
    plain = getattr(FD.line_one_empty, "plain", FD.line_one_empty)   # never a reader around a reader
    st = {"t0": None, "whole": False}

    def empty(w):
        if st["t0"] is None:
            st["t0"] = clock()
        if st["whole"]:
            FD._FG_GRID.pop(id(w), None)
            return plain(w)
        if plain(w):
            return True
        if clock() - st["t0"] >= BLANK_RECHECK_S and id(w) in FD._FG_GRID:
            st["whole"] = True
            FD._FG_GRID.pop(id(w), None)
            log("line 1 still filled %d s after the first look: reading the whole PACT window from now on (old way)"
                % (clock() - st["t0"]))
            return plain(w)
        return False
    empty.plain = plain
    return empty


def pick_wip_stage(by_stage):
    """Pure, tested. Link Info rows by stage -> "Stage 1" when it lists exactly one item (the WIP
    item, wip_post.js linkInfo); anything else stops (nothing written)."""
    rows = None
    for k, v in (by_stage or {}).items():
        if re.sub(r"\s+", " ", str(k)).strip().title() == "Stage 1":
            rows = v
    if rows is None:
        raise Stop("Link Info offers no Stage 1: %s" % json.dumps(by_stage)[:300])
    if len(rows) != 1 or not rows[0]:
        raise Stop("Link Info Stage 1 shows %d items (expected exactly 1 WIP item): %s" % (len(rows), json.dumps(rows)[:300]))
    for k in by_stage:
        if re.sub(r"\s+", " ", str(k)).strip().title() == "Stage 1":
            return k


class PostedUnsure(Exception):
    """Post pressed and PACT saved the receipt, but its number is one of a range (str(e) = range)."""


def unsure_note(rng):
    """Pure, tested. Queue note of a saved receipt whose number is not known yet (fg_watch.CONFIRM_TAG)."""
    return "SAVED in PACT; receipt number to confirm: %s (desktop robot)" % rng


def rfp_doc(doc):
    """Pure, tested. PACT's number as the office robot stores it: "26-27/10716" -> "RFP-26-27/10716"
    (2026-12-12 DASH-WIP-186 was stored without RFP-). None / "" stay None."""
    d = str(doc or "").strip()
    if not d:
        return None
    return d if d.upper().startswith("RFP-") else "RFP-" + d


def cost_problem(costs, line):
    """Pure, tested. After the UnitCost click: why PACT would refuse Post (wip_post.js costCalc), else None."""
    def n(v):
        try:
            return float(str(v if v is not None else "").replace(",", ""))
        except ValueError:
            return 0.0
    if not n((costs or {}).get("MaterialCost")) > 0:
        return ("PACT shows no MaterialCost for this batch (%r): material issue not posted yet? (nothing posted)"
                % (costs or {}).get("MaterialCost"))
    if not n((line or {}).get("UnitPrice")) > 0:
        return ("line rate still 0 after the UnitCost click (UnitCost %r); PACT would refuse Post (nothing posted)"
                % (costs or {}).get("UnitCost"))
    return None


def fd():
    """The FG robot's PACT steps, set to this form (one robot per process: nothing else uses them)."""
    import fg_desktop as FD
    FD.FORM = dict(WIP_FORM)
    FD.STAGE_PICK = pick_wip_stage
    FD.LOWER_ROW_RE = WIP_LOWER_ROW_RE
    FD.STAGE_OCR_FIX = True
    # 2026-12-12 DASH-WIP-187 (Stage 1 + Stage 2): Stage 2, not needed for WIP, was not read when the
    # list was re-opened and the run stopped -> only Stage 1 is opened and read.
    FD.STAGE_ONLY = "Stage 1"
    # 2026-12-12 DASH-WIP-189: PACT makes the WIP lot at Link Info Ok and lists it in the lot window ->
    # use the latest listed lot (wip_post.js lotDialog), dates + Save & Add only when none is listed.
    FD.LOT_REUSE_LISTED = True
    # 2026-12-12 DASH-WIP-192: no message after Post on this form; the robot waited 90 s for one.
    # A blank line 1 (read twice) with the next Doc No = saved: stop waiting.
    FD.NEW_DRAFT_DONE = True
    # 2026-12-14 speed: the WIP lines grid is remembered after the first read (see WIP_GRID_COLS)
    FD.FG_GRID_COLS = WIP_GRID_COLS
    FD._grid_parts = grid_parts_fast(FD)   # a remembered grid's headers and rows are read from its own parts
    FD.line_one = line_one_fast(FD)        # ... and row 1 with one question per part
    FD.Stop = Stop
    FD.WRITES = WRITES
    return FD


def set_overhead(FD, w, log):
    """OverHeadCost empty -> 0 (owner 2026-12-04: never overwrite a value; TotalCost stays 0 while it
    is empty). A value already there is typed again so PACT recalculates."""
    lab, boxes = FD.box_by_label(w, r"^\s*OverHeadCost\s*$", kinds=("Edit",))
    if lab is None or not boxes:
        raise Stop("OverHeadCost box not found (nothing posted)")
    box = boxes[0]
    now = FD._value(box)
    want = now if now.strip() else "0"
    r = box.rectangle()
    FD.D.click(r.left + 40, (r.top + r.bottom) / 2); time.sleep(0.3)
    FD.D.keys("^a"); FD.paste(want); time.sleep(0.2)
    FD.D.keys("{TAB}"); FD.nap(1.5)
    log("OverHeadCost %s" % (("already %s (typed again)" % now) if now.strip() else "was empty -> 0"))
    return want


def window_too_small(rect):
    """Pure, tested. (left, top, right, bottom) of the PACT window -> True when it cannot be used
    (2026-12-12 DASH-WIP-186: PACT was minimised, 160 x 28, and the form "did not open")."""
    l, t, r, b = rect
    return (r - l) < 1000 or (b - t) < 600


def show_pact(w, nap, log):
    """PACT restored (if minimised) and maximised, then brought to the front; stops when the
    window is still too small to use (nothing typed yet)."""
    try:
        if w.is_minimized():
            w.restore(); nap(1.0)
            log("PACT window was minimised: restored")
        if not w.is_maximized():
            w.maximize(); nap(1.0)
    except Exception as e:
        log("PACT window restore/maximise: %r" % (e,))
    w.set_focus(); nap(0.5)
    R = w.rectangle()
    rect = (R.left, R.top, R.right, R.bottom)
    if window_too_small(rect):
        raise Stop("PACT window is %dx%d (minimised?); nothing done, check PACT on the box" % (rect[2] - rect[0], rect[3] - rect[1]))
    return "%dx%d" % (rect[2] - rect[0], rect[3] - rect[1])


def run_pact(row, mode, out_dir, log):
    """The PACT desktop screens for one challan. mode "check" = test run: job found by Pending List
    search, Link Info Stage 1 item ticked, then Close (no Add Rows / Ok, nothing written) and the
    draft closed. mode "save" = real post. Returns a result dict ({"doc": ..} on a post) or raises Stop."""
    if not SCREENS_READY:
        raise Stop(NOT_READY)
    really = mode == "save"
    FD = fd()
    D = FD.D
    res = {}
    w = None
    if really:
        FD.arm()
    FD.PAST_LINK_INFO = really
    try:
        log(("SAVE RUN: this run posts the WIP receipt in PACT." if really else
             "TEST RUN: nothing will be saved in PACT.") + " Challan %s, job %s, batch %s, qty %s"
            % (row.get("ref"), row.get("job_name"), row.get("batch"), row.get("qty")))
        w = D.pact_window()
        FD._FG_GRID.clear()                  # a run never starts with a grid remembered by an earlier run
        res["window"] = show_pact(w, FD.nap, log)
        if D.dialogs(w):
            t = " ".join(l["text"] for l in D.ocr_rect(D.dialogs(w)[0].rectangle()))
            if re.search(r"Stages|Detailed", t):
                D.keys("{ESC}"); FD.nap(1.5)   # Link Info / Search left from an earlier run: Esc = cancel
        if D.dialogs(w):
            raise Stop("a PACT pop-up is already open; close it first")
        FD.close_fg_tabs(w)
        D.shot(os.path.join(out_dir, "0-start.jpg"), w.rectangle())
        form, lst = FD.open_fg_receipt(w, log)
        D.shot(os.path.join(out_dir, "1-wip-draft.jpg"), w.rectangle())
        code = FD.job_code(row["job_name"])
        log("PACT job code " + code)
        dlg = FD.open_pending_search(w, form, log)   # owner: search by name, never scroll
        D.shot(os.path.join(out_dir, "2-search-open.jpg"), dlg.rectangle())
        dlg = FD.search_pick_job(w, dlg, code, row["job_name"], out_dir, log)
        D.shot(os.path.join(out_dir, "2-link-info-open.jpg"), dlg.rectangle())
        li = FD.link_info(w, dlg, out_dir, log)
        res.update(stage=li["stage"], item=li["item"], by_stage=li["by_stage"])
        if not really:
            res["read_speed"] = read_speed_probe(FD, w, log)   # read only; nothing typed or clicked
            res.update(ok=True, status="checked",
                       note="test run: job found, Link Info Stage 1 item %s ticked, then Close; nothing saved"
                       % (li["item"][0] if li.get("item") else "?"))
            return res
        if not li.get("accepted"):
            raise Stop("Link Info was closed, not accepted (nothing saved)")
        WRITES.append("link info ok")   # may have made the WIP lot record (SetQuickBatch)
        FD.nap(2.0)
        D.shot(os.path.join(out_dir, "6-form-after-link-info.jpg"), w.rectangle())
        t_read = time.time()
        res["line_after_link_info"], cells = FD.line_one(w)
        t_read = time.time() - t_read
        res["grid_remembered"] = remember_grid(FD, w, cells, log)
        if res["grid_remembered"]:
            res["grid_remembered"] = check_direct_read(FD, w, res["line_after_link_info"], log, t_read)
        res["batch_allocation"] = FD.set_batch_allocation(w, row.get("batch") or 1, out_dir, log)
        res["narration"] = FD.set_narration(w, row["ref"], out_dir, log)
        dates = lot_dates(row.get("production_date"))
        log("lot dates: Mfg %s, Expiry %s (+%d days)" % (dates[0], dates[1], WIP_EXPIRY_DAYS))
        res.update(set_qty_wip(FD, w, row.get("qty"), out_dir, log, dates=dates, cells=cells))
        res["overhead"] = set_overhead(FD, w, log)
        uc = FD.click_unitcost(w, out_dir, log)
        res["unitcost"] = uc
        why = cost_problem(uc.get("extra_fields"), uc.get("line"))
        if not why:
            no_lot_window = "lot_window" in res and res["lot_window"] is None
            why = FD.pre_post_problem(uc.get("line") or {}, res.get("lot_save"), row.get("qty"), no_lot_window=no_lot_window)
        if why:
            raise Stop("NOT posted: %s" % why)
        FD.line_one_empty = blank_reader(FD, log)
        res["post"] = FD.post_receipt(w, out_dir, log, True, batch=row.get("batch") or 1)
        doc = rfp_doc(res["post"].get("doc"))
        rng = res["post"].get("doc_range")
        if not doc and rng and rng[1] == rng[2]:
            doc = rfp_doc(FD.range_text(rng))   # only one number possible
        if not doc and rng:
            # 2026-12-12 DASH-WIP-189: PACT saved it while other users posted (new draft 10731, ours one
            # of 10726-10730). Saved = done; the watcher fills in the number from PACT's RFP list.
            raise PostedUnsure(FD.range_text(rng))
        if not doc:
            raise Stop("POSTED? check PACT: no RFP number read after Post (%s)" % json.dumps(rng))
        res.update(ok=True, status="posted", saved=True, doc=doc)
        return res
    finally:
        try:
            if w is not None:
                if D.dialogs(w):
                    lines = D.ocr_rect(D.dialogs(w)[0].rectangle())
                    c = D.find_text(lines, r"Close|Cancel")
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


class DesktopPact:
    """wip_agent.process() talks to PACT through this (find_by_ref / create / edit)."""

    def __init__(self, out_dir, log):
        self.out_dir, self.log, self.page = out_dir, log, None

    def find_by_ref(self, ref):
        return None   # like the office robot: duplicates are stopped by pact_doc + hand_entered()

    def create(self, row):
        return run_pact(row, "save", self.out_dir, self.log)["doc"]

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


def report_path(ref, stamp):
    """Pure, tested. Storage folder (bucket fg-robot) for one WIP run's report: only WIP refs."""
    return "_robot/wip/runs/%s-%s" % (valid_ref(ref), re.sub(r"[^0-9-]", "", str(stamp)) or "0")


def upload_run(A, ref, res, out_dir, log):
    """Best effort (never changes the result): result.json + every screenshot of the run, shrunk, to
    fg-robot/_robot/wip/runs/<ref>-<stamp>/ so the run can be checked without the box."""
    import urllib.request
    try:
        folder = report_path(ref, "-".join(os.path.basename(out_dir).rsplit("-", 2)[1:]))

        def put(name, data, ctype):
            req = urllib.request.Request("%s/storage/v1/object/fg-robot/%s/%s" % (A.js.SB_URL, folder, name),
                                         data=data, method="POST",
                                         headers={"apikey": A.js.SB_KEY, "Authorization": "Bearer " + A.js.SB_KEY,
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
    """Test run (no save): nothing claimed, queue untouched, stops at Link Info (Close, nothing written)."""
    out_dir, log, notes = new_run_dir(ref)
    res = {"ok": False, "mode": "check", "saved": False, "ref": ref}
    A = None
    try:
        A = agent()
        row = valid_row(load_row(A, ref))
        log("TEST RUN (no save) %s: %s batch %s qty %s, lot dates %s" % (
            ref, row["job_name"], row["batch"], row["qty"], "/".join(lot_dates(row["production_date"]))))
        res.update(run_pact(row, "check", out_dir, log))
    except Stop as e:
        res["error"] = str(e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
    if A is not None:
        res["log"] = notes[-60:]
        upload_run(A, ref, res, out_dir, log)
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
        try:
            status, note, doc, qty = A.process(held, DesktopPact(out_dir, log))
        except PostedUnsure as e:
            note = unsure_note(e)
            log(note)
            A.finish(held, "done", note, None, held.get("qty"))
            res.update(ok=True, status="done", saved=True, doc=None, doc_range=str(e), note=note)
        else:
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
    if A is not None and held is not None:
        res["log"] = notes[-60:]
        upload_run(A, ref, res, out_dir, log)
    return finish_run(res, notes, out_dir)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    ap.add_argument("--save", action="store_true")
    a = ap.parse_args(argv)
    return save_main(a.ref) if a.save else test_main(a.ref)


if __name__ == "__main__":
    sys.exit(main())
