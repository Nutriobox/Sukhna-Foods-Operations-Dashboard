"""FG sticker reprint through PACT (owner 2026-12-21: "give me reprint sticker option in fg"; "for reprint the
same method follow in aws: search voucher no, double click and go on same process").

How it works:
- A sticker PACT printed straight to a screen over Tailscale (step 5) leaves no file, so nothing marked its print
  job. after_post() marks that job "printed"; the FG page then shows Printed with its Reprint button.
- Reprint on the FG page puts the job back to "pending" with the note "reprint requested" (/api/fg-print).
  watch_step() (called by fg_watch.py between challans) takes such a job when its screen has a direct printer
  for that sticker size, and runs `fg_reprint.py --ref <ref>`.
- That run opens the POSTED receipt by its number (double-click Doc No, number, Enter, Yes, Load Document Yes),
  checks it is this challan's (item, lot, qty) and prints PACT's sticker again, the same steps as after a post.
  It never posts, saves or changes the receipt. The job ends "printed", or "failed" with the reason (Reprint
  can be pressed again).

A challan whose stickers went to the screen's own app (a print_requests row) is left alone here: the FG page
already sends that reprint to the app, and it must not print twice.
"""
import json
import os
import re
import subprocess
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
JOBS = "fg_print_jobs"
REPRINT_NOTE = "reprint requested"  # same text as /api/fg-print (action "reprint")
DIRECT_CONF = "_robot/fg/direct-printers.json"
PRINTED_NOTE = "printed from PACT straight to the screen"
REPRINTED_NOTE = "reprinted from PACT straight to the screen"
RUN_TIMEOUT = 300


def doc_parts(doc):
    """Pure, tested. Queue pact_doc '26-27/9079' or 'FGRN-26-27/9079' -> ('26-27/', 9079); None when not read."""
    m = re.search(r"(\d{2}-\d{2}/)(\d+)\s*$", str(doc or ""))
    return (m.group(1), int(m.group(2))) if m else None


def wants_reprint(job):
    """Pure, tested. fg_print_jobs row -> True when the FG page asked for a reprint and the challan has a screen."""
    if not isinstance(job, dict) or not job.get("ref"):
        return False
    note = str(job.get("note") or "").strip().lower()
    return job.get("status") == "pending" and note.startswith(REPRINT_NOTE) and bool(job.get("device_id"))


def has_direct(conf, device, small):
    """Pure, tested. direct-printers.json + the challan's screen + small sticker count -> True when PACT can print
    this sticker size straight to that screen (same reading as pact_explore.direct_conf, without importing it)."""
    e = ((conf or {}).get(str(device or "")) or {}) if isinstance(conf, dict) else {}
    e = e.get("small" if small else "big") if isinstance(e, dict) else None
    return isinstance(e, dict) and bool(str(e.get("printer") or "").strip()) and bool(str(e.get("host") or "").strip())


QUEUED_NOTE = "reprint sent to the screen's print queue"


def queued_route(conf, job):
    """True when this challan's stickers go to its screen's app queue (label_paper "_route")."""
    try:
        import label_paper
        return label_paper.queue_applies(conf, (job or {}).get("device_id"), (job or {}).get("ref"))
    except Exception:
        return False


def direct_done(rep):
    """Pure, tested. A challan's robot report -> True when PACT printed its sticker straight to the screen."""
    st = (rep or {}).get("sticker") if isinstance(rep, dict) else None
    return isinstance(st, dict) and st.get("ok") is True and st.get("printed_direct") is True


def page_note(res):
    """Pure, tested. The label page line of a reprint run's log (what the printer driver was set to), else ''."""
    keep = ("label relay", "label page job", "not ready", "not set", "not made")
    lines = [str(x)[9:] for x in (res.get("log") or [] if isinstance(res, dict) else [])
             if "label page" in str(x) and any(k in str(x) for k in keep) or "label relay" in str(x)]
    return " | ".join(lines)[:700]   # without the HH:MM:SS prefix


def result_body(res, now):
    """Pure, tested. Result of a reprint run -> the fg_print_jobs fields to write."""
    if isinstance(res, dict) and res.get("ok"):
        page = page_note(res)
        return {"status": "printed", "note": (REPRINTED_NOTE + ("; " + page if page else ""))[:900],
                "printed_at": now, "updated_at": now}
    why = str((res or {}).get("error") or "no reason given") if isinstance(res, dict) else "no result"
    return {"status": "failed", "note": ("reprint from PACT failed: " + why)[:400], "updated_at": now}


