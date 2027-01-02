"""FG robot for the PACT DESKTOP app (owner 2026-12-08: "I want the FG robot to work through the
PACT desktop app instead" ... "Build the FG robot steps for the desktop app in TEST MODE only").

TEST MODE ONLY. This program never saves anything in PACT:
  * It never presses Post, Submit, Approve, Save, Save & Barcode, Delete, Add Rows or Ok.
    (One exception: the Ok of PACT's "Search" window, which only confirms the Pending List pick.)
    In Link Info, "Add Rows" / "Ok" is where PACT creates the FG lot record (SetQuickBatch, a real
    write), so the run ends there: it picks the stage + item, takes a screenshot and presses Close.
  * It only READS the FG queue (fg_pact_queue): it never claims a row or writes a status back, so
    the Chrome FG robot (run-fg-local.bat, wip_agent.py) is not affected.
  * At the end it closes its own FG Receipt draft with the tab's X (PACT asks nothing; unsaved).

Steps (mapped by hand on sukhna-dev-desktop 2026-12-08, PACT.VIEW 28.5.2, carahul):
  1. PACT window (signed in by the owner) -> PRODUCTION ribbon -> "Receipts From Production - WIP"
     drop-down -> "FG Receipt from Production" -> new [Draft] tab.
  2. Pending List (typeslst, oldest first, virtualised) -> scroll up from the bottom until the
     challan's job name shows -> click its tick box -> PACT opens "Link Info".
  3. Link Info has no automation children: read by Windows OCR. Try every Stage, read the rows,
     pick the ONE stage whose only row is an FG code (same rule as pickFgStage in wip_post.js),
     tick that row.  -> screenshot -> Close (NOT Add Rows / Ok).
  4. Close the draft tab.

SAVE STEPS (owner 2026-12-08 "build the save steps in desktop robot"): --save posts ONE challan and
only when the arm file (C:\\pact-fg\\ARM_FG_DESKTOP) exists. Order: claim the queue row (pending ->
processing) -> skip if the batch was entered by hand -> FG rate must be > 0 and near its last PACT
rate (fg-last-rates.json) -> Batch Allocation, Narration "Entered by AI - <ref>", Qty -> lot window:
dates, Save & Add, lot Quantity, Save -> rate again -> Draft check -> Post once -> read the FGRN
number -> queue row done / failed ("POSTED? check PACT" if Post was pressed but no number read).
--check-save walks the same steps, finds every button and presses none of them.

Run (inside the Administrator desktop session):
  python fg_desktop.py --ref DASH-FG-113        (one queue row, read only)
  python fg_desktop.py --job "<job name>"       (no queue read)
  python fg_desktop.py --ref DASH-FG-113 --check-save   (no-save check of the save steps)
  python fg_desktop.py --ref DASH-FG-113 --save         (REAL post; arm file needed)
Output: one JSON line on stdout and in C:\\pact-fg\\desktop-shots\\<stamp>\\result.json.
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
import desk_lib as D  # noqa: E402

# Buttons this robot must never press (checked again in press()).
FORBIDDEN = re.compile(r"^(post|post\s*&\s*print|submit|submit\s*&\s*print|approve|save|save\s*&.*|delete|add\s*rows|ok|0k|revise)$", re.I)
PAST_LINK_INFO = False   # set by --past-link-info (owner 2026-12-08 "Yes, build next steps")
FG_CODE = re.compile(r"^FGO?\d{3,}$", re.I)
# 2026-12-12 WIP robot (wip_desktop.py) drives the same form layout: it sets these for its own form.
# FG runs keep the defaults below.
FORM = {"title": "FG Receipt from Production", "menu": "FG Receipt from Production"}

# Owner 2026-12-15 ("all in dashboard are approved, you just need to do entry and give print out; you not
# need to check and read anything"): FG check / save runs skip the slow UIA reads of PACT (line 1 three
# times, Doc No boxes, cost boxes, the rate check, the packing Var Qty grid) and find boxes by one OCR of
# the form instead. FG only: run_pact sets FAST; the WIP / Secondary robots import this file and keep
# FAST = False. The file fg-fast.off next to this script turns it off on a box (old steps, no update).
FAST = False
FAST_OFF_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fg-fast.off")
FAST_NARRATION = "Created by AI"   # owner 2026-12-15: narration = "Created by AI" only, pasted


def _digits(t):
    """'FG0061' / 'FGO061' (OCR O for 0) / 'FN0061' -> '0061'."""
    t = str(t or "").strip().upper()
    return re.sub(r"\D", "", t[2:].replace("O", "0") if t[:2] in ("FG", "FN") else t)


def qty_cell_at(lines, code):
    """Pure, tested. OCR of the FG form + the item code (Link Info) -> (x, y) of line 1's Qty cell:
    x = the grid's "Qty" column header (on the header row with Units / JobSize), y = the first row below
    it that shows the item code. None when either is not read."""
    words = [wd for l in lines or [] for wd in l["words"]]
    hy = [wd["y"] for wd in words if wd["text"].strip() in ("Units", "JobSize")]
    heads = [wd for wd in words if wd["text"].strip() == "Qty" and any(abs(wd["y"] - y) <= 6 for y in hy)]
    want = _digits(code)
    if len(heads) != 1 or not want:
        return None
    h = heads[0]
    rows = [wd for wd in words if wd["y"] > h["y"] + 8 and wd["y"] < h["y"] + 70
            and re.fullmatch(r"F[GN]O?\d{3,}", wd["text"].strip(), re.I) and _digits(wd["text"]) == want]
    if not rows:
        return None
    r = min(rows, key=lambda wd: wd["y"])
    return int(h["x"] + h["w"] / 2), int(r["y"] + r["h"] / 2)


def doc_state_from(lines):
    """Pure, tested. OCR of the form's top part -> {"prefix", "no", "badge"} (Draft / Posted / Approved)."""
    m = doc_no_in(" | ".join(l["text"] for l in lines or []))
    badge = ""
    for l in lines or []:
        b = (re.search(r"\[\s*(Draft|Posted|Approved)\s*\]", l["text"], re.I)
             or re.fullmatch(r"\s*\[?\s*(Draft|Posted|Approved)\s*\]?\s*", l["text"], re.I))
        if b:
            badge = b.group(1).title()
            break
    return {"prefix": m[0] if m else "", "no": m[1] if m else "", "badge": badge}


def post_from_words(words):
    """Pure, tested. OCR words of the form toolbar -> (x, y) of the Post icon, or None. The toolbar reads
    Barcode | Save & Barcode | New | Post | Delete | Post & Print: the Post wanted is left of Delete."""
    posts = [wd for wd in words if wd["text"].strip() == "Post"]
    dels = [wd for wd in words if wd["text"].strip() == "Delete"]
    def amp(wd):
        return any(o is not wd and 0 < o["x"] - (wd["x"] + wd["w"]) < 25 and abs(o["y"] - wd["y"]) < 6
                   and o["text"].strip().startswith("&") for o in words)
    posts = [wd for wd in posts if not amp(wd)]
    if dels:
        posts = [wd for wd in posts if any(abs(d["y"] - wd["y"]) < 8 and 0 < d["x"] - wd["x"] < 150 for d in dels)]
    if len(posts) != 1:
        return None
    return wd_center_icon(posts[0])


def new_from_words(words):
    """Pure, tested. OCR words of the form toolbar -> (x, y) of the "New" icon (just left of Post), or None."""
    posts = [wd for wd in words if wd["text"].strip() == "Post"]
    news = [wd for wd in words if wd["text"].strip() == "New"
            and any(abs(p["y"] - wd["y"]) < 8 and 0 < p["x"] - wd["x"] < 120 for p in posts)]
    return wd_center_icon(news[0]) if len(news) == 1 else None


def wd_center_icon(wd):
    return int(wd["x"] + wd["w"] / 2), int(wd["y"] - 20)   # the icon sits above its label


def form_is_blank(lines):
    """Pure, tested. OCR of the FG form -> True when it is a Draft and no FG item shows below the lines
    grid header (a blank draft that the next challan can use)."""
    st = doc_state_from(lines)
    words = [wd for l in lines or [] for wd in l["words"]]
    hy = [wd["y"] for wd in words if wd["text"].strip() in ("JobSize", "Units")]
    if not st["badge"].startswith("Draft") or not hy:
        return False
    y0 = min(hy)
    return not any(re.fullmatch(r"F[GN]O?\d{3,}", wd["text"].strip(), re.I) and wd["y"] > y0 + 8 for wd in words)


def product_name(job_name):
    """Pure, tested. 'SPINACH CORN KEBAB (40 GMS/480 GMS)  - SUKHNA FOODS  12-12-2026 Batch - 2' ->
    'Spinach Corn Kebab (40 Gms/480 Gms)' (the slip's product line when line 1 is not read)."""
    s = re.sub(r"(\s+\d+\s*-?\s*batch)?\s+\d{1,2}-\d{1,2}-\d{4}.*$", "", str(job_name or ""), flags=re.I).strip()
    parts = re.split(r"\s+-\s+", s)
    # 2026-12-16 DASH-FG-311: "ALOO SAMOSA - APNI MANDI (125 GMS/500 GMS)" was cut to "Aloo Samosa" (no net
    # weight): keep the parts up to the one with the pack size in brackets; no brackets = the whole name
    n = next((i for i, p in enumerate(parts) if re.search(r"\(\s*\d", p)), len(parts) - 1)
    return " - ".join(p.strip() for p in parts[:n + 1]).title()


def own_receipt_problem(line, want):
    """Pure, tested. Line 1 of a posted receipt (UIA {header: text}) against what this run posted
    {"code", "lot", "qty"}: None when it is ours, else the reason."""
    code = str((line or {}).get("Product Code") or "").strip().upper()
    # PACT writes some codes with the letter O ("FGO668", DASH-FG-315): compared as lots are (O = 0, I/L = 1)
    if not code or lot_key(code) != lot_key(want.get("code")):
        return "item is %r, not %s" % (code, want.get("code"))
    if want.get("any_lot"):
        # owner 2026-12-22 (Reprint for a receipt entered by hand in PACT): its lot is not known to the dashboard,
        # so the receipt is matched by its number (never walked past), its item and its quantity
        try:
            q = float(str((line or {}).get("Qty") or "").replace(",", ""))
        except ValueError:
            return "line 1 Qty %r is not a number" % (line or {}).get("Qty")
        return None if abs(q - float(want.get("qty"))) <= 1e-6 else "line 1 Qty is %g, not %g" % (q, float(want.get("qty")))
    return lot_on_line(line, want.get("lot"), want.get("qty"))


def unit_of(words):
    """Pure, tested. Link Info row words -> the unit (last word made of letters only, e.g. 'Container')."""
    return next((t for t in reversed([str(x).strip() for x in words or []]) if re.fullmatch(r"[A-Za-z]{2,}", t)), "")
LOWER_ROW_RE = r"FGO?\d{3,}"   # a Link Info lower-grid row after Add Rows


class Stop(Exception):
    pass


def find_pact(out_dir=None, log=None):
    """PACT's main window, or Stop with what Windows says about PACT (2026-12-21: after PACT froze on the box
    a run only said "timed out"). Read only: on a miss it asks Windows and keeps one picture of the screen."""
    try:
        return D.pact_window()
    except Exception:
        import pact_explore as PX
        why = PX.pact_state()
        if out_dir:
            try:
                D.shot(os.path.join(out_dir, "0-no-pact.jpg"))
            except Exception as e:
                if log:
                    log("no picture of the screen: %s" % (str(e)[:120],))
        raise Stop("PACT's main screen was not found on the robot box; nothing was done in PACT. " + why)


# ---------------------------------------------------------------- pure helpers (tested)
def pick_fg_stage(by_stage):
    """by_stage = {"Stage 1": [["WP0047", ...words], ...], ...} -> the one stage whose only row has an FG code."""
    fg = [k for k, rows in by_stage.items() if len(rows) == 1 and rows[0] and FG_CODE.match(rows[0][0])]
    if len(fg) != 1:
        raise Stop("Link Info: %d stages with one FG item (expected 1): %s" % (len(fg), json.dumps(by_stage)[:300]))
    return fg[0]


STAGE_PICK = pick_fg_stage   # Link Info stage rule (the WIP robot sets its own)


def grid_rows(lines, top, bottom, code_x_min, code_x_max):
    """Group OCR lines of the Link Info upper grid into rows: each row starts with a product code
    in the Product Code column. Returns [[code, ...other words in that row]]."""
    rows = []
    for l in lines:
        cy = l["y"] + l["h"] / 2
        if not (top < cy < bottom):
            continue
        for wd in l["words"]:
            if code_x_min <= wd["x"] <= code_x_max and re.match(r"^[A-Z]{2}O?\d{3,}$", wd["text"].strip(), re.I):
                row = [wd["text"].strip().upper()]
                for l2 in lines:
                    if abs((l2["y"] + l2["h"] / 2) - cy) < 7:
                        row += [w2["text"] for w2 in l2["words"] if w2 is not wd]
                rows.append({"y": cy, "words": row})
    rows.sort(key=lambda r: r["y"])
    return rows


def press(x, y, label):
    """Every writing button goes through here. In test mode they are all refused. In a SAVE run
    (--save + arm file, owner 2026-12-08 "build the save steps in desktop robot") only the buttons
    of one FG receipt are allowed, each a fixed number of times: lot Save & Add, lot Save, Post,
    and the Ok of PACT's answer. Delete / Revise / Submit / Approve are never allowed."""
    k = re.sub(r"\s+", " ", str(label or "").strip().lower())
    if FORBIDDEN.match(k):
        if not (ARMED and ALLOWED.get(k, 0) > 0):
            raise Stop("refusing to press %r (%s)" % (label, "already pressed" if ARMED and k in ALLOWED else "test mode"))
        ALLOWED[k] -= 1
    D.click(x, y)


# ---------------------------------------------------------------- save-run helpers (pure, tested)
ARMED = False            # True only with --save AND the arm file (ARM_FILE) present
ARM_FILE = os.environ.get("FG_DESK_ARM_FILE", os.path.join(HERE, "ARM_FG_DESKTOP"))
ALLOWED = {}             # label -> presses left, set by arm()
# 2026-12-11 DASH-FG-154 (Whole Wheat Roti, alias F2B042): an item alias can have a digit inside its
# letter prefix (F1B041, F2B042) -> the prefix is a letter then letters/digits (shortest match first)
LOT_RE = re.compile(r"([A-Z][A-Z0-9]{0,5}?)([0-9OCDQIL|]{1,8})/([0-9OCDQIL|]{6,10})")


def arm():
    global ARMED
    ARMED = True
    ALLOWED.clear()
    ALLOWED.update({"save & add": 1, "save": 1, "post": 2, "ok": 3})


SAMPLE = {}   # --sample-draft only: {"device", "layout", "count"} of the draft sample test


def arm_sample():
    """Draft sample test (owner 2026-12-28 "Yes, run the test"): only the lot window's own two buttons and the
    Ok of a PACT message. "post" is not in the list, so press() refuses Post: the receipt cannot be saved."""
    global ARMED
    ARMED = True
    ALLOWED.clear()
    ALLOWED.update({"save & add": 1, "save": 1, "ok": 2})


def lot_norm(s):
    """Pure, tested. OCR of an FG lot number (FN0069/05122601) -> normalised text, else None.
    O/C/D/Q and I/L in the number parts are read as 0 and 1 (run 2026-12-08 12:24: OCR showed
    "FGC1158/081226C1"); the letter prefix is kept."""
    m = LOT_RE.fullmatch(re.sub(r"\s+", "", str(s or "").upper()))
    if not m:
        return None
    fix = str.maketrans("OCDQIL|", "0000111")
    return "%s%s/%s" % (m.group(1), m.group(2).translate(fix), m.group(3).translate(fix))


_LOT_LOOK = str.maketrans("OQDCIL|ZSB", "0000111258")


def lot_by_alias(texts, alias):
    """Pure, tested. 2026-12-12 DASH-FG-198 (Whole Wheat Roti): OCR read PACT's lot F2B042/12122601
    as "28042/12122601" (F dropped, B read as 8), so lot_norm found no lot and the run stopped.
    texts = OCR words/lines above the lot grid, alias = line 1 "Product Alias Code" (UIA, exact).
    A text "<prefix>/<8 digits>" whose prefix is the alias (look-alike letters/digits equal, at most
    the first character missing) gives alias + "/" + digits. None unless every such read agrees.
    PACT's own Save & Add makes the lot; line 1 BatchNo is checked against it after the window."""
    a = re.sub(r"\s+", "", str(alias or "")).upper()
    if not re.fullmatch(r"[A-Z0-9]{3,8}", a):
        return None
    ca = a.translate(_LOT_LOOK)
    found = set()
    for t in texts or []:
        for m in re.finditer(r"([A-Z0-9|]{2,9})/([0-9OCDQIL|]{8})(?![0-9])", re.sub(r"\s+", "", str(t or "")).upper()):
            cp = m.group(1).translate(_LOT_LOOK)
            if cp == ca or (len(ca) - len(cp) == 1 and ca.endswith(cp)) or (len(cp) - len(ca) == 1 and cp.endswith(ca)):
                found.add(m.group(2).translate(str.maketrans("OCDQIL|", "0000111")))
    return "%s/%s" % (a, found.pop()) if len(found) == 1 else None


ALIAS_FILE = os.path.join(HERE, "alias-cache.json")   # item code -> line 1 Product Alias Code (exact UIA reads)
RUN_ITEM = None   # the FG item code of this run (from Link Info), for the alias cache


def alias_cached(code, path=None):
    """Owner 2026-12-16 "make it faster": an item's Product Alias Code never changes, so the exact alias read
    once (UIA, ~30 s) is kept per item code and used next time. Only a hint: lot_by_alias must still find it
    on the lot window's own text, else the slow read runs as before."""
    try:
        return (json.load(open(path or ALIAS_FILE, encoding="utf-8")) or {}).get(str(code or "").strip().upper())
    except (OSError, ValueError):
        return None


def alias_remember(code, alias, path=None):
    code, alias = str(code or "").strip().upper(), str(alias or "").strip().upper()
    if not code or not re.fullmatch(r"[A-Z0-9]{3,8}", alias):
        return
    try:
        try:
            d = json.load(open(path or ALIAS_FILE, encoding="utf-8")) or {}
        except (OSError, ValueError):
            d = {}
        if d.get(code) != alias:
            d[code] = alias
            json.dump(d, open(path or ALIAS_FILE, "w", encoding="utf-8"), indent=1, sort_keys=True)
    except OSError:
        pass


def lot_key(s):
    """Pure, tested. Lot number for comparing an OCR read with PACT's own text: I / L / | read as 1
    and O as 0 everywhere, prefix included. 12:04 run: the item alias is F1B041 (digit 1), OCR of
    the lot window read FIB041; line 1 (UIA, exact) shows F1B041/09122601."""
    return re.sub(r"\s+", "", str(s or "").upper()).translate(str.maketrans("IL|O", "1110"))


def lot_same(a, b):
    """Pure, tested. 2026-12-28 DASH-FG-975 (Veg. Spring Roll, alias FNO586): the screen read the same lot
    as FNOS86/28122601 in the Batch Number box and as FN0586/28122601 in the grid, so the run stopped
    with the lot window open. Two reads are the same lot when they are equal once look-alike characters
    are read alike (O Q D C = 0, I L | = 1, Z = 2, S = 5, B = 8), prefix included. The date and the
    running number are digits and are not touched, so another day's lot never matches."""
    ka, kb = (re.sub(r"\s+", "", str(x or "").upper()).translate(_LOT_LOOK) for x in (a, b))
    return "/" in ka and ka == kb


def lot_better(a, b):
    """Pure, tested. Of two reads of the same lot (lot_same): the one with fewer letters, `a` when equal.
    An FG lot is a short letter prefix and digits, so a letter where a digit stands (S for 5) is the
    wrong read."""
    return min((str(a), str(b)), key=lambda s: sum(ch.isalpha() for ch in s))


def lot_loose(s):
    """Pure, tested. 2026-12-28 DASH-FG-1001 (Mappas Curry, alias FNO1168): an OCR word that looks like an FG lot
    ("<item alias>/<8 date digits>") but is refused by lot_norm because a digit of the alias was read as a letter
    outside its look-alike list (8 as B, 5 as S). -> "<prefix as read>/<8 digits>", else None. Only used to SEE the
    lots of the item's own list when lot_norm sees none; such a read is taken as our lot only by lot_by_item."""
    m = re.fullmatch(r"([A-Z][A-Z0-9|]{2,8})/([0-9OCDQIL|]{8})", re.sub(r"\s+", "", str(s or "").upper()))
    return "%s/%s" % (m.group(1), m.group(2).translate(str.maketrans("OCDQIL|", "0000111"))) if m else None


def lot_seen(s):
    """Pure, tested. A lot as lot_norm reads it, else as lot_loose reads it, else None."""
    return lot_norm(s) or lot_loose(s)


def lot_date_part(s):
    """Pure, tested. 'FN0586/28122601' -> '28122601' (look-alike letters read as digits); '' when it is not digits."""
    t = re.sub(r"\s+", "", str(s or "").upper())
    d = t.split("/", 1)[1].translate(_LOT_LOOK) if "/" in t else ""
    return d if re.fullmatch(r"\d{6,10}", d) else ""


def lot_by_item(listed, box, alias):
    """Pure, tested. Reuse of the day's existing lot (PACT said "Duplicate batch number" and the lot was picked from
    the item's own list): the grid row `listed` and the Batch Number box `box` were read differently, and not only
    by look-alike characters (DASH-FG-1001: the box read FN01163 for PACT's FNO1168, an 8 read as 3). The row is
    our lot when (1) its date part is the box's date part, digit for digit, so it is today's lot and not an older
    one, and (2) its prefix is the item's own alias as PACT shows it on line 1 (exact text; lot_by_alias).
    -> the lot, written like every lot here (lot_norm); None = not proven, and the run stops as before."""
    d = lot_date_part(listed)
    if not d or d != lot_date_part(box):
        return None
    exact = lot_by_alias([listed], alias)
    return (lot_norm(exact) or exact) if exact else None


def lot_on_line(line, lot, qty):
    """Pure, tested. FG line 1 (UIA {header: text}) after PACT closed the lot window: None when its
    BatchNo is `lot` and its Qty is the challan qty, else the reason (text) it is not."""
    line = line or {}
    got = lot_norm(line.get("BatchNo")) or str(line.get("BatchNo") or "").strip()
    if got != lot and lot_key(got) != lot_key(lot) and not lot_same(got, lot):
        return "line 1 BatchNo is %r, not %s" % (line.get("BatchNo"), lot)
    try:
        q = float(str(line.get("Qty") or "").replace(",", ""))
    except ValueError:
        return "line 1 Qty %r is not a number" % line.get("Qty")
    if abs(q - float(qty)) > 1e-6:
        return "line 1 Qty is %g, not the challan qty %g" % (q, float(qty))
    return None


def pre_post_problem(line, lot_res, qty, no_lot_window=False):
    """Pure, tested. Last check before Post (2026-12-09 10:40 run: Qty typing did not take, line 1
    still said 143 for a 2 Pkt challan, no lot window, and Post was pressed). None only when
    line 1 Qty is exactly the challan qty AND this run saved a lot for it (and line 1's BatchNo, when
    shown, is that lot); else the reason. Post is never pressed on a reason."""
    line = line or {}
    try:
        q = float(str(line.get("Qty") or "").replace(",", ""))
    except ValueError:
        return "line 1 Qty %r is not a number" % line.get("Qty")
    if abs(q - float(qty)) > 1e-6:
        return "line 1 Qty is %g, not the challan qty %g" % (q, float(qty))
    lot = (lot_res or {}).get("lot")
    if no_lot_window and not lot_res:
        # owner 2026-12-09 "Yes, post anyway": PACT opened no lot window at all for this line
        # (Veg Galouti FG0154, qty = whole job balance); Post with the right Qty is allowed.
        return None
    if not ((lot_res or {}).get("saved") and lot):
        return "no lot was set for line 1 in this run"
    if str(line.get("BatchNo") or "").strip():
        why = lot_on_line(line, lot, qty)
        if why:
            return why
    return None


def added_counts(text):
    """Pure, tested. 'Added: Batch Numbers 0 of 10' (OCR) -> (0.0, 10.0), else None."""
    fix = str.maketrans("OoIl|", "00111")
    m = re.search(r"Batch\s*Numbers?\s*([0-9OoIl|.,]+)\s*of\s*([0-9OoIl|.,]+)", str(text or ""), re.I)
    if not m:
        return None
    try:
        return tuple(float(g.translate(fix).replace(",", "").rstrip(".")) for g in m.groups())
    except ValueError:
        return None


def num(s):
    try:
        v = float(str(s).replace(",", "").strip())
    except (TypeError, ValueError):
        return None
    return v if v == v and v not in (float("inf"), float("-inf")) else None


def rate_check(code, unit_price, rates):
    """Pure, tested. FG line UnitPrice (PACT's own cost) must be > 0, else Stop (nothing saved).
    Owner 2026-12-09 ("minimise the time"): PACT's rate is accepted like a person entering by hand
    would; the old 0.2x..5x band against fg-last-rates.json stopped a good rate (Paprika 28.76 vs a
    bogus last rate 1.0), so a jump is only reported by rate_note(), never a stop."""
    p = num(unit_price)
    if p is None or p <= 0:
        raise Stop("FG line rate is %r for %s: PACT has no cost yet (material issue posted?); nothing saved" % (unit_price, code))
    return p


def rate_note(code, p, rates):
    """Pure, tested. One log line comparing the rate with the item's last PACT rate (info only)."""
    ref = (rates or {}).get(str(code or "").strip())
    last = num((ref or {}).get("last"))
    if not last or last <= 0:
        return "FG rate %s for %s (no past PACT rate to compare)" % (p, code)
    tag = "within" if 0.2 * last <= p <= 5 * last else "OUTSIDE (info only)"
    return "FG rate %s for %s is %s the band of its last PACT rate %s (%s)" % (p, code, tag, last, (ref or {}).get("doc") or "?")


def doc_from_text(text):
    """Pure, tested. PACT's answer 'Saved as FGRN-26-27/8423 [Posted]' -> 'FGRN-26-27/8423'
    ('26-27/8423' when the prefix letters are not read). Else None."""
    m = re.search(r"\b(?:([A-Z]{2,6})\s*-\s*)?(\d{2}\s*-\s*\d{2}\s*/\s*\d{3,7})\b", str(text or ""))
    if not m:
        return None
    no = re.sub(r"\s+", "", m.group(2))
    return (m.group(1) + "-" + no) if m.group(1) else no


def narration_text(ref):
    return "Entered by AI - %s" % ref


# ---------------------------------------------------------------- queue (read only)
def queue_row(ref):
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    import jobs_sync as js  # existing helper on the desktop (C:\pact-fg); reads the env file itself
    rows = js.sb("GET", "fg_pact_queue?select=id,ref,job_name,batch,qty,production_date,status&ref=eq.%s" % ref) or []
    if not rows:
        raise Stop("queue row %s not found" % ref)
    return rows[0]


def job_code(job_name):
    """PACT job code (A003711) for the job name, from pact_jobs_cache (read only). Exactly one or stop."""
    from urllib.parse import quote
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    import jobs_sync as js
    rows = js.sb("GET", "pact_jobs_cache?select=job_code,name&name=ilike.%s" % quote(job_name.strip(), safe="")) or []
    codes = sorted({r["job_code"] for r in rows if D.norm(r.get("name")) == D.norm(job_name)})
    if len(codes) != 1:
        raise Stop("job code for %r: %d found %s (expected 1)" % (job_name, len(codes), codes))
    return codes[0]


NAME_LIKE = 0.85


def name_like(job, shown):
    """Pure, tested. As sp_desktop.name_like (2026-12-16 DASH-FG-318: OCR read "ALOO SABJI" as "ALOO SABA"
    and the run stopped): 1.0 when the first 10 letters are equal, else how alike the first letters are
    (0..1); another product (Aloo Samosa for Aloo Sabji: 0.71) stays under NAME_LIKE."""
    import difflib
    key = lambda s: re.sub(r"[^A-Z0-9]", "", str(s or "").upper()).translate(str.maketrans("OIL", "011"))
    want, got = key(job), key(re.split(r"\.{2,}|\u2026", str(shown or ""))[0])
    if want and want[:10] == got[:10]:
        return 1.0
    n = min(len(want), len(got), 24)
    # the first 4 letters must agree, letters the reader mixes up counted as one (2026-12-22: "GAJAR
    # HALWA" read as "CAJAR HALWA" stopped the run); the 85% likeness below still has to hold
    look = str.maketrans("CDQB", "G008")
    if n < 8 or want[:4].translate(look) != got[:4].translate(look):
        return 0.0
    score = round(difflib.SequenceMatcher(None, want[:n], got[:n]).ratio(), 3)
    # 2026-12-22 DASH-FG (Dal Tadka): the first 24 letters ran past a short name into text that always differs
    # (job "... 22-12-2026 Batch - 1" vs Search row "... 22-12-2026 22/Dec/2026"), so one misread letter
    # ("DAL TAD" for "DAL TADKA") gave 75%. Also compare the product name part alone (up to its date); when the
    # row's name is cut off by PACT ("..."), only as far as the row shows it.
    date = re.compile(r"\d{1,2}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{2,4}|\d{1,2}\s*/\s*[A-Za-z]{3}\s*/")
    raw = str(shown or "")
    cut = bool(re.search(r"\.{2,}|\u2026", raw))
    wn = key(date.split(str(job or ""))[0])
    gn = key(date.split(re.split(r"\.{2,}|\u2026", raw)[0])[0])
    if cut:
        wn = wn[:len(gn)]
    if len(wn) >= 6 and len(gn) >= 6:
        score = max(score, round(difflib.SequenceMatcher(None, wn, gn).ratio(), 3))
    return score


JOB_CODE_LOOK = str.maketrans("OQDIL|SBZ", "000111582")


def job_code_key(text):
    """Pure, tested. 2026-12-30 DASH-FG-1166 / 1174 (Hazelnut Coffee, A004464): the Search row was on the screen
    but its code was not matched. A job code as the screen reader may return it, with the characters it mixes up
    (O/Q/D for 0, I/L/| for 1, S for 5, B for 8, Z for 2) counted as one: "AOO4464" -> "A004464"."""
    return re.sub(r"[^A-Z0-9]", "", str(text or "").upper()).translate(JOB_CODE_LOOK)


def code_words(line):
    """Pure, tested. The words of one OCR line that may hold the job code: each word, and each two neighbouring
    words joined (the reader can split "A004464" into "A00 4464"). -> [(word box, text)]."""
    ws = line["words"]
    out = [(wd, wd["text"]) for wd in ws]
    for a, b in zip(ws, ws[1:]):
        if b["x"] - (a["x"] + a["w"]) < max(a["h"], b["h"]):   # close together: one cell, not two columns
            out.append(({"text": a["text"] + b["text"], "x": a["x"], "y": min(a["y"], b["y"]),
                         "w": b["x"] + b["w"] - a["x"], "h": max(a["h"], b["h"])}, a["text"] + b["text"]))
    return out


NAME_EMPTY = "name '' does not start like the job"


def name_strip_box(wd, R):
    """Pure, tested. 2 Jan 2027 DASH-FG-1507 (Zepto That Brown Girl, A004564): the Search row's code was read but
    NO word of its Name (whole-window read, 3 runs). The screen box to read again alone: the same row, from just
    right of the code to the window's right edge, one row high (left, top, right, bottom)."""
    h = max(float(wd["h"]), 10.0)
    return (int(wd["x"] + wd["w"] + 4), int(wd["y"] - 0.8 * h), int(R.right - 8), int(wd["y"] + 1.8 * h))


def name_from_strip(strip, wd):
    """Pure, tested. The words of the enlarged strip read on the code's row (centre within one row height),
    left to right, as one name. Words of the rows above / below are not taken."""
    cy, h = wd["y"] + wd["h"] / 2, max(float(wd["h"]), 10.0)
    ws = [x for l in strip for x in l["words"] if abs(x["y"] + x["h"] / 2 - cy) < h and x["x"] > wd["x"] + wd["w"]]
    return " ".join(x["text"] for x in sorted(ws, key=lambda x: x["x"]))


