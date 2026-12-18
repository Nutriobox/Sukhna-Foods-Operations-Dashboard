"""Open and log in PACT desktop by itself when Windows signs in (owner 2026-12-18: "tell me the exact steps to
make Windows auto sign-in and open PACT automatically at login, so no one has to do it by hand. Do not write any
password in a file or in this chat ... Keep the robots running until the setup is tested").

Runs on the AWS robot box (sukhna-dev-desktop-ls), as the Windows user of the FG robot, from a scheduled task
at sign-in ("PACT FG autostart"). It never posts anything and never changes the robot:

  --boot   (the scheduled task) PACT already open and logged in -> nothing. Otherwise:
           1. pause the FG robot: C:\\pact-fg\\ARM_FG_DESKTOP -> ARM_FG_DESKTOP.boot, so a challan waits as
              "pending" instead of failing with "PACT is not open" while PACT starts (an owner's own pause,
              ARM_FG_DESKTOP.off, is never touched);
           2. start PACT (only if it is not running: never a second PACT, which stops the robot);
           3. fill the login from Windows Credential Manager (target PACT-FG-robot, stored once by the owner with
              cmdkey; read here, typed into PACT, never written, logged or uploaded) and press Login / Enter;
           4. when PACT's main window shows "PACT RevenU ... [user]", put ARM_FG_DESKTOP back.
           Anything unexpected: stop, leave the robot paused (the dashboard bar shows "not armed") and say why.
  --look   start PACT if needed and record its login window (elements + picture), type NOTHING, upload to
           Storage fg-robot/_robot/fg/autostart/<stamp>/ (used once to check the field names).
  --test   like --boot but never touches the arm file (a test while the owner keeps the robot paused).

One copy only (a Windows lock). Log: autostart.log next to this file; last result uploaded to
fg-robot/_robot/fg/autostart/last.json.
"""
import datetime
import json
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
FG_DIR = r"C:\pact-fg"
ARM = os.path.join(FG_DIR, "ARM_FG_DESKTOP")
ARM_BOOT = ARM + ".boot"
ARM_OFF = ARM + ".off"
PACT_EXE_CANDIDATES = [r"C:\PACT-Desktop\PACT.VIEW.exe"]
CRED_TARGET = "PACT-FG-robot"
MAIN_TITLE = re.compile(r"^PACT RevenU.*\[[^\]]+\]\s*$")   # "PACT RevenU - Allsure Services Pvt. Ltd. [carahul]"
LOG = os.path.join(HERE, "autostart.log")
BUCKET = "fg-robot"


def log(msg):
    line = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S") + "  " + msg
    print(line, flush=True)
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


# ------------------------------------------------------------------ pure, tested
def send_keys_escape(text):
    """Pure, tested. Text -> pywinauto send_keys sequence that types it literally ({+} for +, etc.)."""
    return "".join("{%s}" % ch if ch in "+^%~(){}[]" else ch for ch in str(text))


def pick_login_fields(elements):
    """Pure, tested. [{type, name, password, visible, rect}] of a PACT window -> {"user": i, "password": i,
    "button": i or None} (indexes), or None when it is not a login screen: exactly one visible password box and
    a visible text box above it. The user box is the nearest text box above the password box."""
    vis = [i for i, e in enumerate(elements) if e.get("visible", True)]
    # PACT 29.0.8 Sign In (seen on the box 2026-12-18): txtLoginUsername / txtLoginPassword, Login = icon button
    # with no readable name (Enter in the password box is used instead)
    ids = {elements[i].get("id"): i for i in vis if elements[i].get("type") == "Edit"}
    if "txtLoginUsername" in ids and "txtLoginPassword" in ids and elements[ids["txtLoginPassword"]].get("password"):
        return {"user": ids["txtLoginUsername"], "password": ids["txtLoginPassword"], "button": None}
    pw = [i for i in vis if elements[i].get("type") == "Edit" and elements[i].get("password")]
    if len(pw) != 1:
        return None
    p = pw[0]
    py = elements[p]["rect"][1]
    users = [i for i in vis if elements[i].get("type") == "Edit" and not elements[i].get("password")
             and elements[i]["rect"][1] < py]
    if not users:
        return None
    u = max(users, key=lambda i: elements[i]["rect"][1])
    btn = next((i for i in vis if elements[i].get("type") == "Button"
                and re.fullmatch(r"\s*(log\s*-?\s*in|sign\s*-?\s*in|login|ok)\s*",
                                 (elements[i].get("name") or elements[i].get("help") or ""), re.I)), None)
    return {"user": u, "password": p, "button": btn}


