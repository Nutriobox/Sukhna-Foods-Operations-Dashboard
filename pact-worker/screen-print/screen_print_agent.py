"""Screen sticker print, FG test (owner 2026-12-17 "make it automatic now").

After the FG robot posts a challan it already saves PACT's own FG Label (fg-label.pdf, one page per pack)
in Storage fg-robot/<ref>/ (the office print program prints it on the TE210). This program, on the office
PC, takes that same PACT sticker, shrinks it onto the small roll (two 50 x 50 mm labels across, owner:
"Yes, both correct") and drops the TSPL file into the test screen's inbox folder (the Lenovo laptop share).
The laptop's inbox printer (screen_inbox.ps1) prints whatever lands there.

It only READS the queue and Storage and WRITES files to the inbox. It never posts, never touches PACT,
the FG robot or the office print program. Only challans finished after it was first started are printed;
each challan once (ledger). A test cap (MAX_STICKERS) keeps a big challan from using a whole roll.

    python screen_print_agent.py            # run forever (poll every 15 s)
    python screen_print_agent.py --once     # one pass
    python screen_print_agent.py --ref DASH-FG-405 [--force]   # one challan now (test / reprint)
Settings (environment or screen-print.env next to this file):
    SCREEN_INBOX   \\\\192.168.1.171\\screen-print\\inbox
    SCREEN_NAME    lenovo-laptop
    MAX_STICKERS   10      (0 = no cap)
    PDF_ROUTE      on      (off = no shrunk robot-PDF stickers; only PACT's own driver files below)
Driver-file route (step 5, 2026-12-17): the server's screen_out_watch.py uploads every print PACT makes on a
file printer (TE244-FG) to Storage _screen-print/out/<SCREEN_NAME>/. This agent moves each such file,
byte for byte, into the inbox and then deletes it from Storage. No cap: it is what PACT printed.
    JOBS_SYNC_ENV  the .env.local with SUPABASE_URL / SUPABASE_SERVICE_KEY
Needs pypdfium2 + Pillow (C:\\pact-fg-print\\pyenv).
"""
import datetime
import json
import os
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
for sub in ("", "tools", os.path.join("..", "fg-print"), ".."):
    p = os.path.normpath(os.path.join(HERE, sub))
    if p not in sys.path:
        sys.path.append(p)


def load_settings():
    f = os.path.join(HERE, "screen-print.env")
    if os.path.exists(f):
        for line in open(f, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())


load_settings()
INBOX = os.environ.get("SCREEN_INBOX", r"\\192.168.1.171\screen-print\inbox")
SCREEN = os.environ.get("SCREEN_NAME", "lenovo-laptop")
MAX_STICKERS = int(os.environ.get("MAX_STICKERS", "10") or 0)
PDF_ROUTE = os.environ.get("PDF_ROUTE", "on").strip().lower() not in ("off", "0", "no")
# Owner 2026-12-18 (print devices): a challan submitted from a plain browser (no device) goes to this device's
# queue when set (e.g. the Lenovo's device id); empty = the old shared-folder inbox (SCREEN_INBOX).
DEFAULT_DEVICE = os.environ.get("DEFAULT_DEVICE_ID", "").strip()
POLL_S = 15
WAIT_PDF_MIN = 15          # the robot uploads the PDF within a minute or two of the post
STATE = os.path.join(HERE, "state")
LEDGER = os.path.join(STATE, "ledger.json")
BUCKET = "fg-robot"


def now():
    return datetime.datetime.now(datetime.timezone.utc)


def log(*a):
    line = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S") + "  " + " ".join(str(x) for x in a)
    print(line, flush=True)
    try:
        os.makedirs(STATE, exist_ok=True)
        with open(os.path.join(STATE, "screen_print.log"), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def load_ledger():
    try:
        return json.load(open(LEDGER, encoding="utf-8"))
    except Exception:
        return {}


def save_ledger(led):
    os.makedirs(STATE, exist_ok=True)
    tmp = LEDGER + ".tmp"
    json.dump(led, open(tmp, "w", encoding="utf-8"), indent=1)
    os.replace(tmp, LEDGER)


def storage_get(js, path):
    req = urllib.request.Request("%s/storage/v1/object/%s/%s?t=%d" % (js.SB_URL, BUCKET, path, time.time()),
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY})
    try:
        return urllib.request.urlopen(req, timeout=60).read()
    except urllib.error.HTTPError as e:
        if e.code in (400, 404):
            return None
        raise