def search_hit(lines, code, job, header_y, name_again=None):
    """Pure, tested. OCR lines of PACT's Search window -> the one row whose Code is `code` and whose
    (cut-off) Name starts like the job name. Returns the code word box or raises Stop.
    name_again(wd) -> text: only when NO word of the Name was read (2 Jan 2027 DASH-FG-1507), the Name read again
    alone; the same name check decides. A name that was read and differs stops as before."""
    hits = []
    want = job_code_key(code)
    for l in lines:
        if l["y"] <= header_y:
            continue
        for wd, text in code_words(l):
            if want and job_code_key(text) == want:
                # OCR returns each grid column as its own line: collect the words on the same
                # screen row to the right of the code (run 2026-12-08 10:33: name came back empty)
                cy = wd["y"] + wd["h"] / 2
                right = sorted((x for l2 in lines for x in l2["words"]
                                if abs(x["y"] + x["h"] / 2 - cy) < 7 and x["x"] > wd["x"] + wd["w"]), key=lambda x: x["x"])
                hits.append((wd, " ".join(x["text"] for x in right)))
    if len(hits) != 1:
        raise Stop("Search shows %d rows with code %s (expected 1)" % (len(hits), code))
    wd, name = hits[0]
    if not name.strip() and name_again is not None:
        name = name_again(wd) or ""
        NAME_AGAIN.append(name)
    if name_like(D.norm(job), D.norm(name)) < NAME_LIKE:   # OCR reads "AI" as "A1", "O" as "0"
        raise Stop("Search row %s name %r does not start like the job %r" % (code, name, job))
    return wd


NAME_AGAIN = []   # what the Name read again gave in this run (log only)


def batch_key(text):
    """Pure, tested. OCR text of a Batch Allocation row -> "BATCH <n>" with OCR digit mistakes
    fixed in the number part ("Batch I" = Batch 1, "Batch II" = Batch 11, 11:15 run). Else None."""
    m = re.fullmatch(r"\s*batch\s*([0-9IiLlOo|]+)\s*\.?\s*", str(text or ""), re.I)
    if not m:
        return None
    return "BATCH " + m.group(1).upper().translate(str.maketrans("ILO|", "1101"))


def batch_shown(shown, want):
    """Pure, tested. True when OCR text of the Batch Allocation box shows exactly `want` ("Batch N").
    "Batch 1" must not pass as "Batch 10"; OCR reads of "Batch" as "patch"/"8atch" are accepted."""
    w = " ".join(str(want or "").upper().split())
    t = " ".join(str(shown or "").upper().split())
    if re.search(r"(?<![0-9A-Z])%s(?![0-9])" % re.escape(w), t):
        return True
    for x in re.findall(r"[BP8]ATCH\s*[0-9ILO|]+", t):
        if batch_key("B" + x[1:]) == w:
            return True
    return False


def qty_same(shown, q):
    """Pure, tested. True when the Qty cell already shows the qty to type (e.g. '104.0000' vs '104')."""
    try:
        return abs(float(str(shown).replace(",", "").strip()) - float(q)) < 1e-6
    except (TypeError, ValueError):
        return False


FG_EXPIRY_DAYS = 364   # owner 2026-12-09: all FG items, Expiry = Mfg + 364 days


def shelf_life(code, table):
    """Pure, tested. Days of shelf life for an FG product code from fg-shelf-life.json, else None
    (owner 2026-12-05: missing item = stop, never guess). Same rule as fgShelfLife in wip_post.js."""
    v = (table or {}).get(str(code or "").strip())
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 3650 else None


def lot_dates(iso_date, days):
    """Pure, tested. Challan production date (YYYY-MM-DD) + shelf life -> (Mfg, Expiry) as
    DD/MM/YYYY, the format PACT desktop shows (Doc Date 08/12/2026)."""
    import datetime as dt
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(iso_date or ""))
    if not m:
        raise Stop("challan production date %r is not a date" % iso_date)
    d = dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    f = lambda x: x.strftime("%d/%m/%Y")
    return f(d), f(d + dt.timedelta(days=int(days)))


def ist_today_iso(now=None):
    """Pure, tested. Owner 2026-12-30 ("FG entry day (IST)"): the FG lot's Manufactury Date is the day the receipt
    is entered in PACT, in India time. The robot boxes' clocks run on UTC, so the date is worked out from UTC + 5:30
    (never from the box's own date): 00:00-05:30 IST is already the new day."""
    import datetime as dt
    now = now or dt.datetime.now(dt.timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=dt.timezone.utc)
    return (now.astimezone(dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)).date().isoformat()


def lot_code_date(lot):
    """Pure, tested. The date PACT puts in an FG batch number '<FG code>/<DDMMYY><NN>' (FN0628/30122601 ->
    '30/12/2026'), look-alike characters of the screen reader fixed; None when the number has no such date."""
    tail = str(lot or "").strip().rstrip(".").split("/")[-1] if "/" in str(lot or "") else ""
    t = tail.translate(str.maketrans("OoQDIl|SB", "000011158"))
    m = re.fullmatch(r"(\d{2})(\d{2})(\d{2})\d{2}", t)
    if not m or not (1 <= int(m.group(1)) <= 31 and 1 <= int(m.group(2)) <= 12):
        return None
    return "%s/%s/20%s" % m.groups()


def date_shown(ocr_text, want):
    """Pure, tested. True when OCR of a date box shows `want` (DD/MM/YYYY). OCR digit slips
    (O->0, I/l->1) are fixed; separators may be read as '/', '-', '.' or dropped."""
    t = re.sub(r"[^0-9]", "", str(ocr_text or "").translate(str.maketrans("OoIl|", "00111")))
    return re.sub(r"[^0-9]", "", want) in t


def load_shelf_life():
    for p in (os.path.join(HERE, "fg-shelf-life.json"), os.path.join(os.path.dirname(HERE), "fg-shelf-life.json")):
        if os.path.exists(p):
            return json.load(open(p, encoding="utf-8"))
    raise Stop("fg-shelf-life.json not found next to the robot")


def wait_scale(text):
    """Pure, tested. Content of wait-scale.txt -> factor for the fixed waits (default 0.5, 0.2..1.5)."""
    try:
        v = float(str(text).strip())
    except (TypeError, ValueError):
        return 0.5
    return min(1.5, max(0.2, v))


# owner 2026-12-10 "2x to 3x faster ... removing fixed waits": every fixed wait of 0.5 s or more is
# scaled by this factor. Every step is still read back and checked after it, as before. To slow the
# robot down again put 1 (old speed) in wait-scale.txt next to this file.
try:
    WAIT_SCALE = wait_scale(open(os.path.join(HERE, "wait-scale.txt")).read())
except OSError:
    WAIT_SCALE = 0.5


def nap(sec):
    time.sleep(sec * WAIT_SCALE)


def clip_has(text):
    """True when the clipboard already holds exactly `text`."""
    import win32clipboard
    try:
        win32clipboard.OpenClipboard()
        try:
            return win32clipboard.GetClipboardData(win32clipboard.CF_UNICODETEXT) == text
        finally:
            win32clipboard.CloseClipboard()
    except Exception:
        return False


def paste_once(text):
    """Owner 2026-12-11: copy the batch name once and paste it wherever it is searched. The clipboard
    is set only when it does not hold the text already; then Ctrl+A, Ctrl+V."""
    if clip_has(text):
        D.keys("^a^v")
        return "pasted (already copied)"
    paste(text)
    return "copied and pasted"


def selected_texts(sel_el):
    """Texts inside PACT's selected list row (its Name/Code cells); [] when UIA does not show them."""
    out = []
    try:
        from pywinauto.uia_defines import IUIA
        u = IUIA()
        arr = sel_el.FindAll(u.tree_scope["descendants"], u.true_condition)
        for i in range(arr.Length):
            t = (arr.GetElement(i).CurrentName or "").strip()
            if t:
                out.append(t)
    except Exception:
        pass
    return out


def paste(text):
    import win32clipboard
    win32clipboard.OpenClipboard()
    try:
        win32clipboard.EmptyClipboard()
        win32clipboard.SetClipboardText(text, win32clipboard.CF_UNICODETEXT)
    finally:
        win32clipboard.CloseClipboard()
    D.keys("^a^v")


def open_pending_search(w, form, log):
    """Click the form's "Pending List" link -> PACT's Search window (owner 2026-12-08)."""
    link = next((d for d in form.descendants() if d.window_text().strip() == "Pending List"), None)
    if link is None:
        raise Stop("'Pending List' link not found on the FG form")
    dlg = None
    for attempt in (1, 2):
        if attempt == 2:
            # 2026-12-10 owner's PC: PACT showed the Flows tab, not the FG draft, at the click ->
            # select the FG Receipt tab again and click Pending List once more
            for t, title, sel in D.screen_tabs(w):
                if title == FORM["title"] and not sel:
                    t.select(); nap(1.5)
            log("Search window not open: FG tab re-selected, clicking Pending List again")
        r = link.rectangle()
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
        dlg = D.wait_until(lambda: D.dialogs(w), 12 if attempt == 1 else 20)
        if dlg:
            break
    if not dlg:
        raise Stop("Search window did not open after clicking Pending List")
    nap(1.0)
    log("Pending List clicked: Search window open")
    return dlg[0]


def search_pick_job(w, dlg, code, job, out_dir, log):
    """PACT's Search window (Pending List): type the job code, pick its row, press the Search
    window's Ok (selects the job only; nothing is saved) -> Link Info opens. Returns Link Info."""
    R = dlg.rectangle()
    lines = D.ocr_rect(R)
    hdr = D.find_text(lines, r"Linked")
    if not D.find_text(lines, r"Detailed") or not hdr:
        raise Stop("Search window not recognised: " + " | ".join(l["text"] for l in lines)[:200])
    # search text box: right part of the filter row, ~34 px above the "Linked" column header
    # (OCR does not read the filter combos' text; screenshot 2026-12-08 10:26)
    box = (R.left + (R.right - R.left) * 0.80, hdr["y"] - 34 + hdr["h"] / 2)
    D.click(*box); time.sleep(0.4)
    # Owner 2026-12-08: "click the pending list and find and paste the name" -> paste the job name
    paste(job); time.sleep(0.3)
    D.keys("^f")   # PACT runs the Pending List search on Ctrl+F (web, owner 2026-12-04)
    nap(2.5)
    # 2026-12-30 DASH-FG-1166 / 1174: "Search shows 0 rows" although the row was in the screenshot taken just
    # after the read -> when no row is read, look again (up to 2 more reads, nothing pressed in between)
    # 2 Jan 2027 DASH-FG-1507: the row's code read, its Name not at all -> that Name is read again alone,
    # enlarged (3x); still nothing -> the whole window read again (same 3 looks). Nothing is pressed meanwhile.
    again = lambda wd: name_from_strip(D.ocr(*name_strip_box(wd, R), scale=3), wd)
    for look in (1, 2, 3):
        lines = D.ocr_rect(R)
        D.shot(os.path.join(out_dir, "2a-search-typed.jpg"), R)
        del NAME_AGAIN[:]
        try:
            wd = search_hit(lines, code, job, (hdr["y"] + hdr["h"]) if hdr else R.top + 140, again)
            if NAME_AGAIN:
                log("Search: row %s Name not read at first; read alone (3x): %r" % (code, NAME_AGAIN[-1]))
            break
        except Stop as e:
            empty = NAME_EMPTY in str(e)
            if look == 3 or not (str(e).startswith("Search shows 0 rows") or empty):
                raise
            if empty:
                log("Search: row %s found but its Name not read, also alone at 3x (look %d), reading again" % (code, look))
            else:
                log("Search: no row with code %s read yet (look %d), reading again" % (code, look))
            nap(1.5)
    D.click(*D.center(wd)); nap(1.0)
    D.shot(os.path.join(out_dir, "2b-search-row-picked.jpg"), R)
    ok = next((wd2 for l in D.ocr(R.left + (R.right - R.left) // 2, R.top, R.right, R.top + 90) for wd2 in l["words"]
               if re.fullmatch(r"[O0]k", wd2["text"].strip(), re.I)), None)
    if not ok:
        raise Stop("Search window: Ok button not read")
    log("Search: job %s picked, pressing the Search window's Ok (selection only)" % code)
    D.click(*D.center(ok))   # not press(): this Ok only confirms the Pending List pick, it saves nothing

    busy = []

    def link_info_open():
        # 2026-12-11 DASH-FG-176 (Aloo Samosa): PACT stopped answering while it loaded Link Info and
        # the PACT window was "not found" -> keep waiting (nothing is pressed meanwhile)
        try:
            ds = D.dialogs(w)
            if not ds:
                return None
            t = " ".join(l["text"] for l in D.ocr_rect(ds[0].rectangle()))
        except PACT_BUSY as e:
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


# ---------------------------------------------------------------- PACT steps
def close_fg_tabs(w):
    for t, title, _ in D.screen_tabs(w):
        if title == FORM["title"]:
            r = t.children(control_type="Button")[0].rectangle()
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
            nap(1.5)
            if D.dialogs(w):
                R = D.dialogs(w)[0].rectangle()
                lines = D.ocr_rect(R)
                D.shot(os.path.join(D.SHOTS, "close-prompt-%s.jpg" % time.strftime("%H%M%S")), R)
                no = D.find_text(lines, r"No")
                if no and re.search(r"save|changes|discard|lost", " ".join(l["text"] for l in lines), re.I):
                    D.click(*D.center(no)); nap(1.5)   # "No" = close WITHOUT saving
                if D.dialogs(w):
                    raise Stop("PACT asked something when closing the FG draft; left open for a person: "
                               + " | ".join(l["text"] for l in lines)[:200])


FORM_OK_FILE = os.path.join(HERE, "fg-form-ok.txt")   # written only when a saved challan leaves the form open
KEEP_FORM_FILE = os.path.join(HERE, "keep-form.txt")   # option 1 switch (off unless the file exists)


def reuse_fg_form(w, log):
    """2026-12-11 speed (option 1, opt-in): the FG Receipt tab left open by the last posted challan is
    used again when it is the only one and its line 1 is empty (PACT's new blank draft after the save).
    Anything else -> None, and the run closes it and opens a fresh form as before."""
    tabs = [(t, sel) for t, title, sel in D.screen_tabs(w) if title == FORM["title"]]
    if len(tabs) != 1:
        return None
    t, sel = tabs[0]
    if not sel:
        t.select(); nap(1.0)
    lst = D.by_id(t, "typeslst", "List")
    if not lst or not line_one_empty(w):
        return None
    log("FG Receipt form kept open from the last challan: blank draft, used again")
    return t, lst


def open_fg_receipt(w, log):
    from pywinauto.uia_defines import IUIA
    dll = IUIA().UIA_dll
    tab = [t for t in w.descendants(control_type="TabItem") if t.element_info.class_name == "RibbonTab" and t.window_text() == "PRODUCTION"][0]
    tab.select(); nap(1.5)
    split = [b for b in w.descendants() if b.element_info.class_name == "RibbonSplitButton"
             and b.element_info.element.CurrentHelpText == "Receipts From Production - WIP"][0]
    split.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(dll.IUIAutomationExpandCollapsePattern).Expand()
    nap(1.5)
    item = D.wait_until(lambda: next((m for m in w.descendants(control_type="MenuItem") if m.window_text() == FORM["menu"]), None), 10)
    if not item:
        raise Stop("menu item %r not found" % FORM["menu"])
    # 2026-12-08 run: the ribbon menu item has no Invoke pattern (NoPatternInterfaceError); click it
    try:
        item.invoke()
    except Exception:
        r = item.rectangle()
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    form = D.wait_until(lambda: next((t for t, title, sel in D.screen_tabs(w) if title == FORM["title"] and sel), None), 30)
    if not form:
        raise Stop("%s form did not open" % FORM["title"])
    lst = D.wait_until(lambda: D.by_id(form, "typeslst", "List"), 30)
    if not lst:
        raise Stop("Pending List not found on the FG form")
    log("FG Receipt draft open")
    return form, lst


def tick_pending_job(w, lst, job, log):
    from pywinauto.uia_defines import IUIA
    dll = IUIA().UIA_dll
    sp = lst.element_info.element.GetCurrentPattern(dll.UIA_ScrollPatternId).QueryInterface(dll.IUIAutomationScrollPattern)
    D.wait_until(lambda: lst.descendants(control_type="CheckBox"), 30)
    sp.SetScrollPercent(-1, 100.0); nap(0.6)
    hit, seen = None, 0
    for _ in range(1500):   # newest jobs are at the bottom
        for c in lst.descendants(control_type="CheckBox"):
            seen += 1
            if D.norm(c.window_text()) == D.norm(job):
                hit = c
        if hit or sp.CurrentVerticalScrollPercent <= 0:
            break
        sp.Scroll(2, 1); time.sleep(0.08)
    if not hit:
        return False
    r = hit.rectangle()
    log("job found in Pending List: " + hit.window_text())
    D.click(r.left + 8, (r.top + r.bottom) / 2)   # TogglePattern is refused by PACT; a real click works
    dlg = D.wait_until(lambda: D.dialogs(w), 30)
    if not dlg:
        raise Stop("Link Info did not open after ticking the job")
    nap(2)
    return dlg[0]


def upper_code_header(lines, R):
    """The word "Product" of the upper grid's "Product Code" column header (first one below the filter row)."""
    for l in sorted(lines, key=lambda l: l["y"]):
        if l["y"] > R.top + 150 and re.search(r"Product\s+Code", l["text"], re.I):
            return next((wd for wd in l["words"] if wd["text"].lower() == "product"), None)
    return None


def extra_fields(w):
    """Read-only: the 'Extra Fields' cost boxes (TotalCost, UnitCost, MaterialCost, ...) by label."""
    labels = ("OverHeadCost", "TotalCost", "TotalPrecQty", "UnitCost", "TotalRecQty", "MaterialCost")
    # 2026-12-10 speed: only Text labels and Edit/ComboBox boxes (the full tree took 6-12 s)
    texts = list(w.descendants(control_type="Text"))
    boxes = [(d, d.rectangle()) for k in ("Edit", "ComboBox") for d in w.descendants(control_type=k)]
    out = {}
    for name in labels:
        lab = next((d for d in texts if (d.window_text() or "").strip() == name), None)
        if lab is None:
            continue
        L, T, R, B = _rect(lab)
        for d, r in boxes:
            if abs(r.left - L) < 25 and B - 5 <= r.top <= B + 40:
                try:
                    v = d.iface_value.CurrentValue
                except Exception:
                    v = d.window_text()
                out[name] = v
                break
    return out


def click_unitcost(w, out_dir, log):
    """Test step (owner 2026-12-08 "Yes, test UnitCost"): click the Extra Fields UnitCost box, as
    staff do for PACT's cost calculation ("Click on the UnitCost field to proceed with cost
    calculation"), then read the cost boxes and line 1. Saves nothing; a PACT message box that
    opens is read (OCR + screenshot) and closed with Esc."""
    ds = list(w.descendants())
    lab = next((d for d in ds if (d.window_text() or "").strip() == "UnitCost" and d.element_info.control_type == "Text"), None)
    if lab is None:
        raise Stop("UnitCost label not found")
    L, T, R, B = _rect(lab)
    box = next((d for d in ds if d.element_info.control_type in ("Edit", "ComboBox")
                and abs(d.rectangle().left - L) < 25 and B - 5 <= d.rectangle().top <= B + 40), None)
    x, y = ((box.rectangle().left + 60, (box.rectangle().top + box.rectangle().bottom) / 2) if box else (L + 60, B + 12))
    D.click(x, y)
    log("UnitCost box clicked at %d,%d" % (x, y))
    res = {"message": None}
    end = time.time() + 10
    while time.time() < end:
        nap(0.8)
        if D.dialogs(w):
            dlg = D.dialogs(w)[0]
            D.shot(os.path.join(out_dir, "10a-unitcost-message.jpg"), dlg.rectangle())
            res["message"] = " | ".join(l["text"] for l in D.ocr_rect(dlg.rectangle()))
            log("PACT message after UnitCost click: " + res["message"])
            D.keys("{ESC}"); nap(1.0)
            break
        ef = extra_fields(w)
        try:
            if float(str(ef.get("UnitCost") or "0").replace(",", "")) > 0:
                break
        except ValueError:
            pass
    nap(1.0)
    res["extra_fields"] = extra_fields(w)
    res["line"], _ = line_one(w)
    D.shot(os.path.join(out_dir, "10-after-unitcost-click.jpg"), w.rectangle())
    log("after UnitCost click: cost boxes %s; UnitPrice %s Gross %s" % (
        json.dumps(res["extra_fields"]), res["line"].get("UnitPrice"), res["line"].get("Gross")))
    if D.dialogs(w):
        raise Stop("a PACT pop-up is still open after the UnitCost click (nothing saved)")
    return res


def dump_form(w):
    """Read-only UIA dump of the FG form below the header (grid + boxes), to map Qty / Batch cells."""
    out = []
    for d in w.descendants():
        try:
            ei = d.element_info
            r = d.rectangle()
            if r.top < 330 or r.width() <= 0:
                continue
            out.append([ei.control_type, ei.class_name, (d.window_text() or "")[:40], ei.automation_id, r.left, r.top, r.width(), r.height()])
        except Exception:
            pass
        if len(out) >= 400:
            break
    return out


LOOK_EXTRA = False   # set by run_pact for no-save runs only


class ManualLook(Exception):
    """No-save test only: Link Info offers no FG row; try the FG line by hand (manual_line_look)."""


def fg_code_for(job_name):
    """FG item code of the job from PACT's FG receipts (pact_fg_receipts, read only), else ''."""
    from urllib.parse import quote
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    import jobs_sync as js
    rows = js.sb("GET", "pact_fg_receipts?select=product_code&job_name=eq.%s" % quote(str(job_name).strip(), safe="")) or []
    codes = sorted({str(r.get("product_code") or "").strip() for r in rows} - {""})
    return codes[0] if len(codes) == 1 else ""


def manual_line_look(w, row, out_dir, log):
    """Owner 2026-12-16 "Test the manual line" (NO SAVE, test runs only): the FG line typed straight into
    the form's grid, row 1, without Link Info: Stages = the FG stage, Product Code = the job's FG item;
    then what PACT fills in (UnitPrice, Production Order, BOM...) and what the Production Order cell
    offers. No Qty, no lot, no Post; the caller closes the form without saving."""
    out = {"steps": []}
    code = fg_code_for(row.get("job_name"))
    out["fg_code"] = code
    if not code:
        out["error"] = "FG item code of the job not found in pact_fg_receipts"
        return out

    def cell(name):
        heads, rows = _grid_parts(w)
        if not rows:
            return None
        r1 = min(rows, key=lambda r: r.rectangle().top)
        hx = next((x for x, t in heads if t == name), None)
        if hx is None:
            return None
        return next((c for c in r1.children() if abs(c.rectangle().left - hx) <= 2), None)

    def step(name, fn):
        try:
            fn()
            line = line_one_plain(w)[0]
        except Exception as e:
            line = {"error": repr(e)}
        shot = D.shot(os.path.join(out_dir, "m-%d-%s.jpg" % (len(out["steps"]) + 1, re.sub(r"\W+", "-", name))), w.rectangle())
        pops = []
        for d in D.dialogs(w):
            pops.append(" | ".join(l["text"] for l in D.ocr_rect(d.rectangle()))[:400])
        out["steps"].append({"step": name, "line": line, "popups": pops, "shot": shot})
        log("MANUAL LOOK %s: line %s; pop-ups %s" % (name, json.dumps(line)[:600], pops))

    def put(col, text):
        def go():
            c = cell(col)
            if c is None:
                raise Stop("column %s / row 1 not found" % col)
            r = c.rectangle()
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2); nap(1.0)
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2, double=True); nap(1.0)
            paste(text); D.keys("^v"); nap(1.0)
            D.keys("{TAB}"); nap(2.5)
        return go

    def look(col):
        def go():
            c = cell(col)
            if c is None:
                raise Stop("column %s / row 1 not found" % col)
            r = c.rectangle()
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2); nap(1.0)
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2, double=True); nap(1.5)
            R = w.rectangle()
            lst = D.ocr(int(r.left) - 20, int(r.top), min(R.right, int(r.left) + 700), min(R.bottom, int(r.bottom) + 260))
            out[col + " offers"] = [l["text"] for l in lst][:40]
            D.keys("{ESC}"); nap(1.0)
        return go

    stage = "Stage 2"
    step("Stages = " + stage, put("Stages", stage))
    step("Product Code = " + code, put("Product Code", code))
    step("Production Order list", look("Production Order"))
    return out

USED_UP_SEEN = []
YIELD_LOOK_QTY = [None]   # the challan qty for Link Info's "Yield/Received" column on a fully received batch
YIELD_OFF_FILE = os.path.join(HERE, "fg-yield.off")   # this file present = a full batch stops as before 2026-12-19


def yield_taken(before, after, qty):
    """Pure, tested. Row text (OCR, cells joined by ' | ') before and after typing: True only when the row now
    shows the qty in one more cell than before. Anything else = not taken (the caller stops, nothing saved)."""
    def n(t):
        c = 0
        for x in str(t or "").split("|"):
            try:
                c += abs(float(x.strip().replace(",", "")) - float(qty)) < 1e-6
            except ValueError:
                pass
        return c
    return n(after) == n(before) + 1


def yield_header_x(lines, header_y):
    """Pure, tested. Centre x of Link Info's upper "Yield/Received" column header (OCR, often cut to "Yield/Reci..."),
    read on the header line of "Product Code"; None when it is not there."""
    for l in lines or []:
        for wd in l.get("words", []):
            if abs(wd["y"] - header_y) <= 12 and re.match(r"Y[i1l|]e[l1i|]d", wd["text"], re.I):
                return wd["x"] + wd["w"] / 2
    return None


def yield_received_look(lines, header_y, R, row_y, grid_top, grid_bottom, qty, out_dir, log):
    """Owner 2026-12-19 "fg qty not posted in yield received ... check this": NO-SAVE test only. Types the challan
    qty into the ticked row's Yield/Received cell and logs the row before and after. The caller goes on to Add Rows
    / Ok on the draft and the run ends without Save & Add or Post.
    Owner 2026-12-19 "Yes, use it" (after that test on DASH-FG-524): real saves use it too on a fully received batch.
    Returns True only when the row then shows the qty (yield_taken)."""
    x = yield_header_x(lines, header_y)
    if x is None:
        log("LOOK: Yield/Received column not found in Link Info; not tried")
        return False
    read = lambda: " | ".join(l["text"] for l in D.ocr(R.left, int(row_y) - 14, R.right, int(row_y) + 14))
    before = read()
    log("Yield/Received column at x=%d; row before: %s" % (x, before))
    D.click(x, row_y); nap(1.0)
    D.click(x, row_y, double=True); nap(1.0)
    paste("%g" % float(qty)); nap(1.0)
    D.keys("{TAB}"); nap(1.5)
    D.shot(os.path.join(out_dir, "3a-yield-received-typed.jpg"), R)
    after = read()
    log("Yield/Received = %g typed; row after: %s" % (float(qty), after))
    return yield_taken(before, after, qty)