def boot_plan(arm, arm_boot, arm_off, logged_in):
    """Pure, tested. What --boot does with the arm file: "pause" (arm -> .boot), "resume" (.boot -> arm), or
    "none". The owner's own pause (.off) is never changed; a left-over .boot is resumed once PACT is logged in."""
    if logged_in:
        return "resume" if arm_boot and not arm else "none"
    return "pause" if arm and not arm_off else "none"


# ------------------------------------------------------------------ PACT / Windows
def pact_pids():
    out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq PACT.VIEW.exe", "/FO", "CSV", "/NH"],
                         capture_output=True, text=True, creationflags=0x08000000).stdout
    return [int(m.group(1)) for m in re.finditer(r'"PACT\.VIEW\.exe","(\d+)"', out)]


def pact_windows():
    from pywinauto import Desktop
    pids = set(pact_pids())
    return [w for w in Desktop(backend="uia").windows() if w.element_info.process_id in pids]


def main_window():
    return next((w for w in pact_windows() if MAIN_TITLE.match(w.window_text() or "")), None)


def element_rows(win):
    rows = []
    for d in win.descendants():
        try:
            ei = d.element_info
            r = d.rectangle()
            pw = False
            try:
                pw = bool(ei.element.CurrentIsPassword)
            except Exception:
                pass
            help_ = ""
            try:
                help_ = ei.element.CurrentHelpText or ""
            except Exception:
                pass
            rows.append({"type": ei.control_type, "name": "" if pw else (d.window_text() or "")[:80],
                         "id": ei.automation_id or "", "help": help_[:80], "password": pw,
                         "visible": r.right - r.left > 2 and r.bottom - r.top > 2, "rect": [r.left, r.top, r.right, r.bottom]})
        except Exception:
            rows.append({"type": "?", "visible": False, "rect": [0, 0, 0, 0]})
        if len(rows) >= 300:
            break
    return rows


def login_window(timeout=120):
    """(window, rows) of the PACT window with a password box, waiting up to `timeout` s; (None, None) if PACT
    is already logged in."""
    end = time.time() + timeout
    while time.time() < end:
        if main_window():
            return None, None
        for w in pact_windows():
            try:
                rows = element_rows(w)
            except Exception:
                continue
            if pick_login_fields(rows):
                return w, rows
        time.sleep(2)
    raise RuntimeError("PACT's login window did not appear within %d s" % timeout)


def shortcut_target(lnk):
    """Target of a Windows .lnk (the desktop shortcut "4 PACT Desktop (Allsure)" people open PACT with)."""
    try:
        import win32com.client
        return win32com.client.Dispatch("WScript.Shell").CreateShortcut(lnk).TargetPath or ""
    except Exception:
        return ""


def find_pact_exe():
    """2026-12-18 (box): PACT was not in C:\\PACT-Desktop. Look where the desktop shortcut points first."""
    found = []
    for desk in (os.path.join(os.environ.get("USERPROFILE", ""), "Desktop"), r"C:\Users\Public\Desktop"):
        try:
            for n in sorted(os.listdir(desk)):
                if n.lower().endswith(".lnk") and "pact" in n.lower():
                    tgt = shortcut_target(os.path.join(desk, n))
                    if tgt.lower().endswith("pact.view.exe"):
                        found.append(tgt)
        except OSError:
            pass
    for p in found + PACT_EXE_CANDIDATES:
        if os.path.exists(p):
            return p
    return None


def start_pact():
    if pact_pids():
        log("PACT is already running (pid %s): not starting another" % pact_pids())
        return
    exe = find_pact_exe()
    if not exe:
        raise RuntimeError("PACT.VIEW.exe not found (no PACT desktop shortcut pointing to it, nor %s)" % PACT_EXE_CANDIDATES)
    subprocess.Popen([exe], cwd=os.path.dirname(exe))
    log("PACT started: %s" % exe)


def read_credential():
    """(user, password) stored by the owner with: cmdkey /generic:PACT-FG-robot /user:<PACT user> /pass"""
    import win32cred
    try:
        c = win32cred.CredRead(CRED_TARGET, win32cred.CRED_TYPE_GENERIC)
    except Exception:
        raise RuntimeError("no PACT login in Windows Credential Manager under %s (run the cmdkey step)" % CRED_TARGET)
    blob = c.get("CredentialBlob") or b""
    pw = blob.decode("utf-16-le") if isinstance(blob, (bytes, bytearray)) else str(blob)
    return c.get("UserName") or "", pw


def type_into(ctrl, text):
    from pywinauto import keyboard
    ctrl.set_focus()
    time.sleep(0.3)
    keyboard.send_keys("^a{BACKSPACE}", pause=0.02)
    keyboard.send_keys(send_keys_escape(text), pause=0.02, with_spaces=True)


