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
RUN_TIMEOUT = 720        # was 300: the wait below must fit, plus PACT making up to a few hundred stickers
OPEN_WAIT = 420          # PACT may freeze this long opening a posted receipt (see show_receipt)
MAX_AGE_S = 30 * 60      # a request older than this is not run any more (the person has moved on)
MAX_COUNT = 500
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
        if not 1 <= count <= MAX_COUNT:
            return None, "sticker count must be 1 to %d" % MAX_COUNT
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
        res = {"error": "the run was stopped after %d s (nothing was posted)" % RUN_TIMEOUT}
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
            raise F.Stop("PACT did not show receipt %s within %d s%s (nothing printed, nothing posted)"
                         % (no, wait, ": PACT was not answering" if waiting else ""))
        try:
            w = D.pact_window()
            if not focused:
                w.set_focus()
                focused = True
                sleep(0.5)
            state = F.doc_state_ocr(w)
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
                yes = D.find_text(lines, r"Yes")
                if not asked or not yes:
                    raise F.Stop("PACT asked %r after the receipt number: left open" % text[:120])
                log("opening receipt %s: %r -> Yes (asked late)" % (no, asked.group(0)))
                D.click(yes["x"] + yes["w"] / 2, yes["y"] - 18)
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
            why = PX.open_by_number(w, D, vno, str(no), log)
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


def run(req):
    """One run on the box: opens the posted receipt, checks it, prints its sticker when asked. Prints one JSON line."""
    import fg_desktop as F
    D = F.D
    notes = []

    def log(m):
        notes.append(time.strftime("%H:%M:%S ") + m)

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
        w = show_receipt(F, D, PX, req["no"], log)   # waits while PACT is frozen; the receipt is then on the form
        want = {"code": req["code"], "lot": None, "any_lot": True, "qty": req["qty"], "exact": True, "skip": [],
                "max_no": req["no"]}
        own = F.find_own_receipt(w, str(req["no"]), want, log)
        if str(own).strip() != str(req["no"]):
            raise F.Stop("receipt %s not on screen (PACT shows %s)" % (req["no"], own))
        line = F.line_one_plain(w)[0] or {}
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
            st = F.pact_sticker(w, doc, out_dir, log, want=want2)
            res["sticker"] = st
            if not (isinstance(st, dict) and st.get("ok")):
                raise F.Stop("sticker not made: %s" % ((st or {}).get("error") or "no reason given"))
            if not st.get("printed_direct"):
                raise F.Stop("PACT made the sticker but it did not go to the screen (%s)" % (st.get("direct_skipped") or "no route"))
            res["note"] = "%d sticker(s) of %s sent to the screen" % (req["count"], doc)
        res["ok"] = True
    except F.Stop as e:
        res["error"] = str(e)
        log("receipt print stopped: %s" % e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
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