def link_info(w, dlg, out_dir, log, _again=False):
    """Read Link Info by OCR, choose the FG stage + item. Returns the chosen stage and row."""
    R = dlg.rectangle()
    lines = D.ocr_rect(R)
    hdr = D.find_text(lines, r"Stages")
    code_hdr = upper_code_header(lines, R)
    close_btn = D.find_text(lines, r"Close")
    if not (hdr and code_hdr and close_btn):
        raise Stop("Link Info layout not recognised (OCR): " + " | ".join(l["text"] for l in lines)[:300])
    stage_box = (hdr["x"] + 60, hdr["y"] + hdr["h"] + 12)            # the combo under the "Stages" label
    grid_top = code_hdr["y"] + code_hdr["h"] + 4
    grid_bottom = R.top + (R.bottom - R.top) * 0.38 + 120           # upper grid ends above the lower grid
    lower = [l for l in lines if re.search(r"\bBom\b", l["text"]) and l["y"] > grid_top]
    if lower:
        grid_bottom = min(l["y"] for l in lower) - 6
    log("Link Info read: stages combo at %s, grid %d..%d" % (stage_box, grid_top, grid_bottom))

    shown_only, rows0 = None, []
    if FAST:
        # owner 2026-12-15 speed: PACT already shows the job's only FG row -> use it; the Stages list
        # is opened (as before) only when the grid shows something else
        g0 = D.ocr(R.left, int(grid_top), R.right, int(grid_bottom))
        rows0 = grid_rows(g0, grid_top, grid_bottom, code_hdr["x"] - 25, code_hdr["x"] + 90)
        if len(rows0) == 1 and rows0[0]["words"] and FG_CODE.match(rows0[0]["words"][0]):
            sl = D.ocr(int(hdr["x"] - 20), int(stage_box[1] - 14), int(hdr["x"] + 260), int(stage_box[1] + 14))
            shown_only = next((stage_name(l["text"]) for l in sl if stage_name(l["text"])), None) or "shown stage"
            log("fast: Link Info shows one FG row (%s, %s): Stages list not opened" % (shown_only, rows0[0]["words"][0]))
    if shown_only:
        by_stage, row_pos = {shown_only: [rows0[0]["words"]]}, {shown_only: rows0}
        read, stage = [shown_only], shown_only
    else:
        # Open the Stages list and read its entries.
        D.click(*stage_box); nap(1.2)
        pop = D.ocr(int(hdr["x"] - 20), int(stage_box[1] + 8), int(hdr["x"] + 260), int(stage_box[1] + 220))
        if STAGE_OCR_FIX:   # WIP robot: keep the Stages list picture and what OCR read from it
            D.shot(os.path.join(out_dir, "2c-stages-list.jpg"), R)
            log("Stages list OCR: %s" % [l["text"] for l in pop][:8])
        stages = []
        for l in pop:
            name = stage_name(l["text"])
            if name:
                stages.append((name, D.center(l)))
        if not stages:
            # Run 2026-12-08 12:22 (Aloo Samosa): the list showed no entries. Look again, slower, and keep a picture.
            nap(2.0)
            D.shot(os.path.join(out_dir, "2c-stages-list.jpg"), R)
            pop = D.ocr(int(hdr["x"] - 20), int(stage_box[1] + 8), int(hdr["x"] + 260), int(stage_box[1] + 220))
            for l in pop:
                name = stage_name(l["text"])
                if name:
                    stages.append((name, D.center(l)))
        D.keys("{ESC}"); nap(0.6)
        if not stages:
            raise Stop("no Stage entries read in Link Info: " + " | ".join(l["text"] for l in pop)[:200])
        log("stages offered: " + ", ".join(s for s, _ in stages))

        by_stage, row_pos = {}, {}
        def open_stage(name):
            # 2026-12-11 DASH-FG-176 (Aloo Samosa, Stage 1 + Stage 2): "Stage 1" was not read when the list
            # was opened again -> OCR digit mix-ups (l / I / |) allowed, and one more try after a longer wait
            # 2026-12-15 DASH-FG-227 check run: the list did not open twice (OCR read the grid headers) ->
            # a third, slower try
            for wait in (1.0, 2.0, 3.5):
                D.click(*stage_box); nap(wait)
                pop = D.ocr(int(hdr["x"] - 20), int(stage_box[1] + 8), int(hdr["x"] + 260), int(stage_box[1] + 220))
                hits = [l for l in pop if stage_key(l["text"]) == stage_key(name)]
                if len(hits) == 1:
                    D.click(*D.center(hits[0])); nap(2.5)
                    return
                if any(re.search(r"stage", l["text"], re.I) for l in pop):
                    D.keys("{ESC}"); nap(0.8)   # the list is open: close it (Esc only then, not on Link Info)
            raise Stop("stage %s not found when re-opening the list (read: %s)" % (name, [l["text"] for l in pop][:6]))

        read = [name for name, _ in stages if not STAGE_ONLY or stage_key(name) == stage_key(STAGE_ONLY)]
        if not read:
            raise Stop("Link Info offers no %s: %s" % (STAGE_ONLY, ", ".join(n for n, _ in stages)))
        if len(stages) == 1 and len(read) == 1:
            # 2026-12-15: PACT offers ONE stage and the grid already shows its row -> no re-open of the list
            # (re-opening it is what failed on the DASH-FG-227 check run); an empty grid -> picked as before
            g = D.ocr(R.left, int(grid_top), R.right, int(grid_bottom))
            rows = grid_rows(g, grid_top, grid_bottom, code_hdr["x"] - 25, code_hdr["x"] + 90)
            if rows:
                log("one stage offered (%s) and its row is already shown: list not re-opened" % read[0])
                by_stage[read[0]] = [r["words"] for r in rows]
                row_pos[read[0]] = rows
        for name in read:
            if name in by_stage:
                continue
            open_stage(name)
            g = D.ocr(R.left, int(grid_top), R.right, int(grid_bottom))
            rows = grid_rows(g, grid_top, grid_bottom, code_hdr["x"] - 25, code_hdr["x"] + 90)
            by_stage[name] = [r["words"] for r in rows]
            row_pos[name] = rows
        log("rows by stage: " + json.dumps(by_stage))
        try:
            stage = STAGE_PICK(by_stage)
        except Stop as e:
            if not _again and FAST and not LOOK_EXTRA:
                # 2026-12-16 DASH-FG-329/343/344/347/349/351: the first try read Link Info before PACT had
                # loaded it (only the WIP stage, or the FG stage with an empty grid); a person's Retry then
                # worked. Wait and read the whole stage list once more before stopping. Nothing was written.
                log("Link Info not ready (%s): reading it again in 4 s" % e)
                nap(4.0)
                try:
                    return link_info(w, dlg, out_dir, log, _again=True)
                except Stop:
                    raise
                except Exception as e2:
                    # 2026-12-17 DASH-FG-405: the second read crashed on an empty grid ('lower' < 'upper');
                    # report the real reason instead (batch fully received in PACT, or Link Info not loaded)
                    log("Link Info second read failed: %s" % e2)
                    raise Stop("%s: PACT shows no FG row in Link Info (batch fully received, or PACT not ready)" % e)
            if not LOOK_EXTRA:
                raise
            # owner 2026-12-16 "Test the manual line": in a no-save test, Link Info with no FG row is closed
            # (Close / Esc, nothing written) and the FG line is tried by hand on the form instead
            cb = D.find_text(lines, r"Close")
            if cb:
                D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20)
            if not D.wait_until(lambda: not D.dialogs(w), 6):
                D.keys("{ESC}"); nap(1.0)
            raise   # 2026-12-17: no more typing the FG line by hand in test runs (left PACT in a bad state)

    # Select the FG stage again and tick its row (the "√" column sits left of Product Code).
    # 2026-12-11 DASH-FG-176: with one stage (or the FG stage read last) the grid already shows it;
    # re-opening the list only to pick it again failed to read it -> skip that re-open.
    if stage != read[-1]:
        open_stage(stage)
    else:
        log("FG stage %s is already selected in Link Info: list not re-opened" % stage)
    g = D.ocr(R.left, int(grid_top), R.right, int(grid_bottom))
    rows = grid_rows(g, grid_top, grid_bottom, code_hdr["x"] - 25, code_hdr["x"] + 90)
    if len(rows) != 1:
        raise Stop("FG stage %s shows %d rows on re-read" % (stage, len(rows)))
    # The tick box column ("√") sits about 28 px left of the "Product Code" header text.
    D.click(code_hdr["x"] - 28, rows[0]["y"]); nap(1.0)
    shot = D.shot(os.path.join(out_dir, "3-link-info-fg-item-ticked.jpg"), R)
    log("FG stage %s, item %s ticked (screenshot %s)" % (stage, rows[0]["words"][0], shot))
    used = link_info_used_up(rows[0]["words"])
    if used and LOOK_EXTRA:
        # owner 2026-12-16 "i want add extra" / "Yes, find out": a no-save test run goes on past this stop to
        # show what PACT does with an extra qty on a full batch (rate, Qty, lot window). A real save still stops.
        USED_UP_SEEN.append(used)
        log("LOOK: PACT already has %s of %s received (item %s); test run goes on, nothing is saved"
            % (used[1], used[0], rows[0]["words"][0]))
        if YIELD_LOOK_QTY[0] and not os.path.exists(YIELD_OFF_FILE):
            took = yield_received_look(lines, code_hdr["y"], R, rows[0]["y"], grid_top, grid_bottom, YIELD_LOOK_QTY[0], out_dir, log)
            log("LOOK: Yield/Received check: %s" % ("taken (a real save would go on)" if took else "NOT taken (a real save would stop here, nothing saved)"))
        used = None
    if used and not os.path.exists(YIELD_OFF_FILE):
        # Owner 2026-12-19 "Yes, use it": on a fully received batch the challan qty goes into Link Info's
        # Yield/Received cell; PACT then takes the line (no-save test DASH-FG-524: rate 0.68 against a last rate of
        # 90.69, the owner accepted that low cost). Not taken -> Close, nothing saved. The exact (not fast) fill
        # path follows, with its line-1 and rate checks before Post. fg-yield.off next to the robot = stop as before.
        if not yield_received_look(lines, code_hdr["y"], R, rows[0]["y"], grid_top, grid_bottom, YIELD_LOOK_QTY[0], out_dir, log):
            cb = D.find_text(lines, r"Close")
            if cb:
                D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20)
                if not D.wait_until(lambda: not D.dialogs(w), 6):
                    D.keys("{ESC}")
            raise Stop("PACT already has %s of %s received for this batch (item %s) and did not take the qty in "
                       "Yield/Received; nothing saved. Press Sync from PACT; do not Retry" % (used[1], used[0], rows[0]["words"][0]))
        log("PACT already has %s of %s received (item %s): qty put in Yield/Received (owner 2026-12-19)"
            % (used[1], used[0], rows[0]["words"][0]))
        USED_UP_SEEN.append(used)
        used = None
    if used:
        # owner 2026-12-11: DASH-FG-170/173/174 went on to the rate step and stopped there with
        # "rate NaN" (PACT has no FG left on the batch) -> stop here, sooner and with the real reason.
        # Nothing is written: Link Info is closed with Close, not Ok.
        cb = D.find_text(lines, r"Close")
        if cb:
            D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20)
            if not D.wait_until(lambda: not D.dialogs(w), 6):
                D.keys("{ESC}")
        raise Stop("PACT already has %s of %s received for this batch (item %s): nothing left to receive; "
                   "nothing saved. Press Sync from PACT; do not Retry" % (used[1], used[0], rows[0]["words"][0]))
    if PAST_LINK_INFO:
        # Owner 2026-12-08 "Yes, build next steps": the Chrome FG robot's guard log shows NO write call
        # at FG Link Info Add Rows / Ok or at Qty (first write = Save & Add in Generate Batch Numbers),
        # so the test may go on. The buttons are icons above their labels: click the icon.
        add = D.find_text(lines, r"Add")
        if not add:
            raise Stop("Link Info: 'Add Rows' not read")
        D.click(add["x"] + 20, add["y"] - 16); nap(2.0)
        low = D.ocr(R.left, int(grid_bottom), R.right, R.bottom - 60)
        if not any(re.search(LOWER_ROW_RE, l["text"], re.I) for l in low):
            raise Stop("Link Info: no row in the lower grid after Add Rows")
        D.shot(os.path.join(out_dir, "3b-link-info-rows-added.jpg"), R)
        ok = next((wd for l in D.ocr(R.left, R.bottom - 80, R.right, R.bottom) for wd in l["words"]
                   if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I)), None)
        if not ok:
            raise Stop("Link Info: Ok not read")
        log("Link Info: Add Rows done, pressing Ok (no write per the Chrome robot's guard log)")
        D.click(ok["x"] + ok["w"] / 2, ok["y"] - 20)
        if not D.wait_until(lambda: not D.dialogs(w), 15):
            raise Stop("Link Info still open after Ok")
        return {"stage": stage, "item": rows[0]["words"], "by_stage": by_stage, "shot": shot, "accepted": True}
    # TEST MODE END: Add Rows / Ok would make PACT create the lot record. Press Close instead.
    cb = D.find_text(lines, r"Close")
    D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20)   # the icon above the label (10:36 run: label click did nothing)
    if not D.wait_until(lambda: not D.dialogs(w), 6):
        D.keys("{ESC}")   # run 2026-12-08 10:36: Link Info stayed open after Close
        if not D.wait_until(lambda: not D.dialogs(w), 6):
            log("Link Info still open after Close + Esc")
    return {"stage": stage, "item": rows[0]["words"], "by_stage": by_stage, "shot": shot}


def _rect(d):
    r = d.rectangle()
    return r.left, r.top, r.right, r.bottom


def pick_offset(shown, seen, want):
    """Pure, tested. After a wrong Batch Allocation pick: how many list rows below (+) / above (-) the
    wanted entry the click landed, from the entry the box now shows and the list as read (OCR).
    DASH-FG-183 (11 Dec 2026): list "Batch 3 | BAtch 30 | Batch 4", the click on Batch 3 gave BAtch 30
    (+1); the blind +1 retry then gave Batch 4. None when it cannot be told."""
    keys = [batch_key(x) for x in (seen or [])]
    w = D_norm(want).upper()
    if w not in keys:
        return None
    got = [batch_key("B" + x[1:]) for x in re.findall(r"[BP8]ATCH\s*[0-9ILO|]+", " ".join(str(shown or "").upper().split()))]
    got = [g for g in got if g and g != w and g in keys]
    if not got:
        return None
    picked = max(set(got), key=got.count)
    return keys.index(picked) - keys.index(w)


LAST_BATCH_LIST = []   # the Batch Allocation list as last read (OCR), for pick_offset
BATCH_SEARCH_FILE = os.path.join(HERE, "batch-search.txt")   # option 4 switch (off unless the file exists)


def combo_at(x, y):
    """The ComboBox under a screen point (UIA from point: no walk of the PACT window), or None."""
    try:
        from pywinauto import Desktop
        el = Desktop(backend="uia").from_point(int(x), int(y))
        for _ in range(4):
            if el is None:
                return None
            if el.element_info.control_type == "ComboBox":
                r = el.rectangle()
                return el if r.left <= x <= r.right and r.top <= y <= r.bottom else None
            el = el.parent()
    except Exception:
        return None
    return None


def edit_at(x, y):
    """The Edit (text box) under a screen point (UIA from point), or None."""
    try:
        from pywinauto import Desktop
        el = Desktop(backend="uia").from_point(int(x), int(y))
        for _ in range(3):
            if el is None:
                return None
            if el.element_info.control_type == "Edit":
                return el
            el = el.parent()
    except Exception:
        return None
    return None


def set_batch_allocation(w, batch, out_dir, log, row_shift=0, search=False, at=None):
    """Header 'Batch Allocation *' = "Batch N" (same as the web robot's setBatch). Picking a list
    entry is a screen change only; PACT saves nothing here. at = (x, y) inside the box (FG fast flow,
    found by OCR of its label); without it the label and box are searched by UIA as before."""
    want = "Batch %s" % int(batch)
    combo = combo_at(*at) if at else None
    if combo is not None:
        log("Batch Allocation box found at %s (no UIA search)" % (at,))
    else:
        lab = next((d for d in w.descendants(control_type="Text") if re.match(r"^\s*Batch Allocation", d.window_text() or "")), None) \
            or next((d for d in w.descendants() if re.match(r"^\s*Batch Allocation", d.window_text() or "")), None)
        if lab is None:
            raise Stop("'Batch Allocation' label not found on the FG form")
        L, T, Rr, B = _rect(lab)
        combos = [c for c in w.descendants(control_type="ComboBox")
                  if abs(c.rectangle().left - L) < 25 and B - 5 <= c.rectangle().top <= B + 45]
        if len(combos) != 1:
            raise Stop("Batch Allocation box: %d found (expected 1)" % len(combos))
        combo = combos[0]
    cl, ct, cr, cb = _rect(combo)
    # 11:06 run: a mouse click did not open the list -> open it through UIA (ExpandCollapse)
    from pywinauto.uia_defines import IUIA
    dll = IUIA().UIA_dll
    try:
        combo.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
            dll.IUIAutomationExpandCollapsePattern).Expand()
    except Exception as e:
        log("Batch Allocation: Expand failed (%s), clicking the arrow" % e)
        D.click(cr - 8, (ct + cb) / 2)
    nap(2.0)
    sel_before = None
    if search:
        # 2026-12-11 (option 4, opt-in): the batch name is pasted into the open list so it is filtered
        # to it, instead of scrolling. The entry is still clicked in the list and checked after.
        sel_before = _selection(combo, dll)
        how = paste_once(want); nap(1.0)
        log("Batch Allocation: %r %s into the list (search mode)" % (want, how))
        # 2026-12-11 owner (screenshot of DASH-FG-168): PACT jumps to the pasted entry and selects it;
        # when its own selection already confirms it, close the list and skip the list read + click.
        quick = _selection(combo, dll)
        if quick and quick != sel_before:
            _collapse(combo, dll, log); nap(0.5)
            box = _box_text(cl, ct, cr, cb, want)
            after = _selection(combo, dll)
            ok = after and after[1] == quick[1] and search_pick_confirmed(after, sel_before, want, box)
            if ok:
                log("Batch Allocation (search mode): PACT selected %r on the paste, list closed; checked: %s" % (want, ok))
                log("Batch Allocation = " + want)
                return want
            log("Batch Allocation (search mode): the paste alone not confirmed (box %r); picking from the list" % box.strip())
            combo.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
                dll.IUIAutomationExpandCollapsePattern).Expand()
            nap(1.0)
    D.shot(os.path.join(out_dir, "7a-batch-allocation-list.jpg"), w.rectangle())
    # 11:10 run: the list is a Name | Code table pop-up (screenshot 7a) whose rows UIA does not
    # expose -> read it by OCR below the box, scroll with the wheel until "Batch N" shows.
    # 2026-12-09 16:15 run (Veg Galouti Batch 3): the list is sorted as text (Batch 1, 10..19, 2,
    # 20..25, 3, 30, 4 ...) and 12 small scrolls ended at "batch 22" -> scroll further, until the
    # wanted entry shows or the list stops moving (same entries three times).
    from pywinauto import mouse
    hit, seen, last, still = None, [], None, 0
    for _ in range(40):
        pop = D.ocr(int(cl), int(cb + 2), int(cl + 405), int(cb + 190))
        names = [l for l in pop if l["x"] < cl + 200]          # Name column only (Code column is right)
        seen += [l["text"].strip() for l in names if l["text"].strip() not in seen]
        hits = [l for l in names if batch_key(l["text"]) == D.norm(want)]
        if len(hits) == 1:
            # 2026-12-10 Lightsail (DASH-FG-144 packing): "Batch 5" was read while the list was still
            # scrolling and the click landed on "Batch 4" (33 s retry) -> read again; click only when
            # the entry stays at the same place
            time.sleep(0.4)
            pop2 = D.ocr(int(cl), int(cb + 2), int(cl + 405), int(cb + 190))
            h2 = [l for l in pop2 if l["x"] < cl + 200 and batch_key(l["text"]) == D.norm(want)]
            if len(h2) == 1 and abs(h2[0]["y"] - hits[0]["y"]) <= 4:
                hit, names = h2[0], [l for l in pop2 if l["x"] < cl + 200]
                break
            continue
        if len(hits) > 1:
            break
        snap = tuple(l["text"].strip() for l in names)
        still = still + 1 if snap == last else 0
        last = snap
        if still >= 3:
            break
        mouse.scroll(coords=(int(cl + 150), int(cb + 100)), wheel_dist=-3); nap(0.6)
    log("Batch Allocation list (OCR): " + " | ".join(seen[:40]))
    LAST_BATCH_LIST[:] = seen
    if not hit:
        D.keys("{ESC}")
        raise Stop("Batch Allocation: entry %r not found once in the list: %s" % (want, seen[:20]))
    cx, cy = D.center(hit)
    if row_shift:
        # 2026-12-09 12:35 run (Packing Material Consumptions): the click on "Batch 1" selected the
        # row above ("batch =23") -> the retry clicks one list row lower / higher.
        ys = sorted(l["y"] for l in names)
        steps = [b - a for a, b in zip(ys, ys[1:]) if 10 <= b - a <= 40]
        rowh = sorted(steps)[len(steps) // 2] if steps else 20
        cy += row_shift * rowh
        log("Batch Allocation: retry click %+d row (%d px)" % (row_shift, row_shift * rowh))
    D.click(cx, cy)
    nap(1.5)
    # 11:19 run: OCR of the 18 px box read only "Batch" -> pad + upscale, and add the box's own texts
    # 2026-12-09 08:29 run: scale 4 read "Batch 2" as "patch" (digit lost) -> try more zooms/crops
    # until one shows the wanted entry; the check below stays as strict as before.
    shown = ""
    for sc, pad in ((4, 5), (3, 5), (5, 3), (2, 6), (6, 2)):
        shown += " " + " ".join(l["text"] for l in D.ocr(int(cl) - 2, int(ct) - pad, int(cr) - 18, int(cb) + pad, scale=sc))
        if batch_shown(shown, want):
            break
    if not batch_shown(shown, want):
        # 2026-12-09 12:50 run (Packing window): the picked entry shows highlighted (white on blue)
        # and OCR read "eatch i Batch" -> Tab moves the focus off the box, then read it again.
        D.keys("{TAB}"); nap(1.0)
        for sc, pad in ((4, 5), (3, 5), (5, 3), (2, 6)):
            shown += " " + " ".join(l["text"] for l in D.ocr(int(cl) - 2, int(ct) - pad, int(cr) - 18, int(cb) + pad, scale=sc))
            if batch_shown(shown, want):
                break
    try:
        shown += " " + " ".join(d.window_text() for d in combo.descendants(control_type="Text"))
        shown += " " + (combo.window_text() or "")
    except Exception:
        pass
    D.shot(os.path.join(out_dir, "7b-batch-allocation-set.jpg"), __import__("types").SimpleNamespace(
        left=int(cl) - 260, top=int(ct) - 40, right=int(cr) + 260, bottom=int(cb) + 40))
    after = _selection(combo, dll)
    picked = after[0] if after else ""
    shown += " " + picked
    if search:
        # The pasted text in the box would pass the OCR check by itself, so PACT's own selection must
        # confirm it too (DASH-FG-162/163: the selected row's name is only "System.Data.DataRowView"):
        #   a) the selected row's own cells say "Batch N", or
        #   b) a row is selected, it is a different row than before the paste, and the box shows "Batch N"
        how = search_pick_confirmed(after, sel_before, want, shown)
        if not how:
            raise Stop("Batch Allocation (search mode): PACT's selection %r does not confirm %r (nothing saved)"
                       % ((after or ("", "", []))[2] or picked, want))
        log("Batch Allocation (search mode) checked after the paste: %s" % how)
    if not batch_shown(shown, want):
        raise Stop("Batch Allocation shows %r, expected %r" % (shown, want))
    # 2026-12-11 DASH-FG-168: the list stayed open over the Packing grid, its OCR found no product rows
    # and the slow UIA read took 63 s -> close it (UIA Collapse, never Esc) and check the value again
    if _collapse(combo, dll, log):
        nap(0.5)
        again = _box_text(cl, ct, cr, cb, want)
        if not batch_shown(again, want):
            raise Stop("Batch Allocation shows %r after closing the list, expected %r" % (again, want))
    log("Batch Allocation = " + want)
    return want


def _box_text(cl, ct, cr, cb, want):
    """OCR of the Batch Allocation box (several zooms, until one shows `want`)."""
    shown = ""
    for sc, pad in ((4, 5), (3, 5), (5, 3), (2, 6)):
        shown += " " + " ".join(l["text"] for l in D.ocr(int(cl) - 2, int(ct) - pad, int(cr) - 18, int(cb) + pad, scale=sc))
        if batch_shown(shown, want):
            break
    return shown


def _collapse(combo, dll, log):
    """Closes the combo's drop-down list through UIA when it is open. True when it was open."""
    try:
        pat = combo.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
            dll.IUIAutomationExpandCollapsePattern)
        if pat.CurrentExpandCollapseState == 0:   # collapsed
            return False
        pat.Collapse()
        log("Batch Allocation: drop-down list closed")
        return True
    except Exception as e:
        log("Batch Allocation: drop-down state not read (%r)" % (e,))
        return False


def _selection(combo, dll):
    """PACT's selected row of a list box: (name, runtime id, texts inside it) or None."""
    try:
        sel = combo.element_info.element.GetCurrentPattern(dll.UIA_SelectionPatternId).QueryInterface(
            dll.IUIAutomationSelectionPattern).GetCurrentSelection()
        if not sel.Length:
            return None
        el = sel.GetElement(0)
        try:
            rid = tuple(el.GetRuntimeId())
        except Exception:
            rid = ()
        return (el.CurrentName or "", rid, selected_texts(el))
    except Exception:
        return None


def search_pick_confirmed(after, before, want, shown):
    """Pure, tested. How PACT's selection confirms `want` after a pasted search, or "" (not confirmed).
    after/before = (name, runtime id, texts) or None."""
    if not after:
        return ""
    texts = list(after[2] or []) + [after[0] or ""]
    if any(batch_key(t) == " ".join(want.upper().split()) for t in texts):
        return "the selected row says %r" % want
    changed = before is None or (after[1] and before[1] and after[1] != before[1])
    if changed and batch_shown(shown, want):
        return "a new row is selected and the box shows %r" % want
    return ""


def stage_key(t):
    """Pure, tested. 'Stage 1' as OCR may read it ('stage l', 'Stage I', 'Stage|1') -> 'STAGE 1'; else None."""
    m = re.fullmatch(r"\s*stage\s*\|?\s*([0-9IiLlOo|]{1,2})\s*\.?\s*", str(t or ""), re.I)
    if not m:
        return None
    return "STAGE " + str(int(m.group(1).upper().translate(str.maketrans("ILO|", "1101"))))


STAGE_ONLY = None       # WIP robot: "Stage 1" -> only that stage is opened and read; FG reads every stage
STAGE_OCR_FIX = False   # WIP robot: also read "Stage l" / "Stage I" (OCR) as Stage 1; FG unchanged


def stage_name(t):
    """Pure, tested. A Stages list entry (OCR) -> "Stage N", else None. With STAGE_OCR_FIX the OCR
    digit mix-ups of stage_key are accepted (2026-12-12 DASH-WIP-167: Stage 1 was not read, the
    web form posted it through Stage 1)."""
    if STAGE_OCR_FIX:
        k = stage_key(t)
        return k.title() if k else None
    m = re.fullmatch(r"\s*(Stage\s*\d+)\s*", str(t or ""), re.I)
    return re.sub(r"\s+", " ", m.group(1)).title() if m else None


def link_info_used_up(words):
    """Pure, tested. Link Info row words (code, name..., [amount], ideal, received, [pending, pending], unit)
    -> (ideal, received) when PACT has nothing left to receive on the batch, else None (also when the
    row cannot be read: then the run goes on and the rate check still stops a NaN rate)."""
    nums = []
    for t in reversed(list(words or [])[:-1]):
        if not re.fullmatch(r"-?[\d,]+(\.\d+)?", str(t).strip()):
            break
        nums.insert(0, str(t).strip())
    val = lambda t: float(t.replace(",", ""))
    if len(nums) >= 4 and "." in nums[-1] and nums[-1] == nums[-2] and "." not in nums[-3] + nums[-4]:
        ideal, got, left = val(nums[-4]), val(nums[-3]), val(nums[-1])
        return (nums[-4], nums[-3]) if left <= 0 else None
    if len(nums) >= 2 and "." not in nums[-1] + nums[-2]:
        ideal, got = val(nums[-2]), val(nums[-1])
        return (nums[-2], nums[-1]) if ideal > 0 and got >= ideal else None
    return None


FG_GRID_COLS = ("Product Code", "Qty", "Stages")
_FG_GRID = {}   # id(window) -> the FG lines DataGrid (owner 2026-12-10 "make it faster"): a search of the
                # whole PACT window took ~8 s on the Lightsail box; the grid itself is searched in well under 1 s


def is_fg_grid_heads(names):
    """Pure, tested. Header names of a DataGrid -> True when it is the FG receipt's lines grid."""
    return all(c in set(names or ()) for c in FG_GRID_COLS)


def _grid_parts(scope):
    heads = [(h.rectangle().left, h.window_text()) for h in scope.descendants(control_type="HeaderItem")
             if h.element_info.class_name == "DataGridColumnHeader"]
    rows = [r for r in scope.descendants(control_type="DataItem") if r.element_info.class_name == "DataGridRow"]
    return heads, rows


# 2026-12-15 (owner "check and update the code"): FG check run DASH-FG-227 took 26 s and 27 s for the two
# reads of line 1. A read asks PACT some 350 small questions (class, place, text of every header and cell).
# snapshot_line (same as the WIP robot's, 9a21e37) asks one question per part of a REMEMBERED grid (grid,
# headers, rows, row 1) with all children's class, name and place in the same answer.
# Step 1: a no-save check run reads line 1 both ways, logs both times and whether every column is equal,
# and keeps using the old result. Real runs use the fast read only when FAST_LINE_SAVE is True.
FAST_LINE_SAVE = False   # 2026-12-15: measured in PACT, no faster (23.4 s vs 21.6 s) -> stays off
LINE_COMPARE = False    # set by main() for --check-save
LINE_NOTES = []         # comparison lines, added to the check run's log


def uia_kids(el):
    """The children of a UIA element with class, name, place and 'has a text pattern', one question for all."""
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
    from pywinauto.uia_element_info import UIAElementInfo
    from pywinauto.controls.uiawrapper import UIAWrapper
    return UIAWrapper(UIAElementInfo(el))


class LazyCell:
    """A cell of line 1; the pywinauto part behind it is made when a step first uses it."""

    def __init__(self, el, wrap):
        self._el, self._wrap, self._part = el, wrap, None

    def __getattr__(self, name):
        if name in ("_el", "_wrap", "_part"):
            raise AttributeError(name)
        if self._part is None:
            self._part = self._wrap(self._el)
        return getattr(self._part, name)


def snapshot_line(g, kids=None, wrap=None):
    """Tested. Row 1 of the remembered lines grid as line_one gives it, ({column: text}, {column: cell}),
    one question per part. None when the grid is not built as expected or has no rows."""
    kids, wrap = kids or uia_kids, wrap or uia_wrap
    raw = getattr(getattr(g, "element_info", None), "element", None) or g

    def text(k):   # what window_text() gives: the name, unless the part has a class and a text pattern
        return k["name"] if (not k["cls"] or not k["text_pattern"]) else wrap(k["el"]).window_text()
    heads, rows = [], []
    for part in kids(raw):
        if part["cls"] == "DataGridColumnHeadersPresenter":
            heads += [(h["left"], text(h)) for h in kids(part["el"]) if h["cls"] == "DataGridColumnHeader"]
        elif part["cls"] == "DataGridRowsPresenter":
            rows += [r for r in kids(part["el"]) if r["cls"] == "DataGridRow"]
    if not rows or not is_fg_grid_heads([t for _, t in heads]):
        return None
    row = min(rows, key=lambda r: r["top"])
    out, cells = {}, {}
    for c in kids(row["el"]):
        name = next((t for hx, t in heads if abs(hx - c["left"]) <= 2), None)
        if name:
            out[name] = text(c)
            cells[name] = LazyCell(c["el"], wrap)
    return out, cells


def line_diff(a, b):
    """Pure, tested. Columns whose text differs between two reads of line 1 ([] = same)."""
    a, b = a or {}, b or {}
    return sorted(k for k in set(a) | set(b) if str(a.get(k, "")).strip() != str(b.get(k, "")).strip())


def line_one(w):
    """Row 1 of the FG grid as {column header: cell value} (UIA, read only). See FAST_LINE_SAVE."""
    g = _FG_GRID.get(id(w))
    if g is None or not (FAST_LINE_SAVE or LINE_COMPARE):
        return line_one_plain(w)
    t0 = time.time()
    try:
        got = snapshot_line(g)
    except Exception as e:
        got = None
        LINE_NOTES.append(time.strftime("%H:%M:%S ") + "line 1 fast read failed: %r" % (e,))
    fast_s = time.time() - t0
    if got is None:
        return line_one_plain(w)
    if not LINE_COMPARE:
        return got
    t1 = time.time()
    _FG_GRID.pop(id(w), None)          # the old way = the whole PACT window, as real runs read today
    old = line_one_plain(w)
    _FG_GRID[id(w)] = g
    diff = line_diff(got[0], old[0])
    LINE_NOTES.append(time.strftime("%H:%M:%S ") + "line 1 read: fast %.1f s, old way %.1f s, %s" % (
        fast_s, time.time() - t1, "same values (%d columns)" % len(old[0]) if not diff else "DIFFERENT in %s" % diff))
    return old


GRID_UP = 5


def remember_grid_up(w, row):
    """2026-12-15 (as the WIP robot's remember_grid, 42f69ab): the rows of PACT's lines grid sit in a
    rows presenter one level below the DataGrid, so the row's parent never had the column headers and
    the grid was never remembered. Look up to GRID_UP levels above the row for a DataGrid with the FG
    columns. Read only; only for check runs / FAST_LINE_SAVE."""
    seen = []
    try:
        el = row
        for _ in range(GRID_UP):
            el = el.parent() if el is not None else None
            if el is None:
                break
            cls = el.element_info.class_name or "?"
            seen.append(cls)
            if cls == "DataGrid" and is_fg_grid_heads([t for _, t in _grid_parts(el)[0]]):
                _FG_GRID[id(w)] = el
                LINE_NOTES.append(time.strftime("%H:%M:%S ") + "lines grid remembered (%s)" % " > ".join(seen))
                return True
    except Exception as e:
        seen.append("error %r" % (e,))
    LINE_NOTES.append(time.strftime("%H:%M:%S ") + "lines grid NOT remembered: above the row are %s" % (" > ".join(seen) or "nothing"))
    return False


def line_one_plain(w):
    """Row 1 of the FG grid as {column header: cell value} (UIA, read only), the way before 2026-12-15."""
    heads = rows = None
    g = _FG_GRID.get(id(w))
    if g is not None:
        try:
            heads, rows = _grid_parts(g)
            if not is_fg_grid_heads([t for _, t in heads]):
                heads = rows = None
        except Exception:
            heads = rows = None
        if heads is None:
            _FG_GRID.pop(id(w), None)
    if heads is None:
        heads, rows = _grid_parts(w)
    if not rows:
        return {}, None
    row = min(rows, key=lambda r: r.rectangle().top)
    if id(w) not in _FG_GRID:
        try:   # remember the grid of row 1 only when its own headers are the FG grid's
            par = row.parent()
            if par is not None and is_fg_grid_heads([t for _, t in _grid_parts(par)[0]]):
                _FG_GRID[id(w)] = par
        except Exception:
            pass
    if id(w) not in _FG_GRID and (LINE_COMPARE or FAST_LINE_SAVE):
        remember_grid_up(w, row)
    out, cells = {}, {}
    for c in row.children():
        x = c.rectangle().left
        name = next((t for hx, t in heads if abs(hx - x) <= 2), None)
        if name:
            out[name] = c.window_text()
            cells[name] = c
    return out, cells


def fill_lot_dates(dlg, lines, dates, out_dir, log):
    """Lot window: Manufactury Date = challan date, Expiry Date = + shelf life (owner 2026-12-05/07).
    The window is not UIA-readable: each box is found under its OCR label, clicked, typed, Tab.
    Typing a date is a screen change only; PACT writes nothing until Save & Add (never pressed)."""
    mfg, exp = dates
    out = {}
    for label, want in (("Manufactury Date", mfg), ("Expiry Date", exp)):
        lab = next((l for l in lines if re.match(r"^\s*%s" % label.replace(" ", r"\s*"), l["text"], re.I)), None)
        if lab is None:
            raise Stop("lot window: label %r not found by OCR" % label)
        bx, by = lab["x"], lab["y"] + lab["h"]
        seen = ""

        def read_back():
            # 2026-12-09 owner's PC: the date was in the box but one OCR pass read ''. Read a few
            # ways (strips x scales, short waits) before deciding the typing failed.
            got = []
            for i in range(4):
                for (t, bt, sc) in ((1, 26, 3), (-2, 34, 2), (1, 26, 1)):
                    txt = " ".join(l["text"] for l in D.ocr(int(bx) - 4, int(by) + t, int(bx) + 700, int(by) + bt, scale=sc))
                    got.append(txt)
                    if date_shown(txt, want):
                        return txt
                nap(0.5)
                if i == 1:
                    # 2026-12-10 Lightsail box (2540 px wide screen): the date was in the box but the
                    # strip OCR read ''. Read the whole lot window and keep the lines just under this
                    # label (same column, within 40 px).
                    for l in D.ocr_rect(dlg.rectangle()):
                        if bx - 10 <= l["x"] <= bx + 900 and by - 4 <= l["y"] <= by + 40:
                            got.append(l["text"])
                            if date_shown(l["text"], want):
                                return l["text"]
            return " | ".join(g for g in got if g.strip())

        for attempt in (1, 2, 3):
            D.click(bx + 120, by + 12); nap(0.5)
            if attempt == 1:
                paste(want); time.sleep(0.2)   # 2026-12-10 speed: paste, read back below as before
            else:
                # clear the whole box first (try 2 on 19:15 appended to the old text)
                D.keys("^a"); D.keys("{DEL}"); time.sleep(0.2)
                D.keys("{END}"); D.keys("{BACKSPACE 25}"); time.sleep(0.2)
                for ch in want:
                    D.keys(ch); time.sleep(0.15)
                time.sleep(0.3)
            D.keys("{TAB}"); nap(0.8)
            seen = read_back()
            log("lot window %s typed %s (try %d), shows %r" % (label, want, attempt, seen))
            D.shot(os.path.join(out_dir, "8c-%s-try%d.jpg" % (label.split()[0].lower(), attempt)), dlg.rectangle())
            if date_shown(seen, want):
                break
        if not date_shown(seen, want):
            raise Stop("lot window %s shows %r, expected %s (nothing saved)" % (label, seen, want))
        out[label] = want
    R = dlg.rectangle()
    D.shot(os.path.join(out_dir, "8c-lot-dates-set.jpg"), R)
    return out