def log_in(win, rows):
    user, pw = read_credential()
    f = pick_login_fields(rows)
    ctrls = list(win.descendants())
    try:
        type_into(ctrls[f["user"]], user)
        type_into(ctrls[f["password"]], pw)
    finally:
        pw = None   # never kept
    time.sleep(0.5)
    if f["button"] is not None:
        try:
            ctrls[f["button"]].invoke()
        except Exception:
            ctrls[f["button"]].click_input()
    else:
        from pywinauto import keyboard
        keyboard.send_keys("{ENTER}")
    log("login filled for PACT user %s (password from Credential Manager, not shown) and sent" % user)


def wait_main(timeout=180):
    end = time.time() + timeout
    while time.time() < end:
        w = main_window()
        if w:
            return w
        time.sleep(3)
    return None


def upload(name, data, ctype):
    if FG_DIR not in sys.path:
        sys.path.insert(0, FG_DIR)
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(FG_DIR, ".env.local"))
    import urllib.request
    import jobs_sync as js
    req = urllib.request.Request("%s/storage/v1/object/%s/_robot/fg/autostart/%s" % (js.SB_URL, BUCKET, name),
                                 data=data, method="POST",
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                          "Content-Type": ctype, "x-upsert": "true"})
    urllib.request.urlopen(req, timeout=60).read()


def report(res):
    res["at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    try:
        upload("last.json", json.dumps(res).encode("utf-8"), "application/json")
    except Exception as e:
        log("result not uploaded: %r" % (e,))


def one_copy():
    import ctypes
    k = ctypes.windll.kernel32
    k.CreateMutexW(None, True, "Global\\SukhnaPactAutostart")
    return k.GetLastError() != 183


def look():
    start_pact()
    w, rows = login_window()
    if w is None:
        log("PACT is already logged in: no login window to look at")
        return {"ok": True, "mode": "look", "logged_in": True}
    stamp = time.strftime("%Y%m%d-%H%M%S")
    import io
    from PIL import ImageGrab
    r = w.rectangle()
    b = io.BytesIO()
    ImageGrab.grab(bbox=(r.left, r.top, r.right, r.bottom)).convert("RGB").save(b, "JPEG", quality=80)
    upload("%s/login-window.jpg" % stamp, b.getvalue(), "image/jpeg")
    upload("%s/login-window.json" % stamp, json.dumps({"title": w.window_text(), "elements": rows,
                                                         "fields": pick_login_fields(rows)}).encode("utf-8"), "application/json")
    log("login window recorded (nothing typed): _robot/fg/autostart/%s/ - now log in to PACT by hand" % stamp)
    return {"ok": True, "mode": "look", "stamp": stamp, "fields": pick_login_fields(rows)}


def boot(touch_arm=True):
    res = {"mode": "boot" if touch_arm else "test", "ok": False}
    logged = bool(main_window())
    plan = boot_plan(os.path.exists(ARM), os.path.exists(ARM_BOOT), os.path.exists(ARM_OFF), logged)
    if logged:
        if touch_arm and plan == "resume":
            os.replace(ARM_BOOT, ARM)
            log("PACT is logged in: robot resumed (ARM_FG_DESKTOP back)")
        log("PACT is already open and logged in: nothing to do")
        res.update(ok=True, note="PACT already logged in")
        return res
    if touch_arm and plan == "pause":
        os.replace(ARM, ARM_BOOT)
        log("robot paused while PACT starts (ARM_FG_DESKTOP -> .boot); waiting challans stay pending")
    start_pact()
    w, rows = login_window()
    if w is not None:
        log_in(w, rows)
    m = wait_main()
    if not m:
        res["note"] = "PACT's main window did not appear after the login: robot left paused; sign in to PACT by hand"
        log(res["note"])
        return res
    log("PACT logged in: %s" % m.window_text())
    if touch_arm and os.path.exists(ARM_BOOT) and not os.path.exists(ARM):
        os.replace(ARM_BOOT, ARM)
        log("robot resumed (ARM_FG_DESKTOP back)")
    res.update(ok=True, note="PACT opened and logged in by itself")
    return res


def main(argv):
    if not one_copy():
        log("another PACT autostart is running: this one stops")
        return
    mode = "--look" if "--look" in argv else "--test" if "--test" in argv else "--boot"
    log("PACT autostart %s (Windows user %s)" % (mode, os.environ.get("USERNAME")))
    if mode == "--boot":
        time.sleep(20)   # let Windows finish signing in
    try:
        res = look() if mode == "--look" else boot(touch_arm=(mode == "--boot"))
    except Exception as e:
        res = {"ok": False, "mode": mode.strip("-"), "note": str(e)[:300]}
        log("STOPPED: %s%s" % (res["note"], " (robot left paused)" if os.path.exists(ARM_BOOT) else ""))
    report(res)


if __name__ == "__main__":
    main(sys.argv)
