"""Reprint for an FG receipt that was entered in PACT by hand (owner 2026-12-22: "Give Reprint option in all item").

Such a receipt has no dashboard challan, so the dashboard knows only what PACT's FG report says: its number, job,
batch, item code and quantity. The FG page puts a request file in the private bucket
(_robot/fg/receipt-prints/<id>.json); this step, run by fg_watch between challans, then

  1. opens the POSTED receipt by its number (double-click Doc No, number, Enter: as the sticker step does),
  2. checks line 1 is that item with that quantity (else it stops: nothing is printed),
  3. reads its lot, product name and unit from line 1,
  4. "stickers": prints PACT's own sticker on the screen the person chose (count, type and size from the request),
     "slip": hands the values to the site, which queues the receipt slip on that screen.

It never types into the receipt, never saves and never posts (installed by the update after fc93d28). The request file gets the result
(status done / failed + note), which the FG page shows.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
QUEUE_DIR = "_robot/fg/receipt-prints"
BUCKET = "fg-robot"
DIRECT_CONF = "_robot/fg/direct-printers.json"
SITE = "https://opsdashboard.sukhnafoods.com"
RUN_TIMEOUT = 1080       # 18 min (was 300, then 720): PACT_WAIT_TOTAL of waiting plus the work itself
OPEN_WAIT = 420          # PACT may freeze this long opening a posted receipt (see show_receipt)
PACT_WAIT_TOTAL = 600    # all waits for a frozen PACT in one reprint together (open, line-1 read, sticker)
STICKER_TRIES = 3        # the sticker step is run again only while nothing has gone to the printer yet
SLOW_NOTE = ("PACT on the robot box is too slow right now (it stopped answering for minutes). "
             "No sticker or slip was made. Please press Reprint again later.")
# a log line of the sticker step that means PACT's print was started: from then on it is never run again
SENT_RX = re.compile(r"Windows Print window: printer .* OK pressed|PACT sticker sent to|printed straight to|PDF made", re.I)
MAX_AGE_S = 30 * 60      # a request older than this is not run any more (the person has moved on)
MAX_COUNT = None   # owner 2026-12-29 "remove the limit": no upper sticker count (was 500)
LAYOUTS = ("AllSure Label", "FG Label", "Manufacture For", "Small Label", "Sticker_Small")
COUNT_LAYOUTS = ("Sticker_Small", "Small Label")


def clean_request(doc, now=None):
    """Pure, tested. A request file -> (request, None) with checked fields, or (None, reason)."""
    if not isinstance(doc, dict):
        return None, "not a request"
    rid = str(doc.get("id") or "")
    if not re.fullmatch(r"[0-9a-f-]{36}", rid):
        return None, "bad id"
    what = doc.get("what")
    if what not in ("stickers", "slip"):
        return None, "bad kind"
    m = re.fullmatch(r"(?:FGRN-)?(\d{2}-\d{2}/)(\d{1,7})", str(doc.get("doc") or "").strip())
    if not m:
        return None, "bad receipt number"
    code = str(doc.get("code") or "").strip().upper()
    if not re.fullmatch(r"[A-Z]{2}[A-Z0-9]{3,10}", code):
        return None, "bad item code"
    try:
        qty = float(doc.get("qty"))
    except (TypeError, ValueError):
        return None, "bad quantity"
    if not qty > 0:
        return None, "bad quantity"
    device = str(doc.get("device_id") or "").lower()
    if not re.fullmatch(r"[0-9a-f-]{36}", device):
        return None, "no screen"
    out = {"id": rid, "what": what, "prefix": m.group(1), "no": int(m.group(2)), "code": code, "qty": qty,
           "device": device, "batch_alloc": str(doc.get("batch_alloc") or "")[:40], "date": str(doc.get("date") or "")[:10]}
    if what == "stickers":
        layout = doc.get("layout") or "FG Label"
        if layout not in LAYOUTS:
            return None, "bad sticker type"
        try:
            count = int(doc.get("count"))
        except (TypeError, ValueError):
            return None, "bad sticker count"
        if count < 1 or (MAX_COUNT is not None and count > MAX_COUNT):
            return None, "sticker count must be 1 or more"
        out.update(layout=layout, count=count, small=bool(doc.get("small")))
    if now is not None:
        try:
            import calendar
            at = calendar.timegm(time.strptime(str(doc.get("at") or "")[:19], "%Y-%m-%dT%H:%M:%S"))   # "at" is UTC
        except ValueError:
            return None, "bad time"
        if now - at > MAX_AGE_S:
            return None, "asked more than 30 minutes ago: press Reprint again"
    return out, None


def print_count(layout, count, qty):
    """Pure, tested. The number typed in PACT's Print Qty window, or None for PACT's Barcode button. The Barcode
    button prints one big label per pack of the receipt, so it is used only when exactly that many are asked."""
    if layout in COUNT_LAYOUTS:
        return int(count)
    return None if abs(float(qty) - int(count)) < 1e-6 else int(count)


def routed(conf, device, small):
    """Pure, tested. True when the robot can print a sticker of this size on that screen (a direct printer, or the
    screen's own print queue)."""
    r = conf.get("_route") if isinstance(conf, dict) else None
    r = r if isinstance(r, dict) else {}
    if r.get("queue_all") is True or device in [str(x) for x in (r.get("queue_devices") or [])]:
        return True
    e = (conf or {}).get(device) if isinstance(conf, dict) else None
    e = e.get("small" if small else "big") if isinstance(e, dict) else None
    return isinstance(e, dict) and bool(str(e.get("printer") or "").strip())


def pending(docs, now):
    """Pure, tested. Request files -> the oldest one still to run, else None."""
    todo = [d for d in docs or [] if isinstance(d, dict) and d.get("status") == "pending"]
    todo.sort(key=lambda d: str(d.get("at") or ""))
    return todo[0] if todo else None


def _storage(W, method, path, data=None, ctype="application/json"):
    import urllib.request
    js = W.RA._js()
    req = urllib.request.Request("%s/storage/v1/object/%s" % (js.SB_URL, path), data=data, method=method,
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                          "Content-Type": ctype, "x-upsert": "true"})
    return urllib.request.urlopen(req, timeout=25).read()


