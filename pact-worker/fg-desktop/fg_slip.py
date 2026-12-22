"""FG receipt slip on the challan's own screen (owner 2026-12-22: "Yes, build FG slips, but not change WIP").

After the robot has posted a challan (status done + receipt number), the same slip the office FG print program
used to print (the site builds its lines: /api/fg-print?entry_id=N&file=data -> "slip") is turned into ESC/POS
bytes and put in the print queue of the screen the challan came from (print_requests, file under
_print/jobs/<screen id>/). The screen's Sukhna Print app hands it to its Print Bridge, which sends ESC/POS to the
TVS slip printer (TSPL stickers go to the TSC). One slip per challan, never again by itself.

Built OFF: only screens named in direct-printers.json "_route"."slip_devices" get slips, so nothing changes for
a screen until the owner names it. WIP is not touched (FG queue only). PACT is not touched.
Installed by the update after ad52fa0 (the box needs robot_admin.py with fg_slip.py in FILES first).
"""
import json
import re
import time
import urllib.request

SITE = "https://opsdashboard.sukhnafoods.com"
JOBS_BUCKET = "fg-robot"
SLIP_SUFFIX = "-SLIP"   # print_requests.ref of a slip: never the challan's own ref (the sticker reprint reads that)
JOBS = "fg_print_jobs"
DIRECT_CONF = "_robot/fg/direct-printers.json"

ESC, GS = b"\x1b", b"\x1d"


def slip_devices(conf):
    """Pure, tested. The screens that get FG slips ("_route"."slip_devices")."""
    r = conf.get("_route") if isinstance(conf, dict) else None
    v = (r or {}).get("slip_devices") if isinstance(r, dict) else None
    return [str(x).strip() for x in v if str(x).strip()] if isinstance(v, list) else []


def slip_ref(ref):
    """Pure, tested."""
    return "%s%s" % (ref, SLIP_SUFFIX)


def escpos(lines):
    """Pure, tested. The site's slip lines [{text, bold, center, big}] -> ESC/POS bytes for an 80 mm printer, cut."""
    out = [ESC + b"@"]
    for ln in lines or []:
        if not isinstance(ln, dict):
            continue
        text = str(ln.get("text") or "").encode("ascii", "replace")
        out.append(ESC + b"a" + (b"\x01" if ln.get("center") else b"\x00"))
        out.append(ESC + b"E" + (b"\x01" if ln.get("bold") else b"\x00"))
        out.append(GS + b"!" + (b"\x11" if ln.get("big") else b"\x00"))
        out.append(text + b"\n")
    out.append(ESC + b"a\x00" + ESC + b"E\x00" + GS + b"!\x00")
    out.append(b"\n\n\n\n" + GS + b"V\x42\x00")
    return b"".join(out)


def job_row(device, ref, path, nbytes):
    """Pure, tested. The print_requests row of a slip."""
    return {"device_id": device, "kind": "fg", "ref": slip_ref(ref), "entry_id": None, "size": "big",
            "file_path": path, "bytes": int(nbytes), "copies": 1, "status": "queued"}


def entry_of(ref):
    m = re.fullmatch(r"DASH-FG-(\d+)", str(ref or ""))
    return int(m.group(1)) if m else None


def slip_data(entry_id, timeout=30):
    req = urllib.request.Request("%s/api/fg-print?entry_id=%d&file=data" % (SITE, entry_id),
                                 headers={"User-Agent": "sukhna-fg-robot"})
    return json.loads(urllib.request.urlopen(req, timeout=timeout).read().decode("utf-8"))


def queue_slip(W, ref, device, lines):
    """Uploads the slip file and adds its print_requests row. Raises on failure."""
    import jobs_sync as js
    data = escpos(lines)
    path = "_print/jobs/%s/%s-slip-%s.prn" % (device, re.sub(r"[^A-Za-z0-9_-]", "", ref), time.strftime("%Y%m%d-%H%M%S"))
    req = urllib.request.Request("%s/storage/v1/object/%s/%s" % (js.SB_URL, JOBS_BUCKET, path), data=data, method="POST",
                                 headers={"apikey": js.SB_KEY, "Authorization": "Bearer " + js.SB_KEY,
                                          "Content-Type": "application/octet-stream", "x-upsert": "true"})
    urllib.request.urlopen(req, timeout=40).read()
    W.sb("POST", "print_requests", job_row(device, ref, path, len(data)))
    return path, len(data)


def after_post(W, ref, row):
    """Called by fg_watch.after_run. A posted challan from a slip screen gets its slip once. Never raises."""
    try:
        if (row or {}).get("status") != "done" or not (row or {}).get("pact_doc"):
            return False
        devs = slip_devices(W.RA.get_json(DIRECT_CONF))
        if not devs:
            return False
        job = (W.sb("GET", "%s?select=device_id&ref=eq.%s" % (JOBS, ref)) or [{}])[0]
        device = str(job.get("device_id") or "")
        if device not in devs:
            return False
        if W.sb("GET", "print_requests?select=id&ref=eq.%s&status=neq.cancelled&limit=1" % slip_ref(ref)):
            return False   # already sent once
        d = slip_data(entry_of(ref))
        lines = d.get("slip") if isinstance(d, dict) else None
        if not (isinstance(d, dict) and d.get("posted") and lines):
            W.log("%s: FG slip not sent: the site has no slip for it yet (%s)" % (ref, (d or {}).get("problems")))
            return False
        path, n = queue_slip(W, ref, device, lines)
        W.log("%s: FG slip (%d bytes) put in the print queue of screen %s" % (ref, n, device[:8]))
        return True
    except Exception as e:
        try:
            W.log("%s: FG slip not sent: %r" % (ref, e))
        except Exception:
            pass
        return False


if __name__ == "__main__":
    # one-off test, nothing posted: python fg_slip.py --ref DASH-FG-589 --device <screen id>  (prints a slip there)
    import argparse
    import os
    import sys
    HERE = os.path.dirname(os.path.abspath(__file__))
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    sys.path.insert(0, HERE)
    import jobs_sync as js
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    ap.add_argument("--device", required=True)
    a = ap.parse_args()

    class _W:
        sb = staticmethod(js.sb)
        log = staticmethod(print)
    d = slip_data(entry_of(a.ref))
    print(queue_slip(_W, a.ref, a.device, d["slip"]))