WRITES = []   # what this run has already written in PACT (lot record, post): decides the failure note


def _value(d):
    try:
        return (d.iface_value.CurrentValue or "").strip()
    except Exception:
        return (d.window_text() or "").strip()


def box_by_label(w, label_rx, kinds=("Edit", "ComboBox")):
    """UIA: the Text label matching label_rx and the input box below it or right of it."""
    # 2026-12-10 speed: ask UIA for the needed control types only (the full tree with every grid
    # cell took 9-13 s on the Lightsail box)
    lab = next((d for d in w.descendants(control_type="Text") if re.match(label_rx, d.window_text() or "", re.I)), None)
    if lab is None:
        return None, []
    L, T, R, B = _rect(lab)
    near = []
    for d in [d for k in kinds for d in w.descendants(control_type=k)]:
        r = d.rectangle()
        below = abs(r.left - L) < 25 and B - 5 <= r.top <= B + 40
        right = abs(r.top - T) < 15 and R - 5 <= r.left <= R + 400
        if below or right:
            near.append(d)
    return lab, near


def set_narration(w, ref, out_dir, log):
    """Narration = "Entered by AI - <ref>" (same text as the Chrome robot), typed before any write."""
    want = narration_text(ref)
    lab, boxes = box_by_label(w, r"^\s*Narration", kinds=("Edit",))
    if lab is None or len(boxes) < 1:
        raise Stop("Narration box not found on the FG form (nothing saved)")
    box = boxes[0]
    r = box.rectangle()
    D.click(r.left + 40, (r.top + r.bottom) / 2); time.sleep(0.4)
    paste(want); time.sleep(0.3)
    D.keys("{TAB}"); nap(0.5)
    got = _value(box)
    log("Narration typed, box shows %r" % got)
    if want not in got:
        raise Stop("Narration shows %r, expected %r (nothing saved)" % (got, want))
    return want


def doc_no_in(text):
    """Pure, tested. OCR text of the form's top part -> ("26-27/", "8493") or None."""
    import re as _re
    m = _re.search(r"(\d{2}-\d{2}/)[^0-9]{0,40}?(\d{3,7})(?!\d)", str(text or ""))
    return (m.group(1), m.group(2)) if m else None


_BADGE = {}


_DOCNO = {}   # id(window) -> the Doc No boxes


def doc_state(w, badge_only=False):
    """Doc No (prefix + number) and the status badge (Draft / Posted), read only.
    badge_only (2026-12-11 speed): the wait loop after Post only needs the badge; the Doc No read
    (UIA search of the form + OCR) took several seconds per pass."""
    badge = ""
    rx = r"\[?\s*(Draft|Posted|Approved|Saved)\s*\]?"
    b = _BADGE.get(id(w))
    if b is not None:   # the badge element found last time (its text changes, the element stays)
        try:
            m = re.fullmatch(rx, (b.window_text() or "").strip(), re.I)
            badge = m.group(1).title() if m else ""
        except Exception:
            badge = ""
        if not badge:
            _BADGE.pop(id(w), None)
    if not badge:
        for d in (d for k in ("Text", "Button", "Custom") for d in w.descendants(control_type=k)):
            t = (d.window_text() or "").strip()
            m = re.fullmatch(rx, t, re.I)
            if m:
                badge = m.group(1).title()
                _BADGE[id(w)] = d
                break
    prefix = no = ""
    if badge_only and badge:
        return {"prefix": prefix, "no": no, "badge": badge}

    def read(boxes):
        p = n = ""
        for b in boxes:
            v = _value(b)
            if re.fullmatch(r"\d{2}-\d{2}/", v):
                p = p or v
            elif re.fullmatch(r"\d{1,7}", v):
                n = n or v
        return p, n
    cached = _DOCNO.get(id(w))
    if cached:   # 2026-12-11 speed (option 3): the Doc No boxes found last time (their text changes, they stay)
        try:
            prefix, no = read(cached)
        except Exception:
            prefix = no = ""
        if not (prefix and no):
            _DOCNO.pop(id(w), None)
    if not (prefix and no):
        lab, boxes = box_by_label(w, r"^\s*Doc\s*No")
        prefix, no = read(boxes)
        if prefix and no:
            _DOCNO[id(w)] = boxes
    if not (prefix and no):
        # 2026-12-10 owner's PC: the Doc No boxes are not found by UIA -> OCR the form's top part:
        # "26-27/" then the number on the same line
        R = w.rectangle()
        # 2026-12-10 Lightsail box: "26-27/" and "8493" are separate boxes -> join the OCR lines of the
        # form's top part and look for the prefix followed by a number
        txt = " | ".join(l["text"] for l in D.ocr(R.left, R.top + 60, R.left + int((R.right - R.left) * 0.6), R.top + 260))
        m = doc_no_in(txt)
        if m:
            prefix, no = prefix or m[0], no or m[1]
    if not badge:   # not in UIA: read the form's top part by OCR
        R = w.rectangle()
        for l in D.ocr(R.left, R.top + 60, R.right, R.top + 360):
            m = re.search(r"\b(Draft|Posted|Approved)\b", l["text"], re.I)
            if m:
                badge = m.group(1).title() + " (ocr)"
                break
    return {"prefix": prefix, "no": no, "badge": badge}


def post_button(w):
    """The form toolbar's Post (exactly one). UIA first, then OCR of the label (icon is above it)."""
    hits = []
    for d in w.descendants(control_type="Button"):
        try:
            names = {(d.window_text() or "").strip(), (d.element_info.element.CurrentHelpText or "").strip()}
            r = d.rectangle()
        except Exception:
            continue
        if "Post" in names and r.width() > 0 and r.height() > 0:
            hits.append(("uia", (r.left + r.right) / 2, (r.top + r.bottom) / 2))
    if len(hits) == 1:
        return hits[0]
    R = w.rectangle()
    words = [wd for l in D.ocr(R.left + (R.right - R.left) // 2, R.top + 60, R.right, R.top + 330) for wd in l["words"]]
    ocr_hits = []
    for wd in words:
        if wd["text"].strip() != "Post":
            continue
        amp = any(o is not wd and 0 < o["x"] - (wd["x"] + wd["w"]) < 25 and abs(o["y"] - wd["y"]) < 6
                  and o["text"].strip().startswith("&") for o in words)
        if not amp:   # not "Post & Print"
            ocr_hits.append(("ocr", wd["x"] + wd["w"] / 2, wd["y"] - 20))
    if len(ocr_hits) == 1:
        return ocr_hits[0]
    raise Stop("Post button found %d times by UIA, %d by OCR (expected 1; nothing posted)" % (len(hits), len(ocr_hits)))


def lot_read(dlg, loose=False):
    """OCR of the lot window (Generate Batch Numbers): the new lot number in the Batch Number box,
    the lot rows of the grid, the "Added: Batch Numbers X of Y" note and the button labels."""
    R = dlg.rectangle()
    lines = D.ocr_rect(R)
    words = [wd for l in lines for wd in l["words"]]
    text = " | ".join(l["text"] for l in lines)
    qh = [wd for wd in words if re.fullmatch(r"Quantity", wd["text"].strip(), re.I)]
    if not qh:
        raise Stop("lot window: grid header 'Quantity' not read (nothing saved): " + text[:300])
    qh = max(qh, key=lambda wd: wd["y"])
    box_lots = sorted({lot_norm(wd["text"]) for wd in words if wd["y"] < qh["y"] - 4 and lot_norm(wd["text"])})
    if len(box_lots) != 1:
        # 2026-12-10 DASH-FG-151 (Chicken Patty): whole-window OCR read the lot as "FN01227/10122\u00f601"
        # (a 6 read as o-umlaut) -> no clean lot number, stop. Re-read only the window part above the
        # grid at larger zooms; a lot number is still accepted only when it reads cleanly (lot_norm).
        for sc in (2, 3, 4, 1.5):
            try:
                more = D.ocr(int(R.left), int(R.top), int(R.right), int(qh["y"]) - 4, scale=sc)
            except Exception:
                continue
            found = {lot_norm(wd["text"]) for l in more for wd in l["words"] if lot_norm(wd["text"])}
            found |= {lot_norm(l["text"]) for l in more if lot_norm(l["text"])}
            if len(found) == 1:
                box_lots = sorted(found)
                break
    rows = [(lot_norm(wd["text"]), wd) for wd in words if wd["y"] > qh["y"] + qh["h"] and lot_norm(wd["text"])]
    if loose and not rows:   # DASH-FG-1001: a row lot_norm refuses is still seen; save_lot proves it by the item's alias
        rows = [(lot_loose(wd["text"]), wd) for wd in words if wd["y"] > qh["y"] + qh["h"] and lot_loose(wd["text"])]
    pairs = []
    for s in words:
        if s["text"].strip() != "Save":
            continue
        add = next((a for a in words if a["text"].strip() == "Add" and abs(a["y"] - s["y"]) < 6
                    and 0 < a["x"] - (s["x"] + s["w"]) < 80), None)
        pairs.append((s, add))
    save_add = [(s, a) for s, a in pairs if a]
    save = [s for s, a in pairs if not a and s["y"] < R.top + (R.bottom - R.top) * 0.3]
    return {"R": R, "lines": lines, "text": text, "qty_header": qh, "box_lots": box_lots, "rows": rows,
            "counts": added_counts(text),
            "save_add": ((save_add[0][0]["x"] + save_add[0][1]["x"] + save_add[0][1]["w"]) / 2, save_add[0][0]["y"] - 20) if len(save_add) == 1 else None,
            "save": (save[0]["x"] + save[0]["w"] / 2, save[0]["y"] - 20) if len(save) == 1 else None,
            "saved_msg": bool(re.search(r"Saved\s*Succes", text, re.I))}


def lot_counts(dlg, st=None):
    """'Added: Batch Numbers X of Y' of the lot window. 2026-12-09/10 owner's PC (1920 px wide
    window): the whole-window OCR often misses this bottom line -> re-read the bottom strip at a few
    scales. None when still not read."""
    if st and st.get("counts"):
        return st["counts"]
    R = dlg.rectangle()
    for i in range(3):
        for sc in (2, 3, 1):
            t = " ".join(l["text"] for l in D.ocr(R.left, int(R.bottom - (R.bottom - R.top) * 0.18), R.right, R.bottom, scale=sc))
            c = added_counts(t)
            if c:
                return c
        nap(0.5)
    return None


def answer_message(w, log, out_dir, name, ok_rx=r"Saved|Succes"):
    """A second PACT pop-up over the lot window / form: a success message is closed with its Ok
    (allowed in a save run); anything else stops the run."""
    ds = D.dialogs(w)
    top = ds[-1]
    R = top.rectangle()
    lines = D.ocr_rect(R)
    text = " | ".join(l["text"] for l in lines)
    D.shot(os.path.join(out_dir, name), R)
    log("PACT message: " + text[:300])
    if not re.search(ok_rx, text, re.I):
        raise Stop("PACT asked: %s" % text[:200])
    ok = next((wd for l in lines for wd in l["words"] if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I)), None)
    if not ok:
        raise Stop("PACT message without an Ok button read: %s" % text[:200])
    press(*D.center(ok), label="Ok"); nap(1.0)
    return text


def search_box_at(words):
    """Pure, tested. OCR words of the lot window -> (x, y) of the search text box: right of the
    "Contains" filter, left of the "Search" button, on the same row. None if not found once."""
    con = [wd for wd in words if re.fullmatch(r"Contains\W*", wd["text"].strip(), re.I)]
    sea = [wd for wd in words if re.fullmatch(r"\W*Search", wd["text"].strip(), re.I)]
    pairs = [(c, s) for c in con for s in sea
             if abs((c["y"] + c["h"] / 2) - (s["y"] + s["h"] / 2)) <= 25 and s["x"] > c["x"] + c["w"] + 20]
    if len(pairs) != 1:
        # 09:12 run: OCR missed the "Contains" combo text; the text box sits just left of the button
        if not con and len(sea) == 1:
            s = sea[0]
            return (s["x"] - 70, s["y"] + s["h"] / 2)
        return None
    c, s = pairs[0]
    return ((c["x"] + c["w"] + 30 + s["x"] - 10) / 2, c["y"] + c["h"] / 2)


def search_existing_lot(dlg, lot, st, out_dir, log):
    """Lot window after "Duplicate batch number": type the lot in the window's Search box and run the
    search. Typing/searching is a screen change only. Returns lot_read() with the listed row(s)."""
    words = [wd for l in st["lines"] for wd in l["words"]]
    at = search_box_at(words)
    if not at:
        cand = [(wd["text"], wd["x"], wd["y"], wd["w"], wd["h"]) for wd in words
                if re.search(r"Contains|Search|Batch", wd["text"], re.I)]
        log("Search box not found; candidate words: %s" % cand)
        raise Stop("lot %s exists (Duplicate batch number) but the lot window's Search box was not found; receipt NOT posted" % lot)
    log("Duplicate batch number: searching the existing lot %s (box at %s)" % (lot, at))
    D.click(*at); time.sleep(0.4)
    D.keys("^a"); paste(lot); time.sleep(0.3)
    D.keys("{ENTER}"); nap(2.0)
    s3 = lot_read(dlg)
    if not s3["rows"]:
        sea = next(wd for wd in words if re.fullmatch(r"Search", wd["text"].strip(), re.I))
        press(sea["x"] + sea["w"] / 2, sea["y"] + sea["h"] / 2, label="Search")
        nap(2.5)
        s3 = lot_read(dlg)
    D.shot(os.path.join(out_dir, "8e-existing-lot-searched.jpg"), dlg.rectangle())
    log("after the lot search: rows %s, %s" % ([r[0] for r in s3["rows"]], s3["counts"]))
    return s3


def lot_grid_cell(words, qh):
    """Pure, tested. OCR words of the lot window + its grid header 'Quantity' -> (x, y) of grid
    row 1's Batch Number cell: under the header word 'Batch' of the grid (same row as 'Quantity'),
    at the height of row number '1'. None when the header is not read once."""
    hy = qh["y"] + qh["h"] / 2
    hdr = [wd for wd in words if re.fullmatch(r"Batch", wd["text"].strip(), re.I)
           and abs((wd["y"] + wd["h"] / 2) - hy) <= 8 and wd["x"] < qh["x"]]
    if len(hdr) != 1:
        return None
    h = hdr[0]
    ones = [wd for wd in words if wd["text"].strip() in ("1", "l", "I", "|") and wd["x"] < h["x"]
            and qh["y"] + qh["h"] - 2 <= wd["y"] < qh["y"] + qh["h"] + 40]
    y = min(wd["y"] + wd["h"] / 2 for wd in ones) if ones else hy + 22
    return (h["x"] + 30, y)


def lot_in_list(words, lot):
    """Pure, tested. OCR words of the opened Batch Number drop-down -> the one word that reads as
    `lot` (lot_norm), else None (none, or more than one)."""
    hit = [wd for wd in words if lot_norm(wd["text"]) == lot]
    return hit[0] if len(hit) == 1 else None


def lot_dd_arrow(words, qh, at):
    """Pure, tested. The small drop-down arrow at the right end of grid row 1's Batch Number cell:
    just left of the next grid header after 'Batch Number' (e.g. 'Manufactu...'), at the row's
    height. 09:58 run (owner screenshot): clicking the middle of the cell only put it in edit mode,
    the list did not open; the arrow opens it. None when that next header is not read."""
    hy = qh["y"] + qh["h"] / 2
    nxt = sorted((wd for wd in words if abs((wd["y"] + wd["h"] / 2) - hy) <= 8
                  and at[0] + 20 < wd["x"] < qh["x"] and not re.fullmatch(r"Number", wd["text"].strip(), re.I)),
                 key=lambda wd: wd["x"])
    return (nxt[0]["x"] - 22, at[1]) if nxt else None


def pick_existing_lot(dlg, lot, st, out_dir, log):
    """Owner's video 2026-12-09 (15-45-51): for the 2nd / 3rd receipt of an item on the same day the
    day's lot already exists. In the lot window: click grid row 1's Batch Number cell, open its
    drop-down (the item's existing lots) with the arrow at the cell's right end, and pick the LAST
    entry (owner 2026-12-09 "choose last batch": the newest lot = today's). save_lot() then checks
    that the row is exactly our lot, sets the Quantity and presses Save as for a new lot.
    Clicking / picking is a screen change only. Returns lot_read() after the pick."""
    words = [wd for l in st["lines"] for wd in l["words"]]
    at = lot_grid_cell(words, st["qty_header"])
    if not at:
        raise Stop("lot %s exists but the lot window's grid 'Batch Number' cell was not found; receipt NOT posted" % lot)
    arrow = lot_dd_arrow(words, st["qty_header"], at)
    R = dlg.rectangle()
    log("lot %s already exists: opening the Batch Number drop-down of grid row 1 (cell %s, arrow %s)" % (lot, at, arrow))
    D.click(*at); nap(0.8)
    opened, seen = False, []
    for opener in ("arrow", "%{DOWN}", "{F4}"):
        if opener == "arrow":
            if not arrow:
                continue
            D.click(*arrow)
        else:
            D.keys(opener)
        # 2026-12-28 DASH-FG-1001: the robot's own picture showed the list open with two lots, but the one read
        # 0.6 s after the click found none, and the next opener then closed the list again. Each opener now gets
        # four reads (the 2nd and 4th enlarged) before another one is tried.
        for n in range(4):
            nap(1.2)
            box = (R.left, int(at[1]) + 6, R.right, min(R.bottom, int(at[1]) + 260))
            try:
                lines = D.ocr(*box, scale=3) if n % 2 else D.ocr(*box)
            except Exception:
                lines = D.ocr(*box)
            seen = [lot_seen(wd["text"]) for l in lines for wd in l["words"] if lot_seen(wd["text"])]
            if seen:
                break
        if seen:
            opened = True
            break
    D.shot(os.path.join(out_dir, "8e-lot-dropdown.jpg"), R)
    log("Batch Number drop-down lists %s" % seen)
    if not opened:
        D.keys("{ESC}")
        raise Stop("lot %s exists but the Batch Number drop-down did not open (no lots read); receipt NOT posted" % lot)
    # the LAST entry of the list (owner): End + Enter also reaches it when the list scrolls
    D.keys("{END}"); nap(0.5)
    D.keys("{ENTER}"); nap(1.2)
    D.keys("{TAB}"); nap(1.0)
    s3 = lot_read(dlg, loose=True)
    D.shot(os.path.join(out_dir, "8e-existing-lot-picked.jpg"), R)
    log("after picking the last lot of the list: rows %s, %s" % ([r[0] for r in s3["rows"]], s3["counts"]))
    return s3


LOT_REUSE_LISTED = False   # WIP robot: lots already listed -> the latest one is used, no new lot
LISTED_LOT_RE = r"[A-Z]{1,4}[0-9]{5,}"   # a WIP lot in the lot window grid, e.g. WP0085247


def listed_lots(words, qh):
    """Pure, tested. Lot window OCR words + its 'Quantity' header word -> the lot numbers listed in
    the grid (below the header), top to bottom, as [(text, word)]. FG lot numbers (FN0069/...) are
    not matched (FG keeps save_lot)."""
    out = []
    for wd in words or []:
        t = re.sub(r"\s+", "", str(wd.get("text") or "")).upper()
        if wd["y"] > qh["y"] + qh["h"] and re.fullmatch(LISTED_LOT_RE, t):
            out.append((t, wd))
    return sorted(out, key=lambda p: p[1]["y"])


def use_listed_lot(w, dlg, qty, out_dir, log, really):
    """WIP lot window (same rule as lotDialog in wip_post.js, owner 2026-12-04: "Save & Add, or if a
    batch exists, the latest batch is taken"). 2026-12-12 DASH-WIP-189: PACT had already made lot
    WP0085247 at Link Info Ok and listed it, so no Manufactury Date box was shown. None when no lot
    is listed (then the dates + Save & Add path runs); else the latest listed lot gets Quantity = Y of
    "Added: Batch Numbers X of Y" and the window's Save is pressed. Dates of that lot are PACT's own."""
    st = lot_read(dlg)
    lots = listed_lots([wd for l in st["lines"] for wd in l["words"]], st["qty_header"])
    if not lots:
        return None
    lot, wd = lots[-1]
    counts = lot_counts(dlg, st)
    need = (counts or (None, None))[1]
    res = {"lot": lot, "listed": [t for t, _ in lots], "counts_before": counts, "reused_lot": True}
    log("lot window already lists %s: using the latest, %s (%s)" % ([t for t, _ in lots], lot, counts))
    if not need or abs(need - float(qty)) > 1e-6:
        raise Stop("lot window: 'Added: Batch Numbers X of Y' read as %s, expected Y = challan qty %s (nothing posted)" % (counts, qty))
    if not really:
        D.shot(os.path.join(out_dir, "8d-lot-window-checked.jpg"), st["R"])
        res["note"] = "no-save check: would set lot %s Quantity to %g and press Save" % (lot, need)
        return res
    qh = st["qty_header"]
    qx, ry = qh["x"] + qh["w"] / 2, wd["y"] + wd["h"] / 2
    done, now = False, None
    for tries in range(1, 4):
        if tries == 2:
            D.click(qx, ry, double=True)
        else:
            D.click(qx, ry)
        time.sleep(0.5 * tries)
        if tries == 3:
            D.keys("{F2}"); time.sleep(0.3)
        paste("%g" % need) if tries == 1 else D.keys("^a" + "%g" % need)
        time.sleep(0.2)
        D.keys("{TAB}"); nap(1.0)
        now = lot_counts(dlg)
        log("lot %s Quantity try %d: note %s" % (lot, tries, now))
        if now and now[0] == need and now[1] == need:
            done = True
            break
    D.shot(os.path.join(out_dir, "8f-lot-qty-set.jpg"), dlg.rectangle())
    if not done:
        raise Stop("lot %s: Quantity not set to %g (note %s); receipt NOT posted" % (lot, need, now))
    st3 = lot_read(dlg)
    if not st3["save"]:
        raise Stop("lot window: Save not read after the Quantity (receipt not posted)")
    press(*st3["save"], label="Save")
    WRITES.append("lot %s qty %g" % (lot, need))
    log("lot window Save pressed (lot %s, Quantity %g)" % (lot, need))
    for _ in range(40):
        nap(0.5)
        ds = D.dialogs(w)
        if not ds:
            break
        if len(ds) > 1:
            answer_message(w, log, out_dir, "8g-lot-save-message.jpg")
    if D.dialogs(w):
        raise Stop("lot window still open after its Save (receipt not posted)")
    res.update(qty_set=need, saved=True)
    return res


def save_lot(w, dlg, qty, out_dir, log, really, mfg=None):
    """Lot window after the dates (same steps as lotDialog in wip_post.js for FG):
    no lot listed yet -> Batch Number box must be an FG lot number -> Save & Add (creates the lot
    record) -> exactly our lot listed -> its Quantity = Y of "Added: Batch Numbers X of Y"
    (3 tries, until "Y of Y") -> the window's Save -> window closed.
    really=False (no-save check): reads everything and locates the buttons, presses nothing."""
    st = lot_read(dlg)
    res = {"lot_no": st["box_lots"], "rows_before": [r[0] for r in st["rows"]], "counts_before": st["counts"],
           "save_add_at": st["save_add"], "save_at": st["save"]}
    log("lot window read: " + json.dumps(res))
    if st["rows"]:
        raise Stop("lot window already lists %d lot(s) %s; a person checks this batch (nothing saved)"
                   % (len(st["rows"]), [r[0] for r in st["rows"]]))
    if len(st["box_lots"]) != 1:
        # DASH-FG-198: the lot read with a look-alike/dropped character; match it to line 1's alias
        qy = st["qty_header"]["y"] - 4
        above = [wd["text"] for l in st["lines"] for wd in l["words"] if wd["y"] < qy]
        above += [" ".join(wd["text"] for wd in l["words"] if wd["y"] < qy) for l in st["lines"]]
        alias, got = alias_cached(RUN_ITEM), None
        if alias:
            got = lot_by_alias(above, alias)
            log("lot window: no clean lot number; by the alias kept for %s %r (no line read): %s" % (RUN_ITEM, alias, got))
        if not got:
            try:
                alias = (line_one(w)[0] or {}).get("Product Alias Code")
            except Exception:
                alias = None
            got = lot_by_alias(above, alias)
            log("lot window: no clean lot number; by line 1 alias %r: %s" % (alias, got))
            if got:
                alias_remember(RUN_ITEM, alias)
        if got:
            st["box_lots"] = [got]
            res["lot_no"] = [got]
            res["lot_by_alias"] = True
    if len(st["box_lots"]) != 1:
        raise Stop("lot window: Batch Number box read as %s (expected one FG lot number; nothing saved)" % st["box_lots"])
    lot = st["box_lots"][0]
    # owner 2026-12-30: the batch number's date and the Mfg must be the same day; PACT makes the number itself
    # (from its own date), so a different day stops here, before Save & Add (nothing saved)
    code_day = lot_code_date(lot)
    if mfg and code_day and code_day != mfg:
        raise Stop("lot window: PACT's batch number %s is dated %s but the Mfg typed is %s (FG entry day, IST); "
                   "receipt NOT posted, check PACT's date" % (lot, code_day, mfg))
    if mfg and not code_day:
        log("lot window: no date read in batch number %r; Mfg %s not compared" % (lot, mfg))
    if not st["save_add"] or not st["save"]:
        raise Stop("lot window: Save & Add / Save buttons not read (nothing saved)")
    if not really:
        D.shot(os.path.join(out_dir, "8d-lot-window-checked.jpg"), st["R"])
        res["note"] = "no-save check: would press Save & Add for lot %s here" % lot
        return res
    press(*st["save_add"], label="Save & Add")
    WRITES.append("lot " + lot)
    log("Save & Add pressed for lot " + lot)
    got = None
    for _ in range(30):
        nap(0.5)
        if not D.dialogs(w):
            # 2026-12-09 08:35 / 08:45 runs: the Quantity box of the lot window comes pre-filled with the
            # full qty, so Save & Add allocates all of it and PACT closes the window by itself. Accept it
            # only when FG line 1 now carries exactly this lot and the challan qty.
            nap(1.0)
            D.shot(os.path.join(out_dir, "8e-lot-window-closed-by-pact.jpg"), w.rectangle())
            line, _ = line_one(w)
            log("lot window closed by PACT after Save & Add; line 1: " + json.dumps(line)[:400])
            why = lot_on_line(line, lot, qty)
            if why:
                raise Stop("lot %s created, PACT closed the lot window, but %s; receipt NOT posted" % (lot, why))
            res.update(lot=lot, qty_set=qty, saved=True, closed_by_pact=True)
            log("lot %s on line 1 with Qty %s: going on to Post" % (lot, qty))
            return res
        if len(D.dialogs(w)) > 1:
            answer_message(w, log, out_dir, "8e-lot-saved-message.jpg")
            continue
        s2 = lot_read(dlg)
        if s2["rows"]:
            got = s2
            break
        if re.search(r"Duplicate\s*batch", s2["text"], re.I):
            # owner 2026-12-09: a second receipt of the item the same day reuses the day's existing lot.
            # 09:03 run: PACT answers Save & Add with "Duplicate batch number" in the window -> find the
            # existing lot: the Search box did not list it (09:26 run), so pick it from grid row 1's
            # Batch Number drop-down as in the owner's video; it must then be the only row.
            got = pick_existing_lot(dlg, lot, s2, out_dir, log)
            res["reused_lot"] = True
            break
    listed = [r[0] for r in got["rows"]] if got else []
    if len(listed) == 1 and listed[0] != lot and lot_same(listed[0], lot):
        # 2026-12-28 DASH-FG-975: one lot, read two ways on the screen (look-alike characters only)
        best = lot_better(listed[0], lot)
        log("lot read as %s in the Batch Number box and as %s in the grid: the same lot, look-alike "
            "characters only; going on with %s" % (lot, listed[0], best))
        if "lot " + lot in WRITES:
            WRITES[WRITES.index("lot " + lot)] = "lot " + best
        lot = best
        listed = [lot]
        res["lot_no"] = [lot]
    elif len(listed) == 1 and listed[0] != lot and res.get("reused_lot"):
        # 2026-12-28 DASH-FG-1001: the day's lot picked from the item's own list, read differently from the box
        # (a digit misread). Ours only with the same date part and the item's exact alias from line 1.
        alias = alias_cached(RUN_ITEM)
        mine = lot_by_item(listed[0], lot, alias)
        if not mine:
            try:
                alias = (line_one(w)[0] or {}).get("Product Alias Code")
            except Exception:
                alias = None
            mine = lot_by_item(listed[0], lot, alias)
            if mine:
                alias_remember(RUN_ITEM, alias)
        log("lot read as %s in the Batch Number box and as %s in the grid; by the item's alias %r and the date part: %s"
            % (lot, listed[0], alias, mine or "not proven to be the same lot"))
        if mine:
            if "lot " + lot in WRITES:
                WRITES[WRITES.index("lot " + lot)] = "lot " + mine
            lot = mine
            listed = [lot]
            res["lot_no"] = [lot]
            res["lot_by_alias"] = True
    if not got or listed != [lot]:
        try:   # 2026-12-09: record what PACT shows when the lot row is not read
            ds = D.dialogs(w)
            log("after Save & Add: %d pop-up(s) %s" % (len(ds), [(d.window_text(), str(d.rectangle())) for d in ds]))
            D.shot(os.path.join(out_dir, "8e-after-save-add.jpg"), w.rectangle())
            for i, d in enumerate(ds):
                log("pop-up %d OCR: %s" % (i, " | ".join(l["text"] for l in D.ocr_rect(d.rectangle()))[:900]))
            log("line 1 now: " + json.dumps(line_one(w)[0])[:500])
        except Exception as e:
            log("after Save & Add diagnostics failed: %r" % (e,))
        raise Stop("after Save & Add the lot window lists %s, expected only %s"
                   % ([r[0] for r in got["rows"]] if got else "nothing", lot))
    got["counts"] = lot_counts(dlg, got)
    need = (got["counts"] or (None, None))[1]
    if not need or need <= 0:
        raise Stop("lot window: 'Added: Batch Numbers X of Y' not read: " + got["text"][:200])
    res["need"] = need
    log("lot %s listed; %s; setting its Quantity to %g (challan qty %s)" % (lot, got["counts"], need, qty))
    qh = got["qty_header"]
    qx = qh["x"] + qh["w"] / 2
    ry = got["rows"][0][1]["y"] + got["rows"][0][1]["h"] / 2
    done = False
    for tries in range(1, 4):
        if tries == 2:
            D.click(qx, ry, double=True)
        else:
            D.click(qx, ry)
        time.sleep(0.5 * tries)
        if tries == 3:
            D.keys("{F2}"); time.sleep(0.3)
        paste("%g" % need) if tries == 1 else D.keys("^a" + "%g" % need)
        time.sleep(0.2)
        D.keys("{TAB}"); nap(1.0)
        now = lot_counts(dlg)
        log("lot Quantity try %d: note %s" % (tries, now))
        if now and now[0] == need and now[1] == need:
            done = True
            break
    D.shot(os.path.join(out_dir, "8f-lot-qty-set.jpg"), dlg.rectangle())
    if not done:
        raise Stop("lot %s created but its Quantity is not %g (note %s); the receipt is NOT posted" % (lot, need, now))
    st3 = lot_read(dlg)
    if not st3["save"]:
        raise Stop("lot window: Save not read after the Quantity (receipt not posted)")
    press(*st3["save"], label="Save")
    log("lot window Save pressed")
    for _ in range(40):
        nap(0.5)
        ds = D.dialogs(w)
        if not ds:
            break
        if len(ds) > 1:
            answer_message(w, log, out_dir, "8g-lot-save-message.jpg")
    if D.dialogs(w):
        raise Stop("lot window still open after its Save (receipt not posted)")
    res.update(lot=lot, qty_set=need, saved=True)
    return res


ISSUE_NOT_POSTED = r"Issue\s*voucher\s*posting\s*process\s*has\s*not"
NOT_POSTED_ISSUE = "NOT posted: PACT says the material issue (Issue voucher) for this job is not posted yet"


class NotPosted(Stop):
    """PACT refused the Post; the receipt is not in PACT (the lot may have been made)."""


def refuse_not_posted(w, lines, out_dir, log):
    """Run 2026-12-08 12:54 (DASH-FG-109): after Post PACT said the Issue voucher is not posted.
    Its Ok only acknowledges; PACT then opens a 'Packing Material Consumptions' draft: Cancel it
    and close the FG draft without saving (the same steps were done by hand and saved nothing)."""
    ok = next((wd for l in lines for wd in l["words"] if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I)), None)
    if ok:
        press(*D.center(ok), label="Ok"); nap(2.0)
    for _ in range(3):
        ds = D.dialogs(w)
        if not ds:
            break
        R = ds[-1].rectangle()
        ls = D.ocr_rect(R)
        t = " | ".join(l["text"] for l in ls)
        D.shot(os.path.join(out_dir, "11b-after-issue-warning.jpg"), R)
        log("PACT after the Issue warning: " + t[:200])
        cancel = next((wd for l in ls for wd in l["words"] if wd["text"].strip().lower() == "cancel"), None)
        if not (re.search(r"Packing\s*Material\s*Consumptions", t, re.I) and cancel):
            raise NotPosted(NOT_POSTED_ISSUE + "; PACT then showed a window the robot does not know, left open: " + t[:120])
        D.click(*D.center(cancel)); nap(2.0)
    if not D.dialogs(w):
        close_fg_tabs(w)
        log("FG draft closed without saving")
    raise NotPosted(NOT_POSTED_ISSUE + ". Post the issue in PACT, then press Retry")


