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


def small_roll(layout):
    """Pure, tested. Owner 2026-12-24 ("Allsure label: one blank label between each printed label"). PACT's AllSure Label
    is two 50 x 50 mm stickers side by side as well, but it was cut as a 100 mm label: the 50 mm above the stickers went
    out as a blank label. It is cut to 50 mm like the small ones; PACT still prints it on the same Windows printer."""
    return is_small(layout) or "allsure" in re.sub(r"\s+", "", str(layout or "").lower())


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


LINE_XY = re.compile(rb"\s*(BAR|TEXT|QRCODE|BARCODE|REVERSE|ERASE|DMATRIX|PDF417|PUTBMP|PUTPCX|BLOCK|CIRCLE)"
                     rb"(\s+)(-?\d+)(\s*,\s*)(-?\d+)", re.I)
LINE_BOX = re.compile(rb"\s*(BOX\s+-?\d+\s*,\s*)(-?\d+)(\s*,\s*-?\d+\s*,\s*)(-?\d+)", re.I)


def _commands(data):
    """Job bytes -> list of dicts, one per command, in order: kind 'cls' | 'print' | 'draw' (has y) | 'other'."""
    out, eat = [], False
    for p in _parts(data):
        if p[0] == "pic":
            out.append({"kind": "draw", "y": p[2], "pic": p[1:], "eol": b""})
            eat = True
            continue
        t = p[1]
        if eat:                      # the line end that closes the picture belongs to the picture
            m = re.match(rb"\r?\n", t)
            if m:
                out[-1]["eol"], t = m.group(0), t[m.end():]
            eat = False
        for line in t.splitlines(True):
            word = line.strip().upper()
            mx, mb = LINE_XY.match(line), LINE_BOX.match(line)
            if word == b"CLS":
                out.append({"kind": "cls", "raw": line})
            elif re.match(rb"PRINT\s+-?\d", word):
                out.append({"kind": "print", "raw": line})
            elif mx:
                out.append({"kind": "draw", "y": int(mx.group(5)), "raw": line, "m": mx})
            elif mb:
                out.append({"kind": "draw", "y": int(mb.group(2)), "raw": line, "box": mb})
            else:
                out.append({"kind": "other", "raw": line})
    return out


def _moved(c, shift):
    """One drawing command, moved up by `shift` dots."""
    if "pic" in c:
        x, y, wb, h, mode, payload = c["pic"]
        return b"BITMAP %d,%d,%d,%d,%d," % (x, y - shift, wb, h, mode) + payload + c["eol"]
    raw = c["raw"]
    if "box" in c:
        m = c["box"]
        return (raw[:m.start(2)] + str(int(m.group(2)) - shift).encode() + m.group(3)
                + str(int(m.group(4)) - shift).encode() + raw[m.end(4):])
    m = c["m"]
    return raw[:m.start(5)] + str(int(m.group(5)) - shift).encode() + raw[m.end(5):]


