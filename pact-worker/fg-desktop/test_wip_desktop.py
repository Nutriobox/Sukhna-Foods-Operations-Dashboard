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
        saved = {k: getattr(FD, k) for k in ("FORM", "STAGE_PICK", "LOWER_ROW_RE", "STAGE_OCR_FIX", "STAGE_ONLY", "LOT_REUSE_LISTED", "NEW_DRAFT_DONE", "Stop", "WRITES", "FG_GRID_COLS", "_grid_parts", "line_one")}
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


class _El:
    """A pretend PACT screen part (window, grid, column header, row, cell) that counts its searches."""

    def __init__(self, ctype="", cls="", text="", left=0, top=0, kids=()):
        import types
        self.ctype, self.text, self.left, self.top = ctype, text, left, top
        self.element_info = types.SimpleNamespace(class_name=cls)
        self.kids, self.par, self.scans, self.dead = list(kids), None, 0, False
        for k in self.kids:
            k.par = self

    def window_text(self): return self.text

    def rectangle(self):
        import types
        return types.SimpleNamespace(left=self.left, top=self.top)

    def children(self):
        if self.dead:                                            # a part PACT has thrown away answers nothing
            raise RuntimeError("element not available")
        return list(self.kids)

    def parent(self): return self.par

    def descendants(self, control_type=None):
        if self.dead:
            raise RuntimeError("element not available")
        self.scans += 1
        out = []

        def walk(e):
            for k in e.kids:
                if control_type is None or k.ctype == control_type:
                    out.append(k)
                walk(k)
        walk(self)
        return out


# the WIP lines grid as the robot's Explore read it on 2026-12-12 (no "Stages" column), then two other grids
WIP_HEADS = ["", "", "#", "Product Code", "Product Name", "UnitSelection", "YieldUnits", "ManualRate", "Units", "Warehouse",
             "Qty", "Yield", "Yield Diff", "UnitPrice", "BOM", "BatchNo", "Gross", "Mfg.Date", "Exp.Date", "Ref No"]


def wip_screen(code="WP0301", qty="4,461", flat=False):
    """The WIP form as PACT builds it (Explore 2026-12-12 05:11): DataGrid "GrdBody" > headers presenter >
    column headers, and DataGrid > rows presenter (PART_RowsPresenter) > rows > cells. flat=True is the
    simpler build the first tests of 2026-12-14 wrongly assumed (rows directly in the grid)."""
    def grid(heads, cells, x0=100):
        hs = [_El("HeaderItem", "DataGridColumnHeader", t, left=x0 + 60 * i) for i, t in enumerate(heads)]
        rows = []
        if cells is not None:
            cs = [_El("Custom", "DataGridCell", cells.get(t, ""), left=x0 + 60 * i) for i, t in enumerate(heads) if t]
            rows = [_El("DataItem", "DataGridRow", top=520, kids=cs)]
        if flat:
            return _El("DataGrid", "DataGrid", kids=hs + rows)
        return _El("DataGrid", "DataGrid", kids=[_El("Header", "DataGridColumnHeadersPresenter", kids=hs),
                                                 _El("Custom", "DataGridRowsPresenter", kids=rows)])
    lines = grid(WIP_HEADS, {"Product Code": code, "Qty": qty, "Units": "Pcs"})
    other = grid(["Sno", "Unit Name", "Qty"], None, x0=1500)
    return _El("Window", "Window", kids=[other, lines]), lines


def rows_part(grid):
    return next(k for k in grid.kids if k.element_info.class_name == "DataGridRowsPresenter")


def fake_kids(el):
    """W.uia_kids over the pretend screen: class, name and place of all children of a part in ONE question
    (counted). A part's name is its text unless the test gives it another (uia_name)."""
    if getattr(el, "dead", False):
        raise RuntimeError("element not available")
    fake_kids.asks += 1
    fake_kids.clock[0] += fake_kids.cost
    return [{"cls": k.element_info.class_name or "", "name": getattr(k, "uia_name", k.text), "left": k.left, "top": k.top,
             "text_pattern": getattr(k, "text_pattern", False), "el": k} for k in el.kids]


def fake_wrap(el):
    """W.uia_wrap over the pretend screen (counted): the part itself."""
    fake_wrap.made += 1
    return el


