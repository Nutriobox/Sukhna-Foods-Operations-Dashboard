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
        self.assertEqual(len(seen), 1)
        self.assertIn("not set", seen[0])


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


if __name__ == "__main__":
    unittest.main()