def sticker_count(row):
    """Pure. One sticker per pack = the challan's FG qty (whole number), as the office print program."""
    q = row.get("pact_qty") if row.get("pact_qty") not in (None, "") else row.get("qty")
    q = float(q)
    if q != int(q) or q < 1:
        raise ValueError("qty %s is not a whole number of packs" % q)
    return int(q)


WAITING = {}     # ref -> last "not reachable" reason logged (one log line per challan, not every pass)
BIG_MM = 100.0   # big roll: 100 x 100 mm ("4x4"), one sticker per label, PACT's picture at its true size


def split_sizes(printed, small):
    """Pure, tested. Owner 2026-12-18 ("according to selection small or big"): of the `printed` stickers, how many
    big and how many small. small = fg_print_jobs.small_stickers (None / 0 = all big, the FG page default)."""
    s = min(int(small or 0), int(printed))
    return int(printed) - s, s


def sticker_pic(pdf_bytes, count, lot):
    """PACT's FG Label PDF -> the sticker picture in file orientation. Same checks as the office print program:
    the PDF must carry this challan's lot and have one page per pack (`count`)."""
    import pypdfium2 as pdfium
    import pdf2tspl
    doc = pdfium.PdfDocument(pdf_bytes)
    why = pdf2tspl.wrong_label(doc[0].get_textpage().get_text_range(), len(doc), lot, count)
    if why:
        raise ValueError(why)
    page = doc[0].render(scale=600 / 72).to_pil().convert("L")
    area = pdf2tspl.label_area(page, 600, 101.6, 101.6)          # PACT's label corner, true size, 8 dots/mm
    box = area.point(lambda v: 255 if v < 200 else 0).getbbox()
    return area.crop(box).point(lambda v: 255 if v >= 160 else 0).convert("1").rotate(180)   # file orientation


def sized_tspl(pic, big, small):
    """Big stickers: one per 100 x 100 mm label, true size, centred. Small: the small roll, 2 per row (shrunk)."""
    import fit_small
    out = b""
    if big:
        top = max(2.0, (BIG_MM - pic.height / fit_small.DPI * 25.4) / 2)
        out += fit_small.stickers_tspl(pic, big, BIG_MM, BIG_MM, top_mm=top, side_mm=2.0, gap_mm=3.0, cols=1)[0]
    if small:
        out += fit_small.stickers_tspl(pic, small)[0]
    return out


def build(pdf_bytes, count, lot, printed=None):
    """All small (the small roll, 2 per row), as before the Big / Small choice; used by tests."""
    return sized_tspl(sticker_pic(pdf_bytes, count, lot), 0, printed or count)


def deliver(ref, data):
    os.makedirs(INBOX, exist_ok=True)
    name = "%s-%s.prn" % (ref, datetime.datetime.now().strftime("%H%M%S"))
    tmp = os.path.join(INBOX, name + ".part")
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, os.path.join(INBOX, name))   # the inbox printer only takes *.prn, so never half a file
    return name


def job_info(js, entry_id):
    """(small_stickers, device_id) of this challan: the FG page's Big / Small choice, and the app device that
    submitted it (owner 2026-12-18, print devices). Missing / unreadable = (None, None): big, no device."""
    err = None
    for cols in ("small_stickers,device_id", "small_stickers"):   # device_id needs sql/print_devices.sql
        try:
            rows = js.sb("GET", "fg_print_jobs?select=%s&entry_id=eq.%s" % (cols, int(entry_id))) or []
            r = rows[0] if rows else {}
            return r.get("small_stickers"), r.get("device_id")
        except Exception as e:
            err = e
    log("small/big and device not read (%s): big, no device" % str(err)[:120])
    return None, None


