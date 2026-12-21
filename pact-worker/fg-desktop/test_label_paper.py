"""Tests for label_paper.py (pure parts only: nothing here touches a printer, a driver or the network)."""
import unittest

import label_paper as L

SCREEN = "36423e37-7c7a-4e36-8df9-f8ceb9a2b34f"
CONF = {SCREEN: {"big": {"printer": "SF-Landi-Label", "host": "100.77.208.84", "port": 9102},
                 "small": {"printer": "SF-Landi-Label", "host": "100.77.208.84", "port": 9102}}}


class Paper(unittest.TestCase):
    def test_is_small(self):
        self.assertTrue(L.is_small("Sticker_Small"))
        self.assertTrue(L.is_small("Small Label"))
        self.assertFalse(L.is_small("FG Label"))
        self.assertFalse(L.is_small("AllSure Label"))
        self.assertFalse(L.is_small("Manufacture For"))
        self.assertFalse(L.is_small(None))

    def test_page_mm(self):
        self.assertEqual(L.page_mm("Sticker_Small"), (100.0, 50.0))
        self.assertEqual(L.page_mm("FG Label"), (100.0, 100.0))

    def test_page_tenths(self):
        self.assertEqual(L.page_tenths("Sticker_Small", 1016), (1016, 500))   # roll width kept, height corrected
        self.assertEqual(L.page_tenths("Sticker_Small", 0), (1000, 500))
        self.assertEqual(L.page_tenths("Sticker_Small", 2100), (1000, 500))   # A4 width is not a label roll
        self.assertEqual(L.page_tenths("FG Label", 1000), (1000, 1000))
        self.assertEqual(L.page_tenths("FG Label", None), (1000, 1000))

    def test_set_paper_never_raises(self):
        seen = []
        self.assertTrue(L.set_paper("no such printer here", "Sticker_Small", seen.append))
        self.assertTrue(any("not set" in x for x in seen))

    def test_sized_name(self):
        self.assertEqual(L.sized_name("SF-Landi-Label", "Sticker_Small"), "SF-Landi-Label-Small")
        self.assertEqual(L.sized_name("SF-Landi-Label", "Small Label"), "SF-Landi-Label-Small")
        self.assertEqual(L.sized_name("SF-Landi-Label", "FG Label"), "SF-Landi-Label-Big")
        self.assertLess(len(L.sized_name("SF-Landi-Label", "FG Label")), 32)   # Windows device name limit

    def test_printer_for_falls_back(self):
        seen = []
        self.assertEqual(L.printer_for("no such printer here", "Sticker_Small", seen.append), "no such printer here")
        self.assertTrue(any("is used" in x for x in seen))


class Relay(unittest.TestCase):
    JOB = (b"SIZE 104.1 mm, 152.4 mm\r\nGAP 3 mm, 0 mm\r\nDIRECTION 0,0\r\nCLS\r\n"
           b"BITMAP 40,16,50,300,0,\x00\xff\x10\nSIZE\x00" + b"\r\nPRINT 1,1\r\n")

    def test_fit_small(self):
        out, what = L.fit_job(self.JOB, "Sticker_Small")
        self.assertTrue(out.startswith(b"SIZE 104.1 mm,50 mm\r\nGAP 3 mm, 0 mm\r\n"))
        self.assertIn(b"BITMAP 40,16,50,300,0,\x00\xff\x10\nSIZE\x00", out)     # the picture is not touched
        self.assertTrue(out.endswith(b"PRINT 1,1\r\n"))
        self.assertIn("104.1 x 152.4 mm", what)
        self.assertIn("50 mm in 1 place", what)

    def test_fit_big_and_pages(self):
        out, what = L.fit_job(self.JOB + self.JOB, "FG Label")
        self.assertEqual(out.count(b"SIZE 104.1 mm,100 mm"), 2)
        self.assertIn("2 place", what)

    def test_fit_inches_and_gap(self):
        out, what = L.fit_job(b"SIZE 4.10, 6.00\r\nGAP 0,0\r\nCLS\r\nPRINT 1\r\n", "Sticker_Small")
        self.assertTrue(out.startswith(b"SIZE 4.10,1.97\r\nGAP 3 mm,0 mm\r\n"))
        self.assertIn("gap 0 -> 3 mm", what)

    def test_fit_nothing(self):
        out, what = L.fit_job(b"CLS\r\nPRINT 1\r\n", "Sticker_Small")
        self.assertEqual(out, b"CLS\r\nPRINT 1\r\n")
        self.assertIn("no SIZE", what)
        self.assertEqual(L.fit_job(None, "FG Label")[0], b"")

    def test_job_head(self):
        h = L.job_head(self.JOB)
        self.assertIn("SIZE 104.1 mm, 152.4 mm / GAP 3 mm, 0 mm / DIRECTION 0,0 / CLS", h)
        self.assertIn("40,16,50,300", h)
        self.assertEqual(L.job_head(b""), "")

    def test_start_relay_never_raises(self):
        seen = []
        self.assertFalse(L.start_relay("no such printer here", "no such printer here-Small", "Sticker_Small", seen.append))
        self.assertTrue(any("without the relay" in x for x in seen))


