# -*- coding: utf-8 -*-
"""
A tiny stand-in for PACT, for OFFLINE testing of jobs_sync mapping. It serves a
canned /api/Common/GetCostCenterSummary response in the real PACT shape
({"Tables": [[ ...row objects... ]]}), so read_jobs_from_pact() can be exercised
end-to-end without ever touching the real PACT box.

The canned data deliberately includes the tricky cases the mapper must handle:
  * a date-folder GROUP row (IsGroup=True) that must be EXCLUDED
  * normal job rows under that group (order_code should resolve to the group code)
  * a day-first date string ("02/12/2026") that must parse to ISO 2026-12-02
  * a DUPLICATE NodeID that must be deduped
  * a row with a blank Code that must be skipped
  * a row with an unparseable date (production_date must come out None, not crash)

Nothing here imports jobs_sync, so it is safe to import from the test.
"""

import json
from http.server import BaseHTTPRequestHandler, HTTPServer
import threading

# Realistic-ish rows modelled on run-job-pmr.js's field use: Code, Name,
# ccAlpha49 (production date), NodeID, IsGroup, ParentNodeID, CreatedDate.
SAMPLE_TABLE = [
    # date-folder group (must be excluded from the cache)
    {"NodeID": 100, "Code": "02-12-2026", "Name": "02-12-2026", "IsGroup": True,
     "ParentNodeID": None, "ccAlpha49": "", "CreatedDate": 46358},
    # two jobs under that group
    {"NodeID": 201, "Code": "J-1001", "Name": "EGG WHITE (1 CRATE)", "IsGroup": False,
     "ParentNodeID": 100, "ccAlpha49": "02/12/2026", "CreatedDate": 46358},
    {"NodeID": 202, "Code": "J-1002", "Name": "PANEER (5 KG)", "IsGroup": False,
     "ParentNodeID": 100, "ccAlpha49": "02-12-2026", "CreatedDate": 46358},
    # duplicate NodeID of 201 -> must be deduped (kept once)
    {"NodeID": 201, "Code": "J-1001", "Name": "EGG WHITE (1 CRATE)", "IsGroup": False,
     "ParentNodeID": 100, "ccAlpha49": "02/12/2026", "CreatedDate": 46358},
    # blank code -> must be skipped
    {"NodeID": 203, "Code": "", "Name": "NO CODE ROW", "IsGroup": False,
     "ParentNodeID": 100, "ccAlpha49": "02/12/2026", "CreatedDate": 46358},
    # unparseable date -> production_date None, row still kept
    {"NodeID": 204, "Code": "J-1003", "Name": "CURD (2 KG)", "IsGroup": False,
     "ParentNodeID": 100, "ccAlpha49": "NA", "CreatedDate": 46358},
]

PAYLOAD = {"Tables": [SAMPLE_TABLE]}


class _Handler(BaseHTTPRequestHandler):
    def _send(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        # Any POST to the summary endpoint returns the canned grid.
        if "GetCostCenterSummary" in self.path:
            # drain the request body (ignored; the real call carries a WHERE blob)
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length:
                self.rfile.read(length)
            self._send(PAYLOAD)
        else:
            self._send({"error": "not found"}, 404)

    def do_GET(self):
        self._send(PAYLOAD)

    def log_message(self, *a):
        pass  # keep the test output clean


def start(host="127.0.0.1", port=0):
    """Start the fake PACT on an ephemeral port. Returns (server, base_url)."""
    srv = HTTPServer((host, port), _Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    base = "http://%s:%d" % (host, srv.server_port)
    return srv, base


if __name__ == "__main__":
    srv, base = start()
    print("fake PACT at", base + "/api/Common/GetCostCenterSummary")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        srv.shutdown()
