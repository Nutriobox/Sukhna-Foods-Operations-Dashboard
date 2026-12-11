# -*- coding: utf-8 -*-
"""Offline tests for wip_agent.py: queue claim / reconcile / no duplicates, with Supabase
and PACT stubbed. No PACT, no network.  Run:  python3 tests/test_wip_agent.py  (from pact-worker/)
"""
import urllib.parse
import os, sys, unittest, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, "no-such.env"))
os.environ.setdefault("JOBS_SYNC_LOG_DIR", os.path.join(HERE, "_logs"))

import jobs_sync as js
import wip_agent as wa


class FakeQueue:
    """Tiny PostgREST stand-in for wip_pact_queue (filters: id=eq, status=eq/lt on started_at)."""
    def __init__(self, rows, receipts=None):
        self.rows = {r["id"]: dict(r) for r in rows}
        self.receipts = receipts or []     # pact_wip_receipts rows (Punched WIP read from PACT)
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
                # Like PostgREST: a raw "+" in a query value is a space (the 2026-12-04 HTTP 400).
                assert "+" not in v, "unencoded '+' in query value: " + v
                op, val = v.split(".", 1)
                val = urllib.parse.unquote(val)
                cur = r.get(k)
                if op == "eq" and str(cur) != val: ok = False
                if op == "lt" and not (cur is not None and str(cur) < val): ok = False
                if op == "not" and val == "is.null" and cur is None: ok = False
                if op == "like" and not str(cur or "").startswith(val.rstrip("*")): ok = False
            if ok:
                out.append(r)
        return out

    def __call__(self, method, path, body=None, headers=None):
        self.calls.append((method, path, body))
        if path.startswith("pact_wip_receipts"):
            assert method == "GET", "robot must never write Punched WIP"
            b = int(path.split("batch_no=eq.")[1].split("&")[0])
            return [dict(r) for r in self.receipts if r["batch_no"] == b]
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
            raise self.fail if isinstance(self.fail, Exception) else RuntimeError(self.fail)
        doc = "RFP-%d" % (100 + len(self.created))
        self.created.append((row["ref"], row["qty"]))
        return doc

    def edit(self, doc, qty, row=None):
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
        os.environ["PACT_USER"], os.environ["PACT_PASS"] = "robot", "x"

    def tearDown(self):
        js.sb, wa.ARM_FILE = self._sb, self._arm
        self.tmp.cleanup()

    def arm(self):
        open(wa.ARM_FILE, "w").close()

    def run1(self, rows, pact, receipts=None, **kw):
        q = FakeQueue(rows, receipts)
        js.sb = q
        return q, wa.run_once(pact_factory=lambda: pact, **kw)

    def test_refuses_without_robot_login(self):
        os.environ["PACT_USER"] = ""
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

    def test_stale_processing_goes_to_failed_never_reposted(self):
        # The robot may have died after PACT saved the RFP: never post it again on its own.
        self.arm()
        p = FakePact()
        q, res = self.run1([row(1, status="processing", started_at="2000-01-01T00:00:00+00:00")], p)
        self.assertEqual((res, p.created), ("idle", []))
        self.assertEqual(q.rows[1]["status"], "failed")
        self.assertIn("check PACT", q.rows[1]["note"])

    def test_job_not_in_pact_pending_list_fails_for_manual_retry(self):
        self.arm()
        p = FakePact(fail=wa.NotPending("job not in PACT pending list"))
        q, res = self.run1([row(1), row(2)], p)
        self.assertEqual(res, "failed")
        self.assertEqual(q.rows[1]["status"], "failed")
        self.assertIn("press Retry", q.rows[1]["note"])
        # next run takes row 2; row 1 is not tried again by itself
        p2 = FakePact()
        js.sb = q
        self.assertEqual(wa.run_once(pact_factory=lambda: p2), "done")
        self.assertEqual(p2.created, [("DASH-WIP-12", 55)])
        self.assertEqual(q.rows[1]["status"], "failed")

    def test_dry_run_poster_result_changes_nothing(self):
        q, res = self.run1([row(1)], FakePact(fail=wa.DryRun("filled")))
        self.assertEqual(res, "dry")
        self.assertFalse([c for c in q.calls if c[0] == "PATCH"])

    def test_fresh_processing_is_left_alone(self):
        self.arm()
        p = FakePact()
        q, res = self.run1([row(1, status="processing", started_at=wa.iso())], p)
        self.assertEqual(res, "idle")
        self.assertEqual(q.rows[1]["status"], "processing")

    # Owner 2026-12-04 evening: a batch already entered by hand in PACT is NOT posted again;
    # the challan is linked to the hand-made RFP.
    def test_hand_rfp_on_batch_skips_challan(self):
        self.arm()
        p = FakePact()
        rec = [{"job_name": "Chole", "batch_no": 1, "entries": [{"doc": "RFP-26-27/10103", "qty": 97000}]}]
        q, res = self.run1([row(1, qty=800)], p, receipts=rec)
        self.assertEqual((res, p.created), ("done", []))
        self.assertEqual(q.rows[1]["pact_doc"], "RFP-26-27/10103")
        self.assertIn(wa.BY_HAND, q.rows[1]["note"])

    def test_older_hand_rfp_does_not_block_extra_challan(self):
        self.arm()
        p = FakePact()
        rec = [{"job_name": "Chole", "batch_no": 1, "entries": [
            {"doc": "RFP-26-27/10103", "qty": 97000, "seen": "2026-12-04T08:16:32+00:00"}]}]
        q, res = self.run1([row(1, qty=200, created_at="2026-12-04T13:46:16+00:00")], p, receipts=rec)
        self.assertEqual(p.created, [("DASH-WIP-11", 200)])

    def test_newer_hand_rfp_skips_challan(self):
        self.arm()
        p = FakePact()
        rec = [{"job_name": "Chole", "batch_no": 1, "entries": [
            {"doc": "RFP-26-27/10200", "qty": 200, "seen": "2026-12-04T14:16:00+00:00"}]}]
        q, res = self.run1([row(1, qty=200, created_at="2026-12-04T13:46:16+00:00")], p, receipts=rec)
        self.assertEqual((res, p.created), ("done", []))
        self.assertEqual(q.rows[1]["pact_doc"], "RFP-26-27/10200")

    def test_robot_own_rfp_on_batch_does_not_block(self):
        self.arm()
        p = FakePact()
        rec = [{"job_name": "Chole", "batch_no": 1, "entries": [{"doc": "RFP-100", "qty": 500}]}]
        q = FakeQueue([row(1, qty=500, status="done", pact_doc="RFP-100", note="saved as RFP-100"), row(2, qty=800)], rec)
        js.sb = q
        wa.run_once(pact_factory=lambda: p)
        self.assertEqual(p.created, [("DASH-WIP-12", 800)])

    def test_two_challans_same_batch_both_post(self):
        self.arm()
        p = FakePact()
        q = FakeQueue([row(1, qty=500), row(2, qty=800)], [])
        js.sb = q
        wa.run_once(pact_factory=lambda: p)
        wa.run_once(pact_factory=lambda: p)
        self.assertEqual(p.created, [("DASH-WIP-11", 500), ("DASH-WIP-12", 800)])

    def test_dry_run_posts_nothing_even_with_hand_rfp(self):
        p = FakePact(fail=wa.DryRun("form filled, nothing posted"))
        rec = [{"job_name": "Chole", "batch_no": 1, "entries": [{"doc": "10102", "qty": 55}]}]
        q, res = self.run1([row(1)], p, receipts=rec)
        self.assertEqual((res, p.created), ("dry", []))
        self.assertFalse([c for c in q.calls if c[0] == "PATCH"])

    # Owner 2026-12-05 "Manual Retry Only": no MaterialCost -> Failed at once (no waiting, no
    # automatic retry); the person posts the material issue and presses Retry.
    def test_no_material_cost_fails_for_manual_retry(self):
        self.arm()
        p = FakePact(fail=wa.NotPending(wa.MATERIAL_NOTE))
        q, res = self.run1([row(1)], p)
        self.assertEqual(res, "failed")
        self.assertEqual(q.rows[1]["status"], "failed")
        self.assertIn("press Retry", q.rows[1]["note"])
        self.assertIsNone(wa.next_pending())          # never picked again by itself

    def test_old_waiting_rows_become_failed(self):
        self.arm()
        p = FakePact()
        q, res = self.run1([row(1, note="waiting: " + wa.MATERIAL_NOTE)], p)
        self.assertEqual(q.rows[1]["status"], "failed")
        self.assertIn("post the material issue", q.rows[1]["note"])
        self.assertEqual(p.created, [])


