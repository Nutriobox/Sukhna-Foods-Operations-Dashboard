"""Helpers for driving the PACT desktop client (PACT.VIEW.exe, WPF) on sukhna-dev-desktop.

Owner 2026-12-08: "I want the FG robot to work through the PACT desktop app instead" + "Screen
reading (OCR)". The main window is readable through Windows UI Automation (pywinauto, uia
backend). PACT's pop-up dialogs (Link Info, message boxes) expose NO automation children, so
they are read with Windows' own OCR (Windows.Media.Ocr, en-US) and clicked by position.

Must run inside the signed-in Administrator desktop session (scheduled task, LogonType
Interactive), never from session 0 (SSM): screenshots and clicks need the real desktop.
Nothing in this file presses a PACT button by itself; callers decide what to click.
"""
import asyncio
import os
import re
import time

from PIL import Image, ImageGrab
from pywinauto import Desktop, mouse, keyboard

SHOTS = os.environ.get("FG_DESK_SHOTS", os.path.join(os.path.dirname(os.path.abspath(__file__)), "desktop-shots"))   # C:\pact-<module>\desktop-shots
WIN_TITLE = r"PACT RevenU.*"


def norm(s):
    return " ".join(str(s or "").upper().split())


# ---------------------------------------------------------------- window / form (UI Automation)
def pact_window():
    # class "Window" = the PACT.VIEW desktop app; skips the Chrome robot's "PACT RevenU ... - Google
    # Chrome" window (class Chrome_WidgetWin_1), which made this ambiguous on 2026-12-09.
    w = Desktop(backend="uia").window(title_re=WIN_TITLE, class_name="Window")
    w.wait("exists", timeout=15)
    return w


def dialogs(w):
    """PACT's modal pop-ups (Link Info, message boxes) are child windows titled 'Dialog'.
    A ribbon tooltip (e.g. 'Products ShortFall', 318x72 on 2026-12-09 when the mouse rested on the
    ribbon) is also a child Window: it is not a pop-up, so small windows are left out."""
    return [c for c in w.children(control_type="Window") if not is_tooltip(c)]


def is_tooltip(c):
    try:
        r = c.rectangle()
        return (r.bottom - r.top) < 100 and (r.right - r.left) < 420
    except Exception:
        return False


def screen_tabs(w):
    tabs = w.child_window(auto_id="tabAllScreens", control_type="Tab").wrapper_object()
    out = []
    for t in tabs.children(control_type="TabItem"):
        btn = t.children(control_type="Button")
        title = btn[0].element_info.element.CurrentHelpText if btn else ""
        out.append((t, title, t.is_selected()))
    return out


def by_id(root, auto_id, control_type=None):
    for d in root.descendants(control_type=control_type) if control_type else root.descendants():
        if d.element_info.automation_id == auto_id:
            return d
    return None


def by_help(root, help_text, control_type=None):
    for d in root.descendants(control_type=control_type) if control_type else root.descendants():
        if d.element_info.element.CurrentHelpText == help_text:
            return d
    return None


# ---------------------------------------------------------------- screenshots / OCR
DEFER = None   # 2026-12-11 speed (option 2): a list -> screenshots are taken now, written to disk at the end


def shot(name, rect=None):
    p = os.path.join(SHOTS, name)
    bbox = (rect.left, rect.top, rect.right, rect.bottom) if rect is not None else None
    img = ImageGrab.grab(bbox=bbox, all_screens=True)
    if DEFER is not None:
        DEFER.append((p, img))   # same picture, same moment; JPEG writing (~0.3 s each) after the run
        return p
    os.makedirs(os.path.dirname(p) or SHOTS, exist_ok=True)
    img.convert("RGB").save(p, quality=70)
    return p


def flush_shots():
    """Write the screenshots kept by DEFER (then stop keeping them)."""
    global DEFER
    keep, DEFER = DEFER or [], None
    for p, img in keep:
        try:
            os.makedirs(os.path.dirname(p) or SHOTS, exist_ok=True)
            img.convert("RGB").save(p, quality=70)
        except Exception:
            pass


def _ocr_engine():
    from winrt.windows.media.ocr import OcrEngine
    from winrt.windows.globalization import Language
    return OcrEngine.try_create_from_language(Language("en-US"))


