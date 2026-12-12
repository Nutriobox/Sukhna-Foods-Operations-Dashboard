"""Offline tests for sp_desktop.py (Secondary Packing robot on the Lightsail box). No PACT, no network."""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, "no-such.env"))

import sp_desktop as S


def row(**kw):
    r = {"id": 3, "ref": "DASH-SP-30", "kind": "sp", "job_name": "Aloo Samosa Carton - 1", "batch": 1, "qty": 12,
         "production_date": "2026-12-12", "status": "pending", "attempts": 0}
    r.update(kw)
    return r


class Pure(unittest.TestCase):
    def test_ref_only_sp(self):
        self.assertEqual(S.valid_ref(" DASH-SP-12 "), "DASH-SP-12")
        for bad in ("DASH-FG-12", "DASH-WIP-1", "DASH-SP-", "DASH-SP-1x", "x", None):
            with self.assertRaises(S.Stop):
                S.valid_ref(bad)

    def test_row(self):
        self.assertEqual(S.valid_row(row())["ref"], "DASH-SP-30")
        for bad in (dict(job_name=" "), dict(batch=0), dict(batch=True), dict(batch=100), dict(qty=0), dict(qty="x"),
                    dict(production_date="12/12/2026"), dict(ref="DASH-FG-1"), dict(kind="fg")):
            with self.assertRaises(S.Stop):
                S.valid_row(row(**bad))
        with self.assertRaises(S.Stop):
            S.valid_row(None)

    def test_form(self):
        self.assertEqual(S.form_of("")[0], "fg")
        self.assertEqual(S.form_of(None)[1]["title"], "FG Receipt from Production")
        self.assertEqual(S.form_of(" WIP\n")[1]["title"], "Receipts From Production - WIP")
        with self.assertRaises(S.Stop):
            S.form_of("mr")
        k, f = S.form_of("fg")
        f["title"] = "x"                       # a copy: the table is never changed
        self.assertEqual(S.FORMS["fg"]["title"], "FG Receipt from Production")

    def test_narration(self):
        self.assertEqual(S.narration_text("DASH-SP-30"), "Entered by AI - DASH-SP-30")
        with self.assertRaises(S.Stop):
            S.narration_text("DASH-FG-30")

    def test_save_refusal_order(self):
        self.assertEqual(S.save_refusal(False, True, "pending"), S.NOT_READY)   # locked wins over everything
        self.assertIn("not armed", S.save_refusal(True, False, "pending"))
        self.assertIn("not pending", S.save_refusal(True, True, "done"))
        self.assertIsNone(S.save_refusal(True, True, "pending"))

    def test_save_is_locked(self):
        self.assertFalse(S.SAVE_READY)   # unlocked only with the owner's PACT steps + a watched post

    def test_stage_pick_never_guesses(self):
        one = {"Stage 1": [["FG0061", "Spinach Corn Kebab"]]}
        self.assertEqual(S.pick_sp_stage(one), "Stage 1")
        self.assertEqual(S.SEEN, one)
        self.assertEqual(S.pick_sp_stage({"Stage 1": [], "Stage 2": [["FG0061"]]}), "Stage 2")
        for unclear in ({"Stage 1": [["WP0075"]], "Stage 2": [["FG0061"]]},      # two stages with an item
                        {"Stage 1": [["WP0075"], ["RM0393"]]},                    # two items
                        {"Stage 1": []}, {}, None):
            with self.assertRaises(S.Stop) as c:
                S.pick_sp_stage(unclear)
            self.assertIn("nothing ticked", str(c.exception))
            self.assertIn("nothing saved", str(c.exception))
        with self.assertRaises(S.Stop) as c:
            S.pick_sp_stage({"Stage 1": [["WP0075"]], "Stage 2": [["FG0061"], ["RM0393"]]})
        self.assertIn("Stage 1: WP0075 | Stage 2: FG0061, RM0393", str(c.exception))

    def test_stage_summary(self):
        self.assertEqual(S.stage_summary({"Stage 1": []}), "Stage 1: no items")
        self.assertEqual(S.stage_summary({}), "no stages")

    def test_report_path(self):
        self.assertEqual(S.report_path("DASH-SP-30", "20261212-101500"), "_robot/sp/runs/DASH-SP-30-20261212-101500")
        with self.assertRaises(S.Stop):
            S.report_path("DASH-WIP-30", "1")


class Runs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = (S.HERE, S.queue, S.run_pact, S.upload_run, S.ARM_FILE)
        S.HERE = self.tmp.name
        S.upload_run = lambda *a, **k: None
        self.calls = []

        class JS:
            def sb(js, method, path, body=None):
                self.calls.append((method, path))
                return [row()] if "DASH-SP-30" in path else []
        S.queue = lambda: JS()

    def tearDown(self):
        S.HERE, S.queue, S.run_pact, S.upload_run, S.ARM_FILE = self.old
        self.tmp.cleanup()

    def run_main(self, argv):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = S.main(argv)
        return code, json.loads(buf.getvalue().strip().splitlines()[-1])

    def test_save_run_touches_nothing(self):
        S.ARM_FILE = os.path.join(self.tmp.name, "ARM_SP_DESKTOP")
        open(S.ARM_FILE, "w").close()                       # even armed
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened by a locked save run")
        code, res = self.run_main(["--ref", "DASH-SP-30", "--save"])
        self.assertEqual(code, 1)
        self.assertTrue(res["not_ready"])
        self.assertFalse(res["saved"])
        self.assertEqual(self.calls, [])                    # queue not read, nothing claimed

    def test_test_run_reads_the_row_and_changes_nothing(self):
        seen = {}

        def fake(r, out_dir, log):
            seen["row"] = r
            return {"ok": True, "status": "checked", "note": "test run: ok"}
        S.run_pact = fake
        code, res = self.run_main(["--ref", "DASH-SP-30"])
        self.assertEqual(code, 0)
        self.assertEqual(res["mode"], "check")
        self.assertFalse(res["saved"])
        self.assertEqual(seen["row"]["job_name"], "Aloo Samosa Carton - 1")
        self.assertTrue(all(m == "GET" for m, _ in self.calls))   # the queue is only read
        self.assertTrue(all("sp_pact_queue" in p for _, p in self.calls))

    def test_test_run_stop_keeps_what_pact_offered(self):
        def fake(r, out_dir, log):
            e = S.Stop("Link Info read, nothing ticked: PACT offers Stage 1: A | Stage 2: B")
            e.res = {"by_stage": {"Stage 1": [["A"]], "Stage 2": [["B"]]}}
            raise e
        S.run_pact = fake
        code, res = self.run_main(["--ref", "DASH-SP-30"])
        self.assertEqual(code, 1)
        self.assertIn("nothing ticked", res["note"])
        self.assertEqual(res["by_stage"]["Stage 2"], [["B"]])

    def test_unknown_or_foreign_ref(self):
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened")
        code, res = self.run_main(["--ref", "DASH-SP-999"])
        self.assertEqual(code, 1)
        self.assertIn("0 found", res["error"])
        code, res = self.run_main(["--ref", "DASH-FG-30"])
        self.assertIn("bad Secondary Packing challan ref", res["error"])


if __name__ == "__main__":
    unittest.main()