class FastReads(unittest.TestCase):
    """Owner 2026-12-14 "WIP is taking about 4 minutes per challan": the lines grid is remembered."""

    def setUp(self):
        import fg_desktop as FD
        self.FD = FD
        self.keep = {k: getattr(FD, k) for k in ("FORM", "STAGE_PICK", "LOWER_ROW_RE", "STAGE_OCR_FIX", "STAGE_ONLY",
                                                  "LOT_REUSE_LISTED", "NEW_DRAFT_DONE", "Stop", "WRITES", "FG_GRID_COLS",
                                                  "line_one_empty", "_grid_parts", "line_one")}
        FD._FG_GRID.clear()
        self.uia = (W.uia_kids, W.uia_wrap)                      # the pretend screen answers, not Windows
        W.uia_kids, W.uia_wrap = fake_kids, fake_wrap
        fake_kids.asks, fake_kids.cost, fake_kids.clock, fake_wrap.made = 0, 0.0, [0.0], 0

    def tearDown(self):
        for k, v in self.keep.items():
            setattr(self.FD, k, v)
        self.FD._FG_GRID.clear()
        W.uia_kids, W.uia_wrap = self.uia

    def test_fg_columns_do_not_fit_the_wip_grid_and_wip_columns_do(self):
        FD = self.FD
        self.assertEqual(FD.FG_GRID_COLS, ("Product Code", "Qty", "Stages"))    # FG: unchanged
        self.assertFalse(FD.is_fg_grid_heads(WIP_HEADS))                         # why WIP reads were slow
        W.fd()
        self.assertEqual(FD.FG_GRID_COLS, W.WIP_GRID_COLS)
        self.assertTrue(FD.is_fg_grid_heads(WIP_HEADS))
        self.assertFalse(FD.is_fg_grid_heads(["Sno", "Unit Name", "Qty"]))       # another grid on the form
        self.assertFalse(FD.is_fg_grid_heads(["#", "Name", "Amount", "Calculated Amount", "Remarks"]))
        self.assertFalse(FD.is_fg_grid_heads(["Product Code", "VarQty"]))        # packing window grid

    def test_before_the_change_every_read_searched_the_whole_window(self):
        FD = self.FD
        w, grid = wip_screen()
        for n in (1, 2, 3):
            line, cells = FD.line_one(w)
            self.assertEqual((line["Product Code"], line["Qty"]), ("WP0301", "4,461"))
            self.assertEqual(w.scans, 2 * n)                    # two whole-window searches per read
        self.assertNotIn(id(w), FD._FG_GRID)

    def first_read(self, w):
        """What run_pact does after Link Info: read line 1, then remember its grid."""
        self.logs = []
        line, cells = self.FD.line_one(w)
        self.remembered = W.remember_grid(self.FD, w, cells, self.logs.append)
        return line, cells

    def test_the_fg_step_alone_never_remembers_the_wip_grid(self):
        # DASH-WIP-232, 2026-12-14: 279 s, log "lines grid NOT remembered". The rows sit in a rows presenter
        # inside the grid; the FG step looks for the column headers in the row's parent only.
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        for n in (1, 2, 3):
            self.assertEqual(FD.line_one(w)[0]["Qty"], "4,461")
            self.assertNotIn(id(w), FD._FG_GRID)
            self.assertEqual(w.scans, 2 * n)
        flat_w, flat_grid = wip_screen(flat=True)               # the build the first tests assumed
        FD.line_one(flat_w)
        self.assertIs(FD._FG_GRID.get(id(flat_w)), flat_grid)

    def test_wip_grid_is_found_once_then_read_directly(self):
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        line, cells = self.first_read(w)
        self.assertEqual((line["Product Code"], line["Qty"]), ("WP0301", "4,461"))
        self.assertTrue(self.remembered)
        self.assertEqual(self.logs, [])
        self.assertIs(FD._FG_GRID.get(id(w)), grid)
        self.assertEqual(w.scans, 2)
        for _ in range(5):
            self.assertEqual(FD.line_one(w)[0]["Qty"], "4,461")
        self.assertEqual(w.scans, 2)                            # the whole window is not searched again

    def test_only_the_place_is_remembered_never_the_values(self):
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        _, cells = self.first_read(w)
        cells["Qty"].text = "192"                                # the robot typed the challan qty in PACT
        line, _ = FD.line_one(w)
        self.assertEqual(line["Qty"], "192")
        self.assertIsNone(FD.pre_post_problem(line, None, 192, no_lot_window=True))
        cells["Qty"].text = "4,461"                              # typing did not take: Post is still refused
        self.assertIn("not the challan qty", FD.pre_post_problem(FD.line_one(w)[0], None, 192, no_lot_window=True))

    def test_blank_new_draft_is_seen_on_the_remembered_grid(self):
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        self.first_read(w)
        self.assertFalse(FD.line_one_empty(w))
        rows_part(grid).kids = []                                # PACT cleared the form after Post
        self.assertTrue(FD.line_one_empty(w))
        self.assertEqual(w.scans, 2)

    def test_a_grid_that_is_gone_falls_back_to_the_whole_window(self):
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        self.first_read(w)
        grid.dead = True                                         # PACT replaced the form
        new_w_grid = wip_screen(qty="7")[1]
        w.kids = [new_w_grid]; new_w_grid.par = w
        line, cells = FD.line_one(w)
        self.assertEqual(line["Qty"], "7")                       # read from the whole window, the old way
        self.assertNotIn(id(w), FD._FG_GRID)                     # the dead grid is forgotten
        self.assertTrue(W.remember_grid(FD, w, cells, self.logs.append))
        self.assertIs(FD._FG_GRID.get(id(w)), new_w_grid)

    def test_only_the_wip_lines_grid_is_ever_remembered(self):
        FD = self.FD
        W.fd()
        logs = []
        # a row of another grid (other columns): not remembered
        other = _El("DataGrid", "DataGrid", kids=[
            _El("Header", "DataGridColumnHeadersPresenter", kids=[_El("HeaderItem", "DataGridColumnHeader", t, left=60 * i)
                                                                  for i, t in enumerate(["Sno", "Unit Name", "Qty"])]),
            _El("Custom", "DataGridRowsPresenter", kids=[_El("DataItem", "DataGridRow", top=600, kids=[
                _El("Custom", "DataGridCell", "1", left=0)])])])
        w = _El("Window", "Window", kids=[other])
        cell = rows_part(other).kids[0].kids[0]
        self.assertFalse(W.remember_grid(FD, w, {"Sno": cell}, logs.append))
        self.assertEqual(FD._FG_GRID, {})
        self.assertIn("DataGridRowsPresenter > DataGrid > Window", logs[-1])
        # the right columns but not a DataGrid (a pane around everything): not remembered
        w2, grid2 = wip_screen()
        grid2.element_info.class_name = "Pane"
        _, cells = FD.line_one(w2)
        self.assertFalse(W.remember_grid(FD, w2, cells, logs.append))
        self.assertEqual(FD._FG_GRID, {})
        # no cells (no line), or a part that cannot be asked: not remembered, nothing raised
        self.assertFalse(W.remember_grid(FD, w2, None, logs.append))
        self.assertFalse(W.remember_grid(FD, w2, {}, logs.append))
        self.assertIn("no cells", logs[-1])

        class Broken:
            def parent(self): raise RuntimeError("element not available")
        self.assertFalse(W.remember_grid(FD, w2, {"Qty": Broken()}, logs.append))
        self.assertIn("error", logs[-1])
        self.assertEqual(FD._FG_GRID, {})

    def test_the_grid_is_looked_for_a_few_levels_up_only(self):
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        _, cells = FD.line_one(w)
        keep = W.GRID_UP
        try:
            W.GRID_UP = 1                                        # row's parent only: the rows presenter
            self.assertFalse(W.remember_grid(FD, w, cells, lambda m: None))
            W.GRID_UP = 2
            self.assertTrue(W.remember_grid(FD, w, cells, lambda m: None))
        finally:
            W.GRID_UP = keep
        self.assertGreaterEqual(W.GRID_UP, 2)
        before = grid.scans
        self.assertTrue(W.remember_grid(FD, w, cells, lambda m: None))   # already remembered: nothing searched
        self.assertEqual(grid.scans, before)

    def test_test_run_times_one_read_each_way_and_leaves_nothing_remembered(self):
        FD = self.FD
        W.fd()
        fast_parts, fast_line = FD._grid_parts, FD.line_one
        w, grid = wip_screen()
        t = [0.0]
        step = fast_line.plain

        def slow_step(win):        # test run 16:17: whole window 14.5 s, grid searched 12.5 s, rows directly 10.3 s
            t[0] += 14.5 if id(win) not in FD._FG_GRID else (10.3 if FD._grid_parts is fast_parts else 12.5)
            return step(win)
        fast_line.plain = slow_step
        fake_kids.clock, fake_kids.cost = t, 0.1                 # ... and say 0.1 s for each of the four questions
        logs = []
        try:
            out = W.read_speed_probe(FD, w, logs.append, clock=lambda: t[0])
        finally:
            fast_line.plain = step
        self.assertEqual(out, {"whole_s": 14.5, "remembered": True, "grid_s": 12.5, "direct_s": 10.3, "one_s": 0.4,
                               "one": True, "same": True, "ask_ms": 0})
        self.assertIn("whole PACT window 14.5 s, remembered grid searched 12.5 s, its rows read directly 10.3 s, "
                      "one question per part 0.4 s (same values)", logs[-2])
        self.assertEqual(logs[-1], "one small question to PACT takes about 0 ms; lines grid parts: "
                                   "DataGridColumnHeadersPresenter (20), DataGridRowsPresenter (1)")
        self.assertEqual(FD._FG_GRID, {})
        self.assertIs(FD._grid_parts, fast_parts)                # left as the run had them
        self.assertIs(FD.line_one, fast_line)
        # the new read not usable on this screen: said, and timed as what it then is (the FG step)
        keep_kids = W.uia_kids

        def no_kids(el):
            raise OSError("no such interface")
        W.uia_kids = no_kids
        try:
            out = W.read_speed_probe(FD, w, logs.append, clock=lambda: 0.0)
        finally:
            W.uia_kids = keep_kids
        self.assertEqual((out["one"], out["same"]), (False, True))
        self.assertIn("[not usable here: read the FG step's way] (same values)", logs[-2])
        # a form whose line 1 cannot be read: said in the log, never an error
        dead_w = _El("Window", "Window"); dead_w.dead = True
        self.assertEqual(W.read_speed_probe(FD, dead_w, logs.append), {})
        self.assertIn("not done", logs[-1])
        self.assertIs(FD._grid_parts, fast_parts)
        self.assertIs(FD.line_one, fast_line)
        # no rows on the form: timed, not remembered
        empty_w, empty_grid = wip_screen()
        rows_part(empty_grid).kids = []
        out = W.read_speed_probe(FD, empty_w, logs.append, clock=lambda: 0.0)
        self.assertEqual(out, {"whole_s": 0.0, "remembered": False})

    def test_rows_of_the_remembered_grid_are_read_directly_not_searched(self):
        # the FG step with the WIP robot's grid parts (installed 16:13 as a35640f): the grid is not searched.
        # Test run 2026-12-14 16:06 before it: whole window 13.2 s, remembered grid (searched) still 9.5 s
        FD = self.FD
        W.fd()
        step = FD.line_one.plain
        w, grid = wip_screen()
        line, cells = self.first_read(w)
        self.assertTrue(self.remembered)
        self.assertEqual(grid.scans, 0)                          # the grid was never searched whole
        for _ in range(4):
            again, _c = step(w)
            self.assertEqual(again, line)
            self.assertEqual(FD._grid_parts.last, "direct")
        self.assertEqual((w.scans, grid.scans, fake_kids.asks), (2, 0, 0))
        cells["Qty"].text = "192"                                # still read live from PACT
        self.assertEqual(step(w)[0]["Qty"], "192")
        # the same read with the FG step's own search gives the same line (two searches of the grid)
        FD._grid_parts = FD._grid_parts.plain
        self.assertEqual(step(w)[0], dict(line, Qty="192"))
        self.assertEqual(grid.scans, 2)

    def test_line_1_is_read_with_one_question_per_part(self):
        # test run 2026-12-14 16:17: whole window 14.5 s, grid searched 12.5 s, rows read directly 10.3 s.
        # The time is in the some 350 small questions one read asks PACT, not in where the robot looks.
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        line, cells = self.first_read(w)
        for n in (1, 2, 3):
            again, again_cells = FD.line_one(w)
            self.assertEqual(again, line)                        # same columns, same texts
            self.assertEqual(list(again), list(line))            # in the same order
            self.assertEqual(FD.line_one.last, "one question per part")
            self.assertEqual(fake_kids.asks, 4 * n)              # the grid, its headers, its rows, row 1
        self.assertEqual((w.scans, grid.scans, fake_wrap.made), (2, 0, 0))
        self.assertEqual(sorted(again_cells), sorted(cells))
        self.assertIs(type(again_cells), dict)
        # a cell becomes a part when a step first uses it, once; from then on it is that cell, live
        qty = again_cells["Qty"]
        self.assertEqual(fake_wrap.made, 0)
        self.assertEqual(qty.rectangle().left, cells["Qty"].rectangle().left)
        self.assertIs(qty.parent(), cells["Qty"].parent())
        self.assertEqual(fake_wrap.made, 1)
        cells["Qty"].text = "192"                                # the robot typed the challan qty in PACT
        self.assertEqual(qty.window_text(), "192")
        self.assertEqual(fake_wrap.made, 1)
        self.assertEqual(FD.line_one(w)[0]["Qty"], "192")        # read live: nothing is kept from the last read
        self.assertIsNone(FD.pre_post_problem(FD.line_one(w)[0], None, 192, no_lot_window=True))
        cells["Qty"].text = "4,461"                              # typing did not take: Post is still refused
        self.assertIn("not the challan qty", FD.pre_post_problem(FD.line_one(w)[0], None, 192, no_lot_window=True))
        # the grid can be remembered again starting from such a cell
        FD._FG_GRID.clear()
        self.assertTrue(W.remember_grid(FD, w, again_cells, lambda m: None))
        self.assertIs(FD._FG_GRID.get(id(w)), grid)

    def test_new_read_gives_the_text_the_old_read_gives_or_steps_aside(self):
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        line, cells = self.first_read(w)
        # a cell whose text is not its name (it has a text pattern): that one cell is asked the old way
        cells["Qty"].uia_name, cells["Qty"].text_pattern = "", True
        self.assertEqual(FD.line_one(w)[0], line)
        self.assertEqual((FD.line_one.last, fake_wrap.made), ("one question per part", 1))
        # not the lines grid, or not built as expected: no answer, and the FG step reads, same line
        self.assertIsNone(W.snapshot_line(FD, w.kids[0]))                     # another grid's columns
        self.assertIsNone(W.snapshot_line(FD, wip_screen(flat=True)[1]))      # rows not under a rows presenter
        deep_w, deep_grid = wip_screen()
        hp = next(k for k in deep_grid.kids if k.element_info.class_name == "DataGridColumnHeadersPresenter")
        hp.kids = [_El("Custom", "Extra", kids=hp.kids)]
        self.assertIsNone(W.snapshot_line(FD, deep_grid))                     # headers one level deeper
        FD._FG_GRID[id(deep_w)] = deep_grid
        self.assertEqual(FD.line_one(deep_w)[0], line)
        self.assertEqual(FD.line_one.last, "the FG step")
        rows_part(grid).kids = []
        self.assertIsNone(W.snapshot_line(FD, grid))                          # no rows: PACT cleared the form
        self.assertTrue(FD.line_one_empty(w))
        self.assertEqual(FD.line_one.last, "the FG step")
        # a grid PACT has thrown away: the FG step, which goes back to the whole window (as before)
        gone_w, gone_grid = wip_screen()
        self.first_read(gone_w)
        gone_grid.dead = True
        fresh = wip_screen(qty="7")[1]
        gone_w.kids = [fresh]; fresh.par = gone_w
        self.assertEqual(FD.line_one(gone_w)[0]["Qty"], "7")
        self.assertNotIn(id(gone_w), FD._FG_GRID)
        # no grid remembered: the FG step, and not one question the new way
        asks = fake_kids.asks
        self.assertEqual(FD.line_one(wip_screen()[0])[0], line)
        self.assertEqual((FD.line_one.last, fake_kids.asks), ("the FG step", asks))

    def test_direct_read_is_only_for_a_grid_built_as_expected(self):
        FD = self.FD
        W.fd()
        fast = FD._grid_parts
        w, grid = wip_screen()
        line, _ = self.first_read(w)
        # the PACT window itself: always the FG step's own search
        heads, rows = fast(w)
        self.assertEqual(fast.last, "search")
        self.assertEqual(len(rows), 1)
        # rows directly in the grid (no rows presenter): search, same line
        flat_w, flat_grid = wip_screen(flat=True)
        self.assertEqual(FD.line_one(flat_w)[0], line)
        FD.line_one(flat_w)
        self.assertEqual(fast.last, "search")
        self.assertGreater(flat_grid.scans, 0)
        # headers one level deeper than expected: search, same line
        deep_w, deep_grid = wip_screen()
        hp = next(k for k in deep_grid.kids if k.element_info.class_name == "DataGridColumnHeadersPresenter")
        hp.kids = [_El("Custom", "Extra", kids=hp.kids)]
        self.assertEqual(FD.line_one(deep_w)[0], line)
        # no rows (PACT cleared the form): search says the same, line 1 is blank
        rows_part(grid).kids = []
        self.assertTrue(FD.line_one_empty(w))
        self.assertEqual(fast.last, "search")
        # a part that cannot be asked: search
        class Broken:
            element_info = type("E", (), {"class_name": "DataGrid"})()
            def children(self): raise RuntimeError("element not available")
            def descendants(self, control_type=None): return []
        self.assertEqual(fast(Broken()), ([], []))
        self.assertEqual(fast.last, "search")

    def test_wip_way_is_set_once_and_fg_keeps_its_own(self):
        FD = self.FD
        own, own_line = self.keep["_grid_parts"], self.keep["line_one"]
        self.assertFalse(hasattr(own, "plain"))                  # FG: the steps' own functions
        self.assertFalse(hasattr(own_line, "plain"))
        w, grid = wip_screen(flat=True)                          # FG reads (and remembers a grid) its own way
        FD.FG_GRID_COLS = ("Product Code", "Qty")
        for _ in range(3):
            self.assertEqual(FD.line_one(w)[0]["Qty"], "4,461")
        self.assertIs(FD._FG_GRID.get(id(w)), grid)
        self.assertEqual((fake_kids.asks, fake_wrap.made), (0, 0))            # never one question the new way
        W.fd()
        self.assertIs(FD._grid_parts.plain, own)
        self.assertIs(FD.line_one.plain, own_line)
        W.fd(); W.fd()
        self.assertIs(FD._grid_parts.plain, own)                 # never a reader around a reader
        self.assertIs(FD.line_one.plain, own_line)

    def test_real_run_uses_the_new_read_only_after_it_matched_the_old_read(self):
        FD = self.FD
        W.fd()
        w, grid = wip_screen()
        line, cells = self.first_read(w)
        logs = []
        self.assertTrue(W.check_direct_read(FD, w, line, logs.append, first_s=14.5, clock=lambda: 0.0))
        self.assertEqual(logs, ["lines grid remembered: line 1 read again in 0.0 s (one question per part; the first read, "
                                "whole window, took 14.5 s), same line; read this way from now on"])
        self.assertIs(FD._FG_GRID.get(id(w)), grid)
        self.assertEqual(w.scans, 2)
        # PACT filled a cell in between the two reads: both are read once more, back to back, and match
        cells["Qty"].text = "5"
        self.assertTrue(W.check_direct_read(FD, w, line, logs.append))
        self.assertIn("a first look differed (Qty '4,461' -> '5'), the second look matched", logs[-1])
        self.assertEqual(w.scans, 4)                             # one more whole-window read, the old way
        self.assertIs(FD._FG_GRID.get(id(w)), grid)
        # the new read cannot be done on this screen: the FG step reads the remembered grid's rows directly
        # (as installed 16:13), after the same check
        def no_kids(el):
            raise OSError("no such interface")
        W.uia_kids = no_kids
        self.assertTrue(W.check_direct_read(FD, w, dict(line, Qty="5"), logs.append))
        self.assertIn("(rows read directly; the first read", logs[-1])
        self.assertTrue(hasattr(FD.line_one, "plain"))

    def test_real_run_goes_back_to_the_old_way_when_the_new_read_differs(self):
        FD = self.FD
        own, own_line = self.keep["_grid_parts"], self.keep["line_one"]
        for spoil in ("text", "columns", "error", "forgotten"):
            FD._FG_GRID.clear()
            W.fd()
            w, grid = wip_screen()
            line, cells = self.first_read(w)
            want = dict(line)
            if spoil == "text":
                cells["Qty"].uia_name = "4461"                   # the new read sees another text than the old read
            elif spoil == "columns":
                want["Stages"] = ""                              # other columns than the grid has
            elif spoil == "error":
                w.dead = grid.dead = True                        # PACT answers nothing at all
            elif spoil == "forgotten":
                FD._FG_GRID.clear()
            logs = []
            self.assertFalse(W.check_direct_read(FD, w, want, logs.append), spoil)
            w.dead = grid.dead = False
            self.assertIn("as before", logs[-1], spoil)
            self.assertEqual(FD._FG_GRID, {})
            self.assertIs(FD._grid_parts, own)
            self.assertIs(FD.line_one, own_line)
            # ... and for the rest of the run nothing is remembered again, whatever the screen
            asks = fake_kids.asks
            for screen in (w, wip_screen(flat=True)[0]):
                before = screen.scans
                got, c = FD.line_one(screen)
                self.assertEqual((got["Product Code"], got["Qty"]), ("WP0301", "4,461"))
                self.assertEqual(screen.scans, before + 2)       # the whole window, as before
                self.assertFalse(W.remember_grid(FD, screen, c, lambda m: None))
                self.assertEqual(FD._FG_GRID, {})
            self.assertEqual(fake_kids.asks, asks)               # and not one question the new way
        W.fd()                                                   # the next run starts with the new ways again
        self.assertEqual(FD.FG_GRID_COLS, W.WIP_GRID_COLS)
        self.assertTrue(hasattr(FD._grid_parts, "plain"))
        self.assertTrue(hasattr(FD.line_one, "plain"))

    def _reader(self, answers):
        """blank_reader over a pretend FD: answers(n, grid remembered?) -> what line_one_empty says."""
        import types
        t = [0.0]; calls = []; logs = []
        FDx = types.SimpleNamespace(_FG_GRID={})
        w = object()
        FDx._FG_GRID[id(w)] = "grid"

        def plain(win):
            calls.append(id(win) in FDx._FG_GRID)
            return answers(len(calls), calls[-1])
        FDx.line_one_empty = plain
        return W.blank_reader(FDx, logs.append, clock=lambda: t[0]), FDx, w, t, calls, logs

    def test_post_wait_blank_from_the_remembered_grid(self):
        empty, FDx, w, t, calls, logs = self._reader(lambda n, fast: n >= 3)
        got = []
        for _ in range(4):
            got.append(empty(w)); t[0] += 1
        self.assertEqual(got, [False, False, True, True])
        self.assertEqual(calls, [True] * 4)                      # always the remembered grid, never dropped
        self.assertEqual(logs, [])

    def test_post_wait_goes_back_to_the_whole_window_when_line_1_stays_filled(self):
        # the remembered grid keeps saying "filled" (an old draft's grid); the whole window says blank
        empty, FDx, w, t, calls, logs = self._reader(lambda n, fast: not fast)
        self.assertFalse(empty(w)); t[0] += 10
        self.assertFalse(empty(w)); t[0] += 10                   # 20 s after the first look
        self.assertTrue(empty(w))                                # dropped once, whole window read
        self.assertEqual(calls, [True, True, True, False])
        self.assertEqual(len(logs), 1)
        FDx._FG_GRID[id(w)] = "grid again"                       # even if something remembers a grid again
        self.assertTrue(empty(w))
        self.assertFalse(calls[-1])                              # ... it is dropped before every read
        self.assertEqual(len(logs), 1)

    def test_post_wait_still_filled_everywhere_is_never_blank(self):
        empty, FDx, w, t, calls, logs = self._reader(lambda n, fast: False)
        got = []
        for _ in range(6):
            got.append(empty(w)); t[0] += 10
        self.assertEqual(got, [False] * 6)

    def test_reader_is_never_wrapped_twice(self):
        import types
        plain = lambda w: True
        FDx = types.SimpleNamespace(_FG_GRID={}, line_one_empty=plain)
        FDx.line_one_empty = W.blank_reader(FDx, lambda m: None)
        again = W.blank_reader(FDx, lambda m: None)
        self.assertIs(again.plain, plain)


