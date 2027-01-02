"""Tests for the pure parts of fg_desktop.py (no PACT, no screen). Run: python -m unittest test_fg_desktop"""
import sys
import types
import unittest

# fg_desktop imports desk_lib (pywinauto/Pillow, Windows only): stub it for these pure tests.
sys.modules.setdefault("desk_lib", types.SimpleNamespace(SHOTS="."))
import fg_desktop as F  # noqa: E402


def line(text, x, y, words=None):
    ws = words or [{"text": t, "x": x + i * 60, "y": y, "w": 50, "h": 12} for i, t in enumerate(text.split())]
    return {"text": text, "x": x, "y": y, "w": 300, "h": 12, "words": ws}


class PickOffset(unittest.TestCase):
    def test_dash_fg_183(self):
        seen = ["Name", "Batch 3", "BAtch 30", "Batch 4", "Batch 5"]
        self.assertEqual(F.pick_offset("Batch Allocation shows '  Atch 3  PAtch 30  BAtch 30 BAtch 30  BAtch 30   System.Data.DataRowView', expected 'Batch 3'", seen, "Batch 3"), 1)
        self.assertEqual(F.pick_offset("shows '    Batch 4 Batch 4  Batch 4', expected 'Batch 3'", seen, "Batch 3"), 2)
        self.assertEqual(F.pick_offset("shows 'Name', expected 'Batch 3'", seen, "Batch 3"), None)
        self.assertEqual(F.pick_offset("shows 'Batch 4'", ["Batch 4"], "Batch 3"), None)


class PickStage(unittest.TestCase):
    def test_one_fg_stage(self):
        self.assertEqual(F.pick_fg_stage({"Stage 1": [["WP0047", "Aloo"]], "Stage 2": [["FG0069", "Pizza"]]}), "Stage 2")

    def test_fgo_code(self):
        self.assertEqual(F.pick_fg_stage({"Stage 1": [["FGO827", "x"]]}), "Stage 1")

    def test_none_or_two_stops(self):
        with self.assertRaises(F.Stop):
            F.pick_fg_stage({"Stage 1": [["WP0047"]]})
        with self.assertRaises(F.Stop):
            F.pick_fg_stage({"Stage 1": [["FG0001"]], "Stage 2": [["FG0002"]]})

    def test_fg_stage_with_two_rows_stops(self):
        with self.assertRaises(F.Stop):
            F.pick_fg_stage({"Stage 3": [["FG0001"], ["FG0002"]]})


class GridRows(unittest.TestCase):
    def test_rows_by_code_column(self):
        lines = [line("1 FG0069 Pizza Base 10 Pkt", 40, 200,
                      [{"text": "1", "x": 40, "y": 200, "w": 8, "h": 12}, {"text": "FG0069", "x": 100, "y": 200, "w": 50, "h": 12},
                       {"text": "Pizza", "x": 220, "y": 200, "w": 40, "h": 12}]),
                 line("Product Code", 100, 150)]
        rows = F.grid_rows(lines, 180, 300, 80, 190)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["words"][0], "FG0069")

    def test_outside_band_ignored(self):
        lines = [line("FG0069 x", 100, 400)]
        self.assertEqual(F.grid_rows(lines, 180, 300, 80, 190), [])


class Forbidden(unittest.TestCase):
    def test_never_presses_writing_buttons(self):
        for b in ("Post", "Post & Print", "Submit", "Approve", "Save", "Save & Barcode", "Delete", "Add Rows", "Ok", "0k"):
            with self.assertRaises(F.Stop, msg=b):
                F.press(1, 1, b)