def storage_put(js, path, data):
    req = urllib.request.Request("%s/storage/v1/object/%s/%s" % (js.SB_URL, BUCKET, path), data=data, method="POST",
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                          "Content-Type": "application/octet-stream", "x-upsert": "true"})
    urllib.request.urlopen(req, timeout=120).read()


def queue_for_device(js, device_id, row, size, data):
    """Owner 2026-12-18 (phase 1): the sticker file goes to THAT device's queue; its app fetches and prints it."""
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    path = "_print/jobs/%s/%s-%s-%s.prn" % (device_id, row["ref"], size, stamp)
    storage_put(js, path, data)
    js.sb("POST", "print_requests", {"device_id": device_id, "kind": "fg", "ref": row["ref"], "entry_id": row.get("entry_id"),
                                     "size": size, "file_path": path, "bytes": len(data)})
    return path


def handle(js, row, led, force=False):
    ref = row["ref"]
    if ref in led and not force:
        return
    count = sticker_count(row)
    pdf = storage_get(js, "%s/fg-label.pdf" % ref)
    rep_raw = storage_get(js, "%s/report.json" % ref)
    if not pdf or not rep_raw:
        fin = row.get("finished_at")
        age = (now() - datetime.datetime.fromisoformat(fin.replace("Z", "+00:00"))).total_seconds() / 60 if fin else 0
        if age < WAIT_PDF_MIN and not force:
            return   # the robot uploads it soon: try again next pass
        led[ref] = {"status": "skipped", "why": "no PACT sticker PDF from the robot", "at": now().isoformat()}
        log(ref, "SKIPPED: no PACT sticker PDF from the robot")
        return
    lot = ((json.loads(rep_raw.decode("utf-8")).get("slip") or {}).get("batch_no") or "")
    printed = count if not MAX_STICKERS else min(count, MAX_STICKERS)
    try:
        small_n, device = job_info(js, row.get("entry_id"))
        device = device or DEFAULT_DEVICE or None
        big, small = split_sizes(printed, small_n)
        data = sized_tspl(sticker_pic(pdf, count, lot), big, small)
        if device:
            size = "small" if small and not big else "big"
            path = queue_for_device(js, device, row, size, data)
            led[ref] = {"status": "queued", "device": device, "file": path, "stickers": printed, "big": big, "small": small,
                        "packs": count, "lot": lot, "doc": row.get("pact_doc"), "at": now().isoformat()}
            log(ref, "queued %d sticker(s) [%s] for device %s (lot %s, receipt %s)" % (
                printed, ", ".join(x for x in ("%d big" % big if big else "", "%d small" % small if small else "") if x),
                device, lot, row.get("pact_doc")))
            return
        try:
            name = deliver(ref + ("-SMALL" if small and not big else "-BIG" if big and not small else "-BIG+SMALL"), data)
        except OSError as e:
            # 2026-12-18: the laptop was off / not on the network. Not marked: sent on a later pass when it is back.
            if WAITING.get(ref) != str(e)[:80]:
                log(ref, "waiting: %s not reachable (%s); sent when it is back" % (SCREEN, str(e)[:120]))
                WAITING[ref] = str(e)[:80]
            return
        WAITING.pop(ref, None)
        led[ref] = {"status": "sent", "file": name, "stickers": printed, "big": big, "small": small, "packs": count,
                    "lot": lot, "doc": row.get("pact_doc"), "screen": SCREEN, "at": now().isoformat()}
        log(ref, "sent %d sticker(s) [%s]%s to %s as %s (lot %s, receipt %s)" % (
            printed, ", ".join(x for x in ("%d big" % big if big else "", "%d small" % small if small else "") if x),
            (" of %d (test cap)" % count) if printed != count else "", SCREEN, name, lot, row.get("pact_doc")))
    except Exception as e:
        led[ref] = {"status": "failed", "why": str(e)[:300], "at": now().isoformat()}
        log(ref, "NOT sent:", e)


