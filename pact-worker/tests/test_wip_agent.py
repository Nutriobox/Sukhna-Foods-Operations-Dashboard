# -*- coding: utf-8 -*-
"""Offline tests for wip_agent.py: queue claim / reconcile / no duplicates, with Supabase
and PACT stubbed. No PACT, no network.  Run:  python3 tests/test_wip_agent.py  (from pact-worker/)
"""
import os, sys, unittest, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, "no-such.env"))
os.environ.setdefault("JOBS_SYNC_LOG_DIR", os.path.join(HERE, "_logs"))

import jobs_sync as js
import wip_agent as wa


class FakeQueue:
    """Tiny PostgREST stand-in for wip_pact_queue (filters: id=eq, status=eq/lt on started_at)."""
    def __init__(self, rows):
        self.rows = {r["id"]: dict(r) for r in rows}
        self.calls = []

    def _match(self, path):
        q = path.split("?", 1)[1] if "?" in path else ""
        out = []
        for r in sorted(self.rows.values(), key=lambda r: r["id"]):
            ok = True
            for part in q.split("&"):
                if "=" not in part:
                    continue
                k, v = part.split("=", 1)
                if k in ("select", "order", "limit"):
                    continue
                op, val = v.split(".", 1)
                cur = r.get(k)
                if op == "eq" and str(cur) != val: ok = False
                if op == "lt" and not (cur is not None and str(cur) < val): ok = False
            if ok:
                out.append(r)
        return out

    def __call__(self, method, path, body=None, headers=None):
        self.calls.append((method, path, body))
        m = self._match(path)
        if method == "GET":
            return [dict(r) for r in (m[:1] if "limit=1" in path else m)]
        if method == "PATCH":
            for r in m:
                r.update(body)
            return [dict(r) for r in m]
        raise AssertionError(method)


class FakePact:
    def __init__(self, existing=None, fail=None):
        self.existing = existing or {}     # ref -> {"doc", "qty"}
        self.fail, self.created, self.edited, self.closed = fail, [], [], False
        self.page = None

    def find_by_ref(self, ref):
        return self.existing.get(ref)

    def create(self, row):
        if self.fail:
            raise RuntimeError(self.fail)
        doc = "RFP-%d" % (100 + len(self.created))
        self.created.append((row["ref"], row["qty"]))
        return doc

    def edit(self, doc, qty):
        self.edited.append((doc, qty))

    def close(self):
        self.closed = True


def row(i, **kw):
    r = {"id": i, "entry_id": 10 + i, "ref": "DASH-WIP-%d" % (10 + i), "job_key": "J1", "job_name": "Chole",
         "batch": 1, "qty": 55, "status": "pending", "pact_doc": None, "pact_qty": None, "attempts": 0,
         "started_at": None}
    r.update(kw)
    return r


class WipAgentTest(unittest.TestCase):
    def setUp(self):
        self._sb, self._arm = js.sb, wa.ARM_FILE
        self.tmp = tempfile.TemporaryDirectory()
        wa.ARM_FILE = os.path.join(self.tmp.name, "ARM_WIP")
        os.environ["PACT_WIP_USER"], os.environ["PACT_WIP_PASS"] = "robot", "x"

    def tearDown(self):
        js.sb, wa.ARM_FILE = self._sb, self._arm
        self.tmp.cleanup()

    def arm(self):
        open(wa.ARM_FILE, "w").close()

    def run1(self, rows, pact, **kw):
        q = FakeQueue(rows)
        js.sb = q
        return q, wa.run_once(pact_factory=lambda: pact, **kw)

    def test_refuses_without_robot_login(self):
        os.environ["PACT_WIP_USER"] = ""
        with self.assertRaises(SystemExit):
            self.run1([row(1)], FakePact())

    def test_dry_run_never_changes_queue(self):
        p = FakePact()
        q, res = self.run1([row(1)], p)
        self.assertEqual(res, "dry")
        self.assertFalse([c for c in q.calls if c[0] == "PATCH"])
        self.assertEqual(q.rows[1]["status"], "pending")

    def test_armed_creates_and_marks_done(self):
        self.arm()
        p = FakePact()
        q, res = self.run1([row(1)], p)
        self.assertEqual(res, "done")
        self.assertEqual(p.created, [("DASH-WIP-11", 55)])
        r = q.rows[1]
        self.assertEqual((r["status"], r["pact_doc"], r["pact_qty"], r["attempts"]), ("done", "RFP-100", 55.0, 1))
        self.assertTrue(p.closed)

    def test_retry_finds_existing_voucher_no_duplicate(self):
        self.arm()
        p = FakePact(existing={"DASH-WIP-11": {"doc": "RFP-7", "qty": 55}})
        q, res = self.run1([row(1, attempts=1, note="retry requested")], p)
        self.assertEqual(p.created, [])
        self.assertEqual(p.edited, [])
        self.assertEqual((q.rows[1]["status"], q.rows[1]["pact_doc"]), ("done", "RFP-7"))

    def test_saved_with_other_qty_is_edited_not_recreated(self):
        self.arm()
        p = FakePact(existing={"DASH-WIP-11": {"doc": "RFP-7", "qty": 50}})
        q, _ = self.run1([row(1)], p)
        self.assertEqual((p.created, p.edited), ([], [("RFP-7", 55.0)]))

    def test_update_edits_known_doc(self):
        self.arm()
        p = FakePact()
        q, _ = self.run1([row(1, qty=60, pact_doc="RFP-7", pact_qty=55)], p)
        self.assertEqual((p.created, p.edited), ([], [("RFP-7", 60.0)]))
        self.assertEqual((q.rows[1]["status"], q.rows[1]["pact_qty"]), ("done", 60.0))

    def test_failure_marks_failed_with_note(self):
        self.arm()
        q, res = self.run1([row(1)], FakePact(fail="Batch not found"))
        self.assertEqual(res, "failed")
        self.assertEqual(q.rows[1]["status"], "failed")
        self.assertIn("Batch not found", q.rows[1]["note"])

    def test_one_row_per_run_oldest_first(self):
        self.arm()
        p = FakePact()
        q, _ = self.run1([row(2), row(1)], p)
        self.assertEqual((q.rows[1]["status"], q.rows[2]["status"]), ("done", "pending"))

    def test_lost_claim_does_nothing(self):
        self.arm()
        q = FakeQueue([row(1)])
        orig = q.__call__
        def sb(method, path, body=None, headers=None):
            if method == "PATCH" and "status=eq.pending" in path and "id=eq.1" in path:
                q.rows[1]["status"] = "processing"     # another robot took it first
            return orig(method, path, body, headers)
        js.sb = sb
        p = FakePact()
        self.assertEqual(wa.run_once(pact_factory=lambda: p), "lost")
        self.assertEqual(p.created, [])

    def test_stale_processing_goes_back_and_is_reconciled(self):
        self.arm()
        p = FakePact(existing={"DASH-WIP-11": {"doc": "RFP-9", "qty": 55}})
        q, _ = self.run1([row(1, status="processing", started_at="2000-01-01T00:00:00+00:00")], p)
        self.assertEqual(p.created, [])
        self.assertEqual((q.rows[1]["status"], q.rows[1]["pact_doc"]), ("done", "RFP-9"))

    def test_fresh_processing_is_left_alone(self):
        self.arm()
        p = FakePact()
        q, res = self.run1([row(1, status="processing", started_at=wa.iso())], p)
        self.assertEqual(res, "idle")
        self.assertEqual(q.rows[1]["status"], "processing")


if __name__ == "__main__":
    unittest.main(verbosity=2)
