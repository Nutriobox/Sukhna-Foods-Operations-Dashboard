import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pdf2tspl as P


class Tspl(unittest.TestCase):
    def test_label_fitted_and_copies(self):
        from PIL import Image, ImageDraw
        img = Image.new("L", (2000, 2600), 255)            # a Letter-like page, label in the corner
        ImageDraw.Draw(img).rectangle((100, 100, 700, 700), fill=0)
        b = P.tspl(img, 101.6, 101.6, 7)
        self.assertTrue(b.startswith(b"SIZE 101.6 mm,101.6 mm"))
        self.assertIn(b"BITMAP 0,0,102,813,0,", b)
        self.assertTrue(b.endswith(b"PRINT 1,7\r\n"))
        bits = b.split(b"BITMAP 0,0,102,813,0,")[1][:102 * 813]
        self.assertEqual(bits[0], 0xFF)                     # margin: no dots
        self.assertEqual(bits[400 * 102 + 50], 0x00)        # centre: black (the label area fills the sticker)

    def test_wrong_label(self):
        ours = "Batch no\r\n16-Dec-2026\r\nFNO668/16122601"      # PACT's font: letter O for the digit 0
        self.assertIsNone(P.wrong_label(ours, 20, "FN0668/16122601", 20))
        self.assertIn("WRONG STICKER", P.wrong_label("FNO835/16122601", 96, "FN0668/16122601", 20))   # DASH-FG-311
        self.assertIn("243 packs", P.wrong_label(ours, 243, "FN0668/16122601", 10))                   # DASH-FG-289
        self.assertTrue(P.wrong_label("no lot here", 20, "FN0668/16122601", 20))
        self.assertTrue(P.wrong_label(ours, 20, "", 20))

    def test_blank_page_refused(self):
        from PIL import Image
        with self.assertRaises(ValueError):
            P.tspl(Image.new("L", (100, 100), 255), 101.6, 101.6, 1)


if __name__ == "__main__":
    unittest.main()
