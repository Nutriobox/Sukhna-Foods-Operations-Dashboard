"""Label page size and calibration for stickers PACT prints straight to a screen's printer (step 5).

Owner 2026-12-21 (photo of DASH-FG-566, small sticker): one printed row, then two blank rows, and the QR cut at the
bottom. The Windows printer on this box kept a long page (three 50 mm rows), so every small sticker fed two blank rows.

set_paper   before PACT prints, sets this Windows user's default page of the printer to the sticker's own size:
            small 100 x 50 mm (two 50 x 50 stickers side by side), big 100 x 100 mm. Never stops a print.
calibrate   sends the printer's own gap calibration (TSPL) through the screen, for 50 x 50 or 100 x 100 labels.
"""
import re
import socket
import subprocess
import threading
import time

SMALL_MM = (100.0, 50.0)     # page of the small layouts: two 50 x 50 mm stickers in one row
BIG_MM = (100.0, 100.0)      # page of the big layouts: one 100 x 100 mm sticker
GAP_MM = 3.0
SIZES = ("small", "big")
DIRECT_CONF = "_robot/fg/direct-printers.json"   # same file the robot reads for step 5


def is_small(layout):
    """Pure, tested. PACT's small layouts are 'Sticker_Small' and 'Small Label'; every other layout is big."""
    return "small" in str(layout or "").lower()


def page_mm(layout):
    """Pure, tested. (width, height) in mm of the page the layout prints on."""
    return SMALL_MM if is_small(layout) else BIG_MM


def page_tenths(layout, width_now=0):
    """Pure, tested. (width, height) in tenths of a mm for the driver. The width the driver already has is kept when
    it is a sane roll width (90-110 mm): only the height was wrong on the photo."""
    w, h = page_mm(layout)
    wt = int(width_now) if 900 <= int(width_now or 0) <= 1100 else int(round(w * 10))
    return wt, int(round(h * 10))


def watch_job(printer, log, seconds=75):
    """Owner 2026-12-21 (second photo: still two blank rows after the page was set): records the page size of the
    next job PACT really puts in this printer's Windows queue. Only reads the queue; runs beside the print."""
    def run():
        try:
            import win32print
            h = win32print.OpenPrinter(printer)
            try:
                t0 = time.time()
                while time.time() - t0 < seconds:
                    for j in win32print.EnumJobs(h, 0, 5, 2):
                        dm = j.get("pDevMode")
                        if dm is not None:
                            log("label page job: PACT sent %.1f x %.1f mm (paper code %s, orientation %s, extra %s)"
                                % (dm.PaperWidth / 10.0, dm.PaperLength / 10.0, dm.PaperSize, dm.Orientation,
                                   dm.DriverExtra))
                            return
                    time.sleep(0.12)
                log("label page job: no job seen in the Windows queue in %d s" % seconds)
            finally:
                win32print.ClosePrinter(h)
        except Exception as e:
            log("label page job: not read (%s)" % str(e)[:120])
    t = threading.Thread(target=run, daemon=True)
    t.start()
    return t