def after_post(W, ref, row):
    """Called by fg_watch.after_run: a posted challan whose sticker went straight to the screen is marked printed."""
    if (row or {}).get("status") != "done" or not (row or {}).get("pact_doc"):
        return False
    if not direct_done(W.RA.get_json("%s/report.json" % ref)):
        return False
    now = W.now_iso()
    W.sb("PATCH", "%s?ref=eq.%s&status=eq.pending" % (JOBS, ref),
         {"status": "printed", "note": PRINTED_NOTE, "printed_at": now, "updated_at": now})
    W.log("%s: sticker went straight to the screen: print job marked printed" % ref)
    return True


def watch_step(W):
    """Called by fg_watch between challans. Runs at most one reprint; True when one was run."""
    jobs = W.sb("GET", JOBS + "?select=entry_id,ref,status,note,device_id,small_stickers&status=eq.pending"
                "&note=like.reprint*&device_id=not.is.null&order=updated_at.desc&limit=20") or []
    jobs = [j for j in jobs if wants_reprint(j)]
    if not jobs or not W.pact_running():
        return False
    conf = W.RA.get_json(DIRECT_CONF)
    for job in jobs:
        if hasattr(W, "mine_device") and not W.mine_device(job.get("device_id")):
            continue   # another server's screen (owner 2026-12-23: screen-to-server segregation)
        ref = job["ref"]
        if W.sb("GET", "print_requests?select=id&ref=eq.%s&status=neq.cancelled&limit=1" % ref):
            # its stickers went to the screen's own app: the FG page has already put the same job in that screen's
            # queue again (owner 2026-12-22: queue route), so this reprint is done as far as the robot goes
            now = W.now_iso()
            W.sb("PATCH", "%s?ref=eq.%s&status=eq.pending" % (JOBS, ref),
                 {"status": "printed", "note": QUEUED_NOTE, "printed_at": now, "updated_at": now})
            W.log("%s: reprint is in its screen's print queue (the screen's app prints it)" % ref)
            continue
        if not (has_direct(conf, job.get("device_id"), int(job.get("small_stickers") or 0)) or queued_route(conf, job)):
            continue  # no direct printer for this screen and size: the print program's job, as before
        W.STATE["busy_ref"], W.STATE["busy_since"] = ref + " (reprinting its sticker)", W.now_iso()
        W.log("%s: reprint through PACT (opens the posted receipt by its number, never posts)" % ref)
        res = {}
        try:
            try:
                W.ensure_desktop()
            except Exception as e:
                W.log("ensure_desktop error: %r" % (e,))
            with W.PactTurn(RUN_TIMEOUT + 60) as got:
                if not got:
                    W.log("%s: PACT busy with the other robot; reprint tried again next round" % ref)
                    return False
                p = subprocess.run([W.PY, os.path.join(HERE, "fg_reprint.py"), "--ref", ref], cwd=HERE,
                                   capture_output=True, text=True, timeout=RUN_TIMEOUT, creationflags=0x08000000)
            out = (p.stdout or "").strip().splitlines()
            try:
                res = json.loads(out[-1]) if out else {}
            except ValueError:
                res = {}
            if not res:
                res = {"error": "the reprint run ended without a result: " + (p.stderr or "")[-200:]}
        except subprocess.TimeoutExpired:
            res = {"error": "the reprint run was stopped after %d s (nothing was posted)" % RUN_TIMEOUT}
        finally:
            W.STATE["busy_ref"] = W.STATE["busy_since"] = None
        body = result_body(res, W.now_iso())
        W.sb("PATCH", "%s?ref=eq.%s&status=eq.pending" % (JOBS, ref), body)
        W.log("%s: reprint end: %s" % (ref, body["note"]))
        return True
    return False


def upload_name(ref, stamp, name):
    """Pure, tested. Where a reprint run's file goes in the robot bucket: next to the challan's report."""
    return "%s/reprint-%s-%s" % (ref, stamp, re.sub(r"[^A-Za-z0-9_.-]", "", str(name)))