def _to_bitmap(img):
    from winrt.windows.graphics.imaging import SoftwareBitmap, BitmapPixelFormat, BitmapAlphaMode
    from winrt.windows.storage.streams import DataWriter
    img = img.convert("RGBA")
    dw = DataWriter()
    dw.write_bytes(bytes(img.tobytes("raw", "BGRA")))
    return SoftwareBitmap.create_copy_from_buffer(dw.detach_buffer(), BitmapPixelFormat.BGRA8,
                                                  img.width, img.height, BitmapAlphaMode.PREMULTIPLIED)


OCR_STATS = {"n": 0, "s": 0.0}   # 2026-12-11 speed: screen-read count and seconds per run (report only)


def ocr(left, top, right, bottom, scale=2):
    """OCR a screen box. Returns [{text, x, y, w, h, words:[{text,x,y,w,h}]}] in SCREEN pixels."""
    t0 = time.time()
    try:
        return _ocr(left, top, right, bottom, scale)
    finally:
        OCR_STATS["n"] += 1
        OCR_STATS["s"] += time.time() - t0


def _ocr(left, top, right, bottom, scale):
    try:
        ensure_front()   # read PACT, not a window that covers it
    except Exception:
        pass
    img = ImageGrab.grab(bbox=(left, top, right, bottom), all_screens=True)
    img = img.resize((img.width * scale, img.height * scale), Image.LANCZOS)

    async def run():
        return await _ocr_engine().recognize_async(_to_bitmap(img))

    res = asyncio.run(run())
    lines = []
    for ln in res.lines:
        ws = []
        for wd in ln.words:
            r = wd.bounding_rect
            ws.append({"text": wd.text, "x": left + r.x / scale, "y": top + r.y / scale,
                       "w": r.width / scale, "h": r.height / scale})
        if not ws:
            continue
        x0 = min(a["x"] for a in ws); y0 = min(a["y"] for a in ws)
        x1 = max(a["x"] + a["w"] for a in ws); y1 = max(a["y"] + a["h"] for a in ws)
        lines.append({"text": ln.text, "x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0, "words": ws})
    lines.sort(key=lambda l: (round(l["y"] / 6), l["x"]))
    return lines


def ocr_rect(rect, **kw):
    return ocr(rect.left, rect.top, rect.right, rect.bottom, **kw)


def find_text(lines, pattern):
    """First OCR word/line matching pattern (regex, case-insensitive). Returns dict or None."""
    rx = re.compile(pattern, re.I)
    for l in lines:
        for wd in l["words"]:
            if rx.fullmatch(wd["text"].strip()):
                return wd
    for l in lines:
        if rx.search(l["text"]):
            return l
    return None


def center(box):
    return int(box["x"] + box["w"] / 2), int(box["y"] + box["h"] / 2)


# ---------------------------------------------------------------- input
_PACT_PID = []


def _pact_pid():
    if not _PACT_PID:
        _PACT_PID.append(pact_window().element_info.process_id)
    return _PACT_PID[0]


def ensure_front():
    """2026-12-09 owner's PC: the Claude app came to the front during a run and the robot's clicks
    went into it. Before every click / key: the foreground window must belong to PACT.VIEW; if not,
    bring PACT back (set_focus) and check again; stop if it cannot be brought back."""
    import ctypes
    u = ctypes.windll.user32
    for _ in range(3):
        pid = ctypes.c_ulong()
        u.GetWindowThreadProcessId(u.GetForegroundWindow(), ctypes.byref(pid))
        if pid.value == _pact_pid():
            return
        # 2026-12-10: the Claude app kept coming back on top of PACT -> minimise whatever window
        # is in front (not PACT), then bring PACT back
        fg = u.GetForegroundWindow()
        if fg and pid.value != _pact_pid():
            u.ShowWindow(fg, 6)   # SW_MINIMIZE
            time.sleep(0.3)
        try:
            pact_window().set_focus()
        except Exception:
            pass
        time.sleep(0.6)
    raise RuntimeError("PACT is not the front window (another program took the focus); nothing clicked")


def click(x, y, double=False):
    ensure_front()
    mouse.double_click(coords=(int(x), int(y))) if double else mouse.click(button="left", coords=(int(x), int(y)))


def keys(seq):
    ensure_front()
    keyboard.send_keys(seq, pause=0.02)   # 2026-12-10 speed (was 0.05)


def wait_until(fn, timeout=20, step=0.4):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(step)
    return None