def set_paper(printer, layout, log):
    """Returns None when the page is set (or already right), else a short reason. Never raises."""
    try:
        import win32print
        watch_job(printer, log)
        h = win32print.OpenPrinter(printer, {"DesiredAccess": win32print.PRINTER_ACCESS_USE})
        try:
            try:
                i2 = win32print.GetPrinter(h, 2)
                g = i2.get("pDevMode")
                log("label page printer: driver %s, port %s, printer default %s" % (
                    i2.get("pDriverName"), i2.get("pPortName"),
                    "%.1f x %.1f mm code %s" % (g.PaperWidth / 10.0, g.PaperLength / 10.0, g.PaperSize)
                    if g is not None else "not read"))
            except Exception as e:
                log("label page printer: not read (%s)" % str(e)[:100])
            dm = None
            try:
                dm = win32print.GetPrinter(h, 9).get("pDevMode")
            except Exception:
                dm = None
            if dm is None:
                dm = win32print.GetPrinter(h, 2)["pDevMode"]
            was = (dm.PaperWidth, dm.PaperLength, dm.PaperSize)
            wt, ht = page_tenths(layout, dm.PaperWidth)
            if (dm.PaperWidth, dm.PaperLength) == (wt, ht):
                log("label page of %s already %.1f x %.1f mm" % (printer, wt / 10.0, ht / 10.0))
                return None
            dm.PaperSize, dm.PaperWidth, dm.PaperLength = 256, wt, ht
            dm.Fields = dm.Fields | 0x2 | 0x4 | 0x8
            try:
                win32print.DocumentProperties(0, h, printer, dm, dm, 2 | 8)
            except Exception as e:
                log("label page of %s: driver check skipped (%s)" % (printer, str(e)[:120]))
            win32print.SetPrinter(h, 9, {"pDevMode": dm}, 0)
            now = win32print.GetPrinter(h, 9).get("pDevMode")
            got = (now.PaperWidth, now.PaperLength) if now is not None else (0, 0)
        finally:
            win32print.ClosePrinter(h)
        log("label page of %s set for %s: asked %.1f x %.1f mm, driver now says %.1f x %.1f mm (was %.1f x %.1f mm, "
            "paper code %s)" % (printer, layout, wt / 10.0, ht / 10.0, got[0] / 10.0, got[1] / 10.0,
                                was[0] / 10.0, was[1] / 10.0, was[2]))
        return None if got == (wt, ht) else "driver kept %.1f x %.1f mm" % (got[0] / 10.0, got[1] / 10.0)
    except Exception as e:
        log("label page of %s not set (%s): the printer's own page size is used" % (printer, str(e)[:160]))
        return str(e)[:160]


RELAY_PORT_NAME = "FG-Relay-9111"     # Windows printer port on this box that ends at the robot (127.0.0.1)
RELAY_ADDR = ("127.0.0.1", 9111)
SIZE_RX = re.compile(rb"(^|\n)SIZE\s+([0-9.]+)(\s*mm)?\s*,\s*([0-9.]+)(\s*mm)?", re.I)
GAP0_RX = re.compile(rb"(^|\n)GAP\s+0(\.0+)?(\s*mm)?\s*,\s*0(\.0+)?(\s*mm)?", re.I)


DOTS_MM = 8.0       # TSC TE244: 203 dpi
PIC_RX = re.compile(rb"BITMAP\s+(-?\d+)\s*,\s*(-?\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,")
XY_RX = re.compile(rb"(^|\n)(BAR|TEXT|QRCODE|BARCODE|REVERSE|ERASE|DMATRIX|PDF417|PUTBMP|PUTPCX|BLOCK|CIRCLE)"
                   rb"(\s+)(-?\d+)(\s*,\s*)(-?\d+)", re.I)
BOX_RX = re.compile(rb"(^|\n)(BOX\s+-?\d+\s*,\s*)(-?\d+)(\s*,\s*-?\d+\s*,\s*)(-?\d+)", re.I)
GAP_RX = re.compile(rb"(^|\n)(GAP|BLINE)\s", re.I)


def _parts(data):
    """Job bytes -> list of ("text", bytes) and ("pic", x, y, wbytes, h, mode, payload) in order. A picture's own
    bytes are stepped over by their exact length, so they are never read as commands."""
    out, pos = [], 0
    while True:
        m = PIC_RX.search(data, pos)
        if not m:
            out.append(("text", data[pos:]))
            return out
        out.append(("text", data[pos:m.start()]))
        x, y, wb, h, mode = (int(g) for g in m.groups())
        end = m.end() + wb * h
        out.append(("pic", x, y, wb, h, mode, data[m.end():end]))
        pos = end