class Calibrate(unittest.TestCase):
    def test_bytes(self):
        s = L.calibrate_bytes("small")
        self.assertTrue(s.startswith(b"SIZE 100 mm,50 mm\r\nGAP 3 mm,0 mm\r\n"))
        self.assertTrue(s.endswith(b"GAPDETECT\r\n"))
        self.assertNotIn(b"PRINT", s)
        b = L.calibrate_bytes("big")
        self.assertTrue(b.startswith(b"SIZE 100 mm,100 mm\r\n"))
        self.assertNotIn(b"PRINT", b)
        self.assertRaises(ValueError, L.calibrate_bytes, "medium")

    def test_target_for(self):
        self.assertEqual(L.target_for(CONF, SCREEN, "small"), ("100.77.208.84", 9102))
        self.assertEqual(L.target_for(CONF, None, "big"), ("100.77.208.84", 9102))
        self.assertIsNone(L.target_for(CONF, "other-device", "small"))
        self.assertIsNone(L.target_for({SCREEN: {"big": CONF[SCREEN]["big"]}}, SCREEN, "small"))
        self.assertIsNone(L.target_for(None, SCREEN, "small"))
        self.assertIsNone(L.target_for({}, None, "small"))

    def test_cmd_refuses(self):
        self.assertEqual(L.calibrate_cmd(None, CONF)[0], False)
        self.assertEqual(L.calibrate_cmd({"cmd": "calibrate"}, CONF)[0], False)
        self.assertEqual(L.calibrate_cmd({"size": "medium"}, CONF)[0], False)
        ok, msg = L.calibrate_cmd({"size": "small"}, {})
        self.assertFalse(ok)
        self.assertIn("no printer", msg)

    def test_cmd_sends(self):
        sent = []
        real = L.calibrate
        L.calibrate = lambda host, port, size, timeout=8: sent.append((host, port, size)) or "sent"
        try:
            self.assertEqual(L.calibrate_cmd({"size": "Small", "device": SCREEN}, CONF)[0], True)
            self.assertEqual(L.calibrate_cmd({"size": "big", "device": "office-laptop"}, CONF)[0], True)  # only screen
            self.assertEqual(L.calibrate_cmd({"size": "big"}, CONF)[0], True)
        finally:
            L.calibrate = real
        self.assertEqual(sent, [("100.77.208.84", 9102, "small"), ("100.77.208.84", 9102, "big"),
                                ("100.77.208.84", 9102, "big")])

    def test_cmd_never_raises(self):
        real = L.calibrate
        def boom(*a, **k):
            raise OSError("timed out")
        L.calibrate = boom
        try:
            ok, msg = L.calibrate_cmd({"size": "small"}, CONF)
        finally:
            L.calibrate = real
        self.assertFalse(ok)
        self.assertIn("not reached", msg)


if __name__ == "__main__":
    unittest.main()
