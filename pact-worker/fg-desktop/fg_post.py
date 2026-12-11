"""FG poster that talks to PACT's own web service directly, as the PACT desktop app does
(owner 2026-12-09: FG entry faster than staff, target <= 1.3 min; desktop OCR robot ~2m45s).

TEST MODE ONLY (this step). It never saves anything in PACT:
  * Only read operations are allowed (READ_OPS). Any other operation name raises before a byte is
    sent: Set, SetWithDataSet, ExecuteScript, CreateDatabase, BulkInsertData, ... are refused.
  * It only READS the FG queue (fg_pact_queue) and pact_fg_receipts; it never claims a row.
  * It prints the save payload it WOULD send (built from the recorded hand entry) and the timings.

Endpoint (seen in fg97.pcapng): plain SOAP, wsHttpBinding, security None:
  http://140.245.255.130:8443/PACTRevenUServiceALLSURE/PactWebService.svc
Each call is an operation (Get, GetDataSet, ...) carrying a stored-procedure name + values.

The exact SOAP envelopes are NOT guessed: they come from a templates file made from a recording
(TEMPLATES, default C:\\pact-fg\\capture\\fg-templates.json):
  {"endpoint": "...", "headers": {"Content-Type": "..."},
   "ops": {"Get": {"action": "...", "envelope": "<s:Envelope ... {{SP}} ... {{ARGS}} ...>"}},
   "args_join": " ", "session": {"<placeholder>": "<env var name holding the value>"}}
Session/login values are read from environment variables named in the file and are never printed.

Run:  python fg_post.py --ref DASH-FG-97
Output: one JSON line (masked) with the read results, the save plan and the timings.
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.request
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
for p in (HERE, os.path.dirname(HERE)):
    if p not in sys.path:
        sys.path.insert(0, p)

ENDPOINT = "http://140.245.255.130:8443/PACTRevenUServiceALLSURE/PactWebService.svc"
TEMPLATES = os.environ.get("FG_POST_TEMPLATES", r"C:\pact-fg\capture\fg-templates.json")
READ_OPS = {"Get", "GetDataSet", "GetWithReturnValue"}
WRITE_SP = re.compile(r"^sp[A-Z]{2,6}_(Set|Save|Insert|Update|Delete|Post|Create)", re.I)
FG_DOC_TYPE = 41043          # FG Receipt from Production
TARGET_S = 78.0              # 1.3 minutes


class Stop(Exception):
    pass


def mask(s):
    """Pure. Hide anything that looks like a login, password, token or session value."""
    s = str(s)
    s = re.sub(r"(?i)(<[^>]*(pass|pwd|token|session|login|user)[^>]*>)[^<]*(</)", r"\1***\3", s)
    s = re.sub(r"(?i)((?:pass|pwd|token|session)\w*\s*[=:]\s*)\S+", r"\1***", s)
    return s


def guard(op, sp):
    """Pure. Test mode: only read operations, and never a write-looking stored procedure."""
    if op not in READ_OPS:
        raise Stop("refused: operation %s is not a read (test mode)" % op)
    if WRITE_SP.match(sp or ""):
        raise Stop("refused: stored procedure %s looks like a write (test mode)" % sp)


class Pact:
    def __init__(self, templates):
        self.t = templates
        self.url = templates.get("endpoint") or ENDPOINT
        self.calls = []

    def call(self, op, sp, *args):
        guard(op, sp)
        tpl = (self.t.get("ops") or {}).get(op)
        if not tpl:
            raise Stop("no recorded envelope for %s in %s" % (op, TEMPLATES))
        body = tpl["envelope"].replace("{{SP}}", escape(sp)).replace(
            "{{ARGS}}", escape(self.t.get("args_join", " ").join(str(a) for a in args)))
        for ph, env in (self.t.get("session") or {}).items():
            val = os.environ.get(env)
            if val is None:
                raise Stop("session value %s not set (env %s)" % (ph, env))
            body = body.replace(ph, escape(val))
        headers = dict(self.t.get("headers") or {})
        if tpl.get("action"):
            headers["SOAPAction"] = tpl["action"]
        req = urllib.request.Request(self.url, data=body.encode("utf-8"), headers=headers, method="POST")
        t0 = time.perf_counter()
        with urllib.request.urlopen(req, timeout=60) as r:
            out = r.read().decode("utf-8", "replace")
        ms = round((time.perf_counter() - t0) * 1000)
        self.calls.append({"op": op, "sp": sp, "args": [str(a) for a in args], "ms": ms, "bytes": len(out)})
        return out


def queue_row(ref):
    os.environ["WIP_KIND"] = "fg"
    os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, ".env.local"))
    import wip_agent as A
    if not A.FG or A.QUEUE != "fg_pact_queue":
        raise Stop("wip_agent is not in FG mode")
    rows = A.js.sb("GET", "fg_pact_queue?select=*&ref=eq.%s" % ref) or []
    if len(rows) != 1:
        raise Stop("queue row %s: %d found" % (ref, len(rows)))
    return A, rows[0]


def read_plan(row):
    """Ordered READ calls for one FG entry. Filled from the hand2 recording (TODO: confirm
    parameters there); the first ones are the calls seen in fg97.pcapng."""
    return [
        ("Get", "spDOC_GetDocumentPrefix", [9, FG_DOC_TYPE, 12, 10080, 519, 1]),
        ("Get", "spDOC_GetCurrentCodeNumber", []),       # TODO params from hand2
        ("Get", "spDOC_GetjobDetails", []),              # pending jobs (4.1 s in fg97)
        ("Get", "spDOC_GetLinkDetails", []),             # TODO params from hand2
        ("Get", "spDOC_GetLinkReferenceData", []),       # TODO params from hand2
        ("Get", "spDOC_GetProductTypeDetails", []),      # TODO params from hand2
    ]


def lot_create_args(lot_no, mfg, exp, product_id, user="carahul"):
    """spINV_SetQucikBatch via op Set: the ONLY write PACT sent for 'Save & Add' in the lot window
    (hand2 recording 2026-12-09, Aloo Tikki A003755, lot FNO628/09122601, product id 51719).
    24 values in this order and type; dates as DD/Mon/YYYY. The lot Quantity is NOT in this call
    (it goes with the receipt itself). The lot window's own Save sent nothing to the server."""
    return [
        ("long", 0), ("boolean", False), ("string", lot_no), ("string", mfg), ("string", exp),
        ("int", 0), ("int", 0), ("int", 0), ("long", product_id), ("string", "1/JAN/1900"),
        ("int", 0), ("boolean", False), ("string", ""), ("string", ""),
        ("string", "CCNID9='21',CCNID2='12',"), ("string", ""), ("string", ""), ("long", 0),
        ("string", "admin"), ("string", ""), ("string", user), ("int", 10080), ("int", 519), ("int", 1),
    ]