def fit_job(data, layout):
    """Pure, tested. Owner 2026-12-21. The driver's job for a PACT sticker, as caught on DASH-FG-566 (Print Qty 1):
        SIZE 101.6 mm, 152.4 mm / DIRECTION 0,0 / ... / CLS / BITMAP 602,867,... / PRINT 1,1      (no GAP line)
    PACT lays its stickers out on a 152 mm page: the small ones 2 across and 3 rows down, filled from the END of the
    page (one sticker = drawn at 867-1107 dots, the last row), and the driver sends no gap command. On 50 mm labels
    that gave two blank rows before a short print, and rows that drift off the labels.
    This turns the page into single labels:
      - every SIZE line gets the label's height (50 mm small, 100 mm big) and a 3 mm gap line is added when the job
        has none (a 'gap 0' line becomes 3 mm), so the printer stops at every label;
      - small: each of the page's rows that has something drawn becomes its own label (CLS ... PRINT), moved up to
        the top of that label; empty rows are left out, so no blank row is fed;
      - big: the one sticker (drawn in the last 100 mm of the page) is moved up to the top of its label.
    Anything not understood (no SIZE / CLS / PRINT, a big sticker drawn higher up) -> the job goes out exactly as PACT
    made it. Returns (job bytes, short text of what changed)."""
    data = data or b""
    h = SMALL_MM[1] if small_roll(layout) else BIG_MM[1]
    m = SIZE_RX.search(data)
    if not m:
        return data, "no SIZE line found: sent as PACT made it"
    mm = bool(m.group(3) or m.group(5))
    page = float(m.group(4)) * (1.0 if mm else 25.4)
    was = (m.group(2) + b" x " + m.group(4)).decode("ascii") + (" mm" if mm else " in")
    cmds = _commands(data)
    ys = [c["y"] for c in cmds if c["kind"] == "draw"]
    if not any(c["kind"] == "cls" for c in cmds) or not any(c["kind"] == "print" for c in cmds):
        return data, "page %s: no CLS / PRINT found: sent as PACT made it" % was
    rows = max(1, int(page // h)) if page > h + 1 else 1
    cell = page * DOTS_MM / rows
    one = int(round((page - h) * DOTS_MM)) if (rows == 1 and page > h + 1) else 0     # big: drawn in the last part
    if one and ys and min(ys) < one:
        return data, ("page %s: something is drawn at %d dots, above the last %g mm: sent as PACT made it"
                      % (was, min(ys), h))

    def size(x):
        new = ("%g mm" % h) if (x.group(3) or x.group(5)) else ("%.2f" % (h / 25.4))
        return x.group(1) + b"SIZE " + x.group(2) + (x.group(3) or b"") + b"," + new.encode("ascii")

    has_gap = any(c["kind"] == "other" and GAP_RX.match(b"\n" + c["raw"].lstrip()) for c in cmds)
    out, labels, page_cmds, in_page, cls_raw, gapped = [], 0, [], False, b"CLS\r\n", 0
    for c in cmds:
        if c["kind"] == "cls":
            in_page, page_cmds, cls_raw = True, [], c["raw"]
            continue
        if c["kind"] == "print" and in_page:
            used = {}
            for d in page_cmds:
                if d["kind"] == "draw":
                    used.setdefault(min(rows - 1, max(0, int(d["y"] // cell))), []).append(d)
            other = [d["raw"] for d in page_cmds if d["kind"] != "draw"]
            if not used:
                out += [cls_raw] + other + [c["raw"]]
            for n, r in enumerate(sorted(used)):
                shift = one if rows == 1 else int(round(r * cell))
                out += [cls_raw] + (other if n == 0 else []) + [_moved(d, shift) for d in used[r]] + [c["raw"]]
                labels += 1
            in_page = False
            continue
        if in_page:
            page_cmds.append(c)
            continue
        raw = c.get("raw", b"") if c["kind"] != "draw" else _moved(c, 0)
        if c["kind"] == "other":
            is_size = bool(SIZE_RX.match(raw.lstrip()))
            raw = SIZE_RX.sub(size, raw.lstrip()) if is_size else raw
            raw, k = GAP0_RX.subn(lambda x: x.group(1) + b"GAP 3 mm,0 mm", raw)
            gapped += k
            if is_size and not has_gap:
                eol = raw[len(raw.rstrip(b"\r\n")):] or b"\r\n"
                raw, has_gap, gapped = raw + b"GAP 3 mm,0 mm" + eol, True, gapped + 1
        out.append(raw)
    if in_page:                      # a page without its PRINT: keep what PACT sent
        return data, "page %s: a page has no PRINT: sent as PACT made it" % was
    span = (" (was drawn at %d-%d dots down the page)" % (min(ys), max(ys))) if ys else ""
    return b"".join(out), ("page %s -> %d label(s) of %g mm%s%s"
                           % (was, labels, h, span, "; gap set to 3 mm" if gapped else ""))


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


# ---- Delivery through the screen's own app (owner 2026-12-22) -------------------------------------------------------
# "if I change any screen or printer I again need to change the print setting ... from any screen I make the print
# command ... even if I change screen or printer it needs to work smoothly" and "I don't need the PDF method or a
# Tailscale address". Every screen runs the Sukhna Print app: it is paired with the dashboard, reports its printers and
# prints the jobs waiting for it (table print_requests, file in the bucket under _print/jobs/<screen id>/). So the
# corrected job is put in the queue of the screen the challan came from, instead of being sent to a fixed address.
# Built OFF: it is used only for what "_route" in direct-printers.json names, so live printing does not change
# until the owner has tested and approved it:
#   "_route": {"queue_refs": ["DASH-FG-566"], "queue_devices": ["<screen id>"], "queue_all": false,
#              "printer": "SF-Landi-Label"}
ROUTE = {}            # set by route_conf for the sticker being printed in this run: {"device", "ref"} when queued
JOBS_BUCKET = "fg-robot"


def route_of(conf):
    """Pure, tested. The "_route" settings of direct-printers.json, cleaned."""
    r = conf.get("_route") if isinstance(conf, dict) else None
    r = r if isinstance(r, dict) else {}
    lst = lambda v: [str(x).strip() for x in v if str(x).strip()] if isinstance(v, list) else []
    return {"queue_all": r.get("queue_all") is True, "queue_devices": lst(r.get("queue_devices")),
            "queue_refs": lst(r.get("queue_refs")), "printer": str(r.get("printer") or "").strip()}


def queue_applies(conf, device, ref):
    """Pure, tested. True when this challan's sticker goes to its screen's app queue (needs a screen id)."""
    r = route_of(conf)
    return bool(device) and (r["queue_all"] or str(device) in r["queue_devices"] or str(ref or "") in r["queue_refs"])


def base_printer(conf):
    """Pure, tested. The Windows printer PACT prints to when a job is queued: "_route".printer, else the printer of
    any screen already in direct-printers.json."""
    p = route_of(conf)["printer"]
    if p:
        return p
    for k, v in (conf.items() if isinstance(conf, dict) else []):
        if not str(k).startswith("_") and isinstance(v, dict):
            for size in SIZES:
                name = str((v.get(size) or {}).get("printer") or "").strip() if isinstance(v.get(size), dict) else ""
                if name:
                    return name
    return ""


def route_conf(conf, device, size, ref, direct, log):
    """Called by fg_desktop.direct_printer_for with what it found (`direct`, may be None). Queue route named for this
    challan -> {"printer", "queue": True, ...}; else `direct` unchanged (and the queue is off for this run)."""
    ROUTE.clear()
    if not queue_applies(conf, device, ref):
        return direct
    printer = base_printer(conf)
    if not printer:
        log("sticker: queue route asked for %s but no Windows printer is named: route as before" % ref)
        return direct
    ROUTE.update(device=str(device), ref=str(ref), size=size)
    log("sticker: %s goes to the print queue of screen %s (its own app prints it; no address needed)" % (ref, str(device)[:8]))
    return {"printer": printer, "host": "queue", "port": 0, "queue": True}


def job_row(device, ref, size, path, nbytes):
    """Pure, tested. The print_requests row for a job put in a screen's queue."""
    m = re.search(r"(\d+)$", str(ref or ""))
    return {"device_id": device, "kind": "fg", "ref": ref, "entry_id": int(m.group(1)) if m else None,
            "size": size if size in SIZES else "big", "file_path": path, "bytes": int(nbytes), "copies": 1,
            "status": "queued"}


def job_path(device, ref, size, stamp):
    """Pure, tested. Where a queued job's file lives in the bucket (same place the screen app's other jobs live)."""
    return "_print/jobs/%s/%s-%s-%s.prn" % (device, re.sub(r"[^A-Za-z0-9_-]", "", str(ref or "job")), size, stamp)


def queue_job(data, device, ref, size, log):
    """Puts the printer job in the queue of one screen: the file, then its print_requests row. Raises on failure."""
    import urllib.request
    import jobs_sync as js
    path = job_path(device, ref, size, time.strftime("%Y%m%d-%H%M%S"))
    req = urllib.request.Request(
        "%s/storage/v1/object/%s/%s" % (js.SB_URL, JOBS_BUCKET, path), data=data, method="POST",
        headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                 "Content-Type": "application/octet-stream", "x-upsert": "true"})
    urllib.request.urlopen(req, timeout=40).read()
    js.sb("POST", "print_requests", job_row(device, ref, size, path, len(data)))
    log("label relay: %d bytes put in the print queue of screen %s (%s)" % (len(data), str(device)[:8], path))
    return path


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
        if ROUTE.get("device"):
            log("label relay: %d bytes from PACT, %s" % (len(data), what))
            queue_job(out, ROUTE["device"], ROUTE.get("ref"), "small" if small_roll(layout) else "big", log)
            return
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
        if not ROUTE.get("device") and (not target or target[0].startswith("127.")):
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
    conf = {k: v for k, v in conf.items() if not str(k).startswith("_")} if isinstance(conf, dict) else {}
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