class HandoverTest(unittest.TestCase):
    """2026-12-11 (fg-desktop/WIP-ROBOT-PLAN.md): wip_robot_settings.poster decides which robot posts."""
    def setUp(self):
        self._sb, self._arm = js.sb, wa.ARM_FILE
        self.tmp = tempfile.TemporaryDirectory()
        wa.ARM_FILE = os.path.join(self.tmp.name, "ARM_WIP")
        open(wa.ARM_FILE, "w").close()
        os.environ["PACT_USER"], os.environ["PACT_PASS"] = "robot", "x"

    def tearDown(self):
        js.sb, wa.ARM_FILE = self._sb, self._arm
        self.tmp.cleanup()

    def test_poster_of(self):
        self.assertEqual(wa.poster_of([{"id": 1, "show_window": False}]), "office")   # SQL not run yet
        self.assertEqual(wa.poster_of([]), "office")
        self.assertEqual(wa.poster_of([{"poster": "aws"}]), "aws")
        self.assertEqual(wa.poster_of([{"poster": " Office "}]), "office")
        self.assertIsNone(wa.poster_of(None))

    def queue(self, poster):
        q = FakeQueue([row(1)])
        def sb(method, path, body=None, headers=None):
            if path.startswith("wip_robot_settings"):
                if poster == "error":
                    raise RuntimeError("network")
                return [{"id": 1, "show_window": False, "poster": poster}]
            return q(method, path, body, headers)
        js.sb = sb
        return q

    def test_aws_poster_office_robot_idle_touches_nothing(self):
        for poster in ("aws", "error"):
            q, p = self.queue(poster), FakePact()
            self.assertEqual(wa.run_once(pact_factory=lambda: p), "idle")
            self.assertEqual(q.calls, [])
            self.assertEqual((q.rows[1]["status"], p.created), ("pending", []))

    def test_office_poster_posts(self):
        q, p = self.queue("office"), FakePact()
        self.assertEqual(wa.run_once(pact_factory=lambda: p), "done")
        self.assertEqual(q.rows[1]["status"], "done")