def fit_job(data, layout):
    """Pure, tested. Owner 2026-12-21. The driver's job for a PACT sticker, as caught on DASH-FG-566:
        SIZE 101.6 mm, 152.4 mm / DIRECTION 0,0 / ... / CLS / BITMAP 602,867,... (no GAP line)
    i.e. a 152 mm page with the sticker drawn in its LAST 50 mm (y 867 dots = 108 mm) and no gap command: two blank
    rows came out before every sticker and the print height drifted. This makes the job fit one label:
      - every SIZE line gets the label's height (50 mm small, 100 mm big);
      - everything drawn moves up by the cut-off length, so it sits where PACT drew it inside the label;
      - a 3 mm gap line is added when the job has none (a 'gap 0' line becomes 3 mm).
    When something is drawn above the label's part of the page, the job is sent exactly as PACT made it.
    Returns (job bytes, short text of what changed)."""
    data = data or b""
    h = page_mm(layout)[1]
    m = SIZE_RX.search(data)
    if not m:
        return data, "no SIZE line found: sent as PACT made it"
    mm = bool(m.group(3) or m.group(5))
    page = float(m.group(4)) * (1.0 if mm else 25.4)
    was = (m.group(2) + b" x " + m.group(4)).decode("ascii") + (" mm" if mm else " in")
    shift = int(round((page - h) * DOTS_MM)) if page > h + 1 else 0
    parts = _parts(data)
    ys = [p[2] for p in parts if p[0] == "pic"]
    for p in parts:
        if p[0] == "text":
            ys += [int(x.group(6)) for x in XY_RX.finditer(p[1])]
            ys += [int(v) for x in BOX_RX.finditer(p[1]) for v in (x.group(3), x.group(5))]
    if shift and ys and min(ys) < shift:
        return data, ("page %s: something is drawn at %d dots, above the last %g mm: sent as PACT made it"
                      % (was, min(ys), h))

    def size(x):
        new = ("%g mm" % h) if (x.group(3) or x.group(5)) else ("%.2f" % (h / 25.4))
        return x.group(1) + b"SIZE " + x.group(2) + (x.group(3) or b"") + b"," + new.encode("ascii")

    def text(t):
        t = XY_RX.sub(lambda x: x.group(1) + x.group(2) + x.group(3) + x.group(4) + x.group(5)
                      + str(int(x.group(6)) - shift).encode("ascii"), t)
        t = BOX_RX.sub(lambda x: x.group(1) + x.group(2) + str(int(x.group(3)) - shift).encode("ascii")
                       + x.group(4) + str(int(x.group(5)) - shift).encode("ascii"), t)
        return SIZE_RX.sub(size, t)

    has_gap = any(p[0] == "text" and GAP_RX.search(p[1]) for p in parts)
    out, n, g = [], 0, 0
    for p in parts:
        if p[0] == "text":
            t = text(p[1]) if shift else SIZE_RX.sub(size, p[1])
            t, k = GAP0_RX.subn(lambda x: x.group(1) + b"GAP 3 mm,0 mm", t)
            g += k
            if not has_gap:      # no gap command at all: one right after the (first) SIZE line
                t, k = re.subn(rb"((?:^|\n)SIZE[^\r\n]*)(\r?\n)", lambda x: x.group(1) + x.group(2) + b"GAP 3 mm,0 mm"
                               + x.group(2), t, count=1)
                if k:
                    has_gap, g = True, g + 1
            out.append(t)
        else:
            n += 1
            out.append(b"BITMAP %d,%d,%d,%d,%d," % (p[1], p[2] - shift, p[3], p[4], p[5]) + p[6])
    span = (" (was drawn at %d-%d dots down the page)" % (min(ys), max(ys))) if ys else ""
    return b"".join(out), ("page %s -> %g mm long; %d picture(s) and the rest moved up %d dots (%.1f mm)%s%s"
                           % (was, h, n, shift, shift / DOTS_MM, span, "; gap set to 3 mm" if g else ""))


def job_head(data):
    """Pure, tested. The readable start of a driver job (up to the first picture), for the log."""
    d = data or b""
    i = d.find(b"BITMAP")
    head = d[: i if 0 <= i < 400 else 400].decode("latin-1")
    pics = re.findall(rb"BITMAP\s+(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)", d)[:3]
    txt = " / ".join(x.strip() for x in re.split(r"[\r\n]+", head) if x.strip() and x.isprintable())
    return (txt[:300] + ("; pictures x,y,wbytes,h: " + "; ".join(b",".join(x).decode() for x in pics) if pics else ""))