class SlowSteps(unittest.TestCase):
    def test_whole_run_and_slowest_steps(self):
        notes = ["09:00:00 claimed DASH-FG-1", "09:00:30 FG Receipt draft open", "09:00:31 PACT job code A1",
                 "no time on this line", "09:02:31 no PACT pop-up after Qty", "09:02:33 Post button found", "09:03:10 saved"]
        run, steps = F.slow_steps(notes)
        self.assertEqual(run, 190)
        self.assertEqual([x["s"] for x in steps], [120, 37, 30])
        self.assertEqual(steps[0]["step"], "no PACT pop-up after Qty")
        self.assertEqual(F.slow_steps(["23:59:50 a", "00:00:10 b"]), (20, [{"s": 20, "step": "b"}]))   # midnight
        self.assertEqual(F.slow_steps([]), (None, []))
        self.assertEqual(len(F.slow_steps(["09:00:%02d x" % (i * 4) for i in range(15)] + ["09:05:00 y"], top=5)[1]), 5)

    def test_report_keeps_the_last_40_lines_and_adds_the_times(self):
        notes = ["09:%02d:00 step %d" % (i // 60, i) for i in range(0, 3000, 60)]
        rep = F.run_report({"ok": True, "doc": "26-27/1"}, notes, {"ref": "DASH-FG-1", "batch": 1, "job_name": "J"})
        self.assertEqual(rep["log"], notes[-40:])
        self.assertEqual(rep["run_s"], 49 * 60)
        self.assertTrue(rep["slow_steps"] and rep["slow_steps"][0]["s"] == 60)


class SearchHit(unittest.TestCase):
    def setUp(self):
        F.D.norm = lambda s: " ".join(str(s or "").upper().split())

    def row(self, y, code, name):
        ws = [{"text": "NO", "x": 60, "y": y, "w": 20, "h": 12}, {"text": code, "x": 110, "y": y, "w": 60, "h": 12}]
        ws += [{"text": t, "x": 300 + i * 50, "y": y, "w": 45, "h": 12} for i, t in enumerate(name.split())]
        return {"text": " ".join(w["text"] for w in ws), "x": 60, "y": y, "w": 500, "h": 12, "words": ws}

    def test_one_row_by_code_and_name(self):
        lines = [self.row(200, "A003711", "SHAHI PANEER GRAVY - APNI..."), self.row(220, "A003712", "PIZZA BASE")]
        self.assertEqual(F.search_hit(lines, "A003711", "SHAHI PANEER GRAVY - APNI MANDI (1 KG) 07-12-2026 2-BATCH", 150)["text"], "A003711")

    def test_ocr_ai_as_a1(self):
        lines = [self.row(200, "A003781", "Created by A1 - WHOLE WHEAT R...")]
        F.search_hit(lines, "A003781", "Created by AI - WHOLE WHEAT ROTI 07-12-2026 2BATCH", 150)

    def test_name_not_read_read_again_alone_1507(self):
        # 2 Jan 2027 DASH-FG-1507 (A004564): code read, no word of the Name -> the Name read again alone decides
        job = "Created by AI - ZEPTO-THAT BROWN GIRL (200ML) 02/01/2027 8BATCH"
        row = self.row(200, "A004564", "x")
        row["words"] = row["words"][:2]                      # NO + code, nothing to the right
        asked = []
        again = lambda wd: (asked.append(wd["text"]), "Created by A1 - ZEPTO-THAT BROWN GIRL (20...")[1]
        self.assertEqual(F.search_hit([row], "A004564", job, 150, again)["text"], "A004564")
        self.assertEqual(asked, ["A004564"])
        # read again and still nothing / another product: stops as before
        for got in ("", None, "PIZZA BASE (150 GMS/4 PCS) 26-06-2026 Batch - 2"):
            with self.assertRaises(F.Stop, msg=repr(got)):
                F.search_hit([row], "A004564", job, 150, lambda wd: got)
        try:
            F.search_hit([row], "A004564", job, 150, lambda wd: "")
        except F.Stop as e:
            self.assertIn(F.NAME_EMPTY, str(e))
        # without the reader (as before) the empty name stops at once
        with self.assertRaises(F.Stop):
            F.search_hit([row], "A004564", job, 150)

    def test_name_read_and_different_never_read_again(self):
        asked = []
        with self.assertRaises(F.Stop):
            F.search_hit([self.row(200, "A004564", "PIZZA BASE (150 GMS/4 PCS) 26-06-2026 Batch - 2")], "A004564",
                         "Created by AI - ZEPTO-THAT BROWN GIRL (200ML) 02/01/2027 8BATCH", 150, lambda wd: asked.append(1) or "")
        self.assertEqual(asked, [])

    def test_name_strip_box_and_words_of_the_row_only(self):
        class R: right = 1500
        wd = {"text": "A004564", "x": 1050, "y": 300, "w": 60, "h": 12}
        self.assertEqual(F.name_strip_box(wd, R), (1114, 290, 1492, 321))
        strip = [{"words": [{"text": "BROWN", "x": 1250, "y": 301, "w": 40, "h": 11}, {"text": "Created", "x": 1120, "y": 300, "w": 50, "h": 12},
                            {"text": "GIRL", "x": 1295, "y": 302, "w": 30, "h": 11}]},
                 {"words": [{"text": "PIZZA", "x": 1120, "y": 330, "w": 40, "h": 12}]},       # the next row
                 {"words": [{"text": "A004564", "x": 1050, "y": 300, "w": 60, "h": 12}]}]     # the code itself
        self.assertEqual(F.name_from_strip(strip, wd), "Created BROWN GIRL")

    def test_code_read_with_look_alikes(self):
        # 2026-12-30 DASH-FG-1166 / 1174 (Hazelnut Coffee, A004464): row on the screen, code not matched
        job = "Created by AI - HAZELNUT COFFEE (300ML) 30-12-2026 4BATCH"
        for shown in ("A004464", "AOO4464", "A0O4464", "AOQ4464", "A004464.", "a004464"):
            self.assertEqual(F.search_hit([self.row(200, shown, "Created by A1 - HAZELNUT COFFE...")], "A004464", job, 150)["x"],
                             110, shown)
        self.assertEqual(F.job_code_key("AOO4l64"), "A004164")
        self.assertEqual(F.job_code_key("A0O4464"), F.job_code_key("A004464"))
        for other in ("A004465", "A0044641", "A04464", "A004466"):   # another code is still no row
            with self.assertRaises(F.Stop, msg=other):
                F.search_hit([self.row(200, other, "Created by A1 - HAZELNUT COFFE...")], "A004464", job, 150)

    def test_code_split_in_two_words(self):
        ws = [{"text": "NO", "x": 60, "y": 200, "w": 20, "h": 12}, {"text": "A00", "x": 110, "y": 200, "w": 22, "h": 12},
              {"text": "4464", "x": 135, "y": 200, "w": 30, "h": 12}]
        ws += [{"text": t, "x": 300 + i * 50, "y": 200, "w": 45, "h": 12} for i, t in enumerate("Created by A1 - HAZELNUT COFFE...".split())]
        row = {"text": " ".join(w["text"] for w in ws), "x": 60, "y": 200, "w": 500, "h": 12, "words": ws}
        wd = F.search_hit([row], "A004464", "Created by AI - HAZELNUT COFFEE (300ML) 30-12-2026 4BATCH", 150)
        self.assertEqual((wd["x"], wd["text"]), (110, "A004464"))
        far = dict(ws[2], x=260)   # a word one column away is not glued to the code
        row2 = dict(row, words=[ws[0], ws[1], far] + ws[3:])
        with self.assertRaises(F.Stop):
            F.search_hit([row2], "A004464", "Created by AI - HAZELNUT COFFEE (300ML) 30-12-2026 4BATCH", 150)

    def test_real_search_window_read_1174(self):
        # Windows OCR of the run's own screenshot (code, name and date come back as separate lines)
        L = lambda t, x, y: {"text": t, "x": x, "y": y, "w": 8 * len(t), "h": 10,
                             "words": [{"text": w, "x": x + 30 * i, "y": y, "w": 28, "h": 10} for i, w in enumerate(t.split())]}
        lines = [L("Linked", 4, 146.5), L("NO", 40, 169.5), L("Code", 110, 146.5), L("A004464", 110, 170.5),
                 L("Created by A1 -", 253, 170.5), L("HAZELNUT COFFE...", 345, 170.5), L("30/Dec/202i", 416, 170.5)]
        self.assertEqual(F.search_hit(lines, "A004464", "Created by AI - HAZELNUT COFFEE (300ML) 30-12-2026 4BATCH",
                                      146.5 + 10)["text"], "A004464")

    def test_wrong_name_or_count_stops(self):
        with self.assertRaises(F.Stop):
            F.search_hit([self.row(200, "A003933", "ALOO SAMOSA - APNI MANDI (125 GMS/500 GMS)")], "A003933",
                         "ALOO SABJI - APNI MANDI (1 KG) 15-12-2026 3-batch", 150)       # another product: still a stop
        self.assertEqual(F.search_hit([self.row(200, "A003933", "ALOO SABA - APNI MANDI (1 KG)... 15/Dec/202i")], "A003933",
                                      "ALOO SABJI - APNI MANDI (1 KG) 15-12-2026 3-batch", 150)["text"], "A003933")  # DASH-FG-318
        dal = "DAL TADKA (1 KG) 22-12-2026 Batch - 1"                         # 2026-12-22: "KA" dropped
        self.assertEqual(F.search_hit([self.row(200, "A004154", "DAL TAD\" (1 KG) 22-12-2026 22/Dec/202'")], "A004154",
                                      dal, 150)["text"], "A004154")
        for other in ("DAL MAKHANI - SUKHNA FOODS (1 KG) 22-12-2026", "DAL TADKA (500 GMS) 22-12-2026",
                      "DAL TADKA MASALA (1 KG) 22-12-2026"):
            with self.assertRaises(F.Stop, msg=other):
                F.search_hit([self.row(200, "A004154", other)], "A004154", dal, 150)
        gajar = "GAJAR HALWA - APNI MANDI (1 KG) 22-12-2026 Batch - 2"
        self.assertEqual(F.search_hit([self.row(200, "A004173", "CAJAR HALWA - APNI MANDI (1... 22/Dec/202i")], "A004173",
                                      gajar, 150)["text"], "A004173")                   # 2026-12-22: G read as C
        for other in ("CARROT CAKE - APNI MANDI (1 KG)", "GAJAR PAK - APNI MANDI (500 GMS)", "CHILLI PANEER - APNI MANDI"):
            with self.assertRaises(F.Stop, msg=other):
                F.search_hit([self.row(200, "A004173", other)], "A004173", gajar, 150)
        with self.assertRaises(F.Stop):
            F.search_hit([self.row(200, "A003711", "PIZZA BASE")], "A003711", "SHAHI PANEER GRAVY", 150)
        with self.assertRaises(F.Stop):
            F.search_hit([self.row(200, "A003712", "SHAHI PANEER")], "A003711", "SHAHI PANEER GRAVY", 150)
        with self.assertRaises(F.Stop):
            F.search_hit([self.row(200, "A003711", "SHAHI PANEER GRAVY"), self.row(220, "A003711", "SHAHI PANEER GRAVY")], "A003711", "SHAHI PANEER GRAVY", 150)

    def test_name_in_separate_ocr_line(self):
        code = {"text": "A003711", "x": 110, "y": 200, "w": 60, "h": 12}
        name = [{"text": t, "x": 300 + i * 50, "y": 201, "w": 45, "h": 12} for i, t in enumerate("SHAHI PANEER GRAVY".split())]
        other = [{"text": "PIZZA", "x": 300, "y": 230, "w": 45, "h": 12}]
        lines = [{"text": "A003711", "x": 110, "y": 200, "w": 60, "h": 12, "words": [code]},
                 {"text": "SHAHI PANEER GRAVY", "x": 300, "y": 201, "w": 150, "h": 12, "words": name},
                 {"text": "PIZZA", "x": 300, "y": 230, "w": 45, "h": 12, "words": other}]
        self.assertIs(F.search_hit(lines, "A003711", "SHAHI PANEER GRAVY - APNI MANDI", 150), code)

    def test_header_row_ignored(self):
        with self.assertRaises(F.Stop):
            F.search_hit([self.row(100, "A003711", "SHAHI PANEER GRAVY")], "A003711", "SHAHI PANEER GRAVY", 150)


class BatchKey(unittest.TestCase):
    def test_ocr_digits(self):
        self.assertEqual(F.batch_key("Batch I"), "BATCH 1")
        self.assertEqual(F.batch_key("Batch II"), "BATCH 11")
        self.assertEqual(F.batch_key("Batch 13."), "BATCH 13")
        self.assertEqual(F.batch_key("batch 2"), "BATCH 2")
        self.assertEqual(F.batch_key("Batch 10"), "BATCH 10")

    def test_not_a_batch(self):
        self.assertIsNone(F.batch_key("batch -23"))
        self.assertIsNone(F.batch_key("21."))
        self.assertIsNone(F.batch_key("Name"))


class BatchShown(unittest.TestCase):
    def test_batch_shown(self):
        self.assertTrue(F.batch_shown(" Batch 2 System.Data.DataRowView", "Batch 2"))
        self.assertTrue(F.batch_shown("patch 2", "Batch 2"))
        self.assertTrue(F.batch_shown("Batch I", "Batch 1"))
        self.assertFalse(F.batch_shown("patch   System.Data.DataRowView", "Batch 2"))   # 08:29 run: digit lost
        self.assertFalse(F.batch_shown("Batch 10", "Batch 1"))
        self.assertFalse(F.batch_shown("Batch 12", "Batch 2"))
        self.assertFalse(F.batch_shown("Batch 2", "Batch 12"))


class LotOnLine(unittest.TestCase):
    def test_lot_on_line(self):
        self.assertIsNone(F.lot_on_line({"BatchNo": "FN0628/09122601", "Qty": "1.0000"}, "FN0628/09122601", 1))
        self.assertIsNone(F.lot_on_line({"BatchNo": "FNO628/09122601", "Qty": "4"}, "FN0628/09122601", 4))
        self.assertIn("BatchNo", F.lot_on_line({"BatchNo": "", "Qty": "1"}, "FN0628/09122601", 1))
        self.assertIn("BatchNo", F.lot_on_line({}, "FN0628/09122601", 1))
        self.assertIn("Qty", F.lot_on_line({"BatchNo": "FN0628/09122601", "Qty": "2"}, "FN0628/09122601", 1))


class SearchBox(unittest.TestCase):
    def test_search_box_at(self):
        wd = lambda t, x, y: {"text": t, "x": x, "y": y, "w": 50, "h": 14}
        at = F.search_box_at([wd("Batch", 100, 300), wd("Contains", 200, 300), wd("Search", 500, 302)])
        self.assertTrue(at and 250 < at[0] < 500 and 300 <= at[1] <= 314)
        self.assertIsNone(F.search_box_at([wd("Contains", 200, 300)]))
        self.assertEqual(F.search_box_at([wd("Search", 764, 334)]), (694, 341))
        self.assertIsNone(F.search_box_at([wd("Contains", 200, 300), wd("Search", 500, 400)]))


class ExistingLot(unittest.TestCase):
    wd = staticmethod(lambda t, x, y, w=40, h=10: {"text": t, "x": x, "y": y, "w": w, "h": h})

    def test_grid_cell(self):
        W = self.wd
        qh = W("Quantity", 390, 291)
        words = [W("Batch", 200, 270), W("Number", 245, 270), W("Batch", 245, 291), W("Number", 280, 291),
                 qh, W("1", 210, 301, 5, 9), W("2", 210, 312, 5, 9)]
        self.assertEqual(F.lot_grid_cell(words, qh), (275, 305.5))
        self.assertIsNone(F.lot_grid_cell([qh], qh))

    def test_lot_in_list(self):
        W = self.wd
        ws = [W("FG0889/18072601", 230, 313), W("FGO889/20072601", 230, 324), W("FGC889/09122601", 230, 335)]
        self.assertIs(F.lot_in_list(ws, "FG0889/09122601"), ws[2])
        self.assertIsNone(F.lot_in_list(ws, "FG0889/10122601"))

    def test_saved_doc(self):
        self.assertEqual(F.saved_doc("x | Saved as FGRN-26-27/8461 [Posted] | 26-27/ 8462"), "FGRN-26-27/8461")
        self.assertIsNone(F.saved_doc("FG Receipt | 26-27/ 8462 | Draft"))


class PrePost(unittest.TestCase):
    def test_pre_post(self):
        ok = {"lot": "FG0889/09122601", "saved": True}
        self.assertIsNone(F.pre_post_problem({"Qty": "2"}, ok, 2))
        self.assertIsNone(F.pre_post_problem({"Qty": "2.000", "BatchNo": "FG0889/09122601"}, ok, "2"))
        self.assertIn("not the challan qty", F.pre_post_problem({"Qty": "143"}, ok, 2))
        self.assertIn("no lot", F.pre_post_problem({"Qty": "2"}, None, 2))
        self.assertIn("BatchNo", F.pre_post_problem({"Qty": "2", "BatchNo": "FG0889/10122601"}, ok, 2))
        self.assertIn("not a number", F.pre_post_problem({"Qty": ""}, ok, 2))


class LotDates(unittest.TestCase):
    def test_shelf_life(self):
        t = {"FGO611": 180, "FG0069": 90, "BAD": "x", "NEG": -1}
        self.assertEqual(F.shelf_life("FGO611", t), 180)
        self.assertEqual(F.shelf_life(" FG0069 ", t), 90)
        for c in ("FG0001", "BAD", "NEG", "", None):
            self.assertIsNone(F.shelf_life(c, t))

    def test_dates(self):
        self.assertEqual(F.lot_dates("2026-12-07", 180), ("07/12/2026", "05/06/2027"))
        self.assertEqual(F.lot_dates("2026-12-07T00:00:00", 0), ("07/12/2026", "07/12/2026"))
        with self.assertRaises(F.Stop):
            F.lot_dates(None, 180)

    def test_date_shown(self):
        self.assertTrue(F.date_shown("07/12/2026", "07/12/2026"))
        self.assertTrue(F.date_shown("O7-I2-2O26 15", "07/12/2026"))
        self.assertFalse(F.date_shown("Show Calendar 15", "07/12/2026"))
        self.assertFalse(F.date_shown("08/12/2026", "07/12/2026"))


class SaveSteps(unittest.TestCase):
    def tearDown(self):
        F.ARMED = False
        F.ALLOWED.clear()

    def test_armed_allows_each_button_once(self):
        clicks = []
        F.D.click = lambda x, y, double=False: clicks.append((x, y))
        F.arm()
        F.press(1, 1, "Save & Add")
        F.press(1, 1, "Save")
        F.press(1, 1, "Post")
        F.press(1, 1, "Post")      # owner 2026-12-09: Post again after the packing Ok (at most twice)
        self.assertEqual(len(clicks), 4)
        for b in ("Save & Add", "Save", "Post"):
            with self.assertRaises(F.Stop, msg=b):
                F.press(1, 1, b)
        for b in ("Delete", "Revise", "Submit", "Approve", "Post & Print", "Add Rows"):
            with self.assertRaises(F.Stop, msg=b):
                F.press(1, 1, b)
        self.assertEqual(len(clicks), 4)

    def test_lot_norm(self):
        self.assertEqual(F.lot_norm("FN0069/05122601"), "FN0069/05122601")
        self.assertEqual(F.lot_norm("FNOO69/O512260I"), "FN0069/05122601")
        self.assertEqual(F.lot_norm("FN0069 / 05122601"), "FN0069/05122601")
        # run 2026-12-08 12:24: OCR read FG01158/08122601 as below; the same lot read correctly matches
        self.assertEqual(F.lot_norm("FGC1158/081226C1"), "FG01158/08122601")
        self.assertEqual(F.lot_norm("FGO1158/08122601"), F.lot_norm("FGC1158/081226C1"))
        for s in ("FN0069", "Batch Number", "07/12/2026", "", None):
            self.assertIsNone(F.lot_norm(s), s)

    def test_lot_by_alias(self):
        # DASH-FG-198: PACT showed F2B042/12122601, OCR read 28042/12122601
        self.assertEqual(F.lot_by_alias(["28042/12122601"], "F2B042"), "F2B042/12122601")
        self.assertEqual(F.lot_by_alias(["F2B042/12122601"], "F2B042"), "F2B042/12122601")
        self.assertEqual(F.lot_by_alias(["Batch Number *", "F28O42 / 1212260I"], "F2B042"), "F2B042/12122601")
        self.assertIsNone(F.lot_by_alias(["99042/12122601"], "F2B042"))          # another item
        self.assertIsNone(F.lot_by_alias(["28042/12122601", "F2B042/13122601"], "F2B042"))  # reads disagree
        self.assertIsNone(F.lot_by_alias(["28042/1212260"], "F2B042"))           # date part short
        self.assertIsNone(F.lot_by_alias(["28042/12122601"], ""))
        self.assertIsNone(F.lot_by_alias(["11/12/2026"], "F2B042"))

    def test_added_counts(self):
        self.assertEqual(F.added_counts("Added: Batch Numbers 0 of 10"), (0.0, 10.0))
        self.assertEqual(F.added_counts("Added : Batch Numbers 2.5 of 2.5"), (2.5, 2.5))
        self.assertEqual(F.added_counts("Added: Batch Numbers O of 1,200"), (0.0, 1200.0))
        self.assertIsNone(F.added_counts("Generate Batch Numbers"))

    def test_rate_check(self):
        rates = {"FG0042": {"last": 820.2951, "doc": "FGRN-26-27/8001"}, "FGO611": {"last": 122.5676}}
        self.assertEqual(F.rate_check("FGO611", "130.5", rates), 130.5)
        self.assertEqual(F.rate_check("FG0042", "1,000.00", rates), 1000.0)
        for code, p in (("FG0042", "NaN"), ("FG0042", "0.00000000"), ("FG0042", ""), ("FG0042", None)):
            with self.assertRaises(F.Stop, msg=(code, p)):
                F.rate_check(code, p, rates)
        # owner 2026-12-09: a jump from the last rate, or no last rate, is info only
        self.assertEqual(F.rate_check("FGO611", "82235.73", rates), 82235.73)
        self.assertEqual(F.rate_check("FG9999", "50", rates), 50.0)
        self.assertIn("OUTSIDE", F.rate_note("FGO611", 10.0, rates))
        self.assertIn("within", F.rate_note("FGO611", 130.5, rates))
        self.assertIn("no past", F.rate_note("FG9999", 50.0, rates))

    def test_doc_from_text(self):
        self.assertEqual(F.doc_from_text("Saved as FGRN-26-27/8423 [Posted]"), "FGRN-26-27/8423")
        self.assertEqual(F.doc_from_text("Saved as 26-27/8423"), "26-27/8423")
        self.assertIsNone(F.doc_from_text("Saved Succesfully"))
        self.assertIsNone(F.doc_from_text("07/12/2026"))

    def test_issue_not_posted_text(self):
        import re
        seen = "Warning | The Issue voucher posting process has not been | completed. | 0K"   # run 2026-12-08 12:54
        self.assertRegex(seen, re.compile(F.ISSUE_NOT_POSTED, re.I))
        self.assertNotRegex("Saved as FGRN-26-27/8424 [Posted]", re.compile(F.ISSUE_NOT_POSTED, re.I))
        self.assertTrue(issubclass(F.NotPosted, F.Stop))

    def test_narration(self):
        self.assertEqual(F.narration_text("DASH-FG-124"), "Entered by AI - DASH-FG-124")


class QtySame(unittest.TestCase):
    def test_same(self):
        self.assertTrue(F.qty_same("104.0000", "104"))
        self.assertTrue(F.qty_same("104", "104"))
        self.assertFalse(F.qty_same("143", "104"))
        self.assertFalse(F.qty_same("", "104"))
        self.assertFalse(F.qty_same(None, "104"))

    def test_expiry_364(self):
        self.assertEqual(F.lot_dates("2026-12-09", F.FG_EXPIRY_DAYS), ("09/12/2026", "08/12/2027"))


class RobotReport(unittest.TestCase):
    NOTES = ["11:21:51 Batch Allocation list (OCR): Name | Batch 10 | Batch 2 | batch 25 | Batch 3",
             "11:21:53 Batch Allocation = Batch 3", "11:23:47 NOT posting: no lot"]

    def test_batch_list_seen(self):
        self.assertEqual(F.batch_list_seen(self.NOTES), ["Name", "Batch 10", "Batch 2", "batch 25", "Batch 3"])
        self.assertIsNone(F.batch_list_seen(["nothing"]))

    def test_last_step_shot(self):
        names = ["0-start.jpg", "7a-batch-allocation-list.jpg", "7b-batch-allocation-set.jpg",
                 "8-after-qty-no-lot-window.jpg", "4-end.jpg", "5-draft-closed.jpg", "log.txt", "10-x.jpg"]
        self.assertEqual(F.last_step_shot(names), "10-x.jpg")
        self.assertEqual(F.last_step_shot(names[:4]), "8-after-qty-no-lot-window.jpg")
        self.assertIsNone(F.last_step_shot(["4-end.jpg", "log.txt"]))

    def test_run_report(self):
        rep = F.run_report({"error": "NOT posted: no lot", "item": ["FG0154"]}, self.NOTES,
                           {"ref": "DASH-FG-146", "batch": 3, "job_name": "J"})
        self.assertEqual(rep["batch_wanted"], "Batch 3")
        self.assertTrue(rep["batch_found"])
        self.assertEqual(rep["reason"], "NOT posted: no lot")
        rep = F.run_report({}, self.NOTES, {"ref": "DASH-FG-1", "batch": 5})
        self.assertFalse(rep["batch_found"])


class PostWithoutLotWindow(unittest.TestCase):
    def test_no_lot_window_allowed(self):
        self.assertIsNone(F.pre_post_problem({"Qty": "104"}, None, 104, no_lot_window=True))

    def test_no_lot_window_still_checks_qty(self):
        self.assertIn("not the challan qty", F.pre_post_problem({"Qty": "104"}, None, 185, no_lot_window=True))

    def test_lot_window_opened_but_not_saved_blocks(self):
        self.assertIn("no lot", F.pre_post_problem({"Qty": "104"}, {"saved": False}, 104, no_lot_window=False))
        self.assertIn("no lot", F.pre_post_problem({"Qty": "104"}, None, 104))


class LotDropDownArrow(unittest.TestCase):
    def w(self, t, x, y=284, h=12, wd=40):
        return {"text": t, "x": x, "y": y - h / 2, "w": wd, "h": h}

    def test_arrow_left_of_next_header(self):
        qh = self.w("Quantity", 422)
        words = [self.w("#", 37), self.w("Batch", 101), self.w("Number", 140), self.w("Manufactu...", 227),
                 self.w("Expiry", 319), qh]
        self.assertEqual(F.lot_dd_arrow(words, qh, (131, 308)), (205, 308))

    def test_no_next_header(self):
        qh = self.w("Quantity", 422)
        self.assertIsNone(F.lot_dd_arrow([self.w("Batch", 101), qh], qh, (131, 308)))


class LotKey(unittest.TestCase):
    def test_alias_with_digit_one(self):
        self.assertIsNone(F.lot_on_line({"BatchNo": "F1B041/09122601", "Qty": "194"}, "FIB041/09122601", 194))

    def test_other_lot_still_refused(self):
        self.assertIsNotNone(F.lot_on_line({"BatchNo": "F1B041/08122601", "Qty": "194"}, "FIB041/09122601", 194))


class Packing(unittest.TestCase):
    def w(self, t, x, y, wd=40, h=12):
        return {"text": t, "x": x, "y": y, "w": wd, "h": h}

    def words(self, var4="34,855.09"):
        W = self.w
        return [W("Product", 145, 278), W("Code", 195, 278), W("QtyonHand", 690, 278), W("Qty", 820, 278),
                W("VarQty", 885, 278, 45),
                W("WP0105", 107, 305), W("25,065.6997", 680, 305), W("60.567010", 790, 305), W("22,643.02", 885, 305),
                W("RM0421", 107, 330), W("5.000000", 790, 330), W("11,409.44", 885, 330),
                W("RM0393", 107, 355), W("1,55,796.41", 880, 355),
                W("RM0270", 107, 380), W(var4, 885, 380),
                W("2,24,703.96", 880, 541)]

    def test_rows(self):
        rows = F.packing_var_rows(self.words())
        self.assertEqual(rows, [("WP0105", 22643.02), ("RM0421", 11409.44), ("RM0393", 155796.41), ("RM0270", 34855.09)])
        self.assertIsNone(F.packing_problem(rows))

    def test_negative_refused(self):
        rows = F.packing_var_rows(self.words("-12.50"))
        self.assertEqual(rows[-1], ("RM0270", -12.5))
        self.assertIn("RM0270", F.packing_problem(rows))

    def test_unread_refused(self):
        self.assertIsNotNone(F.packing_problem([]))
        self.assertIsNotNone(F.packing_problem([("RM0270", None)]))

    def test_dashboard_rule_only_stops_when_no_row_read(self):
        # owner 2026-12-15: PM issue checked on the dashboard; unread / negative Var Qty go ahead
        self.assertIsNone(F.packing_problem_dash([("RM0393", None), ("RM0270", 1.0)]))
        self.assertIsNone(F.packing_problem_dash([("RM0270", -5.0)]))
        self.assertIsNotNone(F.packing_problem_dash([]))

    def test_grid_rows(self):
        g = [{"Product Code": "WP0105", "VarQty": "22643.02"}, {"Product Code": "RM0393", "VarQty": "155796.41"},
             {"Product Code": "", "VarQty": ""}]
        self.assertEqual(F.packing_rows_from_grid(g), [("WP0105", 22643.02), ("RM0393", 155796.41)])

    def test_loose_num_for_varqty(self):
        self.assertEqual(F.loose_num("1.66.008.81"), 166008.81)          # commas read as dots
        self.assertEqual(F.loose_num("50.09.840.77"), 5009840.77)
        self.assertEqual(F.loose_num("l,66,008.81"), 166008.81)           # leading 1 read as l
        self.assertEqual(F.loose_num("I,65,293.91"), 165293.91)
        self.assertEqual(F.loose_num("1,66,0O8.81"), 166008.81)
        self.assertEqual(F.loose_num("-1.66.008.81"), -166008.81)         # the sign is never lost
        self.assertEqual(F.loose_num("(1.344.717.06)"), -1344717.06)
        self.assertIsNone(F.loose_num("Pcs"))
        self.assertIsNone(F.loose_num("Stage"))
        self.assertIsNone(F.loose_num("lO"))                              # too few digits to be a quantity
        self.assertIsNone(F.loose_num("12a4.5"))
        self.assertEqual(F.var_num("1,55,796.41"), 155796.41)             # a clean number is read as before
        self.assertEqual(F.var_num("-12.5"), -12.5)
        h = {"text": "VarQty", "x": 540, "y": 170, "w": 40, "h": 12}
        line = [{"text": "RM0393", "x": 60, "y": 238, "w": 40, "h": 10}, {"text": "40.092879", "x": 480, "y": 238, "w": 50, "h": 10},
                {"text": "1.66.008.81", "x": 536, "y": 238, "w": 56, "h": 10}, {"text": "0.01986400", "x": 600, "y": 238, "w": 55, "h": 10}]
        self.assertEqual(F.var_cell(line, h), 166008.81)

    def test_ind_num(self):
        self.assertEqual(F.ind_num("(1,200.5)"), -1200.5)
        self.assertIsNone(F.ind_num("Pcs"))


class FgGridHeads(unittest.TestCase):
    def test_heads(self):
        self.assertTrue(F.is_fg_grid_heads(["Product Alias Code", "Product Code", "Stages", "Product Name", "Units", "Qty"]))
        self.assertFalse(F.is_fg_grid_heads(["Product Code", "VarQty"]))   # packing window grid
        self.assertFalse(F.is_fg_grid_heads([]))
        self.assertFalse(F.is_fg_grid_heads(None))


class AfterPost(unittest.TestCase):
    def test_doc_no_across_boxes(self):
        self.assertEqual(F.doc_no_in("Doc Date * | Doc No * | 10/12/2026 | 26-27/ | 8493 | Narration"), ("26-27/", "8493"))
        self.assertIsNone(F.doc_no_in("Doc No *"))

    def test_blank_line(self):
        self.assertTrue(F.is_blank_line({"Product Code": "", "Qty": " ", "Production Order": None, "Units": "Pkt"}))
        self.assertTrue(F.is_blank_line({}))
        self.assertFalse(F.is_blank_line({"Product Code": "FGO911", "Qty": "10.0000"}))


class WaitScale(unittest.TestCase):
    def test_scale(self):
        import fg_desktop as F
        self.assertEqual(F.wait_scale("1"), 1.0)
        self.assertEqual(F.wait_scale(" 0.6\n"), 0.6)
        self.assertEqual(F.wait_scale("0"), 0.2)
        self.assertEqual(F.wait_scale("9"), 1.5)
        self.assertEqual(F.wait_scale("x"), 0.5)


class Fixes20261211(unittest.TestCase):
    def test_lot_digit_in_prefix(self):
        self.assertEqual(F.lot_norm("F2B042/11122601"), "F2B042/11122601")
        self.assertEqual(F.lot_norm("FN01227/10122601"), "FN01227/10122601")
        self.assertEqual(F.lot_norm("FNOO69/O512260I"), "FN0069/05122601")
        self.assertIsNone(F.lot_norm("Show Calendar"))

    def test_saved_range(self):
        b = {"prefix": "26-27/", "no": "8553", "badge": "Draft"}
        a = {"prefix": "26-27/", "no": "8555", "badge": "Draft"}
        self.assertEqual(F.saved_range(b, a, True), ["26-27/", 8553, 8554])
        self.assertIsNone(F.saved_range(b, a, False))            # line 1 not empty: not proof of a save
        self.assertIsNone(F.saved_range(b, b, True))             # same number: nothing saved
        self.assertIsNone(F.saved_range(b, dict(a, no="8599"), True))   # too far
        self.assertIsNone(F.saved_range(b, dict(a, badge="Posted"), True))
        self.assertEqual(F.range_text(["26-27/", 8553, 8554]), "26-27/8553-8554")
        self.assertEqual(F.range_text(["26-27/", 8553, 8553]), "26-27/8553")

    def test_packing_cells(self):
        W = lambda t, x, y: {"text": t, "x": x, "y": y, "w": 40, "h": 14}
        words = [W("VarQty", 900, 100), W("WP0047", 100, 140), W("RM0450", 100, 170), W("45,446.19", 890, 170)]
        cells = F.packing_cells(words, [("WP0047", None), ("RM0450", 45446.19)])
        self.assertEqual([c for c, _ in cells], ["WP0047"])
        l, t, r, b = cells[0][1]
        self.assertTrue(l < 900 < r and t < 147 < b)


class VarCell(unittest.TestCase):
    def test_long_number(self):
        W = lambda t, x, w=40: {"text": t, "x": x, "y": 170, "w": w, "h": 14}
        h = {"text": "VarQty", "x": 900, "y": 100, "w": 50, "h": 14}
        # long right-aligned number sticking out left of the header
        self.assertEqual(F.var_cell([W("RM0441", 100), W("1,344,926.25", 862, 90)], h), 1344926.25)
        # the neighbour column (right edge far from VarQty's) is not taken
        self.assertIsNone(F.var_cell([W("RM0441", 100), W("12.00", 760, 40)], h))
        self.assertEqual(F.var_cell([W("RM0441", 100), W("12.00", 760, 40), W("45.50", 912, 38)], h), 45.5)



class SearchPickConfirmed(unittest.TestCase):
    """2026-12-11: after the pasted search, PACT's selection must confirm the batch."""
    def test_selected_row_text(self):
        after = ("System.Data.DataRowView", (1, 2), ["Batch 1", "B1"])
        self.assertTrue(F.search_pick_confirmed(after, None, "Batch 1", ""))

    def test_batch_10_is_not_batch_1(self):
        after = ("System.Data.DataRowView", (1, 2), ["Batch 10"])
        self.assertEqual(F.search_pick_confirmed(after, (1, 2), "Batch 1", ""), "")

    def test_new_row_and_box_shows(self):
        after = ("System.Data.DataRowView", (7, 9), [])
        self.assertTrue(F.search_pick_confirmed(after, None, "Batch 2", "Batch 2"))
        self.assertTrue(F.search_pick_confirmed(after, ("x", (7, 8), []), "Batch 2", "Batch 2"))

    def test_no_selection_or_same_row(self):
        self.assertEqual(F.search_pick_confirmed(None, None, "Batch 1", "Batch 1"), "")
        same = ("System.Data.DataRowView", (7, 9), [])
        self.assertEqual(F.search_pick_confirmed(same, same, "Batch 1", "Batch 1"), "")
        self.assertEqual(F.search_pick_confirmed(("x", (), []), ("x", (), []), "Batch 1", "Batch 1"), "")

    def test_box_must_show_it(self):
        after = ("System.Data.DataRowView", (7, 9), [])
        self.assertEqual(F.search_pick_confirmed(after, None, "Batch 1", "Batch 12"), "")



class SlipFields(unittest.TestCase):
    def test_posted(self):
        res = {"ok": True, "saved": True, "writes": ["lot FG0911/11122601", "post"],
               "line_before_post": {"Product Name": "Lal Mirch Parantha (150 Gms) ", "Units": "Pkt", "BatchNo": "FGO911/11122601"}}
        self.assertEqual(F.slip_fields(res, {"batch": 1, "qty": 10}),
                         {"product": "Lal Mirch Parantha (150 Gms)", "uom": "Pkt", "batch_alloc": "Batch 1",
                          "batch_no": "FG0911/11122601", "qty": 10, "mfg": None})

    def test_mfg_only_when_typed(self):
        res = {"ok": True, "saved": True, "writes": ["lot FN0628/30122601", "post"], "lot_mfg": "2026-12-30",
               "lot_dates": {"Manufactury Date": "30/12/2026"}, "line_before_post": {"Product Name": "Aloo Tikki", "Units": "Pkt"}}
        self.assertEqual(F.slip_fields(res, {"batch": 1, "qty": 131})["mfg"], "2026-12-30")
        res.pop("lot_dates")   # a lot PACT already listed: its own dates, nothing typed
        self.assertIsNone(F.slip_fields(res, {"batch": 1, "qty": 131})["mfg"])

    def test_not_posted(self):
        self.assertIsNone(F.slip_fields({"ok": False}, {"batch": 1, "qty": 10}))



class PackingReread20261211(unittest.TestCase):
    def test_split_number_joined(self):
        ws = F.join_close([{"text": "-1,344,", "x": 800, "y": 5, "w": 50, "h": 10},
                           {"text": "717.06", "x": 853, "y": 5, "w": 45, "h": 10}])
        self.assertEqual([w["text"] for w in ws], ["-1,344,717.06"])
        h = {"text": "VarQty", "x": 850, "y": 0, "w": 50, "h": 10}
        self.assertEqual(F.var_cell(ws, h), -1344717.06)

    def test_reread_value(self):
        h = {"text": "VarQty", "x": 850, "y": 0, "w": 50, "h": 10}
        split_neg = [{"text": "-1,344,", "x": 800, "y": 5, "w": 50, "h": 10},
                     {"text": "717.06", "x": 853, "y": 5, "w": 45, "h": 10}]
        self.assertEqual(F.reread_value(split_neg, h), -1344717.06)
        # Qty cell close on the left: joining breaks it, the reading as given still works
        near = [{"text": "10.000000", "x": 700, "y": 5, "w": 80, "h": 10},
                {"text": "1,344,717.06", "x": 785, "y": 5, "w": 113, "h": 10}]
        self.assertEqual(F.reread_value(near, h), 1344717.06)
        self.assertIsNone(F.reread_value([], h))

    def test_far_words_stay_apart(self):
        ws = F.join_close([{"text": "RM0441", "x": 100, "y": 5, "w": 50, "h": 10},
                           {"text": "12.5", "x": 300, "y": 5, "w": 30, "h": 10}])
        self.assertEqual(len(ws), 2)

    def test_code_o_zero(self):
        words = [{"text": "VarQty", "x": 850, "y": 0, "w": 50, "h": 10},
                 {"text": "RMO441", "x": 100, "y": 40, "w": 50, "h": 10}]
        cells = F.packing_cells(words, [("RM0441", None)], 230, 16)
        self.assertEqual(cells, [("RM0441", (620, 29, 930, 61))])



class LinkInfoUsedUp(unittest.TestCase):
    def test_used_up(self):
        f = F.link_info_used_up
        self.assertEqual(f(["FG0024", "Chilli", "Garlic", "Soy", "Sauce", "(10", "Pkt/Bt-", "204", "234", "Bunch"]), ("204", "234"))
        self.assertEqual(f(["FG0006", "Vanilla", "Avocado", "(300ML)", "582,900.0000", "72", "76", "Bottle"]), ("72", "76"))
        self.assertEqual(f(["FG0021", "Tomato", "Concasse", "(20", "Pkt/Bunch)", "694,000.0000", "61", "61", "Bunch"]), ("61", "61"))

    def test_left(self):
        f = F.link_info_used_up
        self.assertIsNone(f(["FG0911", "Lal", "Mirch", "Parantha-Apni", "Mandi", "(", "174,749.0000", "703", "666", "37.0000", "37.0000", "Pkt"]))
        self.assertIsNone(f(["FG0006", "Vanilla", "Avocado", "(300ML)", "579,900.0000", "72", "66", "6.0000", "6.0000", "Bottle"]))
        self.assertIsNone(f(["FG0628", "Aloo", "Tikki", "42,500.0000", "120", "68", "52.0000", "52.0000", "Container"]))

    def test_unreadable_goes_on(self):
        self.assertIsNone(F.link_info_used_up(["FG0037", "Paneer", "Tikka", "Container"]))
        self.assertIsNone(F.link_info_used_up([]))
        self.assertEqual(F.link_info_used_up(["FG1", "x", "50", "38", "0.0000", "0.0000", "Pkt"]), ("50", "38"))



class StageKey(unittest.TestCase):
    def test_ocr_forms(self):
        for t in ("Stage 1", "stage l", "Stage I", "STAGE 1.", "Stage|1"):
            self.assertEqual(F.stage_key(t), "STAGE 1", t)
        self.assertEqual(F.stage_key("Stage 2"), "STAGE 2")
        self.assertEqual(F.stage_key("Stage 12"), "STAGE 12")
        self.assertIsNone(F.stage_key("Stages"))
        self.assertNotEqual(F.stage_key("Stage 2"), F.stage_key("Stage 1"))


def wd(t, x, y, w=40, h=12):
    return {"text": t, "x": x, "y": y, "w": w, "h": h}


def ln(*ws):
    return {"text": " ".join(w["text"] for w in ws), "x": ws[0]["x"], "y": ws[0]["y"], "w": 100, "h": 12, "words": list(ws)}


class OwnReceipt(unittest.TestCase):
    WANT = {"code": "FG0668", "lot": "FN0668/16122601", "qty": 20}
    OURS = {"Product Code": "FG0668", "BatchNo": "FN0668/16122601", "Qty": "20.0000"}
    DAL = {"Product Code": "FG0835", "BatchNo": "FN0835/16122601", "Qty": "96"}

    def test_problem(self):
        self.assertIsNone(F.own_receipt_problem(self.OURS, self.WANT))
        self.assertIsNone(F.own_receipt_problem(dict(self.OURS, **{"Product Code": "FGO668", "BatchNo": "FNO668/16122601"}),
                                                self.WANT))          # DASH-FG-315: letter O in PACT
        for bad in (dict(self.OURS, **{"Product Code": "FG0053"}), self.DAL, dict(self.OURS, Qty="243"), dict(self.OURS, BatchNo="FN0668/15122601"), {}, None):
            self.assertTrue(F.own_receipt_problem(bad, self.WANT))

    def find(self, receipts, draft, guess):
        """PACT stand-in: receipts {number: line 1}, the form on blank draft `draft`."""
        st = {"n": draft, "draft": True, "t": ""}

        class El:
            def __init__(s, k): s.k = k
            def window_text(s): return str(st["n"])
            def rectangle(s): return type("R", (), dict(left=s.k, right=s.k, top=0, bottom=0))()
        def click(x, y, double=False):
            if double:
                return
            if x == 1:
                st["n"], st["draft"] = st["n"] - 1, False
            elif st["n"] + 1 in receipts:
                st["n"] += 1
            else:
                st["n"], st["draft"] = st["n"] + 1, True
        def keys(k):
            # owner 2026-12-21: number typed into Doc No + Enter (+ PACT's two questions, Yes) = that saved receipt
            if k.isdigit():
                st["t"] = k
                return
            if k == "{ENTER}" and st["t"]:
                n = int(st["t"])
                if n in receipts or (typed_ok and n in typed_ok):
                    st["n"], st["draft"] = n, False
                st["t"] = ""
        D, keep = F.D, {}
        new = {"by_id": lambda w, i, t: El({"btnPrev": 1, "btnNext": 2}.get(i, 3)), "click": click, "keys": keys,
               "dialogs": lambda w: [], "ocr": lambda *a, **k: [{"text": "[Draft]" if st["draft"] else "[Posted]"}],
               "wait_until": lambda fn, *a, **k: fn()}
        typed_ok = getattr(self, "typed_ok", None)
        for k, v in new.items():
            keep[k] = getattr(D, k, None); setattr(D, k, v)
        nap, line, paste = F.nap, F.line_one_plain, F.paste
        F.nap, F.line_one_plain = (lambda s: None), (lambda w: (receipts.get(st["n"], {}), None))
        F.paste = lambda t: st.update(t=t)
        try:
            return F.find_own_receipt(El(0), str(guess), self.WANT, lambda t: None)
        finally:
            F.nap, F.line_one_plain, F.paste = nap, line, paste
            for k, v in keep.items():
                setattr(D, k, v)

    def test_number_was_ours(self):
        self.assertEqual(self.find({8795: self.OURS}, 8796, 8795), "8795")

    def test_another_person_saved_first(self):
        self.assertEqual(self.find({8795: self.DAL, 8796: self.OURS}, 8796, 8795), "8796")      # DASH-FG-311
        self.assertEqual(self.find({8795: self.DAL, 8796: self.DAL, 8797: self.OURS}, 8796, 8795), "8797")

    def test_blank_draft_reuses_the_number(self):
        # DASH-FG-557 (2026-12-21): after Post the blank draft showed 9067 (the saved receipt's own number) as Draft;
        # typing 9067 into Doc No + Enter twice opens the posted 9067
        self.assertEqual(self.find({9067: self.OURS}, 9067, 9067), "9067")

    def test_not_found_is_an_error(self):
        with self.assertRaises(F.Stop):
            self.find({8795: self.DAL, 8796: self.DAL}, 8796, 8795)


class OwnReceiptOcr(unittest.TestCase):
    def test_both_read(self):
        L = [{"text": "FGO640 Whole Wheat Roti F2B042/16122601 1", "words": [{"text": "FGO640"}, {"text": "F2B042/16122601"}]}]
        self.assertTrue(F.ours_by_ocr(L, {"code": "FG0640", "lot": "F2B042/16122601"}))

    def test_lot_misread_falls_back(self):
        L = [{"text": "FG0640 28042/16122601", "words": [{"text": "FG0640"}, {"text": "28042/16122601"}]}]
        self.assertFalse(F.ours_by_ocr(L, {"code": "FG0640", "lot": "F2B042/16122601"}))

    def test_other_item(self):
        L = [{"text": "FG0668 F2B042/16122601", "words": []}]
        self.assertFalse(F.ours_by_ocr(L, {"code": "FG0640", "lot": "F2B042/16122601"}))


    def test_slash_dropped_or_read_as_i(self):
        want = {"code": "FG0668", "lot": "FN0668/16122601"}
        self.assertTrue(F.ours_by_ocr([{"text": "FG0668 FN066816122601", "words": []}], want))
        self.assertTrue(F.ours_by_ocr([{"text": "FG0668 FN0668I16122601", "words": []}], want))
        self.assertTrue(F.ours_by_ocr([{"text": "FG0668 FN0668 / 16122601", "words": []}], want))
        self.assertFalse(F.ours_by_ocr([{"text": "FG0668 FN0668/16122602", "words": []}], want))


class YieldReceived(unittest.TestCase):
    def test_header(self):
        L = [ln(wd("Product", 700, 470), wd("Code", 750, 470), wd("Balance", 1000, 471), wd("Yield/Reci...", 1080, 471, 60)),
             ln(wd("Yield", 10, 900))]
        self.assertEqual(F.yield_header_x(L, 470), 1110)
        self.assertIsNone(F.yield_header_x(L[:0], 470))
        self.assertIsNone(F.yield_header_x([L[1]], 470))

    def test_taken(self):
        b = "FG0640 | Soya Keema Matar - Apni Mandi | 346 | 376 | Kg"
        self.assertTrue(F.yield_taken(b, "FG0640 | Soya Keema Matar - Apni Mandi | 346 | 376 | 10", 10))
        self.assertTrue(F.yield_taken(b, "FG0640 | Soya Keema Matar | 346 | 376 | 0 | 346.0000 | Kg", 346))   # qty = the Qty cell
        self.assertFalse(F.yield_taken(b, b, 10))                                    # nothing changed
        self.assertFalse(F.yield_taken(b, "FG0640 | Soya | 346 | 376 | 1 | Kg", 10))  # another number
        self.assertFalse(F.yield_taken(b, "", 10))


class FastFlow(unittest.TestCase):
    """Owner 2026-12-15: FG enters by one OCR of the form, nothing of line 1 read back."""
    FORM = [ln(wd("[Draft]", 331, 154)), ln(wd("Doc", 417, 199), wd("No", 445, 199), wd("*", 470, 199)),
            ln(wd("26-27/", 421, 221)), ln(wd("8586", 616, 221)), ln(wd("Narration", 15, 257, 55)),
            ln(wd("Batch", 816, 396), wd("Allocation", 860, 396), wd("*", 920, 396)),
            ln(wd("TotalPrecQty", 816, 352)),
            ln(wd("Units", 687, 459), wd("Qty", 775, 459, 20, 12), wd("JobSize", 864, 459)),
            ln(wd("FN0061", 70, 485), wd("FG0061", 196, 485), wd("Stage", 308, 485), wd("5", 800, 485))]

    def test_qty_cell(self):
        self.assertEqual(F.qty_cell_at(self.FORM, "FG0061"), (785, 491))
        self.assertEqual(F.qty_cell_at(self.FORM, "FGO061"), (785, 491))   # OCR O for 0
        self.assertIsNone(F.qty_cell_at(self.FORM, "FG0099"))               # not the line's item
        self.assertIsNone(F.qty_cell_at(self.FORM[:7], "FG0061"))           # no grid header read

    def test_doc_state(self):
        self.assertEqual(F.doc_state_from(self.FORM), {"prefix": "26-27/", "no": "8586", "badge": "Draft"})
        self.assertEqual(F.doc_state_from([ln(wd("[Posted]", 331, 154))])["badge"], "Posted")

    def test_blank_form(self):
        self.assertFalse(F.form_is_blank(self.FORM))                         # line 1 shows FG0061
        self.assertTrue(F.form_is_blank(self.FORM[:8]))                      # Draft, nothing under the header
        self.assertFalse(F.form_is_blank([ln(wd("[Posted]", 331, 154))] + self.FORM[1:8]))
        self.assertFalse(F.form_is_blank(self.FORM[:7]))                     # header not read: not sure

    def test_post_left_of_delete(self):
        ws = [wd("Barcode", 1300, 176), wd("New", 1430, 176), wd("Post", 1475, 176, 20), wd("Delete", 1514, 176),
              wd("Post", 1554, 176, 20)]
        self.assertEqual(F.post_from_words(ws), (1485, 156))
        self.assertIsNone(F.post_from_words([wd("Post", 1475, 176), wd("Post", 1554, 176)]))

    def test_new_left_of_post(self):
        ws = [wd("Barcode", 1300, 176), wd("New", 1430, 176, 20), wd("Post", 1475, 176, 20), wd("Delete", 1514, 176)]
        self.assertEqual(F.new_from_words(ws), (1440, 156))
        self.assertIsNone(F.new_from_words([wd("New", 1430, 176)]))   # no Post next to it: not the toolbar

    def test_slip_values(self):
        self.assertEqual(F.product_name("SPINACH CORN KEBAB (40 GMS/480 GMS)  - SUKHNA FOODS  12-12-2026 Batch - 2"),
                         "Spinach Corn Kebab (40 Gms/480 Gms)")
        self.assertEqual(F.product_name("ALOO SAMOSA - APNI MANDI (125 GMS/500 GMS) 15-12-2026 5-batch"),
                         "Aloo Samosa - Apni Mandi (125 Gms/500 Gms)")      # DASH-FG-311: was cut to "Aloo Samosa"
        self.assertEqual(F.product_name("WHOLE WHEAT ROTI (400 GMS) 12 Batch 11-12-2026"), "Whole Wheat Roti (400 Gms)")
        self.assertEqual(F.unit_of(["FG0061", "Spinach", "(40", "559,640.0000", "7.0000", "Container"]), "Container")

    def test_fast_is_off_by_default(self):
        self.assertFalse(F.FAST)   # the WIP / Secondary robots import this file: only run_pact turns it on
        self.assertEqual(F.FAST_NARRATION, "Created by AI")
class SmallStickers(unittest.TestCase):
    """Owner 2026-12-17: big + small stickers per challan (fg_print_jobs.small_stickers)."""
    def test_small_count(self):
        self.assertEqual(F.small_count(4, 10), 4)
        self.assertEqual(F.small_count(10, 10), 10)
        self.assertEqual(F.small_count(None, 10), 0)
        self.assertEqual(F.small_count(0, 10), 0)
        self.assertEqual(F.small_count(11, 10), 0)        # over the packs: ignored, FG Label only
        self.assertEqual(F.small_count("x", 10), 0)
        self.assertEqual(F.SMALL_LAYOUT, "Sticker_Small")
class ConfirmAndSticker(unittest.TestCase):
    """Owner 2026-12-18: after a number jump the robot checks the receipts itself (exact read), keeps its own."""
    def test_stays_to_confirm_without_lot(self):
        F.WRITES[:] = []
        logs = []
        r = F.confirm_and_sticker(None, ["26-27/", 8948, 8949], {"ref": "DASH-FG-1", "qty": 5}, {"line_before_post": {}}, ".", logs.append)
        self.assertEqual(r["ok"], False)
        self.assertTrue(any("stays to confirm" in m for m in logs))

    def test_found_number_goes_on_the_challan(self):
        F.WRITES[:] = ["lot FN0628/18122601 qty 5"]
        calls = {}
        saved = (F.pact_sticker, F.small_stickers_for)
        try:
            def fake_sticker(w, doc, out_dir, log, want=None, on_doc=None):
                calls["guess"], calls["want"] = doc, want
                on_doc("26-27/8949")                       # ours was the second number
                return {"ok": True, "own_checked": True, "pages": 5}
            F.pact_sticker, F.small_stickers_for = fake_sticker, (lambda ref, qty, log: 0)
            res = {"line_before_post": {"Product Code": "FG0500"}, "post": {}}
            got = []
            r = F.confirm_and_sticker(None, ["26-27/", 8948, 8949], {"ref": "DASH-FG-474", "qty": 100}, res, ".", lambda m: None,
                                      on_number=got.append)
        finally:
            F.pact_sticker, F.small_stickers_for = saved
            F.WRITES[:] = []
        self.assertEqual(calls["guess"], "26-27/8948")      # starts at the lowest number of the range
        self.assertTrue(calls["want"]["exact"])               # item + lot + qty, no OCR shortcut
        self.assertEqual(r, {"ok": True, "doc": "26-27/8949", "sticker_ok": True})
        self.assertEqual(got, ["26-27/8949"])
        self.assertEqual(res["doc"], "26-27/8949")
class KeepMoved(unittest.TestCase):
    """2026-12-18 DASH-FG-478/479/480: the Doc No moved on (saved), a later read showed the old Draft number."""
    def test_keeps_the_earlier_read(self):
        before = {"prefix": "26-27/", "no": "8957", "badge": "Draft"}
        after = {"prefix": "26-27/", "no": "8957", "badge": "Draft"}
        moved = {"prefix": "26-27/", "no": "8958", "badge": "Draft"}
        k = F.keep_moved(before, after, moved)
        self.assertEqual(k["no"], "8958")
        self.assertEqual(F.saved_range(before, k, True), ["26-27/", 8957, 8957])   # -> our receipt is 8957

    def test_leaves_other_reads_alone(self):
        before = {"prefix": "26-27/", "no": "8957", "badge": "Draft"}
        a = {"prefix": "26-27/", "no": "8958", "badge": "Draft"}
        self.assertIs(F.keep_moved(before, a, {"no": "8958"}), a)            # later read agrees
        p = {"prefix": "26-27/", "no": "8957", "badge": "Posted"}
        self.assertIs(F.keep_moved(before, p, {"no": "8958"}), p)            # posted badge read: unchanged
        self.assertIs(F.keep_moved(before, before, None), before)            # nothing seen moving: unchanged
        self.assertIs(F.keep_moved(before, before, {"no": "8957"}), before)  # 'moved' to the same number: no


class BoxLabelQty(unittest.TestCase):
    """2026-12-21: Sticker_Small prints BoxLabelQty stickers; the robot types the count on line 1."""
    def test_count(self):
        self.assertEqual(F.label_count_for("Sticker_Small", 2, 2), 2)
        self.assertEqual(F.label_count_for("Sticker_Small", None, 3), 3)
        self.assertEqual(F.label_count_for("Small Label", 0, "2.0"), 2)
        self.assertEqual(F.label_count_for("FG Label", 2, 2), 0)
        self.assertEqual(F.label_count_for("AllSure Label", 2, 2), 0)
        self.assertEqual(F.label_count_for("Sticker_Small", None, None), 0)
        self.assertEqual(F.label_count_for("Sticker_Small", "x", 2), 0)



class PackingShort(unittest.TestCase):
    """2026-12-21 DASH-FG-543: Charcoal Lemonade Sticker 0 on hand, VarQty -2: PACT kept the packing window open."""
    def test_line_text(self):
        def wd(t, x):
            return {"text": t, "x": x, "y": 427, "w": 30, "h": 12}
        ls = [{"text": "4 RM0415 Charcoal Lemonade Sticker Pcs 0.0000 2.000000 -2.00",
               "words": [wd("4", 40), wd("RM0415", 61), wd("Charcoal", 162), wd("Lemonade", 210), wd("Sticker", 260),
                         wd("Pcs", 372), wd("0.0000", 480), wd("2.000000", 500), wd("-2.00", 560)]}]
        self.assertEqual(F.short_line_text(ls, "RM0415", -2.0), "RM0415 Charcoal Lemonade Sticker (VarQty -2)")
        self.assertEqual(F.short_line_text([], "RM0415", -2.0), "RM0415 (VarQty -2)")

    def test_note(self):
        n = F.packing_refused_note(["RM0415 Charcoal Lemonade Sticker (VarQty -2)"])
        self.assertTrue(n.startswith("NOT posted: PACT did not take the packing Ok"))
        self.assertIn("RM0415 Charcoal Lemonade Sticker", n)
        self.assertIn("nothing saved", n)


class LotSame(unittest.TestCase):
    """2026-12-28 DASH-FG-975 (Veg. Spring Roll, alias FNO586): one lot read two ways on the screen."""
    BOX, GRID = "FNOS86/28122601", "FN0586/28122601"

    def test_lot_same(self):
        self.assertTrue(F.lot_same(self.BOX, self.GRID))
        self.assertTrue(F.lot_same("FNO586/28122601", self.GRID))
        self.assertTrue(F.lot_same("fn0586 / 28122601", self.GRID))
        self.assertFalse(F.lot_same("FN0586/27122601", self.GRID))      # another day's lot
        self.assertFalse(F.lot_same("FN0586/28122602", self.GRID))      # another running number
        self.assertFalse(F.lot_same("FN0587/28122601", self.GRID))      # another item
        self.assertFalse(F.lot_same("N0586/28122601", self.GRID))       # a character missing
        self.assertFalse(F.lot_same("", ""))
        self.assertFalse(F.lot_same(None, self.GRID))
        self.assertFalse(F.lot_same("WP0085247", "WP0085247"))          # WIP lots (no date part): rule unchanged

    def test_lot_better(self):
        self.assertEqual(F.lot_better(self.GRID, self.BOX), self.GRID)
        self.assertEqual(F.lot_better(self.BOX, self.GRID), self.GRID)
        self.assertEqual(F.lot_better("FN0586/28122601", "FN0586/28122601"), "FN0586/28122601")

    def test_lot_on_line_look_alike(self):
        self.assertIsNone(F.lot_on_line({"BatchNo": "FNO586/28122601", "Qty": "42"}, self.BOX, 42))
        self.assertIn("BatchNo", F.lot_on_line({"BatchNo": "FNO586/27122601", "Qty": "42"}, self.GRID, 42))

    def replay(self, picked):
        """save_lot() with the screen reads of the 17:43 run: box FNOS86, PACT answers "Duplicate batch
        number", the existing lot is picked from the list and reads `picked` in the grid."""
        from unittest import mock
        wd = {"x": 100, "y": 210, "w": 110, "h": 14}
        qh = {"x": 300, "y": 190, "w": 60, "h": 14}
        base = {"R": None, "lines": [], "qty_header": qh, "counts": (0.0, 21000.0), "save_add": (640, 150), "save": (1550, 20),
                "saved_msg": False}
        first = dict(base, text="Generate Batch Numbers", box_lots=[self.BOX], rows=[])
        dup = dict(base, text="Generate Batch Numbers | Duplicate batch number", box_lots=[self.BOX], rows=[])
        after = dict(base, text="Generate Batch Numbers", box_lots=[self.BOX], rows=[(picked, wd)])
        state = {"open": True, "pressed": []}

        def press(x, y, label=None):
            state["pressed"].append(label)
            if label == "Save":
                state["open"] = False

        dlg, w, logs = mock.MagicMock(), mock.MagicMock(), []
        desk = mock.MagicMock()
        desk.dialogs.side_effect = lambda _w: [dlg] if state["open"] else []
        counts = iter([(0.0, 21000.0), (21000.0, 21000.0)])
        writes = []
        with mock.patch.object(F, "D", desk), mock.patch.object(F, "press", press), mock.patch.object(F, "nap", lambda *a: None), \
                mock.patch.object(F.time, "sleep", lambda *a: None), mock.patch.object(F, "paste", lambda *a: None), \
                mock.patch.object(F, "lot_read", mock.MagicMock(side_effect=[first, dup, after])), \
                mock.patch.object(F, "pick_existing_lot", lambda *a: after), \
                mock.patch.object(F, "lot_counts", lambda *a: next(counts)), \
                mock.patch.object(F, "line_one", lambda *a: ({}, None)), mock.patch.object(F, "WRITES", writes):
            res = F.save_lot(w, dlg, 42, "out", logs.append, really=True)
        return res, state, writes, logs

    def test_replay_dash_fg_975_goes_on(self):
        res, state, writes, logs = self.replay(self.GRID)
        self.assertEqual(state["pressed"], ["Save & Add", "Save"])
        self.assertTrue(res["saved"] and res["reused_lot"])
        self.assertEqual(res["lot"], self.GRID)
        self.assertEqual(writes, ["lot " + self.GRID])                  # the slip takes the lot from here
        self.assertTrue(any("the same lot" in l for l in logs))
        self.assertIsNone(F.lot_on_line({"BatchNo": "FNO586/28122601", "Qty": "42"}, res["lot"], 42))

    def test_replay_other_days_lot_still_stops(self):
        with self.assertRaises(F.Stop) as e:
            self.replay("FN0586/27122601")
        self.assertIn("expected only", str(e.exception))


class LotListRead(unittest.TestCase):
    """2026-12-28 DASH-FG-1001 (Mappas Curry, alias FNO1168): the day's lot existed, its list was open on the robot's
    own picture, but the read found no lot; the box had also read FN01163 for FNO1168 (an 8 as 3)."""
    BOX, GRID, ALIAS = "FN01163/28122601", "FN01168/28122601", "FNO1168"

    def test_lot_loose(self):
        self.assertEqual(F.lot_loose("FNO116B/28122601"), "FNO116B/28122601")     # lot_norm refuses it (8 read as B)
        self.assertIsNone(F.lot_norm("FNO116B/28122601"))
        self.assertEqual(F.lot_loose("FNO1168/2812260I"), "FNO1168/28122601")
        self.assertEqual(F.lot_seen("FNO1168/28122601"), "FN01168/28122601")      # lot_norm first
        self.assertEqual(F.lot_seen("FNO116B / 28122601"), "FNO116B/28122601")
        for t in ("27/12/2026", "26/12/2027", "Batch Number", "0.00", "123000", "1168/28122601", "FNO1168/2812", ""):
            self.assertIsNone(F.lot_seen(t), t)

    def test_lot_date_part(self):
        self.assertEqual(F.lot_date_part("FN01168/28122601"), "28122601")
        self.assertEqual(F.lot_date_part("FN01168/2812260I"), "28122601")
        self.assertEqual(F.lot_date_part("FN01168"), "")
        self.assertEqual(F.lot_date_part("FN01168/28-12-26"), "")

    def test_lot_by_item(self):
        self.assertEqual(F.lot_by_item(self.GRID, self.BOX, self.ALIAS), self.GRID)
        self.assertEqual(F.lot_by_item("FNO116B/28122601", self.BOX, self.ALIAS), self.GRID)
        self.assertIsNone(F.lot_by_item("FN01168/27122601", self.BOX, self.ALIAS))   # an older lot of the item
        self.assertIsNone(F.lot_by_item("FN01168/28122602", self.BOX, self.ALIAS))   # another running number
        self.assertIsNone(F.lot_by_item(self.GRID, self.BOX, "FNO1178"))             # not this item's alias
        self.assertIsNone(F.lot_by_item(self.GRID, self.BOX, None))                  # alias not known: not proven
        self.assertIsNone(F.lot_by_item(self.GRID, "FN01163", self.ALIAS))

    def replay(self, picked, alias_cache=None, line_alias=None, reused=True):
        from unittest import mock
        wd = {"x": 100, "y": 210, "w": 110, "h": 14}
        qh = {"x": 300, "y": 190, "w": 60, "h": 14}
        base = {"R": None, "lines": [], "qty_header": qh, "counts": (0.0, 123000.0), "save_add": (640, 150), "save": (1550, 20),
                "saved_msg": False}
        first = dict(base, text="Generate Batch Numbers", box_lots=[self.BOX], rows=[])
        dup = dict(base, text="Generate Batch Numbers | Duplicate batch number", box_lots=[self.BOX], rows=[])
        after = dict(base, text="Generate Batch Numbers", box_lots=[self.BOX], rows=[(picked, wd)])
        state = {"open": True, "pressed": [], "line_reads": 0}

        def press(x, y, label=None):
            state["pressed"].append(label)
            if label == "Save":
                state["open"] = False

        def line_one(w):
            state["line_reads"] += 1
            return ({"Product Alias Code": line_alias} if line_alias else {}), None

        dlg, w, logs, writes, kept = mock.MagicMock(), mock.MagicMock(), [], [], []
        desk = mock.MagicMock()
        desk.dialogs.side_effect = lambda _w: [dlg] if state["open"] else []
        counts = iter([(0.0, 123000.0), (123000.0, 123000.0)])
        reads = [first, dup, after] if reused else [first, after, after]
        with mock.patch.object(F, "D", desk), mock.patch.object(F, "press", press), mock.patch.object(F, "nap", lambda *a: None), \
                mock.patch.object(F.time, "sleep", lambda *a: None), mock.patch.object(F, "paste", lambda *a: None), \
                mock.patch.object(F, "lot_read", mock.MagicMock(side_effect=reads)), \
                mock.patch.object(F, "pick_existing_lot", lambda *a: after), \
                mock.patch.object(F, "lot_counts", lambda *a: next(counts)), \
                mock.patch.object(F, "line_one", line_one), mock.patch.object(F, "WRITES", writes), \
                mock.patch.object(F, "RUN_ITEM", "FGO1168"), \
                mock.patch.object(F, "alias_cached", lambda code, path=None: alias_cache), \
                mock.patch.object(F, "alias_remember", lambda code, alias, path=None: kept.append((code, alias))):
            res = F.save_lot(w, dlg, 123, "out", logs.append, really=True)
        return res, state, writes, logs, kept

    def test_replay_dash_fg_1001_alias_kept_before(self):
        res, state, writes, logs, kept = self.replay(self.GRID, alias_cache=self.ALIAS)
        self.assertEqual(state["pressed"], ["Save & Add", "Save"])
        self.assertEqual((res["lot"], res["saved"], res["reused_lot"], res["lot_by_alias"]), (self.GRID, True, True, True))
        self.assertEqual(writes, ["lot " + self.GRID])
        self.assertEqual(state["line_reads"], 0)                       # no slow read of line 1 needed

    def test_replay_dash_fg_1001_alias_read_from_line_1(self):
        res, state, writes, logs, kept = self.replay("FNO116B/28122601", line_alias=self.ALIAS)
        self.assertEqual(res["lot"], self.GRID)
        self.assertEqual(state["line_reads"], 1)
        self.assertEqual(kept, [("FGO1168", self.ALIAS)])              # kept for the next run of this item

    def test_not_proven_still_stops(self):
        for picked, cache, line in (("FN01168/27122601", self.ALIAS, None),      # an older lot was picked
                                    (self.GRID, None, None),                      # alias not readable
                                    (self.GRID, "FNO1178", "FNO1178")):           # row is not this item's alias
            with self.assertRaises(F.Stop, msg=picked) as e:
                self.replay(picked, alias_cache=cache, line_alias=line)
            self.assertIn("expected only", str(e.exception))

    def test_new_lot_path_keeps_the_strict_check(self):
        with self.assertRaises(F.Stop):                                # no "Duplicate": a fresh lot must read as the box does
            self.replay(self.GRID, alias_cache=self.ALIAS, reused=False)

    def pick(self, ocr_reads):
        """pick_existing_lot() with the drop-down reads given in order; returns (keys sent, clicks, logs)."""
        from unittest import mock
        word = lambda t: {"text": t, "x": 50, "y": 225, "w": 100, "h": 12}
        line = lambda ts: [{"text": " ".join(ts), "words": [word(t) for t in ts]}]
        desk = mock.MagicMock()
        desk.ocr.side_effect = [line(r) if r else [] for r in ocr_reads]
        logs = []
        st = {"lines": [], "qty_header": {"x": 300, "y": 190, "w": 60, "h": 14}}
        with mock.patch.object(F, "D", desk), mock.patch.object(F, "nap", lambda *a: None), \
                mock.patch.object(F, "lot_grid_cell", lambda *a: (95, 210)), mock.patch.object(F, "lot_dd_arrow", lambda *a: (138, 210)), \
                mock.patch.object(F, "lot_read", lambda dlg, loose=False: {"rows": [], "counts": None, "loose": loose}):
            dlg = mock.MagicMock()
            dlg.rectangle.return_value = types.SimpleNamespace(left=5, top=5, right=1595, bottom=395)
            s3 = F.pick_existing_lot(dlg, self.BOX, st, "out", logs.append)
        return [c[0][0] for c in desk.keys.call_args_list], desk.ocr.call_count, logs, s3

    def test_list_read_again_before_another_opener(self):
        keys, reads, logs, s3 = self.pick([None, None, ["FNO1168/06102601", "FNO1168/28122601"]])   # drawn late
        self.assertEqual(reads, 3)
        self.assertEqual(keys, ["{END}", "{ENTER}", "{TAB}"])          # Alt+Down / F4 never sent: the list was not closed again
        self.assertTrue(s3["loose"])

    def test_list_seen_with_a_letter_for_a_digit(self):
        keys, reads, logs, s3 = self.pick([["FNO116B/06102601", "FNO116B/28122601"]])
        self.assertEqual((reads, keys), (1, ["{END}", "{ENTER}", "{TAB}"]))

    def test_list_never_read_stops_as_before(self):
        with self.assertRaises(F.Stop) as e:
            self.pick([None] * 12)
        self.assertIn("did not open", str(e.exception))


class QtyShown(unittest.TestCase):
    """2026-12-29 DASH-FG-1054: PACT showed Print Qty 600, the strict read-back did not accept it."""
    CELL = (404, 93)
    w = staticmethod(lambda t, x=395, y=87: {"text": t, "x": x, "y": y, "w": 22, "h": 12})

    def test_accepts_the_number_with_look_alikes(self):
        for t in ("600", "600.00", "600.0000", "6OO", "60O", "6,00", "600.0"):
            self.assertTrue(F.qty_shown([self.w(t)], 600, self.CELL), t)
        self.assertTrue(F.qty_shown([self.w("1,250")], 1250, self.CELL))
        self.assertTrue(F.qty_shown([self.w("2")], 2, self.CELL))

    def test_refuses_another_number_or_place(self):
        self.assertFalse(F.qty_shown([self.w("60")], 600, self.CELL))
        self.assertFalse(F.qty_shown([self.w("6000")], 600, self.CELL))
        self.assertFalse(F.qty_shown([self.w("600.5")], 600, self.CELL))
        self.assertFalse(F.qty_shown([self.w("Qty")], 600, self.CELL))
        self.assertFalse(F.qty_shown([self.w("600", x=300)], 600, self.CELL))     # the Quantity column, not Print Qty
        self.assertFalse(F.qty_shown([self.w("600", y=140)], 600, self.CELL))     # another row
        self.assertFalse(F.qty_shown([], 600, self.CELL))

class DraftSample(unittest.TestCase):
    """Owner 2026-12-28 "Yes, run the test": PACT's sticker from an unsaved draft. Post can never be pressed."""

    def tearDown(self):
        F.ARMED = False
        F.ALLOWED.clear()
        F.SAMPLE.clear()

    def test_arm_sample_never_allows_post(self):
        from unittest import mock
        F.arm_sample()
        with mock.patch.object(F, "D", mock.MagicMock()):
            for label in ("Post", "Post & Print", "Submit", "Delete", "Approve", "Add Rows"):
                with self.assertRaises(F.Stop, msg=label):
                    F.press(1, 1, label=label)
            F.press(1, 1, label="Save & Add")
            F.press(1, 1, label="Save")
            with self.assertRaises(F.Stop):
                F.press(1, 1, label="Save")          # once only

    def test_sample_ref_ties_to_no_challan(self):
        import label_paper
        ref = F.sample_ref("DASH-FG-975")
        self.assertEqual(ref, "DRAFT-SAMPLE-975-T")
        self.assertIsNone(label_paper.job_row("dev", ref, "big", "p", 10)["entry_id"])
        self.assertNotRegex(ref, r"^(DASH-FG|FGRN)-")

    def run_sticker(self, lot, direct, printed=None):
        from unittest import mock
        F.SAMPLE.update(device="911d2096-2405-43e9-bc19-c84346ae85c7", layout="FG Label", count=2)
        res = {"lot_save": {"lot": lot, "saved": True}, "line_before_post": {"Product Code": "FGO586"}}
        desk = mock.MagicMock()
        desk.dialogs.return_value = []
        spq = mock.MagicMock(return_value=printed or {"seconds": 9.5})
        logs = []
        state = {"prefix": "26-27/", "no": "9351", "badge": "Draft"}
        with mock.patch.object(F, "D", desk), mock.patch.object(F, "nap", lambda *a: None), \
                mock.patch.object(F, "doc_state_ocr", lambda w: dict(state)), \
                mock.patch.object(F, "direct_printer_for", lambda *a, **k: direct), \
                mock.patch.object(F, "sticker_print_qty", spq), \
                mock.patch.dict(sys.modules, {"pact_explore": mock.MagicMock(DEFAULT_LAYOUT="FG Label")}):
            out = F.draft_sticker(mock.MagicMock(), {"ref": "DASH-FG-975"}, res, "out", logs.append)
        return out, spq, logs

    QUEUE = {"printer": "SF-Landi-Label", "host": "queue", "port": 0, "queue": True}

    def test_sticker_asked_from_the_draft(self):
        out, spq, logs = self.run_sticker("FN0586/28122601", dict(self.QUEUE))
        self.assertTrue(out["ok"])
        self.assertEqual((out["count"], out["lot"]), (2, "FN0586/28122601"))
        self.assertEqual(spq.call_args[0][1:4], (2, "FG Label", "FGO586"))
        self.assertEqual(spq.call_args[1]["printer"], "SF-Landi-Label")
        self.assertEqual(out["doc_before"], out["doc_after"])
        self.assertEqual(out["doc_after"]["badge"], "Draft")

    def test_no_lot_or_no_queue_asks_nothing(self):
        for lot, direct in ((None, dict(self.QUEUE)), ("FN0586/28122601", None),
                            ("FN0586/28122601", {"printer": "X", "host": "100.64.0.9", "port": 9100})):
            out, spq, logs = self.run_sticker(lot, direct)
            self.assertFalse(out["ok"])
            self.assertTrue(out["error"])
            spq.assert_not_called()

    def test_print_problem_is_reported_not_raised(self):
        out, spq, logs = self.run_sticker("FN0586/28122601", dict(self.QUEUE), printed={"error": "PACT's Print window did not open"})
        self.assertFalse(out["ok"])
        self.assertIn("did not open", out["error"])
        self.assertIn("doc_after", out)

    def test_sample_draft_takes_no_save_options(self):
        for extra in (["--save"], ["--check-save"], ["--confirm"], ["--qty", "5"]):
            with self.assertRaises(SystemExit):
                F.main(["--ref", "DASH-FG-975", "--sample-draft", "--sample-device", "d"] + extra)
        with self.assertRaises(SystemExit):
            F.main(["--ref", "DASH-FG-975", "--sample-draft"])          # no screen named


if __name__ == "__main__":
    unittest.main()


class FastLine(unittest.TestCase):
    """2026-12-15: line 1 of a remembered grid, one question per part (fake UIA parts)."""

    def kids_of(self, tree):
        return lambda el: tree.get(el, [])

    def k(self, cls, name, left, top, el, tp=False):
        return {"cls": cls, "name": name, "left": left, "top": top, "text_pattern": tp, "el": el}

    def test_row_one_by_header_place(self):
        k = self.k
        tree = {
            "grid": [k("DataGridColumnHeadersPresenter", "", 0, 0, "heads"), k("DataGridRowsPresenter", "", 0, 20, "rows")],
            "heads": [k("DataGridColumnHeader", "Product Code", 10, 0, "h1"), k("DataGridColumnHeader", "Qty", 100, 0, "h2"),
                      k("DataGridColumnHeader", "Stages", 200, 0, "h3")],
            "rows": [k("DataGridRow", "", 0, 60, "r2"), k("DataGridRow", "", 0, 40, "r1")],
            "r1": [k("DataGridCell", "FG0061", 10, 40, "c1"), k("DataGridCell", "5", 101, 40, "c2"),
                   k("DataGridCell", "Stage 2", 200, 40, "c3"), k("DataGridCell", "x", 400, 40, "c4")],
        }
        out, cells = F.snapshot_line("grid", kids=self.kids_of(tree), wrap=lambda el: el)
        self.assertEqual(out, {"Product Code": "FG0061", "Qty": "5", "Stages": "Stage 2"})
        self.assertEqual(sorted(cells), ["Product Code", "Qty", "Stages"])

    def test_not_the_fg_grid(self):
        k = self.k
        tree = {"grid": [k("DataGridColumnHeadersPresenter", "", 0, 0, "heads"), k("DataGridRowsPresenter", "", 0, 20, "rows")],
                "heads": [k("DataGridColumnHeader", "Name", 10, 0, "h1")], "rows": [k("DataGridRow", "", 0, 40, "r1")]}
        self.assertIsNone(F.snapshot_line("grid", kids=self.kids_of(tree), wrap=lambda el: el))

    def test_line_diff(self):
        self.assertEqual(F.line_diff({"Qty": "5 ", "A": "x"}, {"Qty": "5", "A": "x"}), [])
        self.assertEqual(F.line_diff({"Qty": "5"}, {"Qty": "6", "B": "1"}), ["B", "Qty"])

    def test_real_runs_keep_the_old_read(self):
        self.assertFalse(F.FAST_LINE_SAVE)


class AliasCacheTest(__import__("unittest").TestCase):
    """Owner 2026-12-16 "make it faster": the exact alias of an item is kept and used next time."""

    def test_remember_and_read(self):
        import tempfile, os as _os
        import fg_desktop as F
        p = _os.path.join(tempfile.mkdtemp(), "alias.json")
        self.assertIsNone(F.alias_cached("FG0293", p))
        F.alias_remember("fg0293", "f2b042", p)
        self.assertEqual(F.alias_cached("FG0293", p), "F2B042")
        F.alias_remember("FG0293", "not an alias!", p)        # never stores junk
        self.assertEqual(F.alias_cached("FG0293", p), "F2B042")
        F.alias_remember("", "F2B042", p)
        self.assertEqual(F.alias_cached("", p), None)

    def test_cached_alias_still_checked_on_the_window_text(self):
        import fg_desktop as F
        self.assertEqual(F.lot_by_alias(["28042/16122601"], "F2B042"), "F2B042/16122601")
        self.assertIsNone(F.lot_by_alias(["28042/16122601"], "FN0668"))   # wrong hint -> slow read runs


class EntryDayDates(unittest.TestCase):
    """Owner 2026-12-30 "FG entry day (IST)": Mfg = the day the receipt is entered, India time; the batch number's date
    (PACT makes it) must be the same day."""

    def test_ist_today(self):
        import datetime as dt
        utc = dt.timezone.utc
        self.assertEqual(F.ist_today_iso(dt.datetime(2026, 12, 29, 18, 29, tzinfo=utc)), "2026-12-29")   # 23:59 IST
        self.assertEqual(F.ist_today_iso(dt.datetime(2026, 12, 29, 18, 30, tzinfo=utc)), "2026-12-30")   # 00:00 IST
        self.assertEqual(F.ist_today_iso(dt.datetime(2026, 12, 30, 6, 23, tzinfo=utc)), "2026-12-30")
        self.assertEqual(F.ist_today_iso(dt.datetime(2026, 12, 31, 20, 0, tzinfo=utc)), "2027-01-01")    # new year
        self.assertEqual(F.ist_today_iso(dt.datetime(2026, 12, 30, 1, 0)), "2026-12-30")                 # naive = UTC
        self.assertEqual(F.lot_dates(F.ist_today_iso(dt.datetime(2026, 12, 30, 6, 23, tzinfo=utc)), F.FG_EXPIRY_DAYS),
                         ("30/12/2026", "29/12/2027"))

    def test_lot_code_date(self):
        self.assertEqual(F.lot_code_date("FN0628/30122601"), "30/12/2026")
        self.assertEqual(F.lot_code_date("FG0915/29122601"), "29/12/2026")
        self.assertEqual(F.lot_code_date("FNO693/29122601."), "29/12/2026")
        self.assertEqual(F.lot_code_date("FN0628/3O1226O1"), "30/12/2026")   # screen reader O for 0
        self.assertEqual(F.lot_code_date("F1B025/0l012702"), "01/01/2027")
        for bad in ("FN0628", "FN0628/301226", "FN0628/45132601", "", None, "WP0085247"):
            self.assertIsNone(F.lot_code_date(bad), bad)