def save_plan(row):
    """The save calls it WOULD send (never sent here)."""
    return [
        {"step": "lot create (Save & Add)", "op": "Set", "sp": "spINV_SetQucikBatch",
         "status": "known from hand2 (see lot_create_args); product id lookup still TODO"},
        {"step": "lot window Save", "status": "no server call (client side only)"},
        {"step": "receipt save + post", "status": "not yet known: hand2 Post was refused by PACT "
         "('Issue voucher posting process has not been completed') before any save was sent; "
         "needs one recorded Post on a job whose material issue is posted"},
    ]


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    a = ap.parse_args(argv)
    t0 = time.perf_counter()
    res = {"ok": False, "mode": "test", "ref": a.ref, "saved": False}
    timing = {}
    try:
        A, row = queue_row(a.ref)
        timing["queue_s"] = round(time.perf_counter() - t0, 2)
        res["row"] = {k: row.get(k) for k in ("ref", "job_name", "batch", "qty", "production_date", "status", "pact_doc")}
        if row.get("pact_doc"):
            raise Stop("already has PACT doc %s" % row["pact_doc"])
        t1 = time.perf_counter()
        manual = A.hand_entered(row)
        timing["dup_check_s"] = round(time.perf_counter() - t1, 2)
        if manual:
            raise Stop("%s in PACT as %s; nothing to do" % (A.BY_HAND, ", ".join(manual)))
        if not os.path.exists(TEMPLATES):
            raise Stop("templates file %s missing (make it from the hand2 recording)" % TEMPLATES)
        pact = Pact(json.load(open(TEMPLATES, encoding="utf-8")))
        t2 = time.perf_counter()
        for op, sp, args in read_plan(row):
            pact.call(op, sp, *args)
        timing["pact_reads_s"] = round(time.perf_counter() - t2, 2)
        res["calls"] = pact.calls
        res["would_save"] = save_plan(row)
        res["ok"] = True
    except Stop as e:
        res["error"] = str(e)
    timing["total_s"] = round(time.perf_counter() - t0, 2)
    timing["target_s"] = TARGET_S
    res["timing"] = timing
    print(mask(json.dumps(res, default=str)))
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