def tcp_port(name):
    """(host, port number) of a Windows raw TCP printer port, read from the registry; None when not found."""
    try:
        import winreg
        key = r"SYSTEM\CurrentControlSet\Control\Print\Monitors\Standard TCP/IP Port\Ports\\" + name
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key) as k:
            def val(n):
                try:
                    return winreg.QueryValueEx(k, n)[0]
                except OSError:
                    return None
            host, port = val("HostName") or val("IPAddress"), val("PortNumber")
            return (str(host), int(port)) if host and port else None
    except Exception:
        return None


def _serve(srv, target, layout, log):
    try:
        srv.settimeout(100)
        conn, _ = srv.accept()
        chunks = []
        with conn:
            conn.settimeout(15)
            while True:
                try:
                    b = conn.recv(65536)
                except socket.timeout:
                    break
                if not b:
                    break
                chunks.append(b)
        data = b"".join(chunks)
        out, what = fit_job(data, layout)
        log("label relay: job start: %s" % job_head(data))
        with socket.create_connection(target, timeout=12) as s:
            s.sendall(out)
        log("label relay: %d bytes from PACT, %s; sent to the screen %s:%s" % (len(data), what, target[0], target[1]))
    except socket.timeout:
        log("label relay: no print job arrived in 100 s (nothing sent)")
    except Exception as e:
        log("label relay: failed (%s)" % str(e)[:160])
    finally:
        try:
            srv.close()
        except Exception:
            pass


def start_relay(base, name, layout, log):
    """The sized printer `name` prints to this robot (Windows port FG-Relay-9111 = 127.0.0.1:9111); the robot corrects
    the page height in the job and passes it on to the screen that `base` prints to. True when the robot is listening
    and `name` is on that port. False -> the caller prints to `base` itself, as before. Never raises."""
    try:
        import win32print
        target = None
        hb = win32print.OpenPrinter(base)
        try:
            target = tcp_port(win32print.GetPrinter(hb, 2).get("pPortName"))
        finally:
            win32print.ClosePrinter(hb)
        if not target or target[0].startswith("127."):
            log("label relay: screen address of %s not read: printing without the relay" % base)
            return False
        if not tcp_port(RELAY_PORT_NAME):
            ps = ("Add-PrinterPort -Name '%s' -PrinterHostAddress '%s' -PortNumber %d"
                  % (RELAY_PORT_NAME, RELAY_ADDR[0], RELAY_ADDR[1]))
            r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True,
                               text=True, timeout=90, creationflags=0x08000000)
            if not tcp_port(RELAY_PORT_NAME):
                log("label relay: Windows port %s not made (%s): printing without the relay"
                    % (RELAY_PORT_NAME, (r.stderr or r.stdout or "").strip()[-140:]))
                return False
            log("label relay: Windows port %s made (%s:%d)" % (RELAY_PORT_NAME, RELAY_ADDR[0], RELAY_ADDR[1]))
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            srv.bind(RELAY_ADDR)
            srv.listen(2)
        except Exception as e:
            srv.close()
            log("label relay: cannot listen on %s:%d (%s): printing without the relay" % (RELAY_ADDR + (str(e)[:80],)))
            return False
        try:
            h = win32print.OpenPrinter(name, {"DesiredAccess": win32print.PRINTER_ALL_ACCESS})
            try:
                i2 = win32print.GetPrinter(h, 2)
                if i2.get("pPortName") != RELAY_PORT_NAME:
                    i2["pPortName"], i2["pSecurityDescriptor"] = RELAY_PORT_NAME, None
                    win32print.SetPrinter(h, 2, i2, 0)
                    log("label relay: printer %s now prints to %s" % (name, RELAY_PORT_NAME))
            finally:
                win32print.ClosePrinter(h)
        except Exception as e:
            srv.close()
            log("label relay: printer %s not moved to %s (%s): printing without the relay"
                % (name, RELAY_PORT_NAME, str(e)[:120]))
            return False
        threading.Thread(target=_serve, args=(srv, target, layout, log)).start()
        return True
    except Exception as e:
        log("label relay: not started (%s): printing without the relay" % str(e)[:140])
        return False


