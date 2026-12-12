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

    def test_wip_stage_rule(self):
        self.assertEqual(W.pick_wip_stage({"Stage 1": [["WP0047", "Pizza", "Base"]], "Stage 2": [["A1"], ["A2"]]}), "Stage 1")
        for bad in ({}, {"Stage 2": [["WP0047"]]}, {"Stage 1": []}, {"Stage 1": [["WP1"], ["WP2"]]}, {"Stage 1": [[]]}):
            with self.assertRaises(W.Stop):
                W.pick_wip_stage(bad)

    def test_cost_problem(self):
        self.assertIsNone(W.cost_problem({"MaterialCost": "10,271.20"}, {"UnitPrice": "7.3"}))
        self.assertIn("MaterialCost", W.cost_problem({"MaterialCost": ""}, {"UnitPrice": "7"}))
        self.assertIn("MaterialCost", W.cost_problem(None, None))
        self.assertIn("rate still 0", W.cost_problem({"MaterialCost": "5"}, {"UnitPrice": "0.000"}))

    def test_form_is_wip_not_fg(self):
        self.assertEqual(W.WIP_FORM["title"], "Receipts From Production - WIP")
        import re
        self.assertTrue(re.search(W.WIP_LOWER_ROW_RE, "WP0047 Pizza Base Stage 1"))

    def test_new_draft_after_post(self):
        import fg_desktop as FD
        self.assertIsNone(FD.NEW_DRAFT_DONE)                      # FG: unchanged, waits for its packing window
        b = {"prefix": "26-27/", "no": "10746", "badge": "Draft"}
        nd = FD.new_draft_after_post
        self.assertTrue(nd(b, {"no": "10747", "badge": "Draft"}, True))
        self.assertTrue(nd(b, {"no": "10750", "badge": "Draft"}, True))        # others posted meanwhile
        self.assertFalse(nd(b, {"no": "10746", "badge": "Draft"}, True))       # same number: not saved yet
        self.assertFalse(nd(b, {"no": "10747", "badge": "Draft"}, False))      # line 1 still filled
        self.assertFalse(nd(b, {"no": "", "badge": "Draft"}, True))
        self.assertFalse(nd(b, {"no": "10800", "badge": "Draft"}, True))       # too far: not ours
        self.assertFalse(nd(b, {"no": "10747", "badge": ""}, True))

    def _post(self, flag, states, blank_from):
        """post_receipt with a fake PACT: no pop-ups; doc_state / line 1 change with the loop pass."""
        import fg_desktop as FD
        keep = {k: getattr(FD, k) for k in ("NEW_DRAFT_DONE", "doc_state", "post_button", "press", "nap", "line_one_empty", "wait_pact_back", "WRITES")}
        NA = object()   # FD.D is a bare stand-in when the FG tests ran first: restore "absent" too
        keepD = {k: getattr(FD.D, k, NA) for k in ("dialogs", "shot")}
        t = [1000.0]; passes = [0]; presses = []; logs = []
        real_time = FD.time.time
        try:
            FD.NEW_DRAFT_DONE = flag
            FD.WRITES = []
            FD.time.time = lambda: t[0]
            def nap(sec): t[0] += sec; passes[0] += 1
            FD.nap = nap
            FD.doc_state = lambda w, badge_only=False: dict(states(passes[0]))
            FD.post_button = lambda w: ("uia", 10, 10)
            FD.press = lambda x, y, label: presses.append(label)
            FD.line_one_empty = lambda w: passes[0] >= blank_from
            FD.wait_pact_back = lambda w, log: None
            FD.D.dialogs = lambda w: []
            FD.D.shot = lambda *a, **k: None
            class Wn:
                def rectangle(self): return None
            res = FD.post_receipt(Wn(), tempfile.gettempdir(), logs.append, True, batch=1)
            return res, t[0] - 1000.0, presses, logs
        finally:
            FD.time.time = real_time
            for k, v in keep.items(): setattr(FD, k, v)
            for k, v in keepD.items():
                if v is NA:
                    delattr(FD.D, k)
                else:
                    setattr(FD.D, k, v)

    def test_post_wait_ends_on_the_new_blank_draft(self):
        st = lambda n: {"prefix": "26-27/", "no": "10746" if n < 9 else "10747", "badge": "Draft"}
        res, secs, presses, logs = self._post(True, st, 9)
        self.assertEqual(res["doc"], "26-27/10746")
        self.assertEqual(presses, ["Post"])                        # Post pressed once, nothing else
        self.assertLess(secs, 20)                                  # was the full 90 s
        # flag off (FG): same screen is still waited out, same number
        res2, secs2, presses2, _ = self._post(None, st, 9)
        self.assertEqual((res2["doc"], presses2), ("26-27/10746", ["Post"]))
        self.assertGreaterEqual(secs2, 89)

    def test_post_wait_goes_on_while_not_saved(self):
        # line 1 blank but the Doc No has not moved: never taken as saved early
        st = lambda n: {"prefix": "26-27/", "no": "10746" if n < 60 else "10747", "badge": "Draft"}
        res, secs, presses, _ = self._post(True, st, 3)
        self.assertEqual((res["doc"], presses), ("26-27/10746", ["Post"]))
        self.assertGreater(secs, 55)

    def test_wip_reads_only_stage_1_fg_reads_all(self):
        import fg_desktop as FD
        saved = {k: getattr(FD, k) for k in ("FORM", "STAGE_PICK", "LOWER_ROW_RE", "STAGE_OCR_FIX", "STAGE_ONLY", "LOT_REUSE_LISTED", "NEW_DRAFT_DONE", "Stop", "WRITES")}
        try:
            self.assertIsNone(FD.STAGE_ONLY)
            self.assertFalse(FD.LOT_REUSE_LISTED)
            W.fd()
            self.assertEqual(FD.STAGE_ONLY, "Stage 1")
            self.assertTrue(FD.LOT_REUSE_LISTED)
            self.assertTrue(FD.NEW_DRAFT_DONE)
            self.assertEqual(FD.stage_key("Stage I"), FD.stage_key(FD.STAGE_ONLY))
        finally:
            for k, v in saved.items():
                setattr(FD, k, v)

    def test_listed_lots_wip_rows_only(self):
        import fg_desktop as FD
        qh = {"x": 400, "y": 100, "w": 60, "h": 14}
        wd = lambda t, y, x=120: {"text": t, "x": x, "y": y, "w": 80, "h": 14}
        # 2026-12-12 DASH-WIP-189 lot window: one row WP0085247 under the header
        words = [wd("Batch", 100), wd("Quantity", 100, 400), wd("WP0085247", 130), wd("12/12/2026", 130, 220),
                 wd("7,472.0000", 130, 400), wd("2", 150, 20), wd("WP0085301", 170)]
        self.assertEqual([t for t, _ in FD.listed_lots(words, qh)], ["WP0085247", "WP0085301"])
        self.assertEqual(FD.listed_lots([wd("WP0085247", 60)], qh), [])        # above the grid (box)
        self.assertEqual(FD.listed_lots([wd("FN0069/05122601", 130)], qh), [])  # FG lot: not this path

    def test_unsure_note_is_read_by_the_watcher(self):
        import fg_watch as FW
        n = W.unsure_note("26-27/10726-10730")
        self.assertEqual(FW.confirm_range(n), ("26-27/", 10726, 10730))
        self.assertEqual(FW.pick_confirmed(("26-27/", 10726, 10730), 100,
                                           [{"doc": "RFP-26-27/10708", "qty": 10}, {"doc": "RFP-26-27/10728", "qty": 100}], set()),
                         "RFP-26-27/10728")

    def test_rfp_doc(self):
        self.assertEqual(W.rfp_doc("26-27/10716"), "RFP-26-27/10716")
        self.assertEqual(W.rfp_doc("RFP-26-27/10708"), "RFP-26-27/10708")
        self.assertIsNone(W.rfp_doc(None))
        self.assertIsNone(W.rfp_doc(" "))

    def test_window_too_small(self):
        self.assertTrue(W.window_too_small((-32000, -32000, -31840, -31972)))   # minimised, 160 x 28
        self.assertTrue(W.window_too_small((0, 0, 900, 700)))
        self.assertFalse(W.window_too_small((-8, -8, 1928, 1048)))            # maximised 1920 x 1080

    def test_report_path(self):
        self.assertEqual(W.report_path("DASH-WIP-167", "20261212-051154"), "_robot/wip/runs/DASH-WIP-167-20261212-051154")
        with self.assertRaises(W.Stop):
            W.report_path("DASH-FG-1", "1")

    def test_stage_names_wip_reads_ocr_mixups_fg_unchanged(self):
        import fg_desktop as FD
        saved = FD.STAGE_OCR_FIX
        try:
            FD.STAGE_OCR_FIX = False
            self.assertEqual([FD.stage_name(t) for t in ("Stage 1", "Stage 2", "Stage l", "Stage I", "Stages")],
                             ["Stage 1", "Stage 2", None, None, None])
            FD.STAGE_OCR_FIX = True
            self.assertEqual([FD.stage_name(t) for t in ("Stage 1", "Stage 2", "Stage l", "Stage I", "Stage|1", "Stages", "Bom")],
                             ["Stage 1", "Stage 2", "Stage 1", "Stage 1", "Stage 1", None, None])
        finally:
            FD.STAGE_OCR_FIX = saved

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
        self.saved = (W.agent, W.ARM_FILE, W.SCREENS_READY, W.HERE, W.run_pact)
        W.HERE = self.tmp.name
        W.ARM_FILE = os.path.join(self.tmp.name, "ARM_WIP_DESKTOP")

    def tearDown(self):
        W.agent, W.ARM_FILE, W.SCREENS_READY, W.HERE, W.run_pact = self.saved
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
        fake.process = lambda held, pact: pact.create(held)

        def stop(*a):
            raise W.Stop("Search window did not open after clicking Pending List")
        W.run_pact = stop   # a PACT screen stop (no PACT here)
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
        seen = []
        W.run_pact = lambda r, mode, out_dir, log: seen.append(mode) or {"ok": True, "status": "checked", "note": "n"}
        out = io.StringIO()
        with redirect_stdout(out):
            W.test_main("DASH-WIP-70")
        res = json.loads(out.getvalue().strip().splitlines()[-1])
        self.assertEqual((fake.claims, fake.finished, seen), ([], [], ["check"]))
        self.assertEqual((res["ok"], res["status"]), (True, "checked"))
        W.SCREENS_READY = False
        W.run_pact = self.saved[4]
        out = io.StringIO()
        with redirect_stdout(out):
            W.test_main("DASH-WIP-70")
        res = json.loads(out.getvalue().strip().splitlines()[-1])
        self.assertEqual((fake.claims, fake.finished, res["error"]), ([], [], W.NOT_READY))


if __name__ == "__main__":
    unittest.main()