class QtyStep(unittest.TestCase):
    """Owner 2026-12-14 "WIP must finish in 2 minutes": the Qty step without the 0-then-qty detour.
    In 16 of 16 past WIP runs with no lot window the detour changed nothing; in the 7 runs with a lot
    window it was up right after the first typing."""

    def make(self, shows="176", window_at=None, late_window=False, listed={"saved": True, "lot": "L1"}):
        import types
        ev, logs = [], []
        state = {"waits": 0, "reads": 0}
        cell = types.SimpleNamespace(rectangle=lambda: types.SimpleNamespace(width=lambda: 60, left=10, top=20, right=70, bottom=40))
        win = types.SimpleNamespace(rectangle=lambda: (0, 0, 9, 9))
        dlg = types.SimpleNamespace(rectangle=lambda: (1, 1, 5, 5))

        def dialogs(w):
            if window_at == "first" or (late_window and state["reads"] >= 1):
                return [dlg]
            return []

        def wait_until(fn, secs):
            state["waits"] += 1
            ev.append(("wait", secs))
            return fn()

        def line_one(w):
            state["reads"] += 1
            ev.append(("read",))
            return {"Product Code": "WP0310", "Qty": shows}, {"Qty": cell}
        D = types.SimpleNamespace(click=lambda *a, **k: ev.append(("click",) + a), keys=lambda k: ev.append(("keys", k)),
                                  wait_until=wait_until, dialogs=dialogs, shot=lambda *a: None,
                                  ocr_rect=lambda R: [{"text": "Generate Batch Numbers"}])
        FD = types.SimpleNamespace(
            D=D, line_one=line_one, nap=lambda s: None, paste=lambda t: ev.append(("paste", t)),
            _rect=lambda c: (10, 20, 70, 40), LOT_REUSE_LISTED=True,
            qty_same=lambda shown, q: str(shown).replace(",", "") not in ("", "None") and float(str(shown).replace(",", "")) == float(q),
            use_listed_lot=lambda w, d, qty, out, log, really: ev.append(("listed", really)) or listed,
            fill_lot_dates=lambda d, lines, dates, out, log: ev.append(("dates", dates)) or {"ok": True},
            save_lot=lambda w, d, qty, out, log, really: ev.append(("save_lot", really)) or {"saved": True, "lot": "NEW"},
            set_qty_and_lot=lambda w, qty, out, log, dates=None, save=None, cells=None: ev.append(("long way", save, cells)) or {"qty_typed": "x", "long": True})
        return FD, win, {"Qty": cell}, ev, logs

    def run_step(self, FD, win, cells, logs, qty=176, dates=("14/12/2026", "20/12/2026")):
        keep = W.time.sleep
        W.time.sleep = lambda s: None
        try:
            return W.set_qty_wip(FD, win, qty, "out", logs.append, dates=dates, cells=cells)
        finally:
            W.time.sleep = keep

    def test_no_lot_window_and_the_qty_is_there_nothing_is_typed_again(self):
        FD, win, cells, ev, logs = self.make(shows="176")
        res = self.run_step(FD, win, cells, logs)
        self.assertEqual(res, {"qty_typed": "176", "lot_window": None, "line": {"Product Code": "WP0310", "Qty": "176"}})
        self.assertEqual([e for e in ev if e[0] in ("keys", "paste")], [("keys", "{F2}"), ("paste", "176"), ("keys", "{TAB}")])
        self.assertEqual([e for e in ev if e[0] == "wait"], [("wait", W.LOT_WAIT_S)])     # one wait, not 10 + 6 + 10 s
        self.assertEqual(len([e for e in ev if e[0] == "read"]), 1)                       # one read, not four
        self.assertFalse(any(e[0] in ("long way", "listed", "save_lot") for e in ev))
        self.assertIn("nothing typed again", logs[-1])
        # what the run then asks before Post: allowed only because line 1 shows the challan qty
        import fg_desktop as FDreal
        self.assertIsNone(FDreal.pre_post_problem(res["line"], res.get("lot_save"), 176, no_lot_window=True))
        self.assertIn("not the challan qty", FDreal.pre_post_problem(res["line"], None, 192, no_lot_window=True))

    def test_qty_that_did_not_take_goes_the_long_way_as_before(self):
        for shows in ("3,912", "", None):
            FD, win, cells, ev, logs = self.make(shows=shows)
            res = self.run_step(FD, win, cells, logs)
            self.assertEqual(res, {"qty_typed": "x", "long": True})
            self.assertEqual(ev[-1], ("long way", True, None))       # the FG step from its start, with saving
            self.assertIn("the long way, as before", logs[-1])

    def test_lot_window_is_handled_by_the_fg_steps_own_lot_functions(self):
        FD, win, cells, ev, logs = self.make(window_at="first")
        res = self.run_step(FD, win, cells, logs)
        self.assertEqual(res["lot_save"], {"saved": True, "lot": "L1"})
        self.assertEqual(res["lot_window"], ["Generate Batch Numbers"])
        self.assertEqual([e for e in ev if e[0] in ("listed", "dates", "save_lot", "long way")], [("listed", True)])
        self.assertEqual(ev[-1], ("read",))                           # line 1 read after the lot, as before
        # no lot listed: dates, then the lot window's own save, in that order
        FD, win, cells, ev, logs = self.make(window_at="first", listed=None)
        res = self.run_step(FD, win, cells, logs)
        self.assertEqual([e for e in ev if e[0] in ("listed", "dates", "save_lot")],
                         [("listed", True), ("dates", ("14/12/2026", "20/12/2026")), ("save_lot", True)])
        self.assertEqual(res["lot_save"], {"saved": True, "lot": "NEW"})

    def test_lot_window_that_comes_up_during_the_read_is_not_missed(self):
        FD, win, cells, ev, logs = self.make(late_window=True)
        res = self.run_step(FD, win, cells, logs)
        self.assertEqual(res["lot_save"], {"saved": True, "lot": "L1"})
        self.assertFalse(any(e[0] == "long way" for e in ev))

    def test_no_qty_cell_stops_before_anything_is_typed(self):
        FD, win, cells, ev, logs = self.make()
        FD.line_one = lambda w: ({}, None)
        with self.assertRaises(W.Stop):
            self.run_step(FD, win, None, logs)
        self.assertEqual(ev, [])

    def test_the_real_run_uses_this_step_and_fg_keeps_its_own(self):
        import inspect
        import fg_desktop as FDreal
        src = inspect.getsource(W.run_pact)
        self.assertIn("set_qty_wip(FD, w, row.get(\"qty\")", src)
        self.assertIn("typing 0, then", inspect.getsource(FDreal.set_qty_and_lot))      # FG step untouched
        self.assertLessEqual(W.LOT_WAIT_S, 10)
        self.assertGreaterEqual(W.LOT_WAIT_S, 4)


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