def storage_list(js, prefix):
    body = json.dumps({"prefix": prefix, "limit": 100, "sortBy": {"column": "name", "order": "asc"}}).encode()
    req = urllib.request.Request("%s/storage/v1/object/list/%s" % (js.SB_URL, BUCKET), data=body, method="POST",
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                          "Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=60).read() or b"[]")


def storage_delete(js, path):
    body = json.dumps({"prefixes": [path]}).encode()
    req = urllib.request.Request("%s/storage/v1/object/%s" % (js.SB_URL, BUCKET), data=body, method="DELETE",
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                          "Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=60).read()


def driver_pass(js, led):
    """PACT's own driver files for this screen: into the inbox unchanged, once each, then off Storage."""
    prefix = "_screen-print/out/%s/" % SCREEN
    for item in storage_list(js, prefix):
        name = item.get("name") or ""
        if not name.lower().endswith(".prn") or not item.get("id"):
            continue
        key = "drv:" + name
        path = prefix + name
        if key not in led:
            data = storage_get(js, path)
            if not data:
                continue
            sent = deliver("drv-" + name[:-4], data)
            n = data.count(b"\nPRINT ") + data.startswith(b"PRINT ")
            led[key] = {"status": "sent", "file": sent, "bytes": len(data), "prints": n, "at": now().isoformat()}
            save_ledger(led)
            log("driver file %s sent to %s as %s (%d bytes, %d print command(s))" % (name, SCREEN, sent, len(data), n))
        try:
            storage_delete(js, path)
        except Exception as e:
            log("driver file", name, "sent but not removed from Storage:", e)


def one_pass(js, led):
    try:
        driver_pass(js, led)
    except Exception as e:
        log("driver files: pass failed:", e)
    if not PDF_ROUTE:
        return
    since = led.get("_since")
    q = ("fg_pact_queue?select=ref,entry_id,qty,pact_qty,pact_doc,status,finished_at"
         "&status=eq.done&pact_doc=not.is.null&finished_at=gte.%s&order=finished_at.asc&limit=50"
         % urllib.parse.quote(since))
    for row in js.sb("GET", q) or []:
        try:
            handle(js, row, led)
        except Exception as e:
            log(row.get("ref"), "error:", e)
        save_ledger(led)


def main(argv):
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, "..", ".env.local"))
    import jobs_sync as js
    if not (js.SB_URL and js.SB_KEY):
        raise SystemExit("no Supabase settings (JOBS_SYNC_ENV)")
    led = load_ledger()
    if "_since" not in led:   # first start: only challans finished from now on
        led["_since"] = now().isoformat()
        save_ledger(led)
    if "--ref" in argv:
        ref = argv[argv.index("--ref") + 1]
        rows = js.sb("GET", "fg_pact_queue?select=ref,entry_id,qty,pact_qty,pact_doc,status,finished_at&ref=eq.%s" % ref) or []
        if not rows or rows[0].get("status") != "done" or not rows[0].get("pact_doc"):
            raise SystemExit("%s is not a posted challan" % ref)
        handle(js, rows[0], led, force="--force" in argv)
        save_ledger(led)
        return
    if os.name == "nt":   # one copy only, or a challan could be sent twice
        import ctypes
        ctypes.windll.kernel32.CreateMutexW(None, True, "Global\\SukhnaScreenPrintAgent")
        if ctypes.windll.kernel32.GetLastError() == 183:   # ERROR_ALREADY_EXISTS
            log("another screen print agent is already running: this one stops")
            time.sleep(600)   # the .bat loop would restart it at once; wait instead
            return
    log("screen print agent start: screen %s, inbox %s, driver files on, robot-PDF stickers %s (cap %s), since %s"
        % (SCREEN, INBOX, "on" if PDF_ROUTE else "OFF", MAX_STICKERS or "none", led["_since"]))
    while True:
        try:
            one_pass(js, led)
        except Exception:
            log("pass failed:", traceback.format_exc().strip().splitlines()[-1])
        if "--once" in argv:
            return
        time.sleep(POLL_S)


if __name__ == "__main__":
    main(sys.argv)