def upload_run(ref, out_dir, res):
    """2026-12-22 (DASH-FG-587: three reprints failed and their log stayed on the box): the run's result with its
    log and its screen pictures go to the robot bucket under the challan. Never raises; nothing in PACT."""
    try:
        import urllib.request
        os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
        import jobs_sync as js
        stamp = time.strftime("%Y%m%d-%H%M%S")

        def put(name, data, ctype):
            req = urllib.request.Request("%s/storage/v1/object/fg-robot/%s" % (js.SB_URL, upload_name(ref, stamp, name)),
                                         data=data, method="POST",
                                         headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                                  "Content-Type": ctype, "x-upsert": "true"})
            urllib.request.urlopen(req, timeout=40).read()
        put("result.json", json.dumps(res, default=str).encode("utf-8"), "application/json")
        for n in sorted(os.listdir(out_dir))[:12]:
            if n.lower().endswith(".jpg"):
                with open(os.path.join(out_dir, n), "rb") as f:
                    put(n, f.read(), "image/jpeg")
    except Exception:
        pass


def reprint_main(ref):
    """One reprint run: nothing typed into a receipt, nothing saved or posted. Prints one JSON line."""
    import fg_desktop as F
    D = F.D
    notes = []

    def log(m):
        notes.append(time.strftime("%H:%M:%S ") + m)

    out_dir = os.path.join(D.SHOTS, "reprint-%s-%s" % (ref, time.strftime("%Y%m%d-%H%M%S")))
    os.makedirs(out_dir, exist_ok=True)
    res = {"ok": False, "mode": "reprint", "ref": ref, "saved": False}
    try:
        if not os.path.exists(F.ARM_FILE):
            raise F.Stop("not armed: %s does not exist (nothing done)" % F.ARM_FILE)
        os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
        import jobs_sync as js
        rows = js.sb("GET", "fg_pact_queue?select=id,ref,job_name,batch,qty,status,pact_doc,note&ref=eq.%s" % ref) or []
        if len(rows) != 1:
            raise F.Stop("queue row %s: %d found" % (ref, len(rows)))
        row = rows[0]
        parts = doc_parts(row.get("pact_doc"))
        if row.get("status") != "done" or not parts:
            raise F.Stop("%s is not posted with a receipt number: nothing to reprint" % ref)
        prefix, no = parts
        rep = F.report_json(js, ref) or {}
        writes = rep.get("writes") or []
        lot = next((x[4:].split(" qty ")[0].strip() for x in writes if str(x).startswith("lot ")), "")
        code = (rep.get("line_before_post") or {}).get("Product Code")
        if not lot or not code:
            raise F.Stop("item / lot of this challan not known from its robot report: print it from PACT")
        want = {"code": code, "lot": lot, "qty": row.get("qty"), "exact": True, "skip": [], "max_no": no,
                "small": F.small_stickers_for(ref, row.get("qty"), log), "layout": F.sticker_layout_for(ref, log),
                "ref": ref}
        log("reprint %s: receipt %s%d, item %s lot %s qty %s (nothing typed into the receipt, nothing posted)"
            % (ref, prefix, no, code, lot, row.get("qty")))
        F.FAST = True
        w = D.pact_window()
        w.set_focus()
        F.nap(0.5)
        if D.dialogs(w):
            raise F.Stop("a PACT pop-up is open: left for a person (nothing done)")
        if not F.reuse_fg_form_fast(w, log):
            F.close_fg_tabs(w)
            F.open_fg_receipt(w, log)
        found = {}
        st = F.pact_sticker(w, "%s%d" % (prefix, no), out_dir, log, want=want,
                            on_doc=lambda d: found.__setitem__("doc", d))
        res["sticker"] = st
        res["doc"] = found.get("doc") or row.get("pact_doc")
        if not (isinstance(st, dict) and st.get("ok")):
            raise F.Stop("sticker not made: %s" % ((st or {}).get("error") or "no reason given"))
        if not st.get("printed_direct"):
            # no direct printer after all: PACT's sticker file goes where the print program picks it up
            F.put_sticker(js, ref, out_dir, rep, st, row.get("pact_doc"), log)
        res.update(ok=True, note="sticker of %s printed again from PACT" % row.get("pact_doc"))
    except F.Stop as e:
        res["error"] = str(e)
        log("reprint stopped: %s" % e)
    except Exception:
        res["error"] = traceback.format_exc().strip().splitlines()[-1]
        log(traceback.format_exc())
    res["log"] = notes[-60:]
    try:
        with open(os.path.join(out_dir, "reprint.json"), "w", encoding="utf-8") as f:
            json.dump(res, f, default=str)
    except OSError:
        pass
    upload_run(ref, out_dir, res)
    print(json.dumps(res, default=str))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    a = ap.parse_args()
    if not re.fullmatch(r"DASH-FG-\d+", a.ref):
        print(json.dumps({"ok": False, "error": "bad ref"}))
        sys.exit(1)
    sys.exit(reprint_main(a.ref))
