"""Tests for fg_reprint.py (pure parts only: nothing here touches PACT, the queue or a printer)."""
import unittest

import fg_reprint as R

SCREEN = "36423e37-7c7a-4e36-8df9-f8ceb9a2b34f"
CONF = {SCREEN: {"big": {"printer": "SF-Landi-Label", "host": "100.77.208.84", "port": 9102},
                 "small": {"printer": "SF-Landi-Label", "host": "100.77.208.84", "port": 9102}}}


class Reprint(unittest.TestCase):
    def test_doc_parts(self):
        self.assertEqual(R.doc_parts("26-27/9079"), ("26-27/", 9079))
        self.assertEqual(R.doc_parts("FGRN-26-27/9067"), ("26-27/", 9067))
        self.assertIsNone(R.doc_parts(""))
        self.assertIsNone(R.doc_parts(None))
        self.assertIsNone(R.doc_parts("9079"))

    def test_wants_reprint(self):
        job = {"ref": "DASH-FG-566", "status": "pending", "note": "reprint requested", "device_id": SCREEN}
        self.assertTrue(R.wants_reprint(job))
        self.assertTrue(R.wants_reprint(dict(job, note="Reprint requested on the FG page")))
        self.assertFalse(R.wants_reprint(dict(job, status="printed")))
        self.assertFalse(R.wants_reprint(dict(job, note=None)))
        self.assertFalse(R.wants_reprint(dict(job, device_id=None)))
        self.assertFalse(R.wants_reprint(dict(job, ref="")))
        self.assertFalse(R.wants_reprint(None))

    def test_has_direct(self):
        self.assertTrue(R.has_direct(CONF, SCREEN, 0))
        self.assertTrue(R.has_direct(CONF, SCREEN, 2))
        self.assertFalse(R.has_direct({SCREEN: {"big": CONF[SCREEN]["big"]}}, SCREEN, 2))
        self.assertFalse(R.has_direct(CONF, "0db7ca5c-ee42-4244-98fc-d1ac23405623", 0))
        self.assertFalse(R.has_direct(None, SCREEN, 0))
        self.assertFalse(R.has_direct({SCREEN: {"big": {"printer": "", "host": "100.1.2.3"}}}, SCREEN, 0))

    def test_direct_done(self):
        self.assertTrue(R.direct_done({"sticker": {"ok": True, "printed_direct": True}}))
        self.assertFalse(R.direct_done({"sticker": {"ok": True, "file": "fg-label.pdf"}}))
        self.assertFalse(R.direct_done({"sticker": {"ok": False, "printed_direct": True}}))
        self.assertFalse(R.direct_done({}))
        self.assertFalse(R.direct_done(None))

    def test_result_body(self):
        ok = R.result_body({"ok": True}, "T")
        self.assertEqual(ok["status"], "printed")
        self.assertEqual(ok["printed_at"], "T")
        bad = R.result_body({"ok": False, "error": "a PACT pop-up is open"}, "T")
        self.assertEqual(bad["status"], "failed")
        self.assertIn("a PACT pop-up is open", bad["note"])
        self.assertNotIn("printed_at", bad)
        self.assertEqual(R.result_body({}, "T")["status"], "failed")
        self.assertLessEqual(len(R.result_body({"error": "x" * 900}, "T")["note"]), 400)

    def test_page_note(self):
        res = {"ok": True, "log": ["19:40:01 reprint DASH-FG-566: receipt 26-27/9079",
                                   "19:40:20 label page job: PACT sent 104.1 x 152.4 mm",
                                   "19:40:25 PACT sticker sent"]}
        self.assertEqual(R.page_note(res), "label page job: PACT sent 104.1 x 152.4 mm")
        self.assertEqual(R.page_note({"ok": True}), "")
        self.assertEqual(R.page_note(None), "")
        body = R.result_body(res, "2026-12-21T14:10:00+00:00")
        self.assertEqual(body["status"], "printed")
        self.assertTrue(body["note"].startswith(R.REPRINTED_NOTE + "; label page job"))



class UploadName(unittest.TestCase):
    def test_upload_name(self):
        self.assertEqual(R.upload_name("DASH-FG-587", "20261222-130000", "12a-print-qty.jpg"),
                         "DASH-FG-587/reprint-20261222-130000-12a-print-qty.jpg")
        self.assertEqual(R.upload_name("DASH-FG-587", "s", "../x y.json"), "DASH-FG-587/reprint-s-..xy.json")


if __name__ == "__main__":
    unittest.main()
