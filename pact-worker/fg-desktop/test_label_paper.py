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
    PIC = (b"\x00\xff\x10\nSIZE 9 mm, 9 mm\r\nBAR 1,2,3,4\r\nCLS\r\nPRINT 1\r\n" + b"\x00" * 100)[:100]   # looks like commands
    HEAD = b"SIZE 101.6 mm, 152.4 mm\r\nDIRECTION 0,0\r\nREFERENCE 0,0\r\nSET TEAR ON\r\n"
    # as the driver sent DASH-FG-566 (Print Qty 1): long page, one sticker drawn in its last row, no GAP line
    ONE = HEAD + b"CLS\r\nBITMAP 602,867,10,10,0," + PIC + b"\r\nBAR 474,1100,200,2\r\nPRINT 1,1\r\n"
    # a full page: something in each of the three rows (row height 406.4 dots)
    FULL = (HEAD + b"CLS\r\nBITMAP 602,54,10,10,0," + PIC + b"\r\nBITMAP 602,460,10,10,0," + PIC
            + b"\r\nBITMAP 602,867,10,10,0," + PIC + b"\r\nBOX 10,900,90,1000,2\r\nPRINT 1,1\r\n")

    def test_one_sticker(self):
        out, what = L.fit_job(self.ONE, "Sticker_Small")
        self.assertEqual(out, b"SIZE 101.6 mm,50 mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 0,0\r\nREFERENCE 0,0\r\nSET TEAR ON\r\n"
                              b"CLS\r\nBITMAP 602,54,10,10,0," + self.PIC + b"\r\nBAR 474,287,200,2\r\nPRINT 1,1\r\n")
        self.assertIn("101.6 x 152.4 mm -> 1 label(s) of 50 mm", what)
        self.assertIn("gap set to 3 mm", what)

    def test_full_page_becomes_three_labels(self):
        out, what = L.fit_job(self.FULL, "Sticker_Small")
        self.assertEqual(out.count(b"\r\nCLS\r\nBITMAP 602,54,10,10,0," + self.PIC + b"\r\n"), 3)   # each row on its own label
        self.assertIn(b"CLS\r\nBITMAP 602,54,10,10,0," + self.PIC + b"\r\nBOX 10,87,90,187,2\r\nPRINT 1,1\r\n", out)
        self.assertEqual(out.count(b"PRINT 1,1\r\n"), 3)
        self.assertEqual(out.count(b"SIZE 101.6 mm,50 mm"), 1)
        self.assertEqual(out.count(b"GAP 3 mm,0 mm"), 1)
        self.assertIn("3 label(s) of 50 mm", what)

    def test_two_pages(self):
        out, what = L.fit_job(self.FULL + self.ONE[len(self.HEAD):], "Sticker_Small")
        self.assertEqual(out.count(b"PRINT 1,1\r\n"), 4)
        self.assertIn("4 label(s)", what)

    def test_allsure_is_cut_to_50_mm(self):   # owner 2026-12-24: one blank label between each printed label
        for name in ("AllSure Label", "Allsure Label"):
            self.assertTrue(L.small_roll(name))
            self.assertFalse(L.is_small(name))      # same Windows printer and page as before
            self.assertEqual(L.sized_name("P", name), "P-Big")
            job = b"SIZE 101.6 mm, 100 mm\r\nGAP 3 mm,0 mm\r\n" + 2 * (b"CLS\r\nBITMAP 60,432,10,10,1," + self.PIC + b"\r\nPRINT 1,1\r\n")
            out, what = L.fit_job(job, name)
            self.assertEqual(out, b"SIZE 101.6 mm,50 mm\r\nGAP 3 mm,0 mm\r\n" + 2 * (b"CLS\r\nBITMAP 60,32,10,10,1," + self.PIC + b"\r\nPRINT 1,1\r\n"))
            out, what = L.fit_job(self.HEAD + b"CLS\r\nBITMAP 60,851,10,10,1," + self.PIC + b"\r\nPRINT 1,1\r\n", name)
            self.assertIn(b"BITMAP 60,38,10,10,1,", out)
            self.assertIn("1 label(s) of 50 mm", what)
        for name in ("FG Label", "Manufacture For", "Large Label"):
            self.assertFalse(L.small_roll(name))

    def test_big(self):
        job = self.HEAD + b"CLS\r\nBITMAP 5,460,10,10,0," + self.PIC + b"\r\nBAR 5,1200,9,2\r\nPRINT 1,2\r\n"
        out, what = L.fit_job(job, "FG Label")
        self.assertTrue(out.startswith(b"SIZE 101.6 mm,100 mm\r\nGAP 3 mm,0 mm\r\n"))
        self.assertIn(b"CLS\r\nBITMAP 5,41,10,10,0," + self.PIC + b"\r\nBAR 5,781,9,2\r\nPRINT 1,2\r\n", out)   # - 419
        self.assertIn("1 label(s) of 100 mm", what)

    def test_big_drawn_higher_is_left_alone(self):
        job = self.HEAD + b"CLS\r\nBITMAP 5,100,1,2,0,\xaa\xbb\r\nPRINT 1\r\n"
        out, what = L.fit_job(job, "FG Label")
        self.assertEqual(out, job)
        self.assertIn("sent as PACT made it", what)

    def test_right_page_already(self):
        job = b"SIZE 101.6 mm, 50 mm\r\nGAP 3 mm, 0 mm\r\nCLS\r\nBITMAP 5,48,1,2,0,\xaa\xbb\r\nPRINT 1\r\n"
        out, what = L.fit_job(job, "Sticker_Small")
        self.assertEqual(out, b"SIZE 101.6 mm,50 mm\r\nGAP 3 mm, 0 mm\r\nCLS\r\nBITMAP 5,48,1,2,0,\xaa\xbb\r\nPRINT 1\r\n")

    def test_gap_zero(self):
        out, what = L.fit_job(b"SIZE 4.10, 6.00\r\nGAP 0,0\r\nCLS\r\nBAR 1,900,2,2\r\nPRINT 1\r\n", "Sticker_Small")
        self.assertTrue(out.startswith(b"SIZE 4.10,1.97\r\nGAP 3 mm,0 mm\r\nCLS\r\nBAR 1,87,2,2\r\n"))
        self.assertEqual(out.count(b"GAP"), 1)

    def test_not_understood(self):
        for job in (b"CLS\r\nPRINT 1\r\n", b"SIZE 101.6 mm, 152.4 mm\r\nBAR 1,2,3,4\r\n",
                    b"SIZE 101.6 mm, 152.4 mm\r\nCLS\r\nBAR 1,2,3,4\r\nPRINT 1\r\nCLS\r\nBAR 1,2,3,4\r\n"):
            out, what = L.fit_job(job, "Sticker_Small")
            self.assertEqual(out, job)
            self.assertIn("sent as PACT made it", what)
        self.assertEqual(L.fit_job(None, "FG Label")[0], b"")

    def test_job_head(self):
        h = L.job_head(self.ONE)
        self.assertIn("SIZE 101.6 mm, 152.4 mm / DIRECTION 0,0 / REFERENCE 0,0 / SET TEAR ON / CLS", h)
        self.assertIn("602,867,10,10", h)
        self.assertEqual(L.job_head(b""), "")

    def test_start_relay_never_raises(self):
        seen = []
        self.assertFalse(L.start_relay("no such printer here", "no such printer here-Small", "Sticker_Small", seen.append))
        self.assertTrue(any("without the relay" in x for x in seen))