def saved_doc(text):
    """Pure, tested. PACT's banner 'Saved as FGRN-26-27/8461 [Posted]' -> 'FGRN-26-27/8461'. Only text
    after 'Saved as' counts (the Doc No boxes of the next blank form also read like 26-27/8462)."""
    m = re.search(r"Saved\s*as\s*(.{0,40})", str(text or ""), re.I)
    return doc_from_text(m.group(1)) if m else None


PACK_TEST_FILE = os.environ.get("FG_DESK_PACK_TEST_FILE", os.path.join(HERE, "PACKING_TEST"))
PACK_CODE_RE = re.compile(r"[A-Z]{2}[0-9O]{3,5}")
NUM_RE = re.compile(r"\(?-?[0-9][0-9,]*(\.[0-9]+)?\)?")


def ind_num(t):
    """Pure, tested. '1,55,796.41' -> 155796.41; '-12.5' / '(12.5)' -> -12.5; else None."""
    t = str(t or "").strip()
    if not NUM_RE.fullmatch(t):
        return None
    neg = t.startswith("-") or t.startswith("(")
    v = float(t.strip("()-").replace(",", ""))
    return -v if neg else v


_OCR_DIGIT = str.maketrans({"l": "1", "I": "1", "|": "1", "O": "0", "o": "0"})


def loose_num(t):
    """Pure, tested. A VarQty cell as OCR may give it when ind_num() refuses it (owner 2026-12-12 "speed up
    the FG": RM0393's 1,66,008.81 was not read on DASH-FG-188 and 202, then the full UIA read took 67 s).
    Commas read as dots ('1.66.008.81'), a leading 1 read as l / I / |, O for 0. Only for text that is
    otherwise all digits and separators with at least 4 digits; the sign ('-' or brackets) is kept, and
    only the LAST dot can be the decimal point. Else None."""
    t = str(t or "").strip().replace(" ", "")
    neg = t.startswith("-") or t.startswith("(")
    body = t.strip("()-").translate(_OCR_DIGIT)
    if not re.fullmatch(r"[0-9][0-9.,]*[0-9]", body) or sum(ch.isdigit() for ch in body) < 4:
        return None
    last = max(body.rfind("."), body.rfind(","))
    if last >= 0 and body[last] == "." and len(body) - last - 1 <= 6:
        whole, frac = re.sub(r"[.,]", "", body[:last]), body[last + 1:]
        v = float(whole + "." + frac)
    else:
        v = float(re.sub(r"[.,]", "", body))
    return -v if neg else v


def var_num(t):
    """Pure. A VarQty cell's number: as written, else the tolerant OCR reading."""
    n = ind_num(t)
    return n if n is not None else loose_num(t)


def packing_var_rows(words):
    """Pure, tested. OCR words of the Packing Material Consumptions window -> [(product code, VarQty
    number or None)] for every grid row that shows a product code (WP0105, RM0421 ...). The VarQty
    number is the one under the 'VarQty' header on the code's row; the totals line under the grid
    has no code, so it is not a row. [] when the header is not read once."""
    hdr = [wd for wd in words if re.fullmatch(r"Var\s*Qty", wd["text"].strip(), re.I)]
    if len(hdr) != 1:
        return []
    h = hdr[0]
    rows = []
    for c in sorted((wd for wd in words if PACK_CODE_RE.fullmatch(wd["text"].strip()) and wd["y"] > h["y"] + h["h"]),
                    key=lambda wd: wd["y"]):
        cy = c["y"] + c["h"] / 2
        line = [wd for wd in words if abs((wd["y"] + wd["h"] / 2) - cy) <= 8]
        n = var_cell(line, h)
        rows.append((c["text"].strip(), n))
    return rows


def var_cell(line_words, h):
    """Pure, tested. Words of one grid row + the 'VarQty' header word -> the VarQty number, else None.
    2026-12-11 DASH-FG-154: a long number (1,344,926.25) sticks out left of the header, so the old
    narrow band missed it. Numbers are right-aligned: the cell is the number whose right edge is
    nearest the header's right edge (within 40 px) and whose left part overlaps the column."""
    right = h["x"] + h["w"]
    nums = [wd for wd in line_words if var_num(wd["text"]) is not None
            and abs((wd["x"] + wd["w"]) - right) <= 40 and wd["x"] + wd["w"] >= h["x"] - 10]
    if len(nums) == 1:
        return var_num(nums[0]["text"])
    lo, hi = h["x"] - 45, h["x"] + h["w"] + 25   # the old rule, when the new one finds none / more than one
    old = [wd for wd in line_words if lo <= wd["x"] + wd["w"] / 2 <= hi and var_num(wd["text"]) is not None]
    return var_num(old[0]["text"]) if len(old) == 1 else None


def join_close(words, gap=10):
    """Pure, tested. Words on one line whose gap is under `gap` px are joined into one word, so a number
    OCR split in two ("-1,344," + "717.06") is read whole, never as its last piece."""
    out = []
    for wd in sorted(words, key=lambda w: w["x"]):
        if out and wd["x"] - (out[-1]["x"] + out[-1]["w"]) < gap:
            p = out[-1]
            out[-1] = dict(p, text=p["text"] + wd["text"], w=wd["x"] + wd["w"] - p["x"])
        else:
            out.append(dict(wd))
    return out


def reread_value(ws, h):
    """Pure, tested. VarQty from a zoomed re-read. DASH-FG-172: joining close words also joined the Qty
    cell next to it, so nothing was read -> read both ways: as OCR gave it, and with close words joined
    (a number split in two). If either reading is zero or negative, the lower one is kept, so a split
    negative number never passes as positive; else the reading as OCR gave it."""
    raw, joined = var_cell(ws, h), var_cell(join_close(ws), h)
    got = [n for n in (raw, joined) if n is not None]
    if not got:
        return None
    if min(got) <= 0:
        return min(got)
    return raw if raw is not None else joined


def code_key(t):
    """Pure. A product code as OCR may read it: O and 0 (and I and 1) count as the same."""
    return str(t or "").strip().upper().replace("O", "0").replace("I", "1")


def packing_cells(words, rows, left=140, half=12):
    """Pure, tested. For each row whose VarQty is None: (code, (left, top, right, bottom)) of its VarQty
    cell, from the 'VarQty' header column and the code's line."""
    hdr = [wd for wd in words if re.fullmatch(r"Var\s*Qty", wd["text"].strip(), re.I)]
    if len(hdr) != 1:
        return []
    h = hdr[0]
    lo, hi = h["x"] - left, h["x"] + h["w"] + 30   # wide enough for a long number (right-aligned)
    out = []
    for code, v in rows:
        if v is not None:
            continue
        # 2026-12-11 DASH-FG-165: RM0441 was not re-read (43 s full UIA read) -> OCR's O/0 mix-up allowed
        c = next((wd for wd in words if code_key(wd["text"]) == code_key(code) and wd["y"] > h["y"] + h["h"]), None)
        if c is not None:
            cy = c["y"] + c["h"] / 2
            out.append((code, (int(lo), int(cy - half), int(hi), int(cy + half))))
    return out


def packing_reread_missing(words, rows, log):
    got = dict(rows)
    hdrs = [wd for wd in words if re.fullmatch(r"Var\s*Qty", wd["text"].strip(), re.I)]
    # 2026-12-11 DASH-FG-165: a 7-digit VarQty (1,344,717.06) was missed by every zoom of the normal crop
    # -> then a wider, taller crop and two more zooms, still before the slow full UIA read
    for left, half, zooms in ((140, 12, (3, 4, 2)), (230, 16, (3, 5, 4, 2))):
        for code, (l, t, r, b) in packing_cells(words, [(c, got.get(c)) for c, _ in rows], left, half):
            for sc in zooms:
                try:
                    ws = [wd for ln in D.ocr(l, t, r, b, scale=sc) for wd in ln["words"]]
                except Exception:
                    continue
                n = reread_value(ws, hdrs[0])
                if n is not None:
                    got[code] = n
                    log("Packing VarQty of %s re-read (zoom %s%s): %s" % (code, sc, "" if left == 140 else ", wide", n))
                    break
    missing = [c for c, _ in rows if got.get(c) is None]
    if missing:
        log("Packing VarQty still not read for %s after the zoomed re-reads" % missing)
        for code in missing:   # what OCR gave on that line, so the next fix is not a guess
            c = next((wd for wd in words if code_key(wd["text"]) == code_key(code)), None)
            if c is not None:
                cy = c["y"] + c["h"] / 2
                line = sorted((wd for wd in words if abs((wd["y"] + wd["h"] / 2) - cy) <= 8), key=lambda wd: wd["x"])
                log("Packing row %s as OCR read it: %s" % (code, " | ".join("%s@%d" % (wd["text"], wd["x"]) for wd in line)[:400]))
    return [(c, got.get(c)) for c, _ in rows]


def uia_grid_rows(w):
    """All rows of a PACT DataGrid as [{column header: cell text}] (UIA, read only), top to bottom."""
    heads = [(h.rectangle().left, h.window_text()) for h in w.descendants(control_type="HeaderItem")
             if h.element_info.class_name == "DataGridColumnHeader"]
    rows = sorted((r for r in w.descendants(control_type="DataItem") if r.element_info.class_name == "DataGridRow"),
                  key=lambda r: r.rectangle().top)
    out = []
    for row in rows:
        d = {}
        for c in row.children():
            name = next((t for hx, t in heads if abs(hx - c.rectangle().left) <= 2), None)
            if name:
                d[name] = c.window_text()
        out.append(d)
    return out


def packing_rows_from_grid(rows):
    """Pure, tested. uia_grid_rows() of the Packing window -> [(Product Code, VarQty number or None)]
    for the rows that have a product code."""
    out = []
    for r in rows:
        code = str(r.get("Product Code") or "").strip()
        if code:
            out.append((code, ind_num(str(r.get("VarQty") or "").strip())))
    return out


def packing_rows_uia(pk):
    return packing_rows_from_grid(uia_grid_rows(pk))


def packing_problem_dash(rows):
    """Pure, tested. Owner 2026-12-15: the PM issue is checked on the dashboard, so only 'no product
    row read at all' stops the packing Ok; unread or negative Var Qty is logged. None = fine, else why."""
    return None if rows else "Packing Material Consumptions: no product rows read"


def packing_problem(rows):
    """Pure, tested. Owner 2026-12-09: Ok only when every VarQty is positive. None = fine, else why."""
    if not rows:
        return "Packing Material Consumptions: no product rows / VarQty read"
    bad = [(c, v) for c, v in rows if v is None or v <= 0]
    if bad:
        return "Packing Material Consumptions: VarQty not positive (or not read) for %s" % bad
    return None


PACK_SHORT = []      # packing lines with VarQty <= 0 at the last packing Ok (code + name as PACT shows them)
PACK_REFUSED_WAIT = 20   # s the packing window may stay open after its Ok when a line is short, then Cancel
PACK_SAVE_WAIT = 180     # s the packing window may stay open after its Ok (PACT still saving), then Cancel
PACK_WIP_LOTS = []       # WIP lines of the last packing window as PACT showed them: "WP0198 lot 267"


def note_state(before, after):
    """Pure, tested. 2027-01-01 DASH-FG-1415: the Doc No read after Post was "0" (a misread), so the self-check looked
    at receipts 1-3. A number under 100 read after Post is replaced by the Draft number read before Post."""
    a = dict(after or {})
    no = str(a.get("no") or "")
    if not (no.isdigit() and int(no) >= 100) and str((before or {}).get("no") or "").isdigit():
        a["no"] = before["no"]
        a["prefix"] = a.get("prefix") or before.get("prefix") or ""
    return a


def packing_wait_step(since_ok):
    """Pure, tested. Seconds since the packing Ok, window still open, no message -> 'wait' or 'cancel'."""
    return "wait" if since_ok <= PACK_SAVE_WAIT else "cancel"


def packing_wip_lots(lines):
    """Pure, tested. OCR lines of the packing window -> ["WP0198 lot 267", ...]: each WIP row (code WP....)
    with the last word of its row (the BatchNo column is the grid's right-most column), for the note."""
    out = []
    for l in lines or []:
        ws = [wd["text"].strip() for wd in sorted(l.get("words") or [], key=lambda wd: wd["x"])]
        codes = [t for t in ws if re.fullmatch(r"WP\d{3,5}", code_key(t))]
        if codes and len(ws) > 3:
            out.append("%s lot %s" % (code_key(codes[0]), ws[-1]))
    return out


def packing_stuck_note(wip):
    """Pure, tested. The challan note when the packing window stayed open PACK_SAVE_WAIT s after Ok, no message."""
    what = (" The WIP line(s): %s; check that lot in PACT (or enter this receipt by hand, choosing the WIP lot)."
            % "; ".join(wip)) if wip else ""
    return ("NOT posted: PACT kept the Packing Material Consumptions window open %d s after Ok and gave no message, "
            "so the robot pressed Cancel and closed the draft (nothing saved).%s Then press Retry once."
            % (PACK_SAVE_WAIT, what))


def short_line_text(lines, code, var):
    """Pure, tested. OCR lines of the packing window + a short line's code and VarQty -> 'RM0415 Charcoal Lemonade
    Sticker (VarQty -2)': the item's name as PACT shows it on that row (the words after the code up to the unit)."""
    name = ""
    for l in lines or []:
        ws = [wd["text"].strip() for wd in l.get("words") or []]
        if code in ws:
            after = ws[ws.index(code) + 1:]
            keep = []
            for t in after:
                if t in ("Pcs", "Nos", "Kg", "KG", "Gms", "ML", "Ltr", "Pkt", "Bottle") or re.fullmatch(r"-?[\d,]+(\.\d+)?", t):
                    break
                keep.append(t)
            name = " ".join(keep)
            break
    v = ("%g" % var) if isinstance(var, (int, float)) else str(var)
    return ("%s %s (VarQty %s)" % (code, name, v)).replace("  ", " ")


def packing_refused_note(short):
    """Pure, tested. The challan note when PACT kept the packing window open after Ok because of short lines."""
    what = "; ".join(short) if short else "a packing item"
    return ("NOT posted: PACT did not take the packing Ok: no stock in PACT for %s. Issue it to production in PACT, "
            "then press Retry (Cancel pressed, nothing saved)" % what)


def packing_ok(w, pk, batch, out_dir, log):
    """Owner 2026-12-09: after Post PACT opens a 'Packing Material Consumptions' draft: Batch
    Allocation = the challan's FG batch, check every VarQty is positive, then its Ok -> PACT posts
    the FG receipt. While the test flag file (PACK_TEST_FILE) exists the robot presses Cancel
    instead of Ok and closes the FG draft without saving (owner: "please test the scenario first")."""
    D.shot(os.path.join(out_dir, "11c-packing-window.jpg"), pk.rectangle())
    tries = [("search", 0)] if os.path.exists(BATCH_SEARCH_FILE) else []
    tries += [("list", 0)]
    blind = [1, -1]
    n = 0
    while n < len(tries):
        how, shift = tries[n]
        n += 1
        try:
            set_batch_allocation(pk, batch or 1, out_dir, log, row_shift=shift, search=(how == "search"))
            break
        except Stop as e:
            if how == "search":
                # 2026-12-11 option 2 (opt-in): search did not give PACT's selection -> the old way
                log("Packing Batch Allocation (search): %s; picking from the list instead" % e)
                nap(0.6)   # no Esc here: in this window Esc could close Packing Material Consumptions
                continue
            if "Batch Allocation shows" not in str(e) or n >= 5:
                raise
            # DASH-FG-183: correct by the rows the click was off (read from what the box shows), not blindly
            off = pick_offset(str(e), LAST_BATCH_LIST, "Batch %s" % int(batch or 1))
            if off and abs(shift - off) <= 3:
                nxt = shift - off
                log("Packing Batch Allocation: %s; the click landed %+d row(s) off, picking again %+d" % (e, off, nxt))
            elif blind:
                nxt = blind.pop(0)
                log("Packing Batch Allocation: %s; picking again (%+d)" % (e, nxt))
            else:
                raise
            if ("list", nxt) in tries:
                raise
            tries.append(("list", nxt))
            nap(1.0)
    nap(1.5)
    R = pk.rectangle()
    ls = D.ocr_rect(R)
    words = [wd for l in ls for wd in l["words"]]
    D.shot(os.path.join(out_dir, "11d-packing-batch-set.jpg"), R)
    # Owner 2026-12-15 ("validation is on dashboard level and in PACT only entry need to be posted"):
    # the FG page locks a batch until PACT's Process Flow shows its packing material issue (ISP2-...),
    # so Var Qty is read ONCE here (OCR, for the log only). No zoomed re-reads, no UIA read of the
    # grid (together 1.5-2.3 min a challan, DASH-FG-225 / 227), and an unread cell no longer stops.
    # Only "no product row read at all" (UIA tried once then) stops the receipt.
    rows, how = packing_var_rows(words), "ocr"
    if not rows and FAST:
        log("Packing grid (OCR): no product row read; fast flow: not read again (PM issue checked on the dashboard)")
    elif not rows:
        log("Packing grid (OCR): no product row read; reading it by UIA once")
        try:
            rows, how = packing_rows_uia(pk), "uia"
        except Exception as e:
            log("Packing grid (UIA) not read: %r" % (e,))
    unread = [c for c, v in rows if v is None]
    log("Packing Material Consumptions after Batch %s: VarQty (%s) %s%s" % (
        batch or 1, how, rows, "; not read for %s (PM issue is checked on the dashboard)" % unread if unread else ""))
    top = R.top + (R.bottom - R.top) * 0.25
    oks = [wd for wd in words if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I) and wd["y"] < top]
    cancels = [wd for wd in words if wd["text"].strip().lower() == "cancel" and wd["y"] < top]
    neg = [(c, v) for c, v in rows if v is not None and v <= 0]
    if neg:
        # owner 2026-12-10 ("i want to click the post, but currently click the cut"): a negative
        # VarQty does not stop the receipt -> logged as a warning, Ok and Post go ahead.
        log("WARNING: VarQty not positive for %s; owner 2026-12-10: Ok and Post anyway" % neg)
    why = None if FAST else packing_problem_dash(rows)
    test = os.path.exists(PACK_TEST_FILE)
    if why or test:
        if len(cancels) != 1:
            raise Stop("check PACT: Packing Material Consumptions Cancel not read once (%d); left open. %s"
                       % (len(cancels), why or "test run"))
        press(cancels[0]["x"] + cancels[0]["w"] / 2, cancels[0]["y"] - 12, label="Cancel"); nap(2.0)
        if not D.dialogs(w):
            close_fg_tabs(w)
            log("FG draft closed without saving")
        if why:
            raise NotPosted("NOT posted: " + why + " (Cancel pressed, nothing saved)")
        raise NotPosted("TEST only (packing test flag): Batch %s set, VarQty all positive %s, Ok found=%d;"
                        " Cancel pressed, FG draft closed, nothing saved" % (batch or 1, rows, len(oks)))
    if len(oks) != 1:
        raise Stop("POSTED? check PACT: Packing Material Consumptions Ok not read once (%d); left open" % len(oks))
    PACK_SHORT[:] = [short_line_text(ls, c, v) for c, v in neg]
    PACK_WIP_LOTS[:] = packing_wip_lots(ls)
    if PACK_WIP_LOTS:
        log("Packing WIP line(s): %s" % PACK_WIP_LOTS)
    press(oks[0]["x"] + oks[0]["w"] / 2, oks[0]["y"] - 12, label="Ok")
    WRITES.append("packing ok")
    log("Packing Material Consumptions: Batch %s, VarQty %s, Ok pressed" % (
        batch or 1, "negative for %s (owner: post anyway)" % neg if neg else "not all read (dashboard PM check)" if unread else "all positive"))


def line_one_empty(w):
    """True when the FG grid's line 1 has no product / qty / production order (a new blank draft)."""
    try:
        line, _ = line_one(w)
    except Exception:
        return False
    return is_blank_line(line)


def is_blank_line(line):
    """Pure, tested."""
    return not any(str(v or "").strip() for k, v in (line or {}).items()
                   if k in ("Product Code", "Qty", "Production Order"))


# WIP (owner 2026-12-12 "takes too much time", DASH-WIP-192): PACT shows no message after Post on the
# WIP form; it saves and opens a new blank draft with the next Doc No. The loop below then waited its
# full 90 s. True (set by wip_desktop.fd) = a blank line 1 read twice AND a changed Doc No ends the wait.
# FG stays None: its Post opens the packing window, handled below.
NEW_DRAFT_DONE = None


def new_draft_after_post(before, st, blank):
    """Pure, tested. Draft Doc No before Post, the form's state now, and whether line 1 is blank ->
    True when PACT has saved the receipt and opened the next draft."""
    b, a = str((before or {}).get("no", "")), str((st or {}).get("no", ""))
    return bool(blank and b.isdigit() and a.isdigit() and 1 <= int(a) - int(b) <= MAX_JUMP
                and str((st or {}).get("badge", "")).startswith("Draft"))


PACKED_WAIT = 3   # s with no pop-up and a Draft form after the packing Ok before the 2nd Post (was 8)


def post_receipt(w, out_dir, log, really, batch=None, pre=None):
    """Draft check -> one press of Post -> PACT's answers: a confirm question gets Yes once, a
    'Saved as ...' message gets Ok; anything else stops with 'POSTED? check PACT'.
    really=False: only checks Draft + finds the Post button."""
    if pre:   # FG fast flow: Doc No, badge and the Post icon already read by OCR
        before, (how, x, y) = pre
    else:
        before = doc_state(w)
    log("before Post: " + json.dumps(before))
    if not before["badge"].startswith("Draft"):
        raise Stop("form is not a Draft before Post (badge %r; nothing posted)" % before["badge"])
    if not pre:
        how, x, y = post_button(w)
    log("Post button found by %s at %d,%d" % (how, x, y))
    if not really:
        return {"before": before, "post_at": [how, x, y], "note": "no-save check: Post not pressed"}
    del PACK_SHORT[:]
    del PACK_WIP_LOTS[:]
    press(x, y, label="Post")
    WRITES.append("post")
    msgs, doc, yes_done, packed, blank_seen = [], None, False, False, False
    moved = None   # the form state that showed the Doc No moved on (PACT saved), see keep_moved()
    reposted, packed_at, reposted_at = False, 0.0, 0.0
    busy_since = 0.0
    posted_at, blanks = time.time(), 0
    end = time.time() + 90
    while time.time() < end:
        nap(1.0)
        try:
            ds = D.dialogs(w)
            if not ds:
                if packed:
                    # video: the form shows 'Saved as FGRN-26-27/8461 [Posted]' and is cleared for the next one
                    R = w.rectangle()
                    band = " | ".join(l["text"] for l in D.ocr(R.left, R.top, R.right, R.top + int((R.bottom - R.top) * 0.4)))
                    d2 = saved_doc(band)
                    if d2:
                        doc = d2
                        log("PACT: " + band[:200])
                        break
                if reposted and not FAST and time.time() - reposted_at > 3 and line_one_empty(w):
                    # 2026-12-10 Lightsail (DASH-FG-144): after the 2nd Post + Issue-warning Ok PACT saved
                    # the receipt and opened a new blank draft; the robot waited 74 s for a pop-up that
                    # never came -> an empty line 1 after the re-Post means saved: stop waiting
                    log("line 1 is empty after the re-Post: PACT saved the receipt and opened a new draft")
                    blank_seen = True
                    break
                if FAST and packed:
                    # owner 2026-12-15 speed: one OCR of the form's top part instead of UIA reads
                    st = doc_state_ocr(w)
                    if st["badge"] and not st["badge"].startswith("Draft"):
                        break
                    if new_draft_after_post(before, st, True):
                        log("Doc No moved on to %s after the packing Ok: PACT saved the receipt (%d s after Post)"
                            % (st["no"], time.time() - posted_at))
                        blank_seen, moved = True, dict(st)
                        break
                    if not reposted and time.time() - packed_at > PACKED_WAIT and st["badge"].startswith("Draft") \
                            and st["no"] and st["no"] == before.get("no"):
                        how2, x2, y2 = post_button_fast(w)
                        log("FG form still the same Draft %s after the packing Ok: pressing Post again (%s at %d,%d)"
                            % (st["no"], how2, x2, y2))
                        press(x2, y2, label="Post")
                        reposted, reposted_at = True, time.time()
                        end = max(end, time.time() + 60)
                    continue
                st = doc_state(w, badge_only=True)
                if st["badge"] and not st["badge"].startswith("Draft"):
                    break
                if NEW_DRAFT_DONE and not packed and time.time() - posted_at > 4:
                    # two blank reads in a row (not a redraw) and the next Doc No: saved, stop waiting
                    blanks = blanks + 1 if line_one_empty(w) else 0
                    if blanks >= 2 and new_draft_after_post(before, doc_state(w), True):
                        log("line 1 is blank and the Doc No moved on after Post: PACT saved the receipt (%d s after Post)"
                            % (time.time() - posted_at))
                        blank_seen = True
                        break
                if packed and not reposted and time.time() - packed_at > PACKED_WAIT and st["badge"].startswith("Draft"):
                    # owner 2026-12-09: "select the correct Batch in 'Batch Allocation', press OK, and then
                    # Post. Do these steps in the same order." -> the FG form is still a Draft with no
                    # pop-up after the packing Ok: press its Post once more.
                    how2, x2, y2 = post_button(w)
                    log("FG form still Draft after the packing Ok: pressing Post again (%s at %d,%d)" % (how2, x2, y2))
                    press(x2, y2, label="Post")
                    reposted, reposted_at = True, time.time()
                    end = max(end, time.time() + 60)
                continue
            R = ds[-1].rectangle()
            lines = D.ocr_rect(R)
            text = " | ".join(l["text"] for l in lines)
            D.shot(os.path.join(out_dir, "11-%d-post-message.jpg" % len(msgs)), R)
            msgs.append(text)
            log("PACT after Post: " + text[:300])
            doc = doc or doc_from_text(text)
            if re.search(ISSUE_NOT_POSTED, text, re.I):
                # owner 2026-12-09: Post -> this warning -> its Ok -> PACT opens Packing Material
                # Consumptions, which completes the issue; handled by packing_ok() on the next pass.
                ok = next((wd for l in lines for wd in l["words"] if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I)), None)
                if not ok:
                    refuse_not_posted(w, lines, out_dir, log)
                log("Issue-voucher warning: Ok pressed, expecting the Packing Material Consumptions window")
                press(*D.center(ok), label="Ok"); nap(2.0)
                continue
            if not packed and re.search(r"Packing\s*Material\s*Consumptions", text, re.I):
                packing_ok(w, ds[-1], batch, out_dir, log)
                packed, packed_at = True, time.time()
                continue
            if packed and PACK_SHORT and re.search(r"Packing\s*Material\s*Consumptions", text, re.I) \
                    and time.time() - packed_at > PACK_REFUSED_WAIT:
                # 2026-12-21 DASH-FG-543: a packing item with 0 stock (Charcoal Lemonade Sticker, VarQty -2): PACT keeps
                # the window open after Ok and saves nothing; the robot used to wait 90 s and say "POSTED? check PACT"
                cancels = [wd for l in lines for wd in l["words"] if wd["text"].strip().lower() == "cancel"
                           and wd["y"] < R.top + (R.bottom - R.top) * 0.25]
                if len(cancels) != 1:
                    raise Stop("check PACT: the packing window stayed open after Ok (short: %s) and its Cancel was not "
                               "read once; left open" % "; ".join(PACK_SHORT))
                press(cancels[0]["x"] + cancels[0]["w"] / 2, cancels[0]["y"] - 12, label="Cancel"); nap(2.0)
                log("packing window still open %d s after Ok, short lines %s: Cancel pressed" % (time.time() - packed_at, PACK_SHORT))
                if not D.dialogs(w):
                    close_fg_tabs(w)
                    log("FG draft closed without saving")
                raise NotPosted(packing_refused_note(PACK_SHORT))
            if packed and re.search(r"Packing\s*Material\s*Consumptions|Saving|please\s*wait", text, re.I) \
                    and not re.search(r"Saved\s*as", text, re.I):
                # 2027-01-01 DASH-FG-1415 (Vada Pao): PACT took about a minute over the packing Ok; the 90 s wait
                # ended while its window was still open, so the 2nd Post never came and Draft 9499 was left.
                # Now: keep waiting while the window is open (up to PACK_SAVE_WAIT after the Ok), then Cancel.
                step = packing_wait_step(time.time() - packed_at)
                if step == "wait":
                    end = max(end, time.time() + 15)
                    continue
                if re.search(r"Packing\s*Material\s*Consumptions", text, re.I):
                    cancels = [wd for l in lines for wd in l["words"] if wd["text"].strip().lower() == "cancel"
                               and wd["y"] < R.top + (R.bottom - R.top) * 0.25]
                    if len(cancels) != 1:
                        raise Stop("check PACT: the packing window stayed open %d s after Ok and its Cancel was not "
                                   "read once; left open" % (time.time() - packed_at))
                    press(cancels[0]["x"] + cancels[0]["w"] / 2, cancels[0]["y"] - 12, label="Cancel"); nap(2.0)
                    log("packing window still open %d s after Ok, no PACT message: Cancel pressed" % (time.time() - packed_at))
                    if not D.dialogs(w):
                        close_fg_tabs(w)
                        log("FG draft closed without saving")
                    raise NotPosted(packing_stuck_note(PACK_WIP_LOTS))
                continue        # still saving after the packing Ok
            if re.search(r"Saved\s*as|Posted|Succes", text, re.I):
                ok = next((wd for l in lines for wd in l["words"] if re.fullmatch(r"[O0]k", wd["text"].strip(), re.I)), None)
                if not ok:
                    raise Stop("POSTED? check PACT: message without Ok: " + text[:200])
                press(*D.center(ok), label="Ok"); nap(1.5)
                continue
            yes = next((wd for l in lines for wd in l["words"] if wd["text"].strip().lower() == "yes"), None)
            if not yes_done and yes and re.search(r"sure|confirm|want|\?", text, re.I):
                press(*D.center(yes), label="Yes"); yes_done = True
                continue
            raise Stop("POSTED? check PACT: PACT asked %r after Post" % text[:200])
        except PACT_BUSY as e:
            # 2026-12-11 DASH-FG-159 / 172: after the packing Ok PACT saves and stops answering for a
            # while; Windows then shows a stand-in window and the PACT window is "not found". It was
            # posted -> wait for PACT to answer again (up to 3 min), never press anything meanwhile.
            if not busy_since:
                busy_since = time.time()
                log("PACT not answering after %s (saving?): waiting for it, nothing pressed (%s)" % (
                    "the packing Ok" if packed else "Post", type(e).__name__))
            if time.time() - busy_since > 180:
                raise Stop("POSTED? check PACT: PACT did not answer for 3 min after Post")
            end = max(end, time.time() + 30)
            nap(2.0)
            continue
        if busy_since:
            log("PACT answers again after %d s" % (time.time() - busy_since))
            busy_since = 0.0
    wait_pact_back(w, log)
    after = doc_state_ocr(w) if FAST else doc_state(w)
    if FAST and not after.get("no"):
        after = doc_state(w)
    if after.get("no") and after.get("no") == before.get("no") and not (FAST and after["badge"].startswith("Posted")):
        _DOCNO.pop(id(w), None)   # same number as before Post: read the Doc No boxes afresh to be sure
        after = doc_state(w)
    kept = keep_moved(before, after, moved)
    if kept is not after:
        # 2026-12-18 DASH-FG-478 / 479 / 480: PACT saved (the Doc No moved on 8957 -> 8958) but the Doc No boxes
        # read afterwards still said the old Draft number, so the run ended 'POSTED? check PACT' and no sticker was
        # made, though all three were posted. The earlier read wins; the sticker step still checks the receipt
        # (item + lot) before anything prints.
        log("the form reads Draft %s again after it showed %s: the earlier read is kept (PACT saved the receipt)"
            % (after.get("no"), moved.get("no")))
        after = kept
    D.shot(os.path.join(out_dir, "12-after-post.jpg"), w.rectangle())
    log("after Post: " + json.dumps(after))
    if not doc and after["badge"].startswith("Posted") and after["prefix"] and after["no"]:
        doc = after["prefix"] + after["no"]
    if not doc and after["badge"].startswith("Draft") and before.get("no", "").isdigit()             and after.get("no", "").isdigit() and int(after["no"]) == int(before["no"]) + 1:
        # 2026-12-10 owner's PC (DASH-FG-145): after the packing Ok + Post PACT saved the receipt and
        # opened a NEW blank draft with the next Doc No -> the receipt is the Doc No we had
        if blank_seen or FAST or line_one_empty(w):
            doc = (before.get("prefix") or after.get("prefix") or "26-27/") + before["no"]
            log("PACT opened a new blank draft %s%s: the receipt was saved as %s" % (after.get("prefix", ""), after["no"], doc))
    if not doc:
        rng = saved_range(before, after, blank_seen or (after["badge"].startswith("Draft") and (FAST or line_one_empty(w))))
        if rng:
            # 2026-12-11 DASH-FG-153 / 155: saved (line 1 empty, a new draft) but the next Doc No jumped by
            # more than 1 (other receipts took numbers meanwhile) -> saved, number = one of the range;
            # confirmed from PACT's FG receipt list by the watcher (fg_watch.confirm_numbers)
            log("PACT saved the receipt and opened new draft %s%s: receipt number is one of %s (to confirm)"
                % (after.get("prefix", ""), after["no"], range_text(rng)))
            return {"before": before, "after": after, "messages": msgs, "doc": None, "doc_range": rng}
        raise Stop("POSTED? check PACT: no FG receipt number read after Post (%s)" % json.dumps(note_state(before, after)))
    return {"before": before, "after": after, "messages": msgs, "doc": doc}