class ChromeOnDemandTest(unittest.TestCase):
    """2026-12-05 rows 15 + 19: the robot Chrome quit by itself seconds after opening."""

    def setUp(self):
        self.saved = (wa.chrome_up, wa.open_chrome, wa.PactWip._run1, wa.log)
        wa.log = lambda *a: None

    def tearDown(self):
        wa.chrome_up, wa.open_chrome, wa.PactWip._run1, wa.log = self.saved

    def test_chrome_lost_before_login_runs_once_more(self):
        calls, opened = [], []
        def run1(self_, row, edit_doc=None, qty=None):
            calls.append(1)
            if len(calls) == 1:
                raise wa.ChromeGone("connect ECONNREFUSED 127.0.0.1:9222")
            return "RFP-26-27/1"
        wa.PactWip._run1, wa.open_chrome = run1, lambda: opened.append(1)
        self.assertEqual(wa.PactWip(False).create({"ref": "R"}), "RFP-26-27/1")
        self.assertEqual((len(calls), len(opened)), (2, 1))

    def test_chrome_lost_twice_fails_without_third_try(self):
        calls = []
        def run1(self_, row, edit_doc=None, qty=None):
            calls.append(1)
            raise wa.ChromeGone("Target page, context or browser has been closed")
        wa.PactWip._run1, wa.open_chrome = run1, lambda: None
        with self.assertRaises(RuntimeError) as cm:
            wa.PactWip(False).create({"ref": "R"})
        self.assertIn("nothing saved", str(cm.exception))
        self.assertEqual(len(calls), 2)

    def test_other_errors_are_not_retried(self):
        calls = []
        def run1(self_, row, edit_doc=None, qty=None):
            calls.append(1)
            raise RuntimeError("line rate still 0")
        wa.PactWip._run1, wa.open_chrome = run1, lambda: None
        with self.assertRaises(RuntimeError):
            wa.PactWip(False).create({"ref": "R"})
        self.assertEqual(len(calls), 1)

    def test_chrome_gone_only_for_connection_errors(self):
        self.assertTrue(wa.chrome_gone_error("browserType.connectOverCDP: connect ECONNREFUSED 127.0.0.1:9222"))
        self.assertTrue(wa.chrome_gone_error("page.goto: Target page, context or browser has been closed"))
        self.assertFalse(wa.chrome_gone_error("RFP 26-27/10161 is not this challan's voucher"))

    def test_open_chrome_relaunches_when_it_quits_right_away(self):
        import subprocess
        ups = iter([False, True, False, True, True])   # start, up, gone after 5 s, up again, still up
        wa.chrome_up = lambda: next(ups)
        launched, orig = [], subprocess.Popen
        subprocess.Popen = lambda *a, **k: launched.append(a)
        try:
            wa.open_chrome(sleep=lambda s: None)
        finally:
            subprocess.Popen = orig
        self.assertEqual(len(launched), 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