class Route(unittest.TestCase):
    OFF = dict(CONF)
    ON = dict(CONF, _route={"queue_refs": ["DASH-FG-566"], "queue_devices": ["new-screen"], "printer": "SF-Landi-Label"})

    def test_off_by_default(self):
        self.assertFalse(L.queue_applies(self.OFF, SCREEN, "DASH-FG-566"))
        self.assertFalse(L.queue_applies(None, SCREEN, "DASH-FG-566"))
        self.assertFalse(L.queue_applies({"_route": "yes"}, SCREEN, "DASH-FG-566"))
        self.assertFalse(L.queue_applies({"_route": {"queue_all": "true"}}, SCREEN, "DASH-FG-1"))   # only a real true

    def test_named_only(self):
        self.assertTrue(L.queue_applies(self.ON, SCREEN, "DASH-FG-566"))       # the test challan
        self.assertFalse(L.queue_applies(self.ON, SCREEN, "DASH-FG-567"))      # live challans of that screen: as before
        self.assertTrue(L.queue_applies(self.ON, "new-screen", "DASH-FG-900"))
        self.assertFalse(L.queue_applies(self.ON, None, "DASH-FG-566"))        # no screen = nowhere to queue
        self.assertTrue(L.queue_applies({"_route": {"queue_all": True}}, "any-screen", "DASH-FG-1"))

    def test_base_printer(self):
        self.assertEqual(L.base_printer(self.ON), "SF-Landi-Label")
        self.assertEqual(L.base_printer(dict(CONF, _route={"queue_all": True})), "SF-Landi-Label")   # from a screen
        self.assertEqual(L.base_printer({"_route": {"queue_all": True}}), "")

    def test_route_conf(self):
        seen, direct = [], {"printer": "SF-Landi-Label", "host": "100.77.208.84", "port": 9102}
        self.assertIs(L.route_conf(self.ON, SCREEN, "small", "DASH-FG-567", direct, seen.append), direct)
        self.assertEqual(L.ROUTE, {})
        c = L.route_conf(self.ON, "new-screen", "small", "DASH-FG-900", None, seen.append)
        self.assertEqual(c, {"printer": "SF-Landi-Label", "host": "queue", "port": 0, "queue": True})
        self.assertEqual(L.ROUTE, {"device": "new-screen", "ref": "DASH-FG-900", "size": "small"})
        self.assertIsNone(L.route_conf({"_route": {"queue_all": True}}, "x", "big", "DASH-FG-1", None, seen.append))
        self.assertEqual(L.ROUTE, {})                                          # no printer named: nothing queued
        L.route_conf(self.OFF, SCREEN, "small", "DASH-FG-566", direct, seen.append)
        self.assertEqual(L.ROUTE, {})

    def test_job_row_and_path(self):
        p = L.job_path(SCREEN, "DASH-FG-566", "small", "20261222-110500")
        self.assertEqual(p, "_print/jobs/%s/DASH-FG-566-small-20261222-110500.prn" % SCREEN)
        self.assertEqual(L.job_row(SCREEN, "DASH-FG-566", "small", p, 5312), {
            "device_id": SCREEN, "kind": "fg", "ref": "DASH-FG-566", "entry_id": 566, "size": "small", "file_path": p,
            "bytes": 5312, "copies": 1, "status": "queued"})
        self.assertEqual(L.job_row(SCREEN, "DASH-FG-9", "odd", p, 1)["size"], "big")
        self.assertNotIn("/", L.job_path(SCREEN, "../x", "big", "s").split("/", 3)[3].replace(".prn", "").replace("x-big-s", ""))

    def test_target_ignores_route(self):
        self.assertEqual(L.target_for(self.ON, None, "big"), ("100.77.208.84", 9102))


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