def sized_name(printer, layout):
    """Pure, tested. Name of the Windows printer that carries this layout's page: '<printer>-Small' / '<printer>-Big'."""
    return "%s-%s" % (printer, "Small" if is_small(layout) else "Big")


def _printer_default(name, layout, log):
    """Printer-wide default page of a printer this robot made (needs an administrator; the robot's user is one)."""
    try:
        import win32print
        h = win32print.OpenPrinter(name, {"DesiredAccess": win32print.PRINTER_ALL_ACCESS})
        try:
            i2 = win32print.GetPrinter(h, 2)
            dm = i2["pDevMode"]
            wt, ht = page_tenths(layout, dm.PaperWidth)
            dm.PaperSize, dm.PaperWidth, dm.PaperLength = 256, wt, ht
            dm.Fields = dm.Fields | 0x2 | 0x4 | 0x8
            try:
                win32print.DocumentProperties(0, h, name, dm, dm, 2 | 8)
            except Exception:
                pass
            i2["pDevMode"], i2["pSecurityDescriptor"] = dm, None
            win32print.SetPrinter(h, 2, i2, 0)
        finally:
            win32print.ClosePrinter(h)
        log("label page printer %s: printer-wide page set to %.1f x %.1f mm" % (name, wt / 10.0, ht / 10.0))
    except Exception as e:
        log("label page printer %s: printer-wide page not set (%s)" % (name, str(e)[:140]))


def printer_for(printer, layout, log):
    """Owner 2026-12-21 (DASH-FG-575 and three test reprints: PACT sent 104.1 x 152.4 mm though the printer was set to
    104.1 x 50). PACT keeps the page of the printer NAME it printed to before; the Windows Print window gives a
    printer its own page only when the name is a different one. So each sticker size gets its own Windows printer
    (the owner's first answer for the small sticker: "different printer"): '<printer>-Small' with a 50 mm page and
    '<printer>-Big' with a 100 mm page, made once as copies of `printer` (same driver, same port, so the print still
    goes through the same screen). Returns the name to print to; any problem -> `printer` itself, as before."""
    name = sized_name(printer, layout)
    try:
        import win32print
        have = [x[2] for x in win32print.EnumPrinters(win32print.PRINTER_ENUM_LOCAL, None, 1)]
        if name not in have:
            hb = win32print.OpenPrinter(printer)
            try:
                info = win32print.GetPrinter(hb, 2)
            finally:
                win32print.ClosePrinter(hb)
            info["pPrinterName"], info["pShareName"], info["pSecurityDescriptor"] = name, "", None
            info["pComment"] = "made by the FG robot from %s for %s stickers" % (
                printer, "small 50 x 50" if is_small(layout) else "big 100 x 100")
            info["Attributes"] = int(info.get("Attributes") or 0) & ~0x8   # not shared
            win32print.ClosePrinter(win32print.AddPrinter(None, 2, info))
            log("label page printer %s made (driver %s, port %s, same as %s)"
                % (name, info.get("pDriverName"), info.get("pPortName"), printer))
            _printer_default(name, layout, log)
    except Exception as e:
        log("label page printer %s not ready (%s): %s is used" % (name, str(e)[:160], printer))
        set_paper(printer, layout, log)
        return printer
    if not start_relay(printer, name, layout, log):
        set_paper(printer, layout, log)
        return printer
    set_paper(name, layout, log)
    return name