def _busy_errors():
    errs = []
    try:
        from pywinauto.findwindows import ElementNotFoundError
        errs.append(ElementNotFoundError)
    except Exception:
        pass
    try:
        from pywinauto.timings import TimeoutError as PwTimeout
        errs.append(PwTimeout)
    except Exception:
        pass
    return tuple(errs) or (LookupError,)


PACT_BUSY = _busy_errors()


def wait_pact_back(w, log, secs=180):
    """Waits until PACT's window answers again (after a save it can hang for a while)."""
    t0 = time.time()
    while True:
        try:
            w.rectangle()
            return
        except PACT_BUSY:
            if time.time() - t0 > secs:
                raise Stop("POSTED? check PACT: PACT did not answer for %d s after Post" % secs)
            nap(2.0)


MAX_JUMP = 10   # a new draft this many numbers higher is still "this receipt was saved"


def keep_moved(before, after, moved):
    """Pure, tested. After-Post form state vs the state that earlier showed the Doc No moved on (PACT saved):
    when the later read shows the SAME Draft number as before Post, the earlier read is kept (returned as a new
    dict); otherwise `after` itself is returned unchanged."""
    if not moved or not (after or {}).get("no") or not str((moved or {}).get("no", "")).isdigit():
        return after
    if str(after.get("badge", "")).startswith("Draft") and after.get("no") == (before or {}).get("no") \
            and str(moved["no"]) != str((before or {}).get("no")):
        return dict(after, no=str(moved["no"]), prefix=moved.get("prefix") or after.get("prefix"))
    return after


def saved_range(before, after, blank):
    """Pure, tested. Draft Doc No before Post and after it, and whether line 1 is now empty (a new
    draft) -> [prefix, first, last] of the numbers the saved receipt can have, else None."""
    b, a = str((before or {}).get("no", "")), str((after or {}).get("no", ""))
    if not (blank and b.isdigit() and a.isdigit() and str((after or {}).get("badge", "")).startswith("Draft")):
        return None
    if not 1 <= int(a) - int(b) <= MAX_JUMP:
        return None
    return [(before.get("prefix") or after.get("prefix") or "26-27/"), int(b), int(a) - 1]


def range_text(rng):
    """Pure, tested. [prefix, 8553, 8554] -> '26-27/8553-8554' ('26-27/8553' for one number)."""
    p, lo, hi = rng
    return "%s%d" % (p, lo) if lo == hi else "%s%d-%d" % (p, lo, hi)


CONFIRM_TAG = "receipt number to confirm:"


def set_qty_and_lot(w, qty, out_dir, log, dates=None, save=None, cells=None, qty_at=None, fast=False):
    """Line 1 Qty = challan qty; PACT then opens its lot window (Generate Batch Numbers) for a
    lot-tracked FG item. The window is read (screenshot + OCR) and CLOSED: its Save & Add is the
    first real write (SetQuickBatch), so it is never pressed here."""
    q = ("%g" % float(qty))
    try:   # 2026-12-11 speed (option 3): the Qty cell read after Link Info, if PACT still shows it there
        if not (cells and "Qty" in cells and cells["Qty"].rectangle().width() > 0):
            cells = None
    except Exception:
        cells = None
    if qty_at:
        # FG fast flow (owner 2026-12-15): the Qty cell found by OCR of the form, not by a UIA read of line 1
        D.click(*qty_at); nap(0.5)
    else:
        if cells is None:
            _, cells = line_one(w)
        if not cells or "Qty" not in cells:
            raise Stop("FG grid line 1 / Qty cell not found")
        l, t, r, b = _rect(cells["Qty"])
        D.click((l + r) / 2, (t + b) / 2); nap(0.5)
    D.keys("{F2}"); time.sleep(0.3)
    paste(q); time.sleep(0.2)   # 2026-12-10 speed: pasted; line 1 Qty is read back before any save
    D.keys("{TAB}")
    log("Qty typed: " + q)
    dlg = D.wait_until(lambda: D.dialogs(w), 10)
    if not dlg:
        # 10:40 run: the typing did not reach the Qty cell (line kept 143). Type once more with a
        # double-click into the cell; pre_post_problem() still blocks Post if it does not take.
        now = (line_one(w)[0] or {}).get("Qty")
        same = qty_same(now, q)
        if same:
            # 11:10 run: Link Info had already put the challan qty (= job balance 104) on line 1, so
            # typing 104 changed nothing and PACT opened no lot window. Owner 2026-12-09 "Try 0 then
            # 104": type 0 first (any warning it raises is only closed), then the qty again.
            log("no lot window after Qty; line 1 already shows %r: typing 0, then %s" % (now, q))
            _, cells = line_one(w)
            l, t, r, b = _rect(cells["Qty"])
            D.click((l + r) / 2, (t + b) / 2, double=True); nap(0.6)
            D.keys("^a"); D.keys("0"); time.sleep(0.3)
            D.keys("{TAB}")
            pop = D.wait_until(lambda: D.dialogs(w), 6)
            if pop:
                R = pop[0].rectangle()
                lines = D.ocr_rect(R)
                D.shot(os.path.join(out_dir, "8z-after-qty-0.jpg"), R)
                log("PACT pop-up after Qty 0: " + " | ".join(l["text"] for l in lines)[:300])
                if any(re.search(r"Generate|Batch Number|Manufactury", l["text"], re.I) for l in lines):
                    raise Stop("PACT opened the lot window for Qty 0; closed nothing saved, check PACT")
                ok = D.find_text(lines, r"OK|Ok|Close|No")
                if ok:
                    D.click(*D.center(ok)); nap(1.0)
                if D.dialogs(w):
                    D.keys("{ESC}"); nap(1.0)
                if D.dialogs(w):
                    raise Stop("PACT pop-up after Qty 0 did not close: " + " | ".join(l["text"] for l in lines)[:150])
        else:
            log("no lot window after Qty; line 1 Qty shows %r: typing it again" % now)
        _, cells = line_one(w)
        l, t, r, b = _rect(cells["Qty"])
        D.click((l + r) / 2, (t + b) / 2, double=True); nap(0.6)
        D.keys("^a"); D.keys(q); time.sleep(0.3)
        D.keys("{TAB}")
        dlg = D.wait_until(lambda: D.dialogs(w), 10)
    res = {"qty_typed": q}
    if not dlg:
        D.shot(os.path.join(out_dir, "8-after-qty-no-lot-window.jpg"), w.rectangle())
        res["lot_window"] = None
        res["line"], _ = line_one(w)
        log("no PACT pop-up after Qty; line: " + json.dumps(res["line"])[:400])
        return res
    nap(1.5)
    R = dlg[0].rectangle()
    D.shot(os.path.join(out_dir, "8-lot-window.jpg"), w.rectangle())
    D.shot(os.path.join(out_dir, "8b-lot-window-close-up.jpg"), R)
    lines = D.ocr_rect(R)
    res["lot_window"] = [l["text"] for l in lines]
    log("PACT pop-up after Qty: " + " | ".join(res["lot_window"])[:600])
    listed = use_listed_lot(w, dlg[0], qty, out_dir, log, really=save) if (LOT_REUSE_LISTED and save is not None) else None
    if listed is not None:
        res["lot_save"] = listed
    else:
        if dates:
            res["lot_dates"] = fill_lot_dates(dlg[0], lines, dates, out_dir, log)
        if save is not None:
            res["lot_save"] = save_lot(w, dlg[0], qty, out_dir, log, really=save, mfg=dates[0] if dates else None)
    if save is not None:
        if save:
            nap(1.0)
            D.shot(os.path.join(out_dir, "9-form-after-lot-saved.jpg"), w.rectangle())
            if fast:
                return res   # owner 2026-12-15: no read of line 1 after the lot
            res["line"], _ = line_one(w)
            log("line 1 after the lot: " + json.dumps(res["line"])[:400])
            return res
    # Close it WITHOUT saving: the icon above "Close"/"Cancel", then the label, then Esc.
    c = next((l for l in lines if re.fullmatch(r"\s*(Close|Cancel)\s*", l["text"], re.I)), None)
    tries = ([(c["x"] + c["w"] / 2, c["y"] - 20), D.center(c)] if c else [])
    for x, y in tries:
        D.click(x, y)
        if D.wait_until(lambda: not D.dialogs(w), 5):
            break
    if D.dialogs(w):
        D.keys("{ESC}")
        D.wait_until(lambda: not D.dialogs(w), 5)
    if D.dialogs(w):
        raise Stop("lot window did not close (nothing saved; left for a person)")
    nap(1.0)
    log("lot window closed without saving")
    D.shot(os.path.join(out_dir, "9-form-after-lot-window.jpg"), w.rectangle())
    if fast:
        return res
    res["line"], _ = line_one(w)
    res["extra_fields"] = extra_fields(w)
    log("cost boxes now: " + json.dumps(res["extra_fields"]))
    log("line 1 now: " + json.dumps(res["line"])[:400])
    return res


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref")
    ap.add_argument("--job")
    ap.add_argument("--past-link-info", action="store_true")
    ap.add_argument("--to-lot", action="store_true", help="also Batch Allocation + Qty, open/read/close the lot window")
    ap.add_argument("--qty", type=float, help="test only: type this Qty instead of the challan's (rate check)")
    ap.add_argument("--unitcost", action="store_true", help="test only: click UnitCost after the lot window, read the rate")
    ap.add_argument("--check-save", action="store_true", help="no-save check of the save steps: rate, narration, lot window, Post button; presses nothing")
    ap.add_argument("--save", action="store_true", help="REAL: claim the queue row and post the FG receipt (needs the arm file)")
    ap.add_argument("--confirm", action="store_true", help="self-check: find this SAVED challan's receipt on PACT (item + lot + "
                    "qty), put its number on the challan and make its PACT sticker; reads and prints to PDF only, never posts")
    ap.add_argument("--sample-draft", action="store_true", help="TEST: set the lot on an unsaved draft of this challan, ask PACT "
                    "for its sticker from the draft, close the draft without saving; Post is never pressed")
    ap.add_argument("--sample-device", help="--sample-draft: the screen (device id) whose printer prints the sticker")
    ap.add_argument("--sample-layout", default="FG Label")
    ap.add_argument("--sample-count", type=int, default=2)
    a = ap.parse_args(argv)
    if a.sample_draft and (a.save or a.check_save or a.confirm or a.qty or a.unitcost or a.job or not a.ref or not a.sample_device):
        ap.error("--sample-draft takes only --ref and --sample-device / --sample-layout / --sample-count")
    if a.save and a.check_save:
        ap.error("--save and --check-save together")
    if a.save and (a.qty or a.unitcost or a.job or not a.ref):
        ap.error("--save takes only --ref (the challan's own qty, no test options)")
    global PAST_LINK_INFO
    if a.confirm:
        if not a.ref:
            ap.error("--confirm needs --ref")
        return confirm_main(a)
    if a.save:
        PAST_LINK_INFO = True   # run 2026-12-08 12:49: without this Link Info was closed and nothing posted
        return save_main(a)
    if a.sample_draft:
        PAST_LINK_INFO = True
        return sample_main(a)
    PAST_LINK_INFO = a.past_link_info or a.to_lot or a.check_save
    if a.check_save:
        a.to_lot = True
        global LINE_COMPARE
        # 2026-12-15 check run DASH-FG-227 (12:51 UTC): "fast 23.4 s, old way 21.6 s, same values (31 columns)"
        # -> no gain in PACT (each answer is slow, however it is asked). Off unless FG_LINE_COMPARE=1.
        LINE_COMPARE = os.environ.get("FG_LINE_COMPARE") == "1"
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out_dir, log, notes = new_run_dir(stamp)
    res = {"ok": False, "mode": "check" if a.check_save else "test", "saved": False}
    try:
        row = queue_row(a.ref) if a.ref else {"ref": None, "job_name": a.job}
        res.update(run_pact(row, "check" if a.check_save else "test", out_dir, log,
                            qty=a.qty, unitcost=a.unitcost, to_lot=a.to_lot))
    except Stop as e:
        res["error"] = str(e)
    notes.extend(LINE_NOTES)
    if a.check_save and a.ref:
        upload_check_log(a.ref, stamp, res, notes, out_dir)
    return finish_run(res, notes, out_dir)


def sample_main(a):
    """Draft sample test for one challan (owner 2026-12-28 "Yes, run the test"): can PACT print its own sticker
    from an UNSAVED FG draft that carries this batch's lot, so the sticker shows the batch's own dates before any
    receipt exists? The queue row is only read (not claimed, not changed). Needs the arm file, because the lot
    window's Save & Add / Save are pressed as in a real run; Post is not allowed (arm_sample) and the draft is
    closed without saving by run_pact's own clean-up."""
    global ARMED
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out_dir, log, notes = new_run_dir(stamp)
    res = {"ok": False, "mode": "sample-draft", "saved": False}
    try:
        if not os.path.exists(ARM_FILE):
            raise Stop("not armed: %s does not exist (nothing done)" % ARM_FILE)
        row = queue_row(a.ref)
        SAMPLE.clear()
        SAMPLE.update(device=a.sample_device, layout=a.sample_layout, count=a.sample_count)
        arm_sample()
        res.update(run_pact(row, "sample", out_dir, log))
    except Stop as e:
        res["error"] = str(e)
    finally:
        ARMED = False
        ALLOWED.clear()
    notes.extend(LINE_NOTES)
    upload_check_log(a.ref, stamp, res, notes, out_dir)
    return finish_run(res, notes, out_dir)


def upload_check_log(ref, stamp, res, notes, out_dir=None):
    """2026-12-15: a no-save check run (dashboard test run) uploads its step log to
    <bucket>/_robot/fg/dry/<ref>-<stamp>.json, so its timings can be read without the box. Never
    touches the challan's own report (<ref>/report.json). Best effort."""
    if not re.fullmatch(r"DASH-FG-\d+", str(ref or "")):
        return
    try:
        import urllib.request
        os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
        import jobs_sync as js
        body = {"ref": ref, "stamp": stamp, "ok": bool(res.get("ok")), "note": res.get("note"),
                "error": res.get("error"), "ocr": res.get("ocr"), "screen": res.get("screen"), "log": notes}
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/dry/%s-%s.json" % (js.SB_URL, REPORT_BUCKET, ref, stamp),
                                     data=json.dumps(body, default=str).encode("utf-8"), method="POST",
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                              "Content-Type": "application/json", "x-upsert": "true"})
        urllib.request.urlopen(req, timeout=30).read()
        if out_dir:   # 2026-12-15: the end picture and the last step's picture, to see where a check run stopped
            D.flush_shots()
            names = os.listdir(out_dir)
            for src in [n for n in ("4-end.jpg", last_step_shot(names)) if n and n in names]:
                from PIL import Image
                import io as _io
                im = Image.open(os.path.join(out_dir, src)).convert("RGB")
                im.thumbnail((1800, 1800))
                b = _io.BytesIO(); im.save(b, "JPEG", quality=75)
                req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/dry/%s-%s-%s" % (js.SB_URL, REPORT_BUCKET, ref, stamp, src),
                                             data=b.getvalue(), method="POST",
                                             headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                                      "Content-Type": "image/jpeg", "x-upsert": "true"})
                urllib.request.urlopen(req, timeout=30).read()
    except Exception as e:
        notes.append(time.strftime("%H:%M:%S ") + "check log upload failed: %s" % e)


def new_run_dir(stamp):
    out_dir = os.path.join(D.SHOTS, "run-" + stamp)
    os.makedirs(out_dir, exist_ok=True)
    notes = []

    def log(m):
        notes.append(time.strftime("%H:%M:%S ") + m)
        open(os.path.join(out_dir, "log.txt"), "a", encoding="utf-8").write(notes[-1] + "\n")
    return out_dir, log, notes


REPORT_BUCKET = "fg-robot"   # private Supabase Storage bucket, one folder per challan ref
REPORT_SHOTS = (("batch-list.jpg", "7a-batch-allocation-list.jpg"),
                # 2 Jan 2027 DASH-FG-1507: the whole Search window (the crop kept before showed no Name column)
                ("search.jpg", "2a-search-typed.jpg"))


def batch_list_seen(notes):
    """Pure, tested. The Batch Allocation names the robot read (OCR) in this run, from its log."""
    seen = None
    for n in notes:
        m = re.search(r"Batch Allocation list \(OCR\): (.*)$", n)
        if m:
            seen = [x.strip() for x in m.group(1).split("|") if x.strip()]
    return seen


def last_step_shot(names):
    """Pure, tested. The newest step screenshot of a run (the screen when it stopped), not the
    clean-up shots 4-end / 5-draft-closed / close-prompt taken afterwards."""
    skip = re.compile(r"^(4-end|5-draft-closed|close-prompt)")
    steps = sorted(n for n in names if n.endswith(".jpg") and re.match(r"^\d", n) and not skip.match(n))
    def key(n):
        m = re.match(r"^(\d+)([a-z]?)", n)
        return (int(m.group(1)), m.group(2), n)
    return max(steps, key=key) if steps else None


def slow_steps(notes, min_s=3, top=15):
    """Pure, tested. Owner 2 Jan 2027 ("i want take less time"): from the WHOLE run's log (the report keeps only
    the last 40 lines), how long the run took and its slowest steps: each line's time minus the line before it.
    -> (run seconds or None, [{"s": seconds, "step": text}] slowest first, at most `top`, each >= min_s)."""
    t = []
    for n in notes or []:
        m = re.match(r"(\d{2}):(\d{2}):(\d{2}) (.*)", str(n))
        if m:
            t.append((int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)), m.group(4)[:90]))
    if len(t) < 2:
        return None, []
    gap = lambda a, b: (b - a) % 86400   # a run across midnight
    steps = [{"s": gap(t[i - 1][0], t[i][0]), "step": t[i][1]} for i in range(1, len(t))]
    steps = sorted((x for x in steps if x["s"] >= min_s), key=lambda x: -x["s"])[:top]
    return gap(t[0][0], t[-1][0]), steps


def run_report(res, notes, held):
    """Pure, tested. What the dashboard shows under a challan: why it stopped, the batch names
    PACT offered, the last steps of the log. No passwords / keys are in the log."""
    seen = batch_list_seen(notes)
    want = "Batch %s" % held.get("batch")
    err = res.get("queue_note") or res.get("error") or ""
    return {
        "ref": held.get("ref"),
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "ok": bool(res.get("ok")),
        "doc": res.get("doc"),
        "reason": err,
        "job_name": held.get("job_name"),
        "batch_wanted": want,
        "batch_list_seen": seen,
        "batch_found": (None if seen is None else any(D_norm(x) == D_norm(want) for x in seen)),
        "link_info_row": res.get("item"),
        "line_before_post": res.get("line_before_post"),
        "writes": res.get("writes") or [],
        "slip": slip_fields(res, held),
        "sticker": res.get("sticker"),
        "log": notes[-40:],
        # owner 2 Jan 2027: the whole run's time and its slowest steps (reads only; the run is not changed)
        "run_s": slow_steps(notes)[0],
        "slow_steps": slow_steps(notes)[1],
    }


def slip_fields(res, held):
    """Pure, tested. Owner 2026-12-11: the printed FG receipt slip (office PC print program) uses what
    PACT showed on line 1 before Post: product name, unit, lot number. None when nothing was posted."""
    if not (res.get("saved") or res.get("ok")):
        return None
    line = res.get("line_before_post") or {}
    lot = next((x[4:].strip() for x in (res.get("writes") or []) if str(x).startswith("lot ")), "")
    return {
        "product": (line.get("Product Name") or "").strip(),
        "uom": (line.get("Units") or "").strip(),
        "batch_alloc": "Batch %s" % held.get("batch"),
        "batch_no": lot or (line.get("BatchNo") or "").strip(),
        "qty": held.get("qty"),
        # owner 2026-12-30: the Mfg typed in the lot window (FG entry day, IST), for the dashboard's slip / checks;
        # only when the robot typed the dates (a lot PACT already listed keeps its own dates)
        "mfg": res.get("lot_mfg") if res.get("lot_dates") else None,
    }


def D_norm(s):
    return re.sub(r"\s+", " ", str(s)).strip().lower()


def upload_report(js, held, res, notes, out_dir, log):
    """Best effort: never changes the run's outcome. Uploads report.json + screenshots to the
    private bucket at <ref>/; the dashboard signs short-lived links to them."""
    import urllib.request
    ref = held.get("ref") or ""
    if not re.fullmatch(r"DASH-FG-\d+", ref):
        return
    def put(name, data, ctype):
        req = urllib.request.Request("%s/storage/v1/object/%s/%s/%s" % (js.SB_URL, REPORT_BUCKET, ref, name),
                                     data=data, method="POST",
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                              "Content-Type": ctype, "x-upsert": "true"})
        urllib.request.urlopen(req, timeout=30).read()
    try:
        rep = run_report(res, notes, held)
        names = os.listdir(out_dir)
        shots = [(dst, src) for dst, src in REPORT_SHOTS if src in names]
        last = last_step_shot(names)
        if last:
            shots.append(("last-step.jpg", last))
        if "4-end.jpg" in names:
            shots.append(("end.jpg", "4-end.jpg"))
        rep["images"] = []
        for dst, src in shots:
            from PIL import Image
            import io as _io
            im = Image.open(os.path.join(out_dir, src)).convert("RGB")
            im.thumbnail((1600, 1600))
            b = _io.BytesIO(); im.save(b, "JPEG", quality=72)
            put(dst, b.getvalue(), "image/jpeg")
            rep["images"].append({"name": dst, "from": src})
        for pdfn in ("fg-label.pdf", "fg-label-small.pdf"):   # PACT's own stickers (pact_sticker): big, and small if asked
            if pdfn in names:
                put(pdfn, open(os.path.join(out_dir, pdfn), "rb").read(), "application/pdf")
        put("report.json", json.dumps(rep, default=str).encode("utf-8"), "application/json")
        log("robot report uploaded for the dashboard (%d screenshots)" % len(rep["images"]))
    except Exception as e:
        log("robot report upload failed (run result unchanged): %s" % e)


def finish_run(res, notes, out_dir):
    D.flush_shots()
    res["log"] = notes
    res["dir"] = out_dir
    open(os.path.join(out_dir, "result.json"), "w", encoding="utf-8").write(json.dumps(res, indent=1, default=str))
    print(json.dumps(res, default=str))
    return 0 if res.get("ok") else 1


def form_map(w):
    """One OCR of the FG form: header boxes, the lines grid header and its first rows."""
    R = w.rectangle()
    return D.ocr(R.left, R.top + 60, R.left + int((R.right - R.left) * 0.75), R.top + int((R.bottom - R.top) * 0.75))


def doc_state_ocr(w):
    """Doc No + badge by one OCR of the form's top part (FG fast flow; doc_state reads UIA boxes)."""
    R = w.rectangle()
    return doc_state_from(D.ocr(R.left, R.top + 60, R.left + int((R.right - R.left) * 0.6), R.top + 260))