def watch_step(W):
    """Called by fg_watch between challans. Runs at most one request; True when one was run."""
    names = json.loads(_storage(W, "POST", "list/%s" % BUCKET, json.dumps(
        {"prefix": QUEUE_DIR + "/", "limit": 30, "sortBy": {"column": "created_at", "order": "desc"}}).encode("utf-8")).decode("utf-8"))
    recent = [o for o in names if str(o.get("name") or "").endswith(".json")]
    if not recent:
        return False
    seen = W.STATE.setdefault("receipt_print_seen", set())
    docs = []
    for o in recent:
        if o["name"] in seen:
            continue
        d = W.RA.get_json("%s/%s" % (QUEUE_DIR, o["name"]))
        if isinstance(d, dict) and d.get("status") == "pending":
            if hasattr(W, "mine_device") and not W.mine_device(d.get("device_id")):
                continue   # another server's screen (owner 2026-12-23): left for that server's robot
            docs.append(d)
        else:
            seen.add(o["name"])   # finished or unreadable: not fetched again
    doc = pending(docs, time.time())
    if not doc or not W.pact_running():
        return False
    path = "%s/%s.json" % (QUEUE_DIR, doc.get("id"))

    def finish(status, note, extra=None):
        doc.update(status=status, note=str(note)[:500], done_at=W.now_iso(), **(extra or {}))
        W.RA.put_json(path, doc)
        seen.add("%s.json" % doc.get("id"))
        W.log("receipt print %s (%s %s): %s: %s" % (doc.get("id"), doc.get("what"), doc.get("doc"), status, str(note)[:200]))

    req, why = clean_request(doc, time.time())
    if not req:
        finish("failed", why)
        return True
    conf = W.RA.get_json(DIRECT_CONF)
    if req["what"] == "stickers" and not routed(conf, req["device"], req.get("small")):
        finish("failed", "the robot has no sticker printer set up for that screen")
        return True
    W.STATE["busy_ref"], W.STATE["busy_since"] = "FGRN %s (reprint, nothing posted)" % req["no"], W.now_iso()
    res = {}
    try:
        try:
            W.ensure_desktop()
        except Exception as e:
            W.log("ensure_desktop error: %r" % (e,))
        fd, tmp = tempfile.mkstemp(suffix=".json", prefix="receipt-print-")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(req, f)
        try:
            with W.PactTurn(RUN_TIMEOUT + 60) as got:
                if not got:
                    W.log("receipt print: PACT busy with the other robot; tried again next round")
                    return False
                p = subprocess.run([W.PY, os.path.join(HERE, "fg_receipt_print.py"), "--request", tmp], cwd=HERE,
                                   capture_output=True, text=True, timeout=RUN_TIMEOUT, creationflags=0x08000000)
            out = (p.stdout or "").strip().splitlines()
            try:
                res = json.loads(out[-1]) if out else {}
            except ValueError:
                res = {}
            if not res:
                res = {"error": "the run ended without a result: " + (p.stderr or "")[-200:]}
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass
    except subprocess.TimeoutExpired:
        res = {"error": "Stopped after %d minutes: PACT on the robot box is too slow right now. Check the screen: "
                        "if nothing printed, press Reprint again later. Nothing was posted." % (RUN_TIMEOUT // 60)}
    finally:
        W.STATE["busy_ref"] = W.STATE["busy_since"] = None
    if not res.get("ok"):
        finish("failed", res.get("error") or "no reason given", {"log": (res.get("log") or [])[-25:]})
        return True
    if req["what"] == "slip":
        # the values the robot read are saved first; the site builds the slip from them (one slip format, in one place)
        doc.update(values=res.get("values"), status="read", done_at=W.now_iso())
        W.RA.put_json(path, doc)
        try:
            import urllib.request
            r = urllib.request.Request(SITE + "/api/fg-print", method="POST", headers={"Content-Type": "application/json", "User-Agent": "sukhna-fg-robot"},
                                       data=json.dumps({"action": "receipt_slip", "id": req["id"], "entry_id": 1}).encode("utf-8"))
            ans = json.loads(urllib.request.urlopen(r, timeout=40).read().decode("utf-8"))
        except Exception as e:
            ans = {"ok": False, "error": str(e)[:200]}
        if ans.get("ok"):
            finish("done", "slip sent to %s" % (ans.get("device") or "the screen"), {"values": res.get("values")})
        else:
            finish("failed", "receipt read, but the slip was not queued: %s" % ans.get("error"), {"values": res.get("values")})
        return True
    finish("done", res.get("note") or "stickers printed", {"values": res.get("values"), "sticker": res.get("sticker")})
    return True


def is_loaded(state, no):
    """Pure, tested. The form's Doc No + badge (fg_desktop.doc_state_from) show the POSTED receipt `no`."""
    badge = str((state or {}).get("badge") or "")
    return str((state or {}).get("no") or "").strip() == str(no).strip() and bool(badge) and not badge.startswith("Draft")


def form_state(F, w, log):
    """Doc No + badge of the FG form: one OCR read (fg_desktop.doc_state_ocr). 2026-12-30 FGRN 9404 (Chilli Lime): PACT
    showed the receipt [Posted] with 9404 in the Doc No box, but OCR read "26-27/" and not the number, so three reprints
    stopped with "PACT still shows no number Posted". When OCR reads a badge but no number, the Doc No boxes are read
    from PACT's own controls (fg_desktop.doc_state, read only), as the posting robot already does."""
    st = F.doc_state_ocr(w) or {}
    if st.get("badge") and not st.get("no") and getattr(F, "doc_state", None):
        try:
            ui = F.doc_state(w) or {}
        except Exception as e:
            log("Doc No not read by OCR, nor from PACT's controls: %s" % str(e)[:120])
            return st
        if ui.get("no"):
            log("Doc No not read by OCR (%s); PACT's controls show %s%s" % (st.get("badge"), ui.get("prefix") or "", ui["no"]))
            return {"prefix": ui.get("prefix") or st.get("prefix") or "", "no": ui["no"], "badge": st.get("badge") or ui.get("badge") or ""}
    return st


def show_receipt(F, D, PX, no, log, wait=OPEN_WAIT, clock=time.time, sleep=time.sleep):
    """Gets posted receipt `no` on the FG Receipt form and returns PACT's window. Tested with stand-ins.

    23 Dec (FGRN 9181 / 9179, six tries, no sticker): after "Load Document? Yes" PACT froze for 2-3 minutes. A frozen
    PACT has no 'PACT RevenU' window for pywinauto (Windows shows its own ghost window), so the next read failed
    after ~90 s and the run ended; the next request then met the same frozen PACT at its very start. Here every
    such miss is waited out, up to `wait` seconds in all, and the number is typed at most twice. Only reads, the
    receipt number and the two "Yes" answers of open_by_number: nothing is typed into the receipt, saved or posted.
    """
    t0, typed, typed_at, formed, focused, waiting = clock(), 0, 0.0, False, False, None
    while True:
        if clock() - t0 > wait:
            if waiting:
                raise F.Stop("%s (PACT did not show receipt %s within %d s: not answering; nothing posted)" % (SLOW_NOTE, no, wait))
            raise F.Stop("PACT did not show receipt %s within %d s (nothing printed, nothing posted)" % (no, wait))
        try:
            w = D.pact_window()
            if not focused:
                w.set_focus()
                focused = True
                sleep(0.5)
            state = form_state(F, w, log)
            if waiting:
                log("PACT answers again after %d s" % (clock() - waiting))
                waiting = None
            boxes = D.dialogs(w)
            if not boxes and is_loaded(state, no):
                if typed:
                    log("receipt %s is on the form (%s) %d s after its number was typed" % (no, state.get("badge"), clock() - typed_at))
                else:
                    log("receipt %s is already on the form (%s): used as it is" % (no, state.get("badge")))
                return w
            if boxes:
                if not typed:
                    raise F.Stop("a PACT pop-up is open: left for a person (nothing done)")
                # a question that came late (PACT was slow): the same two are answered Yes, any other is left open
                lines = D.ocr_rect(boxes[-1].rectangle())
                text = " ".join(l["text"] for l in lines)
                asked = re.search(PX.OPEN_YES, text, re.I)
                at = PX.yes_on(D, boxes[-1], lines, log, patient=True, sleep=sleep) if asked else None
                if not asked or not at:
                    raise F.Stop("PACT asked %r after the receipt number: left open" % text[:120])
                log("opening receipt %s: %r -> Yes (asked late)" % (no, asked.group(0)))
                D.click(*at)
                typed_at = clock()
                sleep(2.0)
                continue
            if typed and clock() - typed_at < 40:
                sleep(2.0)
                continue
            if typed >= 2:
                raise F.Stop("receipt %s not opened by its number: PACT still shows %s %s (nothing printed)"
                             % (no, state.get("no") or "no number", state.get("badge") or ""))
            if not formed:
                if not F.reuse_fg_form_fast(w, log):
                    F.close_fg_tabs(w)
                    F.open_fg_receipt(w, log)
                formed = True
            vno = D.by_id(w, "txtVoucherNo", "Edit")
            if not vno:
                raise F.Stop("Doc No box not found")
            typed, typed_at = typed + 1, clock()
            why = PX.open_by_number(w, D, vno, str(no), log, patient=True)   # owner 31 Dec: FGRN 9455 / 9457
            typed_at = clock()
            if why and "still open" not in why:
                raise F.Stop("receipt %s not opened by number: %s" % (no, why))
        except F.Stop:
            raise
        except Exception as e:
            if not waiting:
                waiting = clock()
                log("PACT is not answering (%s): waiting for it, up to %d s in all" % (type(e).__name__, wait))
            sleep(3.0)


def is_busy_error(e):
    """Pure, tested. An exception that means PACT's window did not answer (frozen PACT), not a real problem."""
    names = {type(e).__name__} | {c.__name__ for c in type(e).__mro__}
    return bool(names & {"ElementNotFoundError", "TimeoutError", "COMError", "ElementNotEnabled"})


BUSY_TEXT = re.compile(r"-2146233083|-2147220991|-2147417846|'title_re'|'auto_id'|COMError|did not open|not answer|timed?\s*out", re.I)


def sticker_error_busy(err):
    """Pure, tested. The sticker step's own error text looks like a frozen PACT (worth one more try)."""
    t = str(err if err is not None else "").strip()
    return not t or bool(BUSY_TEXT.search(t))


class Patience:
    """One reprint's budget for waiting on a frozen PACT (tested with stand-ins). wait(step) blocks until PACT's
    window answers again and returns it; when the budget is used up it stops with SLOW_NOTE (a clear message)."""

    def __init__(self, F, D, log, total=PACT_WAIT_TOTAL, clock=time.time, sleep=time.sleep, progress=None):
        self.F, self.D, self.log, self.clock, self.sleep = F, D, log, clock, sleep
        self.end = clock() + total
        self.progress = progress or (lambda m: None)

    def left(self):
        return max(0, int(self.end - self.clock()))

    def wait(self, step):
        t0 = self.clock()
        self.log("PACT is not answering while %s: waiting for it (%d s of waiting left)" % (step, self.left()))
        while True:
            if self.clock() >= self.end:
                raise self.F.Stop("%s (PACT was not answering while %s)" % (SLOW_NOTE, step))
            try:
                w = self.D.pact_window()
                self.D.dialogs(w)            # a UIA call: fails while PACT's own window is frozen
                self.log("PACT answers again after %d s (%s)" % (self.clock() - t0, step))
                return w
            except Exception:
                pass
            self.progress("PACT on the robot box is slow and not answering (%s). The robot is waiting: %d s so far. "
                          "Please do not press Reprint again." % (step, self.clock() - t0))
            self.sleep(3.0)

    def run(self, step, fn, w):
        """fn(w) again after every frozen-PACT error, with the window found again; real errors pass through."""
        while True:
            try:
                return fn(w)
            except self.F.Stop:
                raise
            except Exception as e:
                if not is_busy_error(e):
                    raise
                w = self.wait(step)


def sticker_with_retry(F, D, PX, P, w, doc, out_dir, log, want):
    """F.pact_sticker (shared with FG posting, not changed) run again after a frozen PACT, but ONLY while nothing
    has been sent to the printer in this reprint (SENT_RX on its log): never two sets of stickers. Tested."""
    sent = []

    def slog(m):
        log(m)
        if SENT_RX.search(m):
            sent.append(m)
    st = {}
    for n in range(STICKER_TRIES):
        st = F.pact_sticker(w, doc, out_dir, slog, want=want) or {}
        if st.get("ok"):
            return st
        if sent:
            st["error"] = ("PACT stopped answering after the stickers were sent to print. Check the screen first: "
                           "press Reprint again only if nothing printed. (%s)" % st.get("error"))
            return st
        if n == STICKER_TRIES - 1 or not sticker_error_busy(st.get("error")):
            return st
        log("sticker step stopped by a frozen PACT (%s): nothing sent to print yet, tried again" % st.get("error"))
        w = P.wait("making the sticker")
        try:
            for x in list(D.dialogs(w))[::-1]:   # a Barcode / Print window left open by the frozen try
                PX._close_window(x, D, log)
        except Exception:
            pass
        try:   # 2026-12-26: 'Print Barcode Positions' is a top window, the list above does not hold it
            PX.close_print_leftovers(w, D, log)
        except Exception:
            pass
    return st


def run(req):
    """One run on the box: opens the posted receipt, checks it, prints its sticker when asked. Prints one JSON line."""
    import fg_desktop as F
    D = F.D
    notes = []

    def log(m):
        notes.append(time.strftime("%H:%M:%S ") + m)

    said = [0.0]

    def progress(msg, force=False):
        """The FG page shows the request's note while it is pending: the person sees why it takes long."""
        if not force and time.time() - said[0] < 30:
            return
        said[0] = time.time()
        try:
            import robot_admin as RA
            path = "%s/%s.json" % (QUEUE_DIR, req["id"])
            d = RA.get_json(path)
            if isinstance(d, dict) and d.get("status") == "pending":
                d["note"] = str(msg)[:300]
                d["progress_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                RA.put_json(path, d)
        except Exception as e:
            log("progress note not written: %s" % str(e)[:100])

    def plog(m):
        log(m)
        if "not answering" in m:
            progress("PACT on the robot box is slow and not answering (opening the receipt). The robot is waiting. "
                     "Please do not press Reprint again.")

    out_dir = os.path.join(D.SHOTS, "receipt-print-%s-%s" % (req["no"], time.strftime("%Y%m%d-%H%M%S")))
    os.makedirs(out_dir, exist_ok=True)
    res = {"ok": False, "mode": "receipt-print", "saved": False}
    try:
        if not os.path.exists(F.ARM_FILE):
            raise F.Stop("not armed: %s does not exist (nothing done)" % F.ARM_FILE)
        os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
        doc = "%s%d" % (req["prefix"], req["no"])
        log("receipt print %s: %s of receipt %s, item %s qty %g (nothing typed into the receipt, nothing posted)"
            % (req["id"][:8], req["what"], doc, req["code"], req["qty"]))
        F.FAST = True
        import pact_explore as PX
        progress("The robot is opening receipt %s in PACT." % req["no"], force=True)
        P = Patience(F, D, log, progress=progress)
        # waits while PACT is frozen; the receipt is then on the form
        w = show_receipt(F, D, PX, req["no"], plog, wait=min(OPEN_WAIT, P.left()))
        want = {"code": req["code"], "lot": None, "any_lot": True, "qty": req["qty"], "exact": True, "skip": [],
                "max_no": req["no"]}
        holder = [w]

        def checked(win):
            holder[0] = win
            return F.find_own_receipt(win, str(req["no"]), want, log)
        own = P.run("checking the receipt", checked, w)
        w = holder[0]
        if str(own).strip() != str(req["no"]):
            raise F.Stop("receipt %s not on screen (PACT shows %s)" % (req["no"], own))

        def line_one(win):
            holder[0] = win
            return F.line_one_plain(win)[0] or {}
        line = P.run("reading line 1", line_one, w)
        w = holder[0]
        lot_raw = str(line.get("BatchNo") or "").strip()
        values = {"doc": "FGRN-" + doc, "product": str(line.get("Product Name") or "").strip(),
                  "uom": str(line.get("Units") or "").strip(), "batch_no": lot_raw,
                  "qty": str(line.get("Qty") or "").strip(), "code": str(line.get("Product Code") or "").strip(),
                  "batch_alloc": req.get("batch_alloc") or "", "date": req.get("date") or ""}
        res["values"] = values
        log("receipt %s read: %s" % (doc, json.dumps(values)))
        if not values["product"]:
            raise F.Stop("product name not read on receipt %s" % doc)
        if req["what"] == "stickers":
            lot = F.lot_norm(lot_raw) or lot_raw
            if not lot:
                raise F.Stop("receipt %s has no lot on line 1: its sticker cannot be checked" % doc)
            n = print_count(req["layout"], req["count"], req["qty"])
            want2 = {"code": req["code"], "lot": lot, "qty": req["qty"], "exact": True, "skip": [], "max_no": req["no"],
                     "small": req["count"] if req.get("small") else 0, "layout": req["layout"],
                     "ref": "FGRN-%d" % req["no"], "device": req["device"], "count": n if n is not None else 0}
            progress("Receipt %s is open. PACT is making %d sticker(s) now." % (req["no"], req["count"]), force=True)
            st = sticker_with_retry(F, D, PX, P, w, doc, out_dir, log, want2)
            res["sticker"] = st
            if not (isinstance(st, dict) and st.get("ok")):
                err = str((st or {}).get("error") or "")
                if "sent to print" not in err and sticker_error_busy(err):
                    raise F.Stop("%s (sticker step: %s)" % (SLOW_NOTE, err[:120] or "no answer"))
                raise F.Stop("sticker not made: %s" % (err or "no reason given"))
            if not st.get("printed_direct"):
                raise F.Stop("PACT made the sticker but it did not go to the screen (%s)" % (st.get("direct_skipped") or "no route"))
            res["note"] = "%d sticker(s) of %s sent to the screen" % (req["count"], doc)
        res["ok"] = True
    except F.Stop as e:
        res["error"] = str(e)
        log("receipt print stopped: %s" % e)
    except Exception as e:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        if is_busy_error(e):
            res["error"] = "%s (%s)" % (SLOW_NOTE, res["error"][:120])
        log(traceback.format_exc())
    res["log"] = notes[-60:]
    try:
        with open(os.path.join(out_dir, "receipt-print.json"), "w", encoding="utf-8") as f:
            json.dump(res, f, default=str)
    except OSError:
        pass
    print(json.dumps(res, default=str))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--request", required=True)
    a = ap.parse_args()
    with open(a.request, encoding="utf-8") as f:
        sys.exit(run(json.load(f)))