def calibrate_bytes(size):
    """Pure, tested. TSPL the printer runs to find the gap again for this label: page size, gap, then GAPDETECT
    (feeds two or three blank labels and stops at the top of the next one). Prints nothing."""
    if size not in SIZES:
        raise ValueError("size must be small or big")
    w, h = SMALL_MM if size == "small" else BIG_MM
    return ("SIZE %g mm,%g mm\r\nGAP %g mm,0 mm\r\nGAPDETECT\r\n" % (w, h, GAP_MM)).encode("ascii")


def calibrate(host, port, size, timeout=8):
    """Sends the calibration to the screen's printer port. Returns a short result text; raises on a bad size or when
    the screen cannot be reached."""
    data = calibrate_bytes(size)
    with socket.create_connection((str(host), int(port)), timeout=timeout) as s:
        s.sendall(data)
    return "calibration for %s sticker sent to %s:%s (%d bytes)" % (size, host, port, len(data))


def target_for(conf, device, size):
    """Pure, tested. (host, port) of the screen's printer for this size from direct-printers.json, or None. With no
    device given and exactly one screen in the file, that screen is used."""
    conf = conf if isinstance(conf, dict) else {}
    if not device and len(conf) == 1:
        device = next(iter(conf))
    d = (conf.get(device) or {}).get(size) or {}
    if d.get("host") and d.get("port"):
        return str(d["host"]), int(d["port"])
    return None


def box_info():
    """Read-only, never raises: this box's Windows printers (name, driver, port), its raw TCP printer ports and whether
    the robot's Windows user is an administrator. Shown in the calibrate result so the owner sees the setup."""
    out = []
    try:
        import win32print
        ps = win32print.EnumPrinters(win32print.PRINTER_ENUM_LOCAL | win32print.PRINTER_ENUM_CONNECTIONS, None, 2)
        out.append("printers: " + "; ".join("%s [%s -> %s]" % (x.get("pPrinterName"), x.get("pDriverName"),
                                                               x.get("pPortName")) for x in ps)[:700])
    except Exception as e:
        out.append("printers not read (%s)" % str(e)[:80])
    try:
        import winreg
        base = r"SYSTEM\CurrentControlSet\Control\Print\Monitors\Standard TCP/IP Port\Ports"
        ports = []
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base) as k:
            for i in range(winreg.QueryInfoKey(k)[0]):
                name = winreg.EnumKey(k, i)
                with winreg.OpenKey(k, name) as pk:
                    def val(n):
                        try:
                            return winreg.QueryValueEx(pk, n)[0]
                        except OSError:
                            return "?"
                    ports.append("%s = %s:%s" % (name, val("HostName") or val("IPAddress"), val("PortNumber")))
        out.append("tcp ports: " + "; ".join(ports)[:300])
    except Exception as e:
        out.append("tcp ports not read (%s)" % str(e)[:80])
    try:
        import ctypes
        out.append("admin: %s" % bool(ctypes.windll.shell32.IsUserAnAdmin()))
    except Exception:
        out.append("admin: not read")
    return " | ".join(out)


def calibrate_cmd(doc, conf):
    """Dashboard command {cmd: "calibrate", size: "small" | "big", device?: <screen id>} -> (ok, message).
    Owner 2026-12-21: "calibration button for small sticker 50*50 mm and for big sticker 100*100 mm".
    The screen is the one named, else the only screen in direct-printers.json. Never raises, never touches PACT."""
    size = str(doc.get("size") or "").strip().lower() if isinstance(doc, dict) else ""
    if size not in SIZES:
        return False, "calibrate: say which sticker, small (50 x 50) or big (100 x 100); nothing done"
    device = str(doc.get("device") or "").strip() or None
    tgt = target_for(conf, device, size) or target_for(conf, None, size)
    if not tgt:
        return False, "calibrate: no printer is set for the %s sticker in direct-printers.json; nothing done" % size
    try:
        return True, calibrate(tgt[0], tgt[1], size) + "; the printer feeds a few blank labels and stops | " + box_info()
    except Exception as e:
        return False, "calibrate: screen %s:%s not reached (%s); nothing sent" % (tgt[0], tgt[1], str(e)[:200])