def post_button_fast(w):
    """The Post icon by one OCR of the toolbar (left of Delete); UIA search only when OCR is unsure."""
    R = w.rectangle()
    words = [wd for l in D.ocr(R.left + (R.right - R.left) // 2, R.top + 60, R.right, R.top + 330) for wd in l["words"]]
    at = post_from_words(words)
    if at:
        return ("ocr",) + at
    return post_button(w)


def open_pending_search_fast(w, form, log):
    """Pending List link by OCR (form.descendants took ~9 s); the old search when OCR does not find it."""
    R = w.rectangle()
    hit = D.find_text(D.ocr(R.left + (R.right - R.left) // 3, R.top + 60, R.right, R.top + 360), r"Pending\s*List")
    if hit:
        D.click(*D.center(hit))
        dlg = D.wait_until(lambda: D.dialogs(w), 12)
        if dlg:
            nap(0.5)
            log("Pending List clicked (OCR): Search window open")
            return dlg[0]
        log("fast: Search window not open after the OCR click; the old way")
    return open_pending_search(w, form, log)


def open_fg_receipt_fast(w, log):
    """FG Receipt form via the ribbon found by OCR + UIA-from-point (the UIA walks of the whole PACT window
    took ~15 s). Any doubt -> Esc and the old open_fg_receipt."""
    from pywinauto import Desktop
    from pywinauto.uia_defines import IUIA
    try:
        R = w.rectangle()
        top = D.ocr(R.left, R.top, R.left + 1100, R.top + 130)
        tab = D.find_text(top, r"PRODUCTION")
        if not tab:
            raise Stop("PRODUCTION tab not read")
        D.click(*D.center(tab)); nap(0.8)
        top = D.ocr(R.left, R.top + 40, R.left + 1100, R.top + 130)
        wip = next((wd for l in top for wd in l["words"] if wd["text"].strip() == "WIP"), None)
        if not wip:
            raise Stop("'Receipts From Production - WIP' not read on the ribbon")
        el, chain = Desktop(backend="uia").from_point(*D.center(wip)), []
        for _ in range(10):
            if el is None:
                break
            chain.append("%s/%s" % (el.element_info.control_type, el.element_info.class_name))
            if el.element_info.class_name == "RibbonSplitButton":
                break
            if el.element_info.class_name == "RibbonTab":
                # check run 2026-12-15 13:27: from-point gives the PRODUCTION RibbonTab itself -> search only
                # that tab's own parts for the split button (small, not the whole PACT window)
                el = next((d for d in el.descendants() if d.element_info.class_name == "RibbonSplitButton"
                           and (d.element_info.element.CurrentHelpText or "") == "Receipts From Production - WIP"), None)
                chain.append("searched the tab: %s" % ("found" if el is not None else "not found"))
                break
            el = el.parent()
        if el is None or el.element_info.class_name != "RibbonSplitButton":
            raise Stop("ribbon split button not found at the WIP label (%s)" % " > ".join(chain))
        if (el.element_info.element.CurrentHelpText or "") != "Receipts From Production - WIP":
            raise Stop("split button at the WIP label is %r" % el.element_info.element.CurrentHelpText)
        dll = IUIA().UIA_dll
        el.element_info.element.GetCurrentPattern(dll.UIA_ExpandCollapsePatternId).QueryInterface(
            dll.IUIAutomationExpandCollapsePattern).Expand()
        r = el.rectangle()
        item = None
        for _ in range(6):
            nap(0.5)
            menu = D.ocr(max(R.left, r.left - 60), r.bottom, r.left + 520, r.bottom + 320)
            item = D.find_text(menu, r"FG\s*Receipt\s*from\s*Production")
            if item:
                break
        if not item:
            raise Stop("menu item %r not read" % FORM["menu"])
        D.click(*D.center(item))
        form = D.wait_until(lambda: next((t for t, title, sel in D.screen_tabs(w) if title == FORM["title"] and sel), None), 30)
        if not form:
            raise Stop("%s form did not open" % FORM["title"])
        if not D.wait_until(lambda: D.find_text(form_map(w), r"Pending\s*List"), 20, 0.5):
            raise Stop("Pending List not shown on the new FG form")
        log("FG Receipt draft open (fast)")
        return form, None
    except Exception as e:
        log("fast open of the FG form: %s; the old way" % e)
        try:
            D.keys("{ESC}"); nap(0.5)
        except Exception:
            pass
        return open_fg_receipt(w, log)


def reuse_fg_form_fast(w, log):
    """FAST: the FG Receipt tab kept from the last posted challan, used when OCR shows a blank Draft."""
    tabs = [(t, sel) for t, title, sel in D.screen_tabs(w) if title == FORM["title"]]
    if len(tabs) != 1:
        return None
    t, sel = tabs[0]
    if not sel:
        t.select(); nap(1.0)
    lines = form_map(w)
    if not form_is_blank(lines) and doc_state_from(lines)["badge"].startswith("Posted"):
        # the PACT sticker step leaves the posted receipt on screen -> PACT's own "New" gives a blank draft
        words = [wd for l in D.ocr(*_toolbar_box(w)) for wd in l["words"]]
        new = new_from_words(words)
        if not new:
            return None
        D.click(*new)
        if not D.wait_until(lambda: form_is_blank(form_map(w)), 8, 0.6):
            if D.dialogs(w):
                D.keys("{ESC}"); nap(0.8)
            return None
        log("FG Receipt form kept open from the last challan: 'New' pressed on the posted receipt, blank draft")
        return t, None
    if not form_is_blank(lines):
        return None
    log("FG Receipt form kept open from the last challan: blank draft (OCR), used again")
    return t, None


def _toolbar_box(w):
    R = w.rectangle()
    return R.left + (R.right - R.left) // 2, R.top + 60, R.right, R.top + 330


def fast_narration(w, fm, log):
    """Narration = "Created by AI" (owner 2026-12-15), pasted into the box under the OCR'd label. One OCR
    of the box after (0.3 s): a paste that landed elsewhere stops the run before anything is saved."""
    lab = D.find_text(fm, r"Narration")
    if not lab:
        raise Stop("Narration label not read on the FG form (nothing saved)")
    box, seen = None, []
    for dy in (14, 20, 8, 26):   # the box sits just under its label: UIA from point, no walk of the form
        x, y = lab["x"] + 40, lab["y"] + lab["h"] + dy
        el = edit_at(x, y)
        seen.append("%d,%d:%s" % (x, y, "Edit" if el is not None else "-"))
        if el is not None:
            box = el
            break
    if box is None:
        raise Stop("Narration box not found under its label %s (nothing saved)" % seen)
    r = box.rectangle()
    D.click(r.left + 40, (r.top + r.bottom) / 2); time.sleep(0.3)
    paste(FAST_NARRATION); time.sleep(0.2)
    D.keys("{TAB}"); time.sleep(0.3)
    got = _value(box)
    if FAST_NARRATION not in got:
        raise Stop("Narration box shows %r after the paste, expected %r (nothing saved)" % (got, FAST_NARRATION))
    log("Narration pasted: %r" % FAST_NARRATION)
    return FAST_NARRATION


LABEL_COUNT_LAYOUTS = ("Sticker_Small", "Small Label")   # PACT prints these Print Qty times (Alt+Shift+L window)


def label_count_for(layout, small, qty):
    """Pure, tested. Owner 2026-12-21 (Gobhi Parantha sheet; DASH-FG-542 blank): Sticker_Small / Small Label print
    nothing from the Barcode button; staff use Alt+Shift+L on the Qty cell and type the count in Print Qty. -> the count:
    the small-sticker count from the FG page, else the challan qty (whole packs). 0 = nothing to type (other layouts)."""
    if layout not in LABEL_COUNT_LAYOUTS:
        return 0
    try:
        n = int(small or 0)
        if n <= 0:
            n = int(float(qty or 0))
    except (TypeError, ValueError):
        return 0
    return n if n > 0 else 0


def fast_fill(w, row, li, res, really, out_dir, log):
    """Owner 2026-12-15 FG fast flow after Link Info Ok: Batch Allocation (pasted from the dashboard),
    Narration, Qty, lot window -- boxes found by one OCR of the form, nothing of line 1 read back.
    Returns (Doc No state, Post icon) for post_receipt."""
    t0 = time.time()
    words = li.get("item") or []
    code = (words[0] if words else "").strip()
    fm = D.wait_until(lambda: (lambda ls: ls if qty_cell_at(ls, code) else None)(form_map(w)), 20, 0.5)
    if not fm:
        raise Stop("FG line 1 (%s) not seen on the form after Link Info (nothing saved)" % code)
    log("fast: line 1 %s on the form %.1f s after Link Info Ok" % (code, time.time() - t0))
    res["line_before_post"] = {"Product Code": code, "Product Name": product_name(row.get("job_name")),
                               "Units": unit_of(words), "from": "dashboard + Link Info (fast flow: line 1 not read)"}
    # owner 2026-12-30 "FG entry day (IST)": Mfg = today in India time, the same day PACT puts in the batch number
    # (was the job date: 39 of 97 robot lots in Dec had a batch number dated later than their Mfg)
    res["lot_mfg"] = ist_today_iso()
    dates = lot_dates(res["lot_mfg"], FG_EXPIRY_DAYS)
    log("lot dates: Mfg %s (FG entry day, IST; job date %s), Expiry %s (%d days)"
        % (dates[0], str(row.get("production_date") or "")[:10], dates[1], FG_EXPIRY_DAYS))
    ba = D.find_text(fm, r"Batch\s*Allocation")
    if not ba:
        raise Stop("Batch Allocation label not read on the FG form (nothing saved)")
    res["batch_allocation"] = set_batch_allocation(w, row.get("batch") or 1, out_dir, log,
                                                   search=os.path.exists(BATCH_SEARCH_FILE),
                                                   at=(ba["x"] + 40, ba["y"] + ba["h"] + 12))
    res["narration"] = fast_narration(w, fm, log)
    res.update(set_qty_and_lot(w, row.get("qty"), out_dir, log, dates=dates, save=really,
                               qty_at=qty_cell_at(fm, code), fast=True))
    if "lot_window" in res and res["lot_window"] is None:
        # rare: PACT opened no lot window, so nothing confirmed the Qty -> the old line 1 check, once
        final, _ = line_one(w)
        why = pre_post_problem(final, res.get("lot_save"), row.get("qty"), no_lot_window=True)
        if why:
            if really:
                close_fg_tabs(w)
            raise Stop("NOT posted: %s (nothing saved for the receipt)" % why)
        log("PACT opened no lot window for line 1; line 1 checked once; posting without a lot (owner 2026-12-09)")
    before = doc_state_ocr(w)
    if not (before["no"] and before["badge"]):
        log("fast: Doc No / badge not read by OCR (%s): reading them the old way" % json.dumps(before))
        before = doc_state(w)
    post = post_button_fast(w)
    log("fast: form filled in %.1f s after Link Info Ok" % (time.time() - t0))
    return before, post


def run_pact(row, mode, out_dir, log, qty=None, unitcost=False, to_lot=False, on_posted=None, on_sticker=None, on_number=None):
    """The PACT screens for one challan. mode: "test" (old test steps), "check" (every save step
    located and checked, nothing pressed) or "save" (armed: lot Save & Add + Save, Post).
    Returns a result dict; Stop / errors are put in it as "error"."""
    global FAST
    res = {}
    w = None
    really = mode == "save"
    sample = mode == "sample"   # draft sample test: the lot is set on the draft, PACT's sticker is asked, never Post
    global LOOK_EXTRA, RUN_ITEM
    RUN_ITEM = None
    LOOK_EXTRA = not (really or sample)
    YIELD_LOOK_QTY[:] = [row.get("qty")]
    del USED_UP_SEEN[:]
    if (really or sample) and not ARMED:
        raise Stop("save mode without arm()")
    FAST = mode in ("check", "save", "sample") and not os.path.exists(FAST_OFF_FILE)
    res["fast"] = FAST
    pre = None
    try:
        if not row.get("job_name"):
            raise Stop("no job name")
        res["row"] = {k: row.get(k) for k in ("ref", "job_name", "batch", "qty", "production_date")}
        log(("SAVE RUN: this run posts the FG receipt in PACT." if really else
             "DRAFT SAMPLE TEST: the lot is set on an unsaved draft and PACT's sticker is asked from it; Post is never "
             "pressed and the draft is closed without saving." if sample else
             "TEST MODE (%s): nothing will be saved in PACT." % mode) + " Challan %s, job %s" % (row.get("ref"), row["job_name"]))
        w = find_pact(out_dir, log); w.set_focus(); nap(0.5)
        try:   # 2026-12-11 speed (option 3): which screen size the run had (1920 = RDP tab closed)
            import ctypes
            u = ctypes.windll.user32
            res["screen"] = "%dx%d" % (u.GetSystemMetrics(0), u.GetSystemMetrics(1))
            log("screen %s, waits x%s" % (res["screen"], WAIT_SCALE))
        except Exception:
            pass
        try:   # 2026-12-26: a print window left open by an earlier sticker print (Cancel, nothing printed / saved)
            import pact_explore as _PXL
            _PXL.close_print_leftovers(w, D, log)
        except Exception:
            pass
        if D.dialogs(w):
            # left from an earlier test run: only Link Info / Search are closed (Esc = cancel, no save)
            t = " ".join(l["text"] for l in D.ocr_rect(D.dialogs(w)[0].rectangle()))
            if re.search(r"discard\s+changes", t, re.I):
                # 2026-12-21: a look run left PACT's "Do you want to discard changes?" over a blank draft. Yes = throw
                # away the unsaved draft (nothing saved is touched); the run then opens its own fresh form.
                dl = D.dialogs(w)[0]
                yes = D.find_text(D.ocr_rect(dl.rectangle()), r"Yes")
                if yes:
                    log("PACT's 'Do you want to discard changes?' was left open: Yes (the unsaved draft is dropped)")
                    D.click(yes["x"] + yes["w"] / 2, yes["y"] - 18); nap(2.0)
                    t = " ".join(l["text"] for l in D.ocr_rect(D.dialogs(w)[0].rectangle())) if D.dialogs(w) else ""
            if re.search(r"Print\s*Qty|Generate\s+Batch|Barcode\s+Positions", t, re.I):
                # 2026-12-21 (DASH-FG-550): a sticker look left PACT's Barcode (Print Qty) window open. Pick / sticker
                # windows only: closed with their Cancel / Close icon, nothing saved
                # 2026-12-26 (DASH-FG-840): the same for a left-open "Print Barcode Positions" (Row / Column) window
                log("a Barcode / Generate Batch window was left open: closing it with its Cancel / Close icon")
                import pact_explore as _PX
                _PX._close_window(D.dialogs(w)[0], D, log); nap(1.0)
                if D.dialogs(w):
                    t = " ".join(l["text"] for l in D.ocr_rect(D.dialogs(w)[0].rectangle()))
                    if re.search(r"Print\s*Qty|Generate\s+Batch|Barcode\s+Positions", t, re.I):
                        _PX._close_window(D.dialogs(w)[0], D, log); nap(1.0)
            if D.dialogs(w) and re.search(r"Stages|Detailed", t):
                D.keys("{ESC}"); nap(1.5)
            if D.dialogs(w) and re.search(r"Stages|Detailed", t):
                # 2026-12-19: a Search window left by a look run stayed open after Esc and blocked the next FG.
                # Search / Link Info are pick windows: their Close icon (above the word "Close") cancels, saves nothing.
                dl = D.dialogs(w)[0]
                cb = D.find_text(D.ocr_rect(dl.rectangle()), r"Close")
                if cb:
                    log("a Search / Link Info window was left open: closing it with its Close button")
                    D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20); nap(1.5)
        if D.dialogs(w):
            raise Stop("a PACT pop-up is already open; close it first")
        # 2026-12-17 DASH-FG-399/405/406/407: a draft left by a test run or a failed run was used again and
        # Link Info then showed an empty FG grid on every job. Only a form kept by a SAVED challan is reused.
        clean = os.path.exists(FORM_OK_FILE)
        try:
            os.remove(FORM_OK_FILE)
        except Exception:
            pass
        if FAST:
            kept = reuse_fg_form_fast(w, log) if (really and clean) else None
            if really and not clean:
                log("FG Receipt form not kept by a saved challan: closed and opened new")
        else:
            kept = reuse_fg_form(w, log) if (really and os.path.exists(KEEP_FORM_FILE)) else None
        if kept:
            form, lst = kept
            D.shot(os.path.join(out_dir, "0-start.jpg"), w.rectangle())
        else:
            close_fg_tabs(w)
            D.shot(os.path.join(out_dir, "0-start.jpg"), w.rectangle())
            # (open_fg_receipt_fast: check runs 2026-12-15 13:27 / 13:31 did not find the ribbon split button by
            # UIA from point -> the old open; the fast flow keeps the form open between challans instead)
            form, lst = open_fg_receipt(w, log)
        D.shot(os.path.join(out_dir, "1-fg-receipt-draft.jpg"), w.rectangle())
        code = job_code(row["job_name"])
        log("PACT job code " + code)
        # Owner 2026-12-08: Pending List -> paste the job name -> pick it (no scrolling the list)
        dlg = open_pending_search_fast(w, form, log) if FAST else open_pending_search(w, form, log)
        D.shot(os.path.join(out_dir, "2-search-open.jpg"), dlg.rectangle())
        dlg = search_pick_job(w, dlg, code, row["job_name"], out_dir, log)
        D.shot(os.path.join(out_dir, "2-link-info-open.jpg"), dlg.rectangle())
        try:
            li = link_info(w, dlg, out_dir, log)
        except ManualLook as e:
            log("Link Info: %s -> test run tries the FG line by hand (no save)" % e)
            res["manual_look"] = manual_line_look(w, row, out_dir, log)
            for _ in range(3):   # a product / list pop-up left open: Esc = cancel (nothing saved)
                if not D.dialogs(w):
                    break
                D.keys("{ESC}"); nap(1.0)
            close_fg_tabs(w)
            line = (res["manual_look"]["steps"] or [{}])[-1].get("line") or {}
            res.update(ok=False, status="checked", note="manual line test (nothing saved): Link Info had no FG row; "
                       "typed by hand: UnitPrice %r, Production Order %r, Production Order list %s"
                       % (line.get("UnitPrice"), line.get("Production Order"),
                          (res["manual_look"].get("Production Order offers") or [])[:6]))
            return res
        RUN_ITEM = li["item"]
        res.update(stage=li["stage"], item=li["item"], by_stage=li["by_stage"])
        if not li.get("accepted") and mode != "test":
            raise Stop("Link Info was closed, not accepted (nothing saved)")
        if not li.get("accepted"):
            res.update(ok=True, status="dry", note="test mode: stopped before Link Info Add Rows; nothing saved")
            return res
        if USED_UP_SEEN:
            res["look_used_up"] = list(USED_UP_SEEN[0])
        if sample:
            if not FAST or USED_UP_SEEN:
                raise Stop("draft sample test: only built for the fast flow on a batch with FG left (nothing saved)")
            fast_fill(w, row, li, res, True, out_dir, log)
            res["sample"] = draft_sticker(w, row, res, out_dir, log)
            res.update(ok=bool(res["sample"].get("ok")), status="sample",
                       note=("draft sample test: PACT printed %d sticker(s) from the unsaved draft, lot %s; draft closed without "
                             "saving" % (res["sample"].get("count") or 0, res["sample"].get("lot")))
                       if res["sample"].get("ok") else
                       "draft sample test: no sticker from the unsaved draft (%s); draft closed without saving"
                       % res["sample"].get("error"))
            return res
        if FAST and not USED_UP_SEEN:   # full batch look: the old check path reads line 1 (rate) too
            pre = fast_fill(w, row, li, res, really, out_dir, log)
        else:
            nap(2.0)
            D.shot(os.path.join(out_dir, "6-form-after-link-info.jpg"), w.rectangle())
            if mode == "test":
                res["form_dump"] = dump_form(w)
                log("form after Link Info dumped (%d elements)" % len(res["form_dump"]))
            res["line_after_link_info"], li_cells = line_one(w)
            if not to_lot:
                res.update(ok=True, status="dry", note="test mode: Link Info Ok pressed, FG line on the form; stopped before Qty/lot; nothing saved")
                return res
            # owner 2026-12-08 "Yes, build it": Batch Allocation + Qty + lot window
            # owner 2026-12-08 "Yes, build dates": lot Mfg = challan date, Expiry = + shelf life
            line = res["line_after_link_info"] or {}
            fg_code = line.get("Product Code", "").strip()
            # owner 2026-12-09 (screenshot FG0889: Mfg 09/12/2026, Expiry 08/12/2027): every FG item
            # Expiry = Manufactury Date + 364 days; the per-item fg-shelf-life.json list is not used.
            days = FG_EXPIRY_DAYS
            res["lot_mfg"] = ist_today_iso()   # owner 2026-12-30: Mfg = FG entry day (IST), not the job date
            dates = lot_dates(res["lot_mfg"], days)
            log("lot dates for %s: Mfg %s (FG entry day, IST; job date %s), Expiry %s (%d days)"
                % (fg_code, dates[0], str(row.get("production_date") or "")[:10], dates[1], days))
            if mode != "test":
                # Rate first: a wrong / empty FG rate stops the run before anything is written.
                try:
                    res["rate"] = rate_check(fg_code, line.get("UnitPrice"), load_rates())
                    log(rate_note(fg_code, res["rate"], load_rates()))
                except Stop as e:
                    if really:
                        raise
                    res["rate_problem"] = str(e)   # check run: report it and keep checking the other steps
                    log("RATE CHECK WOULD STOP A SAVE: %s" % e)
            res["batch_allocation"] = set_batch_allocation(w, row.get("batch") or 1, out_dir, log,
                                                           search=os.path.exists(BATCH_SEARCH_FILE))
            if mode != "test":
                res["narration"] = set_narration(w, row.get("ref") or "TEST", out_dir, log)
            if not really:   # 2026-12-11 speed (option 8): logged only, never checked -> skipped in a real save
                res["extra_fields_before_qty"] = extra_fields(w)
                log("cost boxes before Qty: " + json.dumps(res["extra_fields_before_qty"]))
            res.update(set_qty_and_lot(w, qty if (qty and mode == "test") else row.get("qty"), out_dir, log, dates=dates,
                                       save=None if mode == "test" else really, cells=li_cells))
            if unitcost and mode == "test":
                res["unitcost"] = click_unitcost(w, out_dir, log)
            if mode == "test":
                res.update(ok=True, status="dry", note="test mode: Batch Allocation + Qty set, lot dates typed, lot window closed (no Save & Add); nothing saved")
                return res
            # Rate again on the final line (PACT may re-price after the lot), then Post.
            final = res.get("line") or {}
            if really:
                # 2026-12-11 speed (option 2): the line read just after the lot (nothing typed since) is the
                # final line; read again only when that read is missing. Same checks below.
                final = res.get("line") if (res.get("line") or {}).get("Product Code") else None
                if final is None:
                    final, _ = line_one(w)
                res["line_before_post"] = final
                no_lot_window = "lot_window" in res and res["lot_window"] is None
                why = pre_post_problem(final, res.get("lot_save"), row.get("qty"), no_lot_window=no_lot_window)
                if not why and no_lot_window:
                    log("PACT opened no lot window for line 1; posting without a lot (owner 2026-12-09)")
                if why:
                    close_fg_tabs(w)
                    log("NOT posting: %s; FG draft closed without saving" % why)
                    raise Stop("NOT posted: %s (nothing saved for the receipt)" % why)
                res["rate_final"] = rate_check(fg_code, final.get("UnitPrice"), load_rates())
        res["post"] = post_receipt(w, out_dir, log, really, batch=row.get("batch") or 1, pre=pre)
        if really and not res["post"]["doc"] and res["post"].get("doc_range"):
            rng = res["post"]["doc_range"]
            if rng[1] == rng[2]:
                res["post"]["doc"] = range_text(rng)   # only one number possible
            else:
                res.update(ok=True, status="posted", saved=True, doc=None, doc_range=rng,
                           note="SAVED in PACT; %s %s" % (CONFIRM_TAG, range_text(rng)))
                if on_posted:
                    try:
                        on_posted(None, res["note"])
                        res["queue_done"] = True
                    except Exception as e:
                        log("queue update right after Post failed (done again at the end): %r" % (e,))
                # Owner 2026-12-18 (DASH-FG-465 / 474: another PACT user saved an FG receipt in the same minute, so
                # the number was "one of two" and no sticker was made): AFTER the post, look at the receipts of the
                # range with the exact line-1 read (item + lot + qty) and keep ours: its number goes on the challan
                # at once and its PACT sticker is made. Reads and arrows only; nothing is typed or posted. Not found
                # -> left "to confirm" for the watcher, as before.
                if not os.path.exists(STICKER_OFF_FILE):
                    res["confirm"] = confirm_and_sticker(w, rng, row, res, out_dir, log, on_number, on_sticker)
                return res
        if really:
            res.update(ok=True, status="posted", saved=True, doc=res["post"]["doc"],
                       note="posted by the desktop robot as %s" % res["post"]["doc"])
            if on_posted:
                # 2026-12-11 speed (option 7): dashboard shows Posted now; clean-up and report come after
                try:
                    on_posted(res["doc"])
                    res["queue_done"] = True
                except Exception as e:
                    log("queue update right after Post failed (done again at the end): %r" % (e,))
            if res["doc"] and not os.path.exists(STICKER_OFF_FILE):
                lot = next((x[4:].split(" qty ")[0].strip() for x in WRITES if str(x).startswith("lot ")), "")
                want = {"code": (res.get("line_before_post") or {}).get("Product Code"), "lot": lot, "qty": row.get("qty"),
                        "small": small_stickers_for(row.get("ref"), row.get("qty"), log), "layout": sticker_layout_for(row.get("ref"), log), "ref": row.get("ref")}

                def right_number(d):
                    res.update(doc=d, note="posted by the desktop robot as %s" % d)
                    res["post"]["doc"] = d
                    if on_number:
                        on_number(d)
                res["sticker"] = pact_sticker(w, res["doc"], out_dir, log, want=want, on_doc=right_number)
                if on_sticker:
                    # owner 2026-12-11 "print within 50 s": the report (slip values + PACT sticker) goes up now,
                    # before the clean-up, so the office print program can print straight away
                    try:
                        res["writes"] = list(WRITES)
                        on_sticker(res)
                    except Exception as e:
                        log("early report upload failed (sent again at the end): %r" % (e,))
        else:
            res.update(ok=not res.get("rate_problem"), status="checked",
                       note=("no-save check (fast flow): batch, narration, Qty, lot window and Post button; nothing saved"
                             if FAST else "no-save check: rate, narration, lot window and Post button checked; nothing saved")
                       + ("; BUT " + res["rate_problem"] if res.get("rate_problem") else ""))
        return res
    except Stop as e:
        res["error"] = str(e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
    finally:
        res["writes"] = list(WRITES)
        res["ocr"] = {"reads": D.OCR_STATS["n"], "seconds": round(D.OCR_STATS["s"], 1)}
        log("screen reads (OCR): %d, %.1f s" % (D.OCR_STATS["n"], D.OCR_STATS["s"]))
        try:
            if w is not None:
                if D.dialogs(w):
                    lines = D.ocr_rect(D.dialogs(w)[0].rectangle())
                    c = D.find_text(lines, r"Close|Cancel")
                    if c:
                        press(*D.center(c), label=c["text"]); nap(1.5)
                D.shot(os.path.join(out_dir, "4-end.jpg"), w.rectangle())
                if FAST:   # owner 2026-12-15 speed: the form stays open (blank draft, or the posted receipt the
                    # sticker step left: the next challan presses PACT's "New" on it)
                    fm_end = form_map(w) if (really and res.get("saved") and not D.dialogs(w)) else []
                    keep = bool(fm_end) and (form_is_blank(fm_end) or doc_state_from(fm_end)["badge"].startswith("Posted"))
                else:
                    keep = (really and res.get("saved") and os.path.exists(KEEP_FORM_FILE)
                            and not D.dialogs(w) and line_one_empty(w))
                if keep:
                    log("FG Receipt form left open (blank draft) for the next challan (keep-form)")
                    try:
                        open(FORM_OK_FILE, "w").write(str(row.get("ref")))
                    except Exception:
                        pass
                elif not D.dialogs(w):
                    close_fg_tabs(w)
                    D.shot(os.path.join(out_dir, "5-draft-closed.jpg"), w.rectangle())
                else:
                    res["note"] = (res.get("note") or "") + "; a PACT pop-up is still open, draft left for a person"
        except Exception as e:
            log("cleanup: %s" % e)
    return res


STICKER_OFF_FILE = os.path.join(HERE, "fg-sticker.off")   # this file present = no PACT sticker PDF after a post


OWN_LOOK = 8


BARCODE_BTN = [None]   # FAST: the Barcode button found by find_own_receipt's one walk


def grid_band(w):
    """One OCR of the form's top part over the FULL width: the lines grid's BatchNo column sits right of
    form_map's 75% (DASH-FG-354: the lot was not read there)."""
    R = w.rectangle()
    return D.ocr(R.left, R.top + 60, R.right, R.top + int((R.bottom - R.top) * 0.6))


def ours_by_ocr(lines, want):
    """Pure, tested. One OCR of a posted receipt's form -> True only when both our item code and our lot
    number are read on it (I/L/O mix-ups allowed). Anything else -> False: the exact line-1 read decides."""
    # 2026-12-16 DASH-FG-376: OCR reads the lot's "/" in many ways (I, 1, dropped): compare letters and digits only
    bare = lambda t: re.sub(r"[^A-Z0-9]", "", lot_key(t))
    words = [bare(wd.get("text")) for l in lines or [] for wd in l.get("words", [])]
    words += [bare(l.get("text")) for l in lines or []]
    code, lot = bare(want.get("code")), bare(want.get("lot"))
    if "/" in str(want.get("lot") or ""):
        a, b = str(want["lot"]).split("/", 1)
        alt = bare(a) + "1" + bare(b)   # "/" read as I -> 1
        if any(alt in t for t in words):
            lot = alt
    if not code or not lot:
        return False
    return any(code in t for t in words) and any(lot in t for t in words)


def confirm_and_sticker(w, rng, row, res, out_dir, log, on_number=None, on_sticker=None):
    """See run_pact (owner 2026-12-18). Range [prefix, lo, hi] -> our receipt found by the exact line-1 read
    from `lo` upward; sets res doc / note, calls on_number(doc), makes the PACT sticker. Returns what happened."""
    lot = next((x[4:].split(" qty ")[0].strip() for x in WRITES if str(x).startswith("lot ")), "")
    want = {"code": (res.get("line_before_post") or {}).get("Product Code"), "lot": lot, "qty": row.get("qty"),
            "small": small_stickers_for(row.get("ref"), row.get("qty"), log), "layout": sticker_layout_for(row.get("ref"), log), "ref": row.get("ref"), "exact": True}
    if not want["code"] or not lot:
        log("receipt number stays to confirm: item / lot of this run not known")
        return {"ok": False, "why": "item / lot not known"}
    found = {}

    def right_number(d):
        found["doc"] = d
    guess = "%s%d" % (rng[0], rng[1])
    st = pact_sticker(w, guess, out_dir, log, want=want, on_doc=right_number)
    doc = found.get("doc") or (guess if st.get("ok") or st.get("own_checked") else None)
    if not doc:
        log("receipt number stays to confirm (%s): %s" % (range_text(rng), st.get("error")))
        return {"ok": False, "why": st.get("error"), "sticker": st}
    res.update(doc=doc, note="posted by the desktop robot as %s (number checked by item, lot and qty on the receipt)" % doc,
               sticker=st)
    res["post"]["doc"] = doc
    log("receipt number confirmed on the receipt itself: %s (was one of %s)" % (doc, range_text(rng)))
    if on_number:
        try:
            on_number(doc)
        except Exception as e:
            log("queue number update failed (the watcher confirms it later): %r" % (e,))
    if on_sticker:
        try:
            res["writes"] = list(WRITES)
            on_sticker(res)
        except Exception as e:
            log("early report upload failed (sent again at the end): %r" % (e,))
    return {"ok": True, "doc": doc, "sticker_ok": bool(st.get("ok"))}


def find_own_receipt(w, guess, want, log):
    """2026-12-16 DASH-FG-289 / 311 / 313: the number on the draft before Post is only PACT's next free number;
    when another person saves first, their receipt gets it and ours the next one. So: Previous to the
    posted receipt `guess`, read line 1 (item, lot, qty); not ours -> Next, up to OWN_LOOK receipts.
    Returns our receipt's number. Reads and arrows only."""
    import pact_explore as PX
    if FAST:
        # owner 2026-12-16 "sticker within 1 minute": one walk of PACT's controls finds the Doc No box,
        # Previous, Next and Barcode together (four separate walks took most of the ~50 s before Barcode)
        found, t0 = {}, time.time()
        for d in w.descendants():
            try:
                ei = d.element_info
                aid = ei.automation_id
                if aid in ("txtVoucherNo", "btnPrev", "btnNext") and aid not in found:
                    found[aid] = d
                elif "Barcode" not in found and ei.control_type == "Button" \
                        and (ei.element.CurrentHelpText or "").strip() == "Barcode":
                    found["Barcode"] = d
            except Exception:
                continue
        BARCODE_BTN[:] = [found.get("Barcode")]
        log("receipt check: PACT controls found in %.1f s" % (time.time() - t0))
        vno, prev, nxt = found.get("txtVoucherNo"), found.get("btnPrev"), found.get("btnNext")
    else:
        vno = D.by_id(w, "txtVoucherNo", "Edit")
        prev, nxt = D.by_id(w, "btnPrev", "Button"), D.by_id(w, "btnNext", "Button")
    if not vno or not prev or not nxt:
        raise Stop("Doc No box / Previous / Next arrow not found")
    R = w.rectangle()

    def state():
        cur = (vno.window_text() or "").strip()
        head = " | ".join(l["text"] for l in D.ocr(R.left, R.top + 140, R.left + 900, R.top + 240))
        return cur, PX.badge_of(head)

    def arrow(b, name):
        r = b.rectangle()
        D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
        nap(1.5 if FAST else 3.0)
        if D.dialogs(w):
            raise Stop("PACT asked something after %s: left for a person" % name)

    # Owner 2026-12-21 ("search the voucher no and click double enter"; DASH-FG-557: the blank draft showed the
    # saved receipt's own number 9067 and the arrows walk stopped): open the posted receipt by typing its number
    # into Doc No and pressing Enter twice. Not shown as posted after that -> the arrows walk below, as before.
    cur, badge = state()
    if str(guess).strip().isdigit() and not (cur == str(guess).strip() and badge and badge != "Draft"):
        # owner 2026-12-21: double-click Doc No, type the number, Enter, "discard changes?" Yes, "Load Document?" Yes
        why = PX.open_by_number(w, D, vno, str(guess).strip(), log, patient=True)   # owner 31 Dec: FGRN 9455 / 9457
        if why:
            raise Stop("receipt %s not opened by number: %s" % (guess, why))
        cur, badge = state()
        log("receipt %s opened by number: form shows %s %s" % (guess, cur, badge or "(no badge read)"))
    for _ in range(OWN_LOOK):
        cur, badge = state()
        step = PX.target_step(cur, guess, badge)
        if step == "stop":
            break
        if step == "past" and not (cur == str(guess).strip() and badge == "Draft"):
            raise Stop("receipt %s not reached (at %s %s)" % (guess, cur, badge))
        # same number but still a Draft = PACT's new blank draft reusing the number: Previous goes to the saved one
        arrow(prev, "Previous")
    else:
        raise Stop("receipt %s not reached with Previous" % guess)
    looked = []
    for _ in range(OWN_LOOK):
        band = grid_band(w) if FAST else None
        if FAST and not want.get("exact") and not ours_by_ocr(band, want):
            log("quick receipt check: item/lot not both read on %s (%s): exact line-1 read"
                % (cur, " | ".join(l["text"] for l in band or [])[:300]))
        if FAST and not want.get("exact") and ours_by_ocr(band, want):
            # owner 2026-12-16 "sticker also within 3 min": item + lot read on the form by one OCR (~1 s)
            # instead of the exact line-1 read (~25 s); not both read -> the exact read below, as before
            log("receipt %s is ours (item %s, lot %s read on the form)" % (cur, want.get("code"), want.get("lot")))
            return cur
        why = own_receipt_problem(line_one_plain(w)[0], want)
        if why is None and str(cur).strip().isdigit() and int(cur) in set(want.get("skip") or ()):
            why = "receipt %s already belongs to another challan" % cur   # self-check: never take another's
        if why is None:
            return cur
        looked.append(cur)
        log("receipt %s is not ours (%s): Next" % (cur, why))
        arrow(nxt, "Next")
        now, badge = state()
        if now in looked or not badge or badge == "Draft":
            break
        if want.get("max_no") and str(now).strip().isdigit() and int(now) > int(want["max_no"]):
            break
        cur = now
    raise Stop("our receipt (item %s, lot %s, qty %s) not found at %s: check its number in PACT"
               % (want.get("code"), want.get("lot"), want.get("qty"), ", ".join(looked)))


SMALL_LAYOUT = "Sticker_Small"


def small_count(v, qty):
    """Pure, tested. fg_print_jobs.small_stickers -> how many packs get the small sticker (0..qty), 0 if unusable."""
    try:
        n, q = int(v or 0), float(qty or 0)
    except (TypeError, ValueError):
        return 0
    return n if 0 < n <= q else 0


def small_stickers_for(ref, qty, log):
    """Owner 2026-12-17 "add big and small sticker" next to the Challan FG qty: of this challan's packs, how many
    get PACT's Sticker_Small (fg_print_jobs.small_stickers); the rest the big FG Label. Unreadable / none /
    column not made yet = 0 = only the FG Label, as before."""
    if not ref:
        return 0
    try:
        import jobs_sync as js
        rows = js.sb("GET", "fg_print_jobs?select=small_stickers&ref=eq.%s" % ref) or []
        n = small_count((rows[0] or {}).get("small_stickers") if rows else None, qty)
    except Exception as e:
        log("small sticker count not read (%s): only the FG Label" % str(e)[:120])
        return 0
    if n:
        log("sticker size for %s: %d of %s on the 50 x 50 mm roll" % (ref, n, qty))
    return n


def direct_printer_for(ref, small, log, device=None):
    """Step 5 (owner 2026-12-21 "Yes, build step 5"): the Windows printer on this box that prints straight to the screen
    the challan came from (fg_print_jobs.device_id), from the private bucket _robot/fg/direct-printers.json.
    No file / no entry for that screen and size / unreadable = None = today's PDF path, unchanged."""
    import pact_explore as PX
    if not ref:
        return None
    try:
        import jobs_sync as js
        if not device:   # device given = a receipt with no challan (fg_receipt_print.py): the screen the person chose
            rows = js.sb("GET", "fg_print_jobs?select=device_id&ref=eq.%s" % ref) or []
            device = (rows[0] or {}).get("device_id") if rows else None
        if not device:
            return None
        import urllib.request
        req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/direct-printers.json" % (js.SB_URL, REPORT_BUCKET),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        conf = json.loads(urllib.request.urlopen(req, timeout=15).read())
    except Exception:
        return None
    c = PX.direct_conf(conf, device, "small" if small else "big")
    try:   # owner 2026-12-22: a challan named in "_route" goes to its screen's own print queue (label_paper.py)
        import label_paper
        c = label_paper.route_conf(conf, device, "small" if small else "big", ref, c, log)
    except Exception as e:
        log("sticker: queue route not read (%s): route as before" % str(e)[:80])
    if c:
        c["device"] = device
        log("sticker: screen %s has a direct printer %s (%s:%s)" % (device[:8], c["printer"], c["host"], c["port"]))
    return c


def sticker_layout_for(ref, log):
    """Owner 2026-12-19 "you need to select sticker type in pact": PACT's Print Layout chosen on the FG page for this
    challan (fg_print_jobs.sticker_layout). None chosen / unreadable / not one of PACT's = FG Label, as before. The
    size (100 x 100 or 50 x 50 mm) is only the roll and is handled by the print program, not here."""
    import pact_explore as PX
    if not ref:
        return PX.DEFAULT_LAYOUT
    try:
        import jobs_sync as js
        rows = js.sb("GET", "fg_print_jobs?select=sticker_layout&ref=eq.%s" % ref) or []
        lay = (rows[0] or {}).get("sticker_layout") if rows else None
    except Exception as e:
        log("sticker type not read (%s): %s" % (str(e)[:120], PX.DEFAULT_LAYOUT))
        return PX.DEFAULT_LAYOUT
    if lay in PX.LAYOUTS:
        log("sticker type for %s: PACT %s" % (ref, lay))
        return lay
    return PX.DEFAULT_LAYOUT


def sample_ref(ref):
    """Pure, tested. Print-queue name of a draft sample: never a challan's own ref and no number at its end, so the
    screen's job is tied to no challan entry (label_paper.job_row reads a trailing number as the entry id)."""
    return "DRAFT-SAMPLE-%s-T" % (re.sub(r"\D", "", str(ref or "")) or "0")


def draft_sticker(w, row, res, out_dir, log):
    """Draft sample test (owner 2026-12-28): the FG draft on screen carries this batch's lot (fast_fill did the lot
    window as a real run does) and is NOT saved. Asks PACT for its own sticker from that draft line: Qty cell,
    Alt+Shift+L, Print Qty, the layout, the screen's printer, exactly the steps used on a posted receipt
    (sticker_print_qty). Whatever happens, every window it opened is closed and the Doc No / badge of the form
    are read before and after, so the report shows the draft stayed a draft. Never raises."""
    import pact_explore as PX
    out = {"ok": False, "lot": (res.get("lot_save") or {}).get("lot"), "count": 0}
    try:
        out["doc_before"] = doc_state_ocr(w)
        code = (res.get("line_before_post") or {}).get("Product Code")
        layout = SAMPLE.get("layout") or PX.DEFAULT_LAYOUT
        n = max(1, min(int(SAMPLE.get("count") or 2), 2))
        out.update(layout=layout, device=SAMPLE.get("device"))
        if not out["lot"]:
            raise Stop("no lot is on the draft line (PACT opened no lot window), so a sticker would carry no dates")
        log("draft sample: lot %s is on the unsaved draft %s; asking PACT for %d %s sticker(s) from it"
            % (out["lot"], json.dumps(out["doc_before"]), n, layout))
        ref = sample_ref(row.get("ref"))
        direct = direct_printer_for(ref, 0, log, device=SAMPLE.get("device"))
        if not direct or not direct.get("queue"):
            raise Stop("screen %s is not on the app print queue: no sticker asked" % str(SAMPLE.get("device"))[:8])
        out["direct"] = {"printer": direct["printer"], "host": direct["host"], "port": direct["port"], "ref": ref}
        r = sticker_print_qty(w, n, layout, code, out_dir, log, printer=direct["printer"])
        if r.get("error"):
            raise Stop("print to %s: %s" % (direct["printer"], r["error"]))
        out.update(ok=True, count=n, sent_after=r.get("seconds"))
        if r.get("positions"):
            out["positions"] = r["positions"]
        log("draft sample: PACT printed %d %s sticker(s) from the UNSAVED draft to %s" % (n, layout, direct["printer"]))
    except Exception as e:
        out["error"] = str(e)[:300]
        log("draft sample: no sticker from the draft: %s" % out["error"])
    try:   # every Barcode / Print window this step left open: its Cancel / Close icon (nothing saved)
        for _ in range(3):
            ds = D.dialogs(w)
            if not ds:
                break
            for x in list(ds)[::-1]:
                PX._close_window(x, D, log)
            nap(1.0)
        PX.close_print_leftovers(w, D, log)
    except Exception as e:
        log("draft sample: closing its windows: %s" % str(e)[:120])
    try:
        out["doc_after"] = doc_state_ocr(w)
        log("draft sample: the form after the sticker step: %s (was %s)" % (json.dumps(out["doc_after"]), json.dumps(out.get("doc_before"))))
        D.shot(os.path.join(out_dir, "13-draft-after-sample.jpg"), w.rectangle())
    except Exception as e:
        log("draft sample: form not read after the sticker step: %s" % str(e)[:120])
    return out


def pact_sticker(w, doc, out_dir, log, want=None, on_doc=None):
    """Owner 2026-12-11 "print sticker through PACT, same as PACT": after the receipt is POSTED, PACT's own
    sticker: Previous back to the posted receipt, Barcode -> Print Layout "FG Label" -> OK -> Windows Print
    (Microsoft Print to PDF) -> fg-label.pdf, uploaded with the report for the office print program.
    Never changes the post: any problem here is only reported (the dashboard shows it; no Retry)."""
    import pact_explore as PX
    out = {"ok": False}
    try:
        BARCODE_BTN[:] = [None]
        target = str(doc).split("/")[-1].strip()
        if not want or not want.get("lot") or not want.get("code"):
            raise Stop("no lot / item to check the receipt with")
        own = find_own_receipt(w, target, want, log)
        out["own_checked"] = True   # the receipt on screen is ours (item / lot read): its number is right
        if own != target:
            doc = str(doc)[:-len(target)] + own
            log("our receipt is %s, not %s (another person saved first): number corrected" % (doc, target))
            out["doc"] = doc
            if on_doc:
                on_doc(doc)
        bc = BARCODE_BTN[0] if FAST else None
        bc = bc or next((b for b in w.descendants(control_type="Button")
                   if (b.element_info.element.CurrentHelpText or "").strip() == "Barcode"), None)
        if not bc:
            raise Stop("Barcode button not found")

        def one_print(layout, name):
            """Barcode -> PACT Print window -> `layout` -> Microsoft Print to PDF -> `name`. Raises Stop."""
            log("sticker: Barcode on posted receipt %s (%s)" % (doc, layout))
            r = bc.rectangle()
            D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
            return _sticker_window_print(w, layout, name, out_dir, log)

        layout = (want or {}).get("layout") or PX.DEFAULT_LAYOUT
        out["layout"] = layout
        n = label_count_for(layout, (want or {}).get("small"), (want or {}).get("qty"))
        if (want or {}).get("count") is not None:   # fg_receipt_print.py: the count the person asked for
            n = int(want["count"])
        direct = direct_printer_for(row_ref(want), int((want or {}).get("small") or 0), log, device=(want or {}).get("device"))
        if direct:
            why = None if direct.get("queue") else PX.probe_screen(direct["host"], direct["port"])
            if why:
                log("sticker: direct print to %s not used (%s): PDF path as before" % (direct["printer"], why))
                out["direct_skipped"] = why
                direct = None
        if direct:
            out["direct"] = {"printer": direct["printer"], "host": direct["host"], "port": direct["port"]}
            if n:
                out["print_qty"] = n
            res = (sticker_print_qty(w, n, layout, (want or {}).get("code"), out_dir, log, printer=direct["printer"]) if n
                   else _direct_print(w, bc, doc, layout, out_dir, log, direct["printer"]))
            if res.get("error"):
                raise Stop("direct print to %s: %s" % (direct["printer"], res["error"]))
            out.update(ok=True, printed_direct=True, file=None, sent_after=res.get("seconds"))
            if res.get("positions"):   # what was typed in PACT's Row / Column window, kept in the result
                out["positions"] = res["positions"]
            log("sticker: PACT %s printed straight to %s; no PDF made (nothing for the office program to print)" % (layout, direct["printer"]))
            return out
        if n:
            out["print_qty"] = n
            res = sticker_print_qty(w, n, layout, (want or {}).get("code"), out_dir, log)
        else:
            res = one_print(layout, "fg-label.pdf")
        if res.get("blank"):
            raise Stop(PX.blank_reason(layout))
        out.update(ok=True, pages=res.get("pages"), bytes=res.get("bytes"), file="fg-label.pdf")
        log("sticker: PACT %s PDF made, %s page(s)" % (layout, res.get("pages")))
        small = int((want or {}).get("small") or 0)
        # Step 4 (owner 2026-12-18): when C:\pact-fg\screen-printers.json is set up, PACT also prints this
        # challan's sticker to the driver printer of its size (Big / Small chosen on the FG page). The exact
        # printer bytes go to the screen through the server watcher. Never stops the PDF or the post.
        conf = PX.load_screen_printers()
        kind = "small" if small else "big"
        if conf.get(kind):
            c = conf[kind]
            out["driver"] = {"kind": kind, "printer": c["printer"], "layout": c["layout"]}
            try:
                nap(2.0)
                log("sticker: Barcode on posted receipt %s (%s -> %s)" % (doc, c["layout"], c["printer"]))
                r = bc.rectangle()
                D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
                rd = _sticker_window_print(w, c["layout"], None, out_dir, log, printer=c["printer"], out_file=c["file"])
                out["driver"].update(ok=True, bytes=rd.get("bytes"), prints=rd.get("prints"), file=c["file"])
            except Exception as e:
                out["driver"].update(ok=False, error=str(e)[:300])
                log("driver-printer sticker NOT made (PDF and post are fine): %s" % out["driver"]["error"])
                try:
                    for x in list(D.dialogs(w))[::-1]:
                        PX._close_window(x, D, log)
                except Exception:
                    pass
    except Exception as e:
        out["error"] = str(e)[:300]
        log("sticker NOT made (the receipt stays posted): %s" % out["error"])
        try:
            for x in list(D.dialogs(w))[::-1]:
                PX._close_window(x, D, log)
        except Exception:
            pass
    return out


def sticker_print_qty(w, n, layout, code, out_dir, log, printer=None):
    """Owner 2026-12-21 ("open voucher again and click on qty and enter command Alt+Shift+L, it opens Generate
    Barcode, close that one, then Print Labels, enter qty and done"): on the posted receipt on screen, click line 1's
    Qty, Alt+Shift+L, close Generate Batch Numbers with its Close icon (nothing saved), type n in the Barcode window's
    Print Qty, OK, then PACT's Print window -> `layout` -> PDF, as the Barcode button path. Raises Stop."""
    import pact_explore as PX
    R = w.rectangle()
    pt = PX.qty_cell_point(D.ocr(R.left, R.top + 200, R.right, R.top + int((R.bottom - R.top) * 0.7)))
    if not pt:
        raise Stop("line 1 Qty cell not found on the posted receipt; Alt+Shift+L not pressed")
    D.click(*pt); nap(1.0)
    log("sticker: Qty cell clicked, Alt+Shift+L (%s, %d sticker(s))" % (layout, n))
    D.keys("%+l")

    def find(rx):
        for x in D.dialogs(w):
            try:
                lines = D.ocr_rect(x.rectangle())
            except Exception:
                continue
            if re.search(rx, " | ".join(l["text"] for l in lines), re.I):
                return x, lines
        return None
    gb = D.wait_until(lambda: find(r"Generate\s+Batch") or find(r"Print\s*Qty"), 15, 0.8)
    if gb and re.search(r"Generate\s+Batch", " | ".join(l["text"] for l in gb[1]), re.I):
        cb = D.find_text(gb[1], r"Close")
        if not cb:
            PX._close_window(gb[0], D, log)
            raise Stop("Generate Batch Numbers opened but its Close was not read; closed, no sticker")
        D.click(cb["x"] + cb["w"] / 2, cb["y"] - 20)
        log("sticker: Generate Batch Numbers closed with its Close icon (nothing saved)")
    pq = D.wait_until(lambda: find(r"Print\s*Qty"), 15, 0.8)
    if not pq:
        raise Stop("PACT's Barcode (Print Qty) window did not open after Alt+Shift+L")
    x, lines = pq
    cell = PX.print_qty_cell(lines, code)
    # 2026-12-22 DASH-FG-587 (FGO1297): the window's headers were read before PACT filled its product row, so
    # the row was not seen; the screenshot taken later shows it. Read the window again for up to ~8 s.
    t_end = time.time() + 8
    while not cell and time.time() < t_end:
        time.sleep(0.8)
        try:
            lines = D.ocr_rect(x.rectangle())
        except Exception:
            continue
        cell = PX.print_qty_cell(lines, code)
    D.shot(os.path.join(out_dir, "12a-print-qty.jpg"), x.rectangle())
    if not cell:
        log("sticker: Barcode window read: %s" % " | ".join(l["text"] for l in lines)[:300])
        try:
            r = x.rectangle()
            log("sticker: Barcode window at %d,%d-%d,%d; words: %s" % (r.left, r.top, r.right, r.bottom, "; ".join(
                "%s@%d,%d" % (wd["text"], wd["x"], wd["y"]) for l in lines for wd in l["words"])[:600]))
            D.shot(os.path.join(out_dir, "12c-pact-window.jpg"), w.rectangle())
        except Exception:
            pass
        PX._close_window(x, D, log)
        raise Stop("Print Qty cell for %s not read in PACT's Barcode window; closed, no sticker" % code)
    D.click(*cell); nap(0.5)
    D.keys("{F2}"); time.sleep(0.3)
    paste(str(n)); time.sleep(0.2)
    D.keys("{TAB}"); nap(1.0)
    after = D.ocr_rect(x.rectangle())
    D.shot(os.path.join(out_dir, "12b-print-qty-typed.jpg"), x.rectangle())
    got = qty_shown([wd for l in after for wd in l["words"]], n, cell)
    if not got:   # 2026-12-29 DASH-FG-1054: read the window again, enlarged, before giving up (reads only)
        r = x.rectangle()
        for sc in (3, 4):
            try:
                again = D.ocr(int(r.left), int(r.top), int(r.right), int(r.bottom), scale=sc)
            except Exception:
                continue
            if qty_shown([wd for l in again for wd in l["words"]], n, cell):
                got = True
                after = again
                log("sticker: Print Qty %d confirmed on an enlarged read" % n)
                break
    if not got:
        near = [wd["text"] for l in after for wd in l["words"] if abs(wd["y"] + wd["h"] / 2 - cell[1]) < 18]
        log("sticker: Print Qty row read as %s (cell at %d,%d)" % (near[:12], cell[0], cell[1]))
        PX._close_window(x, D, log)
        raise Stop("Print Qty did not show %d after typing; closed, no sticker" % n)
    ok = next((wd for l in after for wd in l["words"] if re.fullmatch(r"[O0]K", wd["text"].strip(), re.I)), None)
    if not ok:
        PX._close_window(x, D, log)
        raise Stop("OK not read in PACT's Barcode window; closed, no sticker")
    log("sticker: Print Qty %d typed, OK pressed" % n)
    D.click(ok["x"] + ok["w"] / 2, ok["y"] - 20)
    if printer:
        return _sticker_window_print(w, layout, None, out_dir, log, printer=printer, out_file=None)
    return _sticker_window_print(w, layout, "fg-label.pdf", out_dir, log)


def qty_shown(words, n, cell):
    """Pure, tested. 2026-12-29 DASH-FG-1054 (600 Sticker_Small): PACT's Barcode window showed Print Qty 600 (robot's
    own picture) but the read-back looked only for the exact words "600" / "600.00" / "600.0000" and found none, so no
    sticker was made. A word near the Print Qty cell counts when, read with look-alikes (O Q D = 0, I L | = 1, S = 5,
    B = 8) and without commas, it is the number n (n, n.0, n.00 ...). Nothing else is accepted."""
    for wd in words or []:
        t = re.sub(r"[,\s]", "", str(wd.get("text") or "").upper()).translate(str.maketrans("OQDIL|SB", "00011158"))
        m = re.fullmatch(r"(\d+)(?:\.0+)?", t)
        if not m or int(m.group(1)) != int(n):
            continue
        if abs(wd["x"] + wd["w"] / 2 - cell[0]) < 60 and abs(wd["y"] + wd["h"] / 2 - cell[1]) < 18:
            return True
    return False


def row_ref(want):
    return (want or {}).get("ref")


def _direct_print(w, bc, doc, layout, out_dir, log, printer):
    log("sticker: Barcode on posted receipt %s (%s -> %s, straight to the screen)" % (doc, layout, printer))
    r = bc.rectangle()
    D.click((r.left + r.right) / 2, (r.top + r.bottom) / 2)
    return _sticker_window_print(w, layout, None, out_dir, log, printer=printer, out_file=None)


def _sticker_window_print(w, layout, name, out_dir, log, printer=None, out_file=None):
    """After Barcode: wait for PACT's Print window, set `layout`, then print it to PDF as `name`, or (step 4) to the
    driver printer `printer` whose port file is `out_file`. Raises Stop."""
    if printer:
        try:
            import label_paper
            printer = label_paper.printer_for(printer, layout, log)   # own Windows printer per sticker size (see label_paper.py)
        except Exception as e:
            log("label page size not set: %r" % (e,))
    import pact_explore as PX
    def print_window():
        # 2026-12-16 DASH-FG-351: PACT was busy after Barcode and its window could not be looked up for a
        # while (pywinauto 'PACT RevenU' not found) -> that ended the sticker; now it only means "not yet"
        try:
            return next((x for x in D.dialogs(w)
                         if PX.is_print_window(" | ".join(l["text"] for l in D.ocr_rect(x.rectangle())))), None)
        except Exception:
            return None
    lay = D.wait_until(print_window, 60, 1.0)
    if lay is None:
        raise Stop("PACT's Print window (%s) did not open" % layout)
    try:
        import win32print
        default_printer = win32print.GetDefaultPrinter()
    except Exception:
        default_printer = PX.PDF_PRINTER   # the Windows Print window is checked again before OK
    if default_printer != PX.PDF_PRINTER:
        PX._close_window(lay, D, log)
        raise Stop("default printer is %r, not %s: no sticker made" % (default_printer, PX.PDF_PRINTER))
    why = PX.choose_layout(lay, layout, D, log)
    if why:
        PX._close_window(lay, D, log)
        raise Stop(why)
    res = (PX.print_to_driver(w, lay, D, out_dir, log, printer, out_file) if printer
           else PX.print_to_pdf(w, lay, D, out_dir, log, name=name))
    if res.get("error"):
        raise Stop(res["error"])
    return res


def load_rates():
    for p in (os.path.join(HERE, "fg-last-rates.json"), os.path.join(os.path.dirname(HERE), "fg-last-rates.json")):
        if os.path.exists(p):
            return json.load(open(p, encoding="utf-8"))
    raise Stop("fg-last-rates.json not found next to the robot (nothing saved)")


def confirm_main(a):
    """Self-check (owner 2026-12-18 "make the robot fix these problems by itself ... never post twice"). For a
    challan the robot SAVED but whose number is not sure ("receipt number to confirm") or whose run ended
    "POSTED? check PACT": open PACT's posted FG receipts from the guessed number on, read line 1 of each (item,
    lot, qty: the exact read), skip receipts other challans already have, and keep ours. Found -> the challan is
    done with that number and PACT's sticker is made (then printed by the sticker program). Not found -> a clear
    note, the challan is left for a person. Presses only Previous / Next / New / Barcode / Print-to-PDF: nothing
    is typed, saved or posted, so a challan can never be posted twice by this."""
    global FAST
    import robot_admin as RA
    notes = []

    def log(m):
        notes.append(time.strftime("%H:%M:%S ") + m)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out_dir = os.path.join(D.SHOTS, "confirm-%s-%s" % (a.ref, stamp))
    os.makedirs(out_dir, exist_ok=True)
    res = {"ok": False, "mode": "confirm", "ref": a.ref, "saved": False}
    try:
        if not os.path.exists(ARM_FILE):
            raise Stop("not armed: %s does not exist (nothing done)" % ARM_FILE)
        os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
        import jobs_sync as js
        rows = js.sb("GET", "fg_pact_queue?select=id,ref,job_name,batch,qty,status,pact_doc,note&ref=eq.%s" % a.ref) or []
        if len(rows) != 1:
            raise Stop("queue row %s: %d found" % (a.ref, len(rows)))
        row = rows[0]
        note = row.get("note") or ""
        if row.get("pact_doc"):
            raise Stop("%s already has receipt %s (nothing done)" % (a.ref, row["pact_doc"]))
        if not ((row.get("status") == "done" and CONFIRM_TAG in note) or (row.get("status") == "failed" and note.startswith("POSTED?"))):
            raise Stop("%s is %s: not a saved challan waiting for its number (nothing done)" % (a.ref, row.get("status")))
        span = RA.self_check_span(note)
        if not span:
            raise Stop("no receipt number to start from in the note (nothing done)")
        prefix, lo, hi = span
        rep = report_json(js, a.ref) or {}
        writes = rep.get("writes") or []
        lot = next((x[4:].split(" qty ")[0].strip() for x in writes if str(x).startswith("lot ")), "")
        code = (rep.get("line_before_post") or {}).get("Product Code")
        if "post" not in writes:
            raise Stop("this run never pressed Post: nothing to look for (a person checks)")
        if not lot or not code:
            raise Stop("item / lot of this run not known: a person checks PACT")
        others = js.sb("GET", "fg_pact_queue?select=ref,job_name,batch,qty,status,note&pact_doc=is.null&status=in.(done,failed)"
                       "&batch=eq.%d&ref=neq.%s" % (int(row["batch"]), a.ref)) or []
        twin = [o["ref"] for o in others if (o.get("job_name") or "").strip() == (row.get("job_name") or "").strip()
                and float(o.get("qty") or 0) == float(row.get("qty") or 0) and RA.self_check_span(o.get("note"))]
        if twin:
            raise Stop("another saved challan of the same job, batch and qty (%s) also waits: a person checks" % ", ".join(twin))
        taken = set()
        for q in js.sb("GET", "fg_pact_queue?select=pact_doc&pact_doc=not.is.null&order=id.desc&limit=400") or []:
            m = re.search(r"(\d+)\s*$", str(q.get("pact_doc") or ""))
            if m:
                taken.add(int(m.group(1)))
        want = {"code": code, "lot": lot, "qty": row.get("qty"), "exact": True, "skip": sorted(taken), "max_no": hi,
                "small": small_stickers_for(a.ref, row.get("qty"), log), "layout": sticker_layout_for(a.ref, log), "ref": a.ref}
        log("self-check %s: receipts %s%d-%d, item %s lot %s qty %s (nothing typed or posted)" % (a.ref, prefix, lo, hi, code, lot, row.get("qty")))
        FAST = True
        w = D.pact_window(); w.set_focus(); nap(0.5)
        if D.dialogs(w):
            raise Stop("a PACT pop-up is open: left for a person (nothing done)")
        if not reuse_fg_form_fast(w, log):
            close_fg_tabs(w)
            open_fg_receipt(w, log)
        found = {}
        st = pact_sticker(w, "%s%d" % (prefix, lo), out_dir, log, want=want, on_doc=lambda d: found.__setitem__("doc", d))
        doc = found.get("doc") or ("%s%d" % (prefix, lo) if st.get("own_checked") else None)
        res["sticker"] = st
        if not doc:
            why = "robot looked at receipts %s%d-%d itself: this challan's receipt (item %s, lot %s, qty %s) was not found" % (
                prefix, lo, hi, code, lot, row.get("qty"))
            if row.get("status") == "failed":
                why += ", so it was most likely NOT saved: check the draft in PACT, then press Retry"
            js.sb("PATCH", "fg_pact_queue?ref=eq.%s&pact_doc=is.null" % a.ref, {"note": (note + " | " + why)[:900]})
            res["note"] = why
            log(why)
            return finish_run(res, notes, out_dir)
        newnote = "saved as %s (desktop robot; number found by the robot on the receipt itself: item, lot and qty)" % doc
        js.sb("PATCH", "fg_pact_queue?ref=eq.%s&pact_doc=is.null&status=in.(done,failed)" % a.ref,
              {"status": "done", "pact_doc": doc, "pact_qty": float(row.get("qty") or 0), "note": newnote})
        res.update(ok=True, doc=doc, note=newnote)
        log("%s: receipt %s found and put on the challan%s" % (a.ref, doc, "" if st.get("ok") else "; sticker NOT made: %s" % st.get("error")))
        if st.get("ok"):
            put_sticker(js, a.ref, out_dir, rep, st, doc, log)
    except Stop as e:
        res["error"] = str(e)
        log("self-check stopped: %s" % e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
    return finish_run(res, notes, out_dir)


def report_json(js, ref):
    import urllib.request
    try:
        req = urllib.request.Request("%s/storage/v1/object/%s/%s/report.json?t=%d" % (js.SB_URL, REPORT_BUCKET, ref, time.time()),
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
        return json.loads(urllib.request.urlopen(req, timeout=30).read().decode("utf-8"))
    except Exception:
        return None


def put_sticker(js, ref, out_dir, rep, st, doc, log):
    """Self-check: PACT's sticker PDF(s) + the report's sticker entry, so the sticker program prints them."""
    import urllib.request

    def put(name, data, ctype):
        req = urllib.request.Request("%s/storage/v1/object/%s/%s/%s" % (js.SB_URL, REPORT_BUCKET, ref, name), data=data, method="POST",
                                     headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                              "Content-Type": ctype, "x-upsert": "true"})
        urllib.request.urlopen(req, timeout=60).read()
    try:
        for pdfn in ("fg-label.pdf", "fg-label-small.pdf"):
            f = os.path.join(out_dir, pdfn)
            if os.path.exists(f):
                put(pdfn, open(f, "rb").read(), "application/pdf")
        rep = dict(rep or {})
        rep["sticker"] = dict(st, doc=doc, made_by="robot self-check (no post)")
        rep["doc"] = doc
        put("report.json", json.dumps(rep, default=str).encode("utf-8"), "application/json")
        log("PACT sticker of %s uploaded for printing" % doc)
    except Exception as e:
        log("sticker upload failed (number is on the challan): %r" % (e,))


def save_main(a):
    """REAL run for one challan (owner 2026-12-08 "build the save steps in desktop robot").
    Needs the arm file. Same queue rules as the Chrome robot (wip_agent.py, WIP_KIND=fg):
    pending -> processing (claim, only if still pending) -> hand-entered batch = done without
    posting -> post -> done "saved as ..." / failed with the reason. Never retried by itself."""
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out_dir, log, notes = new_run_dir(stamp)
    res = {"ok": False, "mode": "save", "saved": False}
    held = None
    try:
        if not os.path.exists(ARM_FILE):
            raise Stop("not armed: %s does not exist (nothing done)" % ARM_FILE)
        os.environ["WIP_KIND"] = "fg"
        os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
        import wip_agent as A
        if not A.FG or A.QUEUE != "fg_pact_queue":
            raise Stop("wip_agent is not in FG mode")
        rows = A.js.sb("GET", "fg_pact_queue?select=*&ref=eq.%s" % a.ref) or []
        if len(rows) != 1:
            raise Stop("queue row %s: %d found" % (a.ref, len(rows)))
        row = rows[0]
        if row.get("status") != "pending":
            raise Stop("queue row %s is %s, not pending (nothing done)" % (a.ref, row.get("status")))
        if row.get("pact_doc"):
            raise Stop("queue row %s already has PACT doc %s (nothing done)" % (a.ref, row["pact_doc"]))
        held = A.claim(row)
        if not held:
            raise Stop("queue row %s was taken by someone else" % a.ref)
        log("claimed %s (id %s): %s batch %s qty %s" % (a.ref, held["id"], held.get("job_name"), held.get("batch"), held.get("qty")))
        manual = A.hand_entered(held)
        if manual:
            note = "%s in PACT as %s; not posted by the robot" % (A.BY_HAND, ", ".join(manual))
            A.finish(held, "done", note, manual[0], None)
            res.update(ok=True, status="by_hand", note=note)
            return finish_run(res, notes, out_dir)
        arm()
        def posted(doc, note=None):
            if doc:
                A.finish(held, "done", "saved as %s (desktop robot)" % doc, doc, float(held["qty"]))
            else:   # saved; number filled in later by fg_watch.confirm_numbers (never "failed" -> no Retry)
                A.finish(held, "done", "%s (desktop robot)" % note, None, float(held["qty"]))
        def number(doc):   # the row is already 'done' with the number PACT showed before Post: put ours in
            A.js.sb("PATCH", "fg_pact_queue?id=eq.%d&status=eq.done" % int(held["id"]),
                    body={"pact_doc": doc, "note": "saved as %s (desktop robot)" % doc, "updated_at": A.iso()},
                    headers={"Prefer": "return=minimal"})
        D.DEFER = []   # 2026-12-11 speed (option 2): screenshots written after the receipt is done
        early = lambda rr: upload_report(A.js, held, dict(res, **rr), notes, out_dir, log)
        r = run_pact(held, "save", out_dir, log, to_lot=True, on_posted=posted, on_sticker=early, on_number=number)
        res.update(r)
        if r.get("ok") and (r.get("doc") or r.get("doc_range")):
            if not r.get("queue_done"):
                posted(r.get("doc"), r.get("note"))
        else:
            err = r.get("error") or "stopped"
            if NOT_POSTED_ISSUE in err or err.startswith("NOT posted: PACT did not take the packing Ok"):
                lots = [x for x in r.get("writes", []) if x.startswith("lot ")]
                note = err + ((" (%s was made in PACT)" % ", ".join(lots)) if lots else "")
            elif "post" in r.get("writes", []):
                note = err if err.startswith("POSTED?") else "POSTED? check PACT: " + err
            elif r.get("writes"):
                note = "%s written in PACT, receipt NOT posted: %s" % (", ".join(r["writes"]), err)
            else:
                note = A.manual_note(err) if hasattr(A, "manual_note") else err
            A.finish(held, "failed", note)
            res["queue_note"] = note
    except Stop as e:
        res["error"] = str(e)
        if held is not None and not res.get("queue_note"):
            A.finish(held, "failed", str(e))
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
        if held is not None and not res.get("queue_note"):
            try:
                A.finish(held, "failed", ("POSTED? check PACT: " if WRITES else "") + res["error"])
            except Exception as e:
                log("queue finish failed: %s" % e)
    D.flush_shots()
    if held is not None:
        # owner 2026-12-09: show on the dashboard what the robot saw (batch list, screenshots, log)
        upload_report(A.js, held, res, notes, out_dir, log)
    return finish_run(res, notes, out_dir)


if __name__ == "__main__":
    sys.exit(main())
