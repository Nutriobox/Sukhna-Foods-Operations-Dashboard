"""Offline tests for wip_desktop.py (WIP robot on the Lightsail box). No PACT, no network."""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(1, os.path.dirname(HERE))   # repo: wip_agent.py / jobs_sync.py live one folder up
os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, "no-such.env"))

import wip_desktop as W


def row(**kw):
    r = {"id": 7, "ref": "DASH-WIP-70", "job_name": "Chilli Lime Batch - 1", "batch": 1, "qty": 500,
         "production_date": "2026-12-11", "status": "pending", "attempts": 0}
    r.update(kw)
    return r


class Pure(unittest.TestCase):
    def test_ref(self):
        self.assertEqual(W.valid_ref(" DASH-WIP-12 "), "DASH-WIP-12")
        for bad in ("DASH-FG-12", "DASH-SP-1", "DASH-WIP-", "x", None):
            with self.assertRaises(W.Stop):
                W.valid_ref(bad)

    def test_row(self):
        self.assertIs(W.valid_row(row())["ref"], "DASH-WIP-70")
        for bad in (dict(job_name=" "), dict(batch=0), dict(batch=True), dict(qty=0), dict(qty="x"),
                    dict(production_date="11/12/2026"), dict(ref="DASH-FG-1")):
            with self.assertRaises(W.Stop):
                W.valid_row(row(**bad))

    def test_lot_dates_six_days(self):
        self.assertEqual(W.lot_dates("2026-12-11"), ("11/12/2026", "17/12/2026"))
        self.assertEqual(W.lot_dates("2026-12-28"), ("28/12/2026", "03/01/2027"))   # over the year end
        with self.assertRaises(W.Stop):
            W.lot_dates("")

    def test_narration_same_as_office(self):
        self.assertEqual(W.narration_text("DASH-WIP-5"), "Entered by AI - DASH-WIP-5")

    def test_save_refusal(self):
        self.assertEqual(W.save_refusal(True, "aws", False, "pending"), W.NOT_READY)
        self.assertIn("not armed", W.save_refusal(False, "aws", True, "pending"))
        self.assertIn("office robot", W.save_refusal(True, "office", True, "pending"))
        self.assertIn("?", W.save_refusal(True, None, True, "pending"))         # switch unreadable
        self.assertIn("not pending", W.save_refusal(True, "aws", True, "done"))
        self.assertIsNone(W.save_refusal(True, "aws", True, "pending"))

    def test_failure_note(self):
        self.assertEqual(W.failure_note("x", []), "x")
        self.assertEqual(W.failure_note("x", ["lot 61"]), "lot 61 written in PACT, RFP NOT posted: x")
        self.assertEqual(W.failure_note("x", ["lot 61", "post"]), "POSTED? check PACT: x")
        self.assertEqual(W.failure_note("POSTED? y", ["post"]), "POSTED? y")


class FakeAgent:
    """wip_agent stand-in: records claims / finishes; the real process() rules are tested in tests/test_wip_agent.py."""
    FG, QUEUE = False, "wip_pact_queue"

    def __init__(self, r, poster="aws"):
        self.r, self.poster, self.claims, self.finished = r, poster, [], []
        agent = self

        class JS:
            @staticmethod
            def sb(method, path, body=None, headers=None):
                assert method == "GET", "only claim/finish may write"
                if path.startswith("wip_robot_settings"):
                    return [{"id": 1, "poster": agent.poster}]
                return [dict(agent.r)]
        self.js = JS

    poster_of = staticmethod(lambda rows: rows[0]["poster"])

    def claim(self, r, by=None):
        self.claims.append(by)
        return dict(r, status="processing")

    def process(self, held, pact):
        return ("done", "saved as RFP-26-27/1", "RFP-26-27/1", float(held["qty"]))

    def finish(self, held, status, note, doc=None, qty=None):
        self.finished.append((status, note, doc))

    manual_note = staticmethod(lambda r: "%s: check PACT, then press Retry" % r)


class Runs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = (W.agent, W.ARM_FILE, W.SCREENS_READY, W.HERE)
        W.HERE = self.tmp.name
        W.ARM_FILE = os.path.join(self.tmp.name, "ARM_WIP_DESKTOP")

    def tearDown(self):
        W.agent, W.ARM_FILE, W.SCREENS_READY, W.HERE = self.saved
        self.tmp.cleanup()

    def run_save(self, fake, armed=True, ready=True):
        W.agent = lambda: fake
        W.SCREENS_READY = ready
        if armed:
            open(W.ARM_FILE, "w").close()
        elif os.path.exists(W.ARM_FILE):
            os.remove(W.ARM_FILE)
        out = io.StringIO()
        with redirect_stdout(out):
            rc = W.save_main(fake.r["ref"])
        return rc, json.loads(out.getvalue().strip().splitlines()[-1])

    def test_not_ready_claims_nothing(self):
        fake = FakeAgent(row())
        rc, res = self.run_save(fake, ready=False)
        self.assertEqual((rc, res["not_ready"], fake.claims, fake.finished), (1, True, [], []))

    def test_office_poster_or_no_arm_claims_nothing(self):
        for fake, armed in ((FakeAgent(row(), poster="office"), True), (FakeAgent(row()), False)):
            rc, res = self.run_save(fake, armed=armed)
            self.assertEqual((rc, fake.claims, fake.finished), (1, [], []))
            self.assertFalse(res.get("not_ready"))

    def test_save_claims_as_aws_and_finishes(self):
        fake = FakeAgent(row())
        rc, res = self.run_save(fake)
        self.assertEqual((rc, fake.claims), (0, ["aws"]))
        self.assertEqual(fake.finished, [("done", "saved as RFP-26-27/1 (desktop robot)", "RFP-26-27/1")])

    def test_screen_stop_fails_row_with_reason(self):
        fake = FakeAgent(row())
        fake.process = lambda held, pact: pact.create(held)   # run_pact stops (screens not built)
        W.SCREENS_READY = True
        rc, res = self.run_save(fake)
        self.assertEqual(rc, 1)
        self.assertEqual(fake.finished[0][0], "failed")
        self.assertIn("check PACT, then press Retry", fake.finished[0][1])

    def test_edit_after_post_is_by_hand(self):
        with self.assertRaises(W.Stop) as c:
            W.DesktopPact("", print).edit("RFP-26-27/9", 600, row())
        self.assertIn("by hand", str(c.exception))

    def test_test_run_never_claims(self):
        fake = FakeAgent(row())
        W.agent = lambda: fake
        out = io.StringIO()
        with redirect_stdout(out):
            W.test_main("DASH-WIP-70")
        res = json.loads(out.getvalue().strip().splitlines()[-1])
        self.assertEqual((fake.claims, fake.finished), ([], []))
        self.assertEqual(res["error"], W.NOT_READY)


if __name__ == "__main__":
    unittest.main()
