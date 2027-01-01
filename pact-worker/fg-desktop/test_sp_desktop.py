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
        self.assertEqual(S.form_of("")[0], "ssp")              # 2026-12-14: default = PACT's own SSP screen
        self.assertEqual(S.form_of(None)[1]["title"], "Stock Secondary Packing")
        self.assertEqual(S.form_of("ssp-look\n")[0], "ssp-look")
        self.assertEqual(S.form_of(" FG\n")[1]["title"], "FG Receipt from Production")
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
        self.assertTrue(S.SAVE_READY)    # unlocked 2026-12-23: owner's PACT steps built in + a watched post (SSP 4591)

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


class Look(unittest.TestCase):
    """2026-12-14: the test run looks at PACT's Stock Secondary Packing screen. Pure parts only."""

    def test_a_look_presses_only_previous_and_barcode(self):
        for ok in ("Previous", " barcode ", "BARCODE"):
            self.assertTrue(S.look_may_press(ok))
        for never in ("Save & Barcode", "Save", "Post", "Post & Print", "Submit", "Submit & print", "Approve", "Revise",
                      "New", "Delete", "Next", "Ok", "Yes", "", None, "Barcode based"):
            self.assertFalse(S.look_may_press(never), never)

    def test_saved_badge(self):
        for b in ("Posted", "Approved", "Submitted"):
            self.assertTrue(S.is_saved_badge(b))
        for b in ("Draft", " draft ", "", None):     # not read = not a saved voucher: Barcode is not pressed
            self.assertFalse(S.is_saved_badge(b))

    def test_print_window_and_layout_name(self):
        self.assertEqual(S.layout_window("Print | Print Layout | FG Label | OK | Cancel"), "FG Label")
        self.assertEqual(S.layout_window("Print Layout : Carton Label 0K Cancel"), "Carton Label")
        self.assertEqual(S.layout_window("Print | Print Layout | OK | Cancel"), "")      # name not read
        for other in ("Do you want to save the changes? | Yes | No", "Stages | Detailed", "", None):
            self.assertIsNone(S.layout_window(other))

    def test_search_text_is_the_product_part(self):
        self.assertEqual(S.search_text("LAL MIRCH PARANTHA-APNI MANDI (150 GMS/750 /6 PKT) 115 carton secondry 10-12-2026"),
                         "LAL MIRCH PARANTHA-APNI MANDI")
        self.assertEqual(S.search_text("  Whole   Wheat Roti  "), "Whole Wheat Roti")
        self.assertEqual(S.search_text("AB (x) long name"), "AB (x) long name")   # too short a head: the whole name

    def test_screen_rows(self):
        cells = [{"text": "Linked", "x": 300, "y": 100}, {"text": "A003870", "x": 20, "y": 131}, {"text": "75", "x": 300, "y": 133},
                 {"text": "LAL MIRCH", "x": 90, "y": 130}, {"text": "A003766", "x": 20, "y": 160}, {"text": " ", "x": 90, "y": 160}]
        self.assertEqual(S.screen_rows(cells, below=110), ["A003870 | LAL MIRCH | 75", "A003766"])
        self.assertEqual(S.screen_rows([], below=0), [])
        self.assertEqual(S.screen_rows(None), [])

    def test_field_list(self):
        els = [{"type": "Edit", "id": "txtVoucherNo", "name": "", "value": "4497"}, {"type": "Edit", "id": "", "value": "x"},
               {"type": "Button", "id": "btnPrev"}, {"type": "ComboBox", "id": "cmbStore", "name": "Main Store"}]
        self.assertEqual(S.field_list(els), [{"id": "txtVoucherNo", "type": "Edit", "value": "4497"},
                                             {"id": "cmbStore", "type": "ComboBox", "value": "Main Store"}])
        self.assertEqual(len(S.field_list([{"type": "Edit", "id": "a%d" % i} for i in range(200)])), 80)
        self.assertEqual(S.field_list(None), [])

    def test_look_note(self):
        full = {"form_title": "Stock Secondary Packing", "search": {"searched": "LAL MIRCH", "rows": ["a", "b"]},
                "last": {"doc": "4521", "badge": "Posted"}, "sticker": {"layout": "Carton Label", "pages": 40}}
        n = S.look_note(full)
        self.assertIn("Pending List search 'LAL MIRCH': 2 row(s)", n)
        self.assertIn("last saved voucher 4521 [Posted]", n)
        self.assertIn("layout 'Carton Label'", n)
        self.assertIn("40 page(s), no paper", n)
        self.assertTrue(n.endswith("nothing typed into a voucher, nothing saved"))
        n = S.look_note({"search": {"error": "no 'Pending List' link on this screen"}, "last": {"error": "no saved voucher"},
                         "sticker": None})
        self.assertIn("Pending List search not done", n)
        self.assertIn("saved voucher not reached", n)
        n = S.look_note({"last": {"doc": "4521", "badge": "Posted"},
                         "sticker": {"layout": "FG Label", "note": "the box prints to 'TSC', not Microsoft Print to PDF: OK not pressed"}})
        self.assertIn("closed with Cancel", n)
        self.assertIn("OK not pressed", n)
        self.assertIn("nothing saved", S.look_note(None))

    def test_which_test_run(self):
        """No sp-form.txt -> the walk on the Stock Secondary Packing screen; ssp-look -> the look."""
        old = (S.look_ssp, S.FORM_FILE, S.fd)
        seen = {}
        with tempfile.TemporaryDirectory() as d:
            try:
                S.FORM_FILE = os.path.join(d, "sp-form.txt")
                S.look_ssp = lambda r, out_dir, log, form: seen.update(look=form["title"]) or {"ok": True}

                def fake_fd(form):
                    seen["walk"] = form["title"]
                    raise S.Stop("pretend PACT: stop here")
                S.fd = fake_fd
                with self.assertRaises(S.Stop):
                    S.run_pact(row(), d, lambda m: None)
                self.assertEqual(seen, {"walk": "Stock Secondary Packing"})
                with open(S.FORM_FILE, "w") as f:
                    f.write("ssp-look\n")
                self.assertEqual(S.run_pact(row(), d, lambda m: None), {"ok": True})
                self.assertEqual(seen, {"walk": "Stock Secondary Packing", "look": "Stock Secondary Packing"})
            finally:
                S.look_ssp, S.FORM_FILE, S.fd = old



# ---- a pretend PACT for the look: enough of the screen to walk every step without the real program
class _Rect:
    def __init__(self, n):
        self.left, self.top, self.right, self.bottom = 10 * n, 10 * n, 10 * n + 8, 10 * n + 8


class _El:
    N = [0]

    def __init__(self, kind, text="", help_="", auto_id="", cls="", kids=(), on_click=None, value=None):
        _El.N[0] += 1
        self.kind, self.text, self.help, self.auto_id, self.cls = kind, text, help_, auto_id, cls
        self.kids, self.on_click, self.value, self.rect = list(kids), on_click, value, _Rect(_El.N[0])
        el = self

        class _Pattern:
            def QueryInterface(self, _i):
                return self

            def Expand(self):
                el.on_click and el.on_click()

        class _UI:
            CurrentHelpText = help_

            def GetCurrentPattern(self, _id):
                return _Pattern()

        class _Info:
            class_name, control_type, automation_id, element = cls, kind, auto_id, _UI()
        self.element_info = _Info()

    def descendants(self, control_type=None):
        out = []
        for k in self.kids:
            out.append(k)
            out.extend(k.descendants())
        return [d for d in out if control_type is None or d.kind == control_type]

    def window_text(self):
        return self.text

    def get_value(self):
        if self.value is None:
            raise AttributeError("no value")
        return self.value

    def rectangle(self):
        return self.rect

    def select(self):
        pass

    def invoke(self):
        self.on_click and self.on_click()


class _Pact:
    """Pretend PACT: ribbon, one Stock Secondary Packing tab, a Search window, a Print window."""

    def __init__(self, badge="Posted", printer="Microsoft Print to PDF", search_closes=True):
        self.badge, self.printer, self.search_closes = badge, printer, search_closes
        self.dialogs, self.tabs, self.clicked, self.keys_sent, self.pasted, self.pdf_calls = [], [], [], [], [], 0
        self.vno = _El("Edit", text="", auto_id="txtVoucherNo", value="")
        self.shown_badge = "Draft"
        mk = lambda h: _El("Button", help_=h, on_click=lambda h=h: self.clicked.append(h))
        self.form = _El("TabItem", kids=[
            self.vno,
            _El("Button", help_="Previous", auto_id="btnPrev", on_click=self.previous),
            _El("Button", help_="Barcode", on_click=self.barcode),
            mk("Save & Barcode"), mk("Post"), mk("Post & Print"), mk("Delete"), mk("Submit"), mk("New"),
            _El("Text", text="Pending List", on_click=self.open_search),
            _El("List", auto_id="typeslst"),
            _El("ComboBox", auto_id="cmbStore", value="Main Store"),
        ])
        self.menu = _El("MenuItem", text="Stock Secondary Packing", on_click=self.open_form)
        self.menu_open = False
        self.split = _El("Button", help_="Receipts From Production - WIP", cls="RibbonSplitButton",
                         on_click=lambda: setattr(self, "menu_open", True))
        self.ribbon_tab = _El("TabItem", text="PRODUCTION", cls="RibbonTab")
        self.search = _El("Window", kids=[])
        self.printwin = _El("Window", kids=[])
        self.w = _El("Window", kids=[self.ribbon_tab, self.split])
        self.w.descendants = self.all

    def all(self, control_type=None):
        out = [self.ribbon_tab, self.split] + ([self.menu] if self.menu_open else [])
        if self.tabs:
            out += [self.form] + self.form.descendants()
        return [d for d in out if control_type is None or d.kind == control_type]

    def open_form(self):
        self.tabs.append((self.form, "Stock Secondary Packing", True))

    def open_search(self):
        self.clicked.append("Pending List")
        self.dialogs.append(self.search)

    def previous(self):
        self.clicked.append("Previous")
        self.vno.text, self.shown_badge = "4521", self.badge

    def barcode(self):
        self.clicked.append("Barcode")
        self.dialogs.append(self.printwin)

    def lines(self, rect):
        if self.dialogs and rect is self.dialogs[-1].rect:
            if self.dialogs[-1] is self.search:
                cells = [("Detailed", 5, 5), ("Linked", 300, 40), ("Ok", 400, 5), ("Cancel", 450, 5)]
                if self.pasted:
                    cells += [("A003870", 20, 80), ("LAL MIRCH PARANTHA 115 carton", 90, 80), ("75", 300, 81)]
                return [{"text": t, "x": x, "y": y, "h": 10, "w": 40, "words": []} for t, x, y in cells]
            return [{"text": t, "x": 5 + 60 * i, "y": 5, "h": 10, "w": 40, "words": []}
                    for i, t in enumerate(["Print", "Print Layout", "Carton Label", "OK", "Cancel"])]
        return [{"text": "Stock Secondary Packing", "x": 5, "y": 5, "h": 10, "w": 40, "words": []}]


def _fakes(p):
    import types
    D = types.SimpleNamespace(
        pact_window=lambda: p.w, dialogs=lambda w: list(p.dialogs), screen_tabs=lambda w: list(p.tabs),
        shot=lambda name, rect=None: name, flush_shots=lambda: None,
        ocr_rect=lambda rect, **kw: p.lines(rect),
        ocr=lambda l, t, r, b, scale=2: [{"text": "Stock Secondary Packing [%s]" % p.shown_badge if p.shown_badge else "Stock"}],
        center=lambda box: (box["x"], box["y"]),
        wait_until=lambda fn, timeout=20, step=0.4: fn(),
        by_id=lambda root, auto_id, control_type=None: next((d for d in root.descendants() if d.auto_id == auto_id), None))

    def find_text(lines, pattern):
        import re
        return next((l for l in lines if re.search(pattern, l["text"])), None)

    def click(x, y, double=False):
        for d in p.all():
            r = d.rect
            if (r.left + r.right) / 2 == x and (r.top + r.bottom) / 2 == y:
                d.on_click and d.on_click()
                return
        p.clicked.append("xy %s,%s" % (int(x), int(y)))

    def keys(seq):
        p.keys_sent.append(seq)
        if seq == "{ESC}" and p.dialogs and (p.search_closes or p.dialogs[-1] is not p.search):
            p.dialogs.pop()
    D.find_text, D.click, D.keys = find_text, click, keys
    FD = types.ModuleType("fg_desktop")
    FD.D, FD.nap, FD.paste = D, (lambda s: None), (lambda t: p.pasted.append(t))
    W = types.ModuleType("wip_desktop")
    W.Stop, W.show_pact = type("Stop", (Exception,), {}), (lambda w, nap, log: "1920x1040")
    X = types.ModuleType("pact_explore")
    X.PDF_PRINTER = "Microsoft Print to PDF"
    X.element_row = lambda d: {"type": d.kind, "name": d.text, "id": d.auto_id, "class": d.cls, "help": d.help, "rect": [0, 0, 1, 1]}
    X.badge_of = lambda t: (re.search(r"\[\s*([A-Za-z]+)\s*\]", t or "") or [None, ""])[1].capitalize()
    X._top_windows = lambda: {}
    X._record_window = lambda x, D_, out_dir, name, log: {"title": "", "rect": [0, 0, 1, 1], "elements": [],
                                                           "ocr": [{"text": l["text"], "x": l["x"], "y": l["y"]} for l in p.lines(x.rect)]}

    def close_window(x, D_, log):
        p.clicked.append("window closed without OK")
        p.dialogs.remove(x)

    def print_to_pdf(w, lay, D_, out_dir, log):
        p.pdf_calls += 1
        with open(os.path.join(out_dir, "fg-label.pdf"), "wb") as f:
            f.write(b"%PDF-1.4 pretend")
        return {"file": "fg-label.pdf", "bytes": 16, "pages": 3}

    def close_tab(w, D_, title, out_dir, log):
        hit = [t for t in p.tabs if t[1] == title]
        if not hit:
            return "form tab %r not found to close" % title
        p.tabs.remove(hit[0])
        return None
    X._close_window, X.print_to_pdf, X.close_tab = close_window, print_to_pdf, close_tab
    uia = types.ModuleType("pywinauto.uia_defines")
    uia.IUIA = lambda: types.SimpleNamespace(UIA_dll=types.SimpleNamespace(UIA_ExpandCollapsePatternId=1,
                                                                             IUIAutomationExpandCollapsePattern=2))
    wp = types.ModuleType("win32print")
    wp.GetDefaultPrinter = lambda: p.printer
    return {"fg_desktop": FD, "wip_desktop": W, "pact_explore": X, "pywinauto": types.ModuleType("pywinauto"),
            "pywinauto.uia_defines": uia, "win32print": wp}


import re


class LookWalk(unittest.TestCase):
    """The whole look against a pretend PACT: which buttons it presses, and that it always tidies up."""
    NEVER = ("Save & Barcode", "Post", "Post & Print", "Delete", "Submit", "New")

    def walk(self, p):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        fakes = _fakes(p)
        old = {k: sys.modules.get(k) for k in fakes}
        old_time, old_file = S.time, S.FORM_FILE
        import types
        import time as _t
        S.time = types.SimpleNamespace(sleep=lambda s: None, time=_t.time, strftime=_t.strftime)
        S.FORM_FILE = os.path.join(self.tmp.name, "sp-form.txt")
        with open(S.FORM_FILE, "w") as f:
            f.write("ssp-look")
        sys.modules.update(fakes)
        notes = []
        try:
            try:
                return S.run_pact(row(job_name="LAL MIRCH PARANTHA-APNI MANDI (150 GMS/750 /6 PKT) 115 carton secondry"),
                                  self.tmp.name, notes.append), None, notes
            except S.Stop as e:
                return getattr(e, "res", {}), str(e), notes
        finally:
            S.time, S.FORM_FILE = old_time, old_file
            for k, v in old.items():
                if v is None:
                    sys.modules.pop(k, None)
                else:
                    sys.modules[k] = v

    def test_full_look(self):
        p = _Pact()
        res, stop, notes = self.walk(p)
        self.assertIsNone(stop, notes)
        self.assertTrue(res["ok"])
        self.assertEqual(res["status"], "checked")
        box = [c for c in p.clicked if c.startswith("xy ")]                  # the one click into the Search text box
        self.assertEqual(len(box), 1)
        self.assertEqual(p.clicked, ["Pending List", box[0], "Previous", "Barcode", "window closed without OK"])
        for never in self.NEVER:
            self.assertNotIn(never, p.clicked)
        self.assertEqual(p.pasted, ["LAL MIRCH PARANTHA-APNI MANDI"])          # search by name, never scroll
        self.assertEqual(p.keys_sent, ["^f", "{ESC}"])                         # the Search window: Esc, never its Ok
        self.assertEqual(res["look"]["search"]["rows"], ["A003870 | LAL MIRCH PARANTHA 115 carton | 75"])
        self.assertEqual(res["look"]["last"]["doc"], "4521")
        self.assertEqual(res["look"]["sticker"], {"default_printer": "Microsoft Print to PDF", "layout": "Carton Label",
                                                  "pages": 3, "closed": True})
        self.assertIn({"id": "cmbStore", "type": "ComboBox", "value": "Main Store"}, res["look"]["fields"])
        self.assertTrue(res["look"]["has_pending_list"])
        self.assertIn("Save & Barcode", res["look"]["buttons"])               # seen and listed, never pressed
        self.assertIn("3 page(s), no paper", res["note"])
        self.assertTrue(os.path.exists(os.path.join(self.tmp.name, "ssp-label.pdf")))
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, "fg-label.pdf")))
        with open(os.path.join(self.tmp.name, "ssp-look.json"), encoding="utf-8") as f:
            full = json.load(f)
        self.assertEqual(full["form_title"], "Stock Secondary Packing")
        self.assertEqual((p.dialogs, p.tabs), ([], []))                        # every window and the screen closed

    def test_no_paper_when_the_box_prints_elsewhere(self):
        p = _Pact(printer="TSC TE244")
        res, stop, notes = self.walk(p)
        self.assertIsNone(stop, notes)
        self.assertEqual(p.pdf_calls, 0)                                       # OK never pressed
        self.assertIn("OK not pressed", res["look"]["sticker"]["note"])
        self.assertIn("closed with Cancel", res["note"])
        self.assertEqual((p.dialogs, p.tabs), ([], []))

    def test_no_barcode_on_a_draft_or_an_unread_status(self):
        for badge in ("Draft", ""):
            p = _Pact(badge=badge)
            res, stop, notes = self.walk(p)
            self.assertIsNone(stop, notes)
            self.assertNotIn("Barcode", p.clicked)
            self.assertNotIn("sticker", res["note"].split("saved voucher")[0])
            self.assertIn("saved voucher not reached", res["note"])
            self.assertEqual((p.dialogs, p.tabs), ([], []))

    def test_stops_when_a_pop_up_stays_open(self):
        p = _Pact(search_closes=False)
        p.lines = lambda rect, _l=p.lines: [l for l in _l(rect) if l["text"] != "Cancel"]   # no Cancel to press either
        res, stop, notes = self.walk(p)
        self.assertIn("left for a person", stop)
        self.assertNotIn("Previous", p.clicked)                                # nothing more is pressed
        self.assertNotIn("Barcode", p.clicked)
        self.assertIn("left_open", res)
        self.assertEqual(len(p.tabs), 1)                                       # the screen is not closed over a pop-up


JOB_REF = "DASH-SP-92003770010001"   # job test, step 2, job A003770, Batch 1, quantity 1
JOB_NAME = "PANEER BHURJI SAMOSA APNI MANDI ( 300 GMS 12 CARTON) 25 CARTON SECONDRY 07-12-2026"


class JobTest(unittest.TestCase):
    """A test on the PACT job itself (no challan): the ref, the row it walks, what is read from the draft."""

    def test_ref(self):
        self.assertEqual(S.job_test(JOB_REF), {"job_code": "A003770", "batch": 1, "qty": 1, "line": True, "fill": False, "save_add": False, "watched_post": False, "redo_check": False, "keep_warehouse": False})
        self.assertEqual(S.job_test("DASH-SP-93003770010001")["fill"], True)      # step 3: draft filled, no save
        self.assertTrue(S.job_test("DASH-SP-95003969010002")["watched_post"])       # Aloo Sabji, owner 2026-12-18
        self.assertEqual(S._words("Created by AI - TOMATO CONCASSE 07-12-2026")[:2], ["TOMATO", "CONCASSE"])
        self.assertTrue(S.job_test("DASH-SP-93003770010001")["line"])
        self.assertEqual(S.job_test_ref("A003770", 1, 2, fill=True), "DASH-SP-93003770010002")
        self.assertFalse(S.job_test("DASH-SP-91003770010001")["line"])            # step 1: the walk only
        for ref in ("DASH-SP-215", "DASH-SP-9200377001000", "DASH-SP-920037700100011", "DASH-SP-99003770010001",   # 9 / 0 are no steps (7 and 8 are, since 2026-12-19)
                    "DASH-FG-92003770010001", "DASH-WIP-92003770010001", "", None):
            self.assertIsNone(S.job_test(ref), ref)                               # a challan ref is never a job test
        for bad in ("DASH-SP-92003770000001", "DASH-SP-92003770010000"):          # batch 0, quantity 0
            with self.assertRaises(S.Stop):
                S.job_test(bad)
        self.assertEqual(S.job_test_ref("A003770", 1, 1), JOB_REF)
        self.assertEqual(S.job_test_ref("a003870", 2, 15, line=False), "DASH-SP-91003870020015")
        for bad in (("3770", 1, 1), ("B003770", 1, 1), ("A003770", 0, 1), ("A003770", 1, 10000)):
            with self.assertRaises(S.Stop):
                S.job_test_ref(*bad)

    def test_ref_goes_through_the_secondary_command_channel_only(self):
        import robot_admin as RA
        self.assertEqual(S.valid_ref(JOB_REF), JOB_REF)
        self.assertEqual(RA.command_ref({"ref": JOB_REF}, "sp"), JOB_REF)
        self.assertIsNone(RA.command_ref({"ref": JOB_REF}, "fg"))
        self.assertIsNone(RA.command_ref({"ref": JOB_REF}, "wip"))
        self.assertTrue(S.report_path(JOB_REF, "20261214-101500").startswith("_robot/sp/runs/%s-" % JOB_REF))

    def test_row_from_the_job_list(self):
        t = S.job_test(JOB_REF)
        cache = [{"job_code": "A003770", "name": " %s " % JOB_NAME, "production_date": "2026-12-07"}]
        r = S.valid_row(S.job_test_row(JOB_REF, t, cache))
        self.assertEqual((r["job_name"], r["batch"], r["qty"], r["production_date"], r["kind"]),
                         (JOB_NAME, 1, 1, "2026-12-07", "sp"))
        for rows in ([], None, cache * 2, [{"job_code": "A003771", "name": "other"}], [{"job_code": "A003770", "name": " "}]):
            with self.assertRaises(S.Stop):                                       # none or two: never a guess
                S.job_test_row(JOB_REF, t, rows)
        with self.assertRaises(S.Stop):                                           # a job without a date is not walked
            S.valid_row(S.job_test_row(JOB_REF, t, [{"job_code": "A003770", "name": JOB_NAME, "production_date": None}]))

    HEADS = [(15, ""), (15, "#"), (60, "Product Alias Code"), (184, "Product Code"), (277, "Stages"), (361, "Product Name"),
             (570, "ManualBatch"), (693, "Units"), (793, "Qty"), (893, "Production Order"), (1016, "UnitPrice"),
             (1116, "Warehouse"), (1457, "Ref No  Job No"), (1810, "BatchNo"), (1995, "Mfg.Date"), (2095, "Exp.Date")]

    def test_line_from_cells(self):
        cells = [(15, "1"), (0, "2591330"), (0, "JOB"), (60, "FNO828"), (184, "FGO828"), (277, "Stage 1"), (0, ""),
                 (361, "Egg Curry (1 Kg) - Apni Mandi"), (570, "FNO827/12122601."), (693, "Carton"), (793, "26"),
                 (1016, "8000"), (1117, "Ante cold room warehouse"), (1457, "EGG  CURRY job"), (1810, ""), (1995, "12/12/2026")]
        self.assertEqual(S.line_from_cells(self.HEADS, cells),
                         {"#": "1", "Product Alias Code": "FNO828", "Product Code": "FGO828", "Stages": "Stage 1",
                          "Product Name": "Egg Curry (1 Kg) - Apni Mandi", "ManualBatch": "FNO827/12122601.", "Units": "Carton",
                          "Qty": "26", "UnitPrice": "8000", "Warehouse": "Ante cold room warehouse",
                          "Ref No Job No": "EGG CURRY job", "Mfg.Date": "12/12/2026"})
        self.assertEqual(S.line_from_cells(self.HEADS, [(15, "2")]), {"#": "2"})   # an empty grid line
        self.assertEqual(S.line_from_cells([], cells), {})

    def test_head_values(self):
        labels = [("Doc Date *", 15, 193, 80, 209), ("Batch Allocation *", 816, 393, 930, 409), ("Location", 1212, 393, 1260, 409),
                  ("Narration", 15, 251, 70, 267), ("Some other label", 15, 600, 90, 616), ("TotalRecQty", 419, 393, 480, 409)]
        boxes = [("ComboBox", "12/14/2026 12:00:00 AM", 15, 214), ("Edit", "14/12/2026", 16, 215),
                 ("ComboBox", "System.Data.DataRowView", 816, 411), ("Edit", "", 819, 414),
                 ("ComboBox", "System.Data.DataRowView", 1212, 411), ("Edit", "Factory", 1215, 414),
                 ("Edit", "816800", 419, 411), ("Edit", "far away", 900, 900)]
        self.assertEqual(S.head_values(labels, boxes),
                         {"Doc Date": "14/12/2026", "Batch Allocation": "", "Location": "Factory", "TotalRecQty": "816800"})

    @staticmethod
    def search_lines(*rows):
        """PACT's Search window as the screen reader gives it: a header line, then (code, name) rows."""
        wd = lambda text, x, y: {"text": text, "x": x, "y": y, "w": 8 * len(text), "h": 12}
        out = [{"text": "Linked Code Name Production", "y": 150, "words": [wd("Linked", 31, 150), wd("Code", 111, 150)]}]
        for i, (code, name) in enumerate(rows):
            y, x, words = 175 + 22 * i, 311, []
            for part in name.split():
                words.append(wd(part, x, y))
                x += 8 * len(part) + 6
            out.append({"text": "NO " + code, "y": y, "words": [wd("NO", 78, y), wd(code, 111, y)]})
            out.append({"text": name, "y": y, "words": words})     # each column comes back as its own line
        return out

    def test_search_row_a_misread_letter_is_not_another_job(self):
        seen = "PANEER BHIJRJI SAMOSA APNI M... 07/Dec/202i"                      # the box, 2026-12-14 08:28 UTC
        self.assertEqual(S.name_like(JOB_NAME, "PANEER BHURJI SAMOSA APNI M... 07/Dec/2026"), 1.0)
        self.assertGreaterEqual(S.name_like(JOB_NAME, seen), S.NAME_LIKE)
        for other in ("PANEER TIKKA SAMOSA APNI MAN... 07/Dec/2026", "PANEER BUTTER MASALA (1 KG)... 07/Dec/2026",
                      "LAL MIRCH PARANTHA-APNI MAN... 07/Dec/2026", "PANEER... 07/Dec/2026", "", None):
            self.assertLess(S.name_like(JOB_NAME, other), S.NAME_LIKE, other)
        hit = S.search_hit_sp(self.search_lines(("A003770", seen)), "A003770", JOB_NAME, 160)
        self.assertEqual((hit["text"], hit["x"]), ("A003770", 111))
        self.assertEqual(S.NAME_READ["shown"], seen)                              # said in the log and the result
        S.search_hit_sp(self.search_lines(("A003770", "PANEER BHURJI SAMOSA APNI M... 07/Dec/2026")), "A003770", JOB_NAME, 160)
        self.assertEqual(S.NAME_READ, {})                                         # read exactly: nothing to say
        with self.assertRaises(S.Stop) as e:                                      # the code on another product's row
            S.search_hit_sp(self.search_lines(("A003770", "PANEER TIKKA SAMOSA APNI MAN... 07/Dec/2026")), "A003770", JOB_NAME, 160)
        self.assertIn("does not start like the job", str(e.exception))
        for rows in ((), (("A003771", seen),), (("A003770", seen), ("A003770", seen))):   # none, another code, two rows
            with self.assertRaises(S.Stop) as e:
                S.search_hit_sp(self.search_lines(*rows), "A003770", JOB_NAME, 160)
            self.assertIn("rows with code A003770 (expected 1)", str(e.exception))

    def test_search_row_code_with_look_alike_or_split(self):
        """30 Dec DASH-SP-1245 (Lal Mirch Paratha, A004449): the row was on the screen, its code not matched."""
        job = "Created by AI - LAL MIRCH PARANTHA-APNI MANDI (150 GMS/750 / 6 BOX) 30-12-2026 22-CARTON SECONDARY"
        name = "Created by AI - LAL MIRCH PARA... 30/Dec/2026"
        for seen in ("A004449", "AOO4449", "A0O4449", "AOO444g".replace("g", "9"), "A004449.", "a004449"):
            hit = S.search_hit_sp(self.search_lines((seen, name)), "A004449", job, 160)
            self.assertEqual(hit["x"], 111, seen)
        split = self.search_lines(("A00", name))
        split[1]["words"].append({"text": "4449", "x": 111 + 24 + 3, "y": 175, "w": 32, "h": 12})
        self.assertEqual(S.search_hit_sp(split, "A004449", job, 160)["text"], "A004449")
        for other in ("A004448", "A004494", "A04449", "A0044490"):             # another job's code is never taken
            with self.assertRaises(S.Stop, msg=other):
                S.search_hit_sp(self.search_lines((other, name)), "A004449", job, 160)
        self.assertEqual([S._job_key(t) for t in ("A0O4449", "ADQ4I49", "s-z|b")], ["A004449", "A004149", "528"])

    def test_search_code_column_read_again_enlarged(self):
        """30 Dec DASH-SP-1245: the whole-window read had the name but no code (the real read of the run's picture);
        the Code column alone, enlarged, read "A004449"."""
        import types
        W = lambda t, x, y, w=40: {"text": t, "x": x, "y": y, "w": w, "h": 12}
        job = "Created by AI - LAL MIRCH PARANTHA-APNI MANDI (150 GMS/750 /6 PKT) 30-12-2026 22-CARTON SECONDARY"
        whole = [{"text": "Linked", "y": 147, "words": [W("Linked", 32, 147)]},
                 {"text": "Lå NO", "y": 170, "words": [W("Lå", 66, 170, 10), W("NO", 79, 170, 15)]},
                 {"text": "Created by - LAL MIRCH PARA... 30/Dec/202i", "y": 171,
                  "words": [W(x, 311 + 45 * i, 171) for i, x in enumerate("Created by - LAL MIRCH PARA... 30/Dec/202i".split())]}]
        R = types.SimpleNamespace(left=0, top=0, right=600, bottom=533)
        self.assertEqual(S.code_strip_box(R, 160), (90, 160, 300, 493))
        asked = []
        D = types.ModuleType("desk_lib")
        D.ocr = lambda *box, scale=2: (asked.append((box, scale)), [{"text": "A004449", "y": 171, "words": [W("A004449", 111, 171, 46)]}])[1]
        D.ocr_rect = lambda r: whole
        old_dl, saved = sys.modules.get("desk_lib"), list(S.SEARCH_RECT)
        sys.modules["desk_lib"] = D
        try:
            S.SEARCH_RECT[:] = [R]
            hit = S.search_hit_sp(whole, "A004449", job, 160)
            self.assertEqual((hit["text"], hit["x"]), ("A004449", 111))
            self.assertEqual(asked, [((90, 160, 300, 493), 3)])
            self.assertTrue(S.NAME_READ.get("code_strip"))
            D.ocr = lambda *box, scale=2: [{"text": "A004448", "y": 171, "words": [W("A004448", 111, 171, 46)]}]
            olds = (S.SEARCH_WAIT,)
            S.SEARCH_WAIT = 0.0
            with self.assertRaises(S.Stop) as e:                       # another code in the column: never taken
                S.search_hit_sp(whole, "A004449", job, 160)
            self.assertIn("0 rows", str(e.exception))
            D.ocr = lambda *box, scale=2: [{"text": "A004449", "y": 171, "words": [W("A004449", 111, 171, 46)]}]
            other = [dict(l) for l in whole]
            other[2] = {"text": "Created by - PANEER TIKKA SAMOSA", "y": 171,
                        "words": [W(x, 311 + 45 * i, 171) for i, x in enumerate("Created by - PANEER TIKKA SAMOSA".split())]}
            with self.assertRaises(S.Stop) as e:                       # right code, another product's name: stop
                S.search_hit_sp(other, "A004449", job, 160)
            self.assertIn("does not start like the job", str(e.exception))
            S.SEARCH_WAIT = olds[0]
        finally:
            S.SEARCH_RECT[:] = saved
            if old_dl: sys.modules["desk_lib"] = old_dl
            else: sys.modules.pop("desk_lib", None)

    def test_search_pick_waits_for_grey_ok(self):
        """30 Dec DASH-SP-1247: Ok was grey (PACT busy) right after the row click; the robot now waits for it."""
        import types
        W = lambda t, x, y, w=50: {"text": t, "x": x, "y": y, "w": w, "h": 12}
        job = "Created by AI - LAL MIRCH PARANTHA-APNI MANDI (150 GMS/750 / 6 BOX) 30-12-2026 22-CARTON SECONDARY"
        R = types.SimpleNamespace(left=0, top=0, right=600, bottom=530)
        win = [{"text": "Search Detailed Search Ok Close", "y": 50, "words": [W("Detailed", 440, 50)]},
               {"text": "Linked Code Name", "y": 150, "x": 31, "h": 12, "words": [W("Linked", 31, 150), W("Code", 111, 150)]},
               {"text": "NO A004449", "y": 175, "words": [W("NO", 78, 175), W("A004449", 111, 175)]},
               {"text": "Created by AI - LAL MIRCH PARA... 30/Dec/2026", "y": 175,
                "words": [W(t, 311 + 50 * i, 175) for i, t in enumerate("Created by AI - LAL MIRCH PARA... 30/Dec/2026".split())]}]
        clicks, top_reads = [], []
        D = types.SimpleNamespace(
            ocr_rect=lambda r: win, shot=lambda *a: None, keys=lambda *a: None, click=lambda x, y: clicks.append((x, y)),
            center=lambda wd: (wd["x"] + wd["w"] / 2, wd["y"] + wd["h"] / 2),
            find_text=lambda lines, pat: next(({"x": l.get("x", 0), "y": l["y"], "h": 12} for l in lines
                                               if __import__("re").search(pat, l["text"])), None),
            ocr=lambda *a: (top_reads.append(1), [] if len(top_reads) < 4 else [{"words": [W("Ok", 520, 50, 20)]}])[1],
            dialogs=lambda w: [types.SimpleNamespace(rectangle=lambda: "link-info")], wait_until=lambda f, t, s: f())
        D.ocr_rect = lambda r, _w=win: _w if r is R else [{"text": "Stages Stage 1", "words": []}]
        FD = types.SimpleNamespace(D=D, paste=lambda t: None, nap=lambda s: None, search_hit=S.search_hit_sp)
        dlg = types.SimpleNamespace(rectangle=lambda: R)
        logs, olds = [], (S.strip_colour, S.OK_WAIT, S.time.sleep, list(S.SEARCH_RECT))
        try:
            S.strip_colour = lambda box: (255, 230, 160)            # the row shown selected
            S.OK_WAIT = 30.0
            S.time.sleep = lambda s: None
            S.make_search_pick(FD)("w", dlg, "A004449", job, ".", logs.append)
            self.assertEqual(len(top_reads), 4)                      # grey 3 times, then read
            self.assertEqual(clicks[-1], (530.0, 56.0))              # Ok pressed once it was shown
            self.assertTrue(any("Ok shown after" in l for l in logs) or len(top_reads) == 4)
            top_reads.clear(); clicks.clear()
            D.ocr = lambda *a: (top_reads.append(1), [])[1]          # never shown: stop, Ok never pressed
            S.OK_WAIT = 0.0
            with self.assertRaises(S.Stop) as e:
                S.make_search_pick(FD)("w", dlg, "A004449", job, ".", logs.append)
            self.assertIn("Ok button not read", str(e.exception))
            self.assertNotIn((530.0, 56.0), clicks)
        finally:
            S.strip_colour, S.OK_WAIT, S.time.sleep, S.SEARCH_RECT[:] = olds

    @staticmethod
    def li_words(qty=None, rec=None, bal=None, code="FG0917", lower=False):
        """Link Info's screen words as on the box 2026-12-14 (job A003855): headers in the middle of
        their columns, numbers at the left edge. None = that number is not read (a lone 0)."""
        wd = lambda text, x, y, w=30: {"text": text, "x": x, "y": y, "w": w, "h": 12}
        out = [wd("Product", 104, 131), wd("Code", 150, 131), wd("Contains", 320, 131),      # the filter row above
               wd("Product", 88, 163), wd("Code", 134, 163), wd("Product", 226, 163), wd("Name", 272, 163),
               wd("QOH", 382, 163, 26), wd("Qty", 466, 163, 20), wd("Recieved", 532, 163, 47), wd("Balance", 615, 163, 42),
               wd("Yield/Reci...", 684, 163, 62), wd("Units", 782, 163),
               wd(code, 80, 189, 42), wd("Paneer", 180, 189), wd("(", 300, 189, 4), wd("300", 310, 189, 20),
               wd("804,000.0000", 360, 189, 70), wd("Carton", 760, 189),
               wd("Bom", 64, 326), wd("Stage", 140, 326), wd("Qty", 481, 326, 20), wd("Units", 541, 326)]
        for v, x in ((qty, 440), (rec, 520), (bal, 600)):
            if v is not None:
                out.append(wd(v, x, 189, 22))
        if lower:   # after Add Rows the item is also listed in the lower grid
            out += [wd(code, 200, 352, 42), wd("25", 470, 352, 14)]
        return out

    def test_link_info_numbers_go_under_their_own_headers(self):
        n = S.link_info_numbers
        # the run on the box: "117 117" on the screen = Qty 117, Recieved 117, Balance 0 (the 0 not read)
        self.assertEqual(n(self.li_words("117", "117"), "FGO917"), {"Qty": 117.0, "Recieved": 117.0})
        # the same two words for a job with nothing received yet: Qty 25, Balance 25 (Recieved 0 not read)
        self.assertEqual(n(self.li_words("25", None, "25"), "FG0917"), {"Qty": 25.0, "Balance": 25.0})
        self.assertEqual(n(self.li_words("115", "40", "75", lower=True), "FG0917"),
                         {"Qty": 115.0, "Recieved": 40.0, "Balance": 75.0})
        self.assertEqual(n(self.li_words("1,150.5", "0", "1,150.5"), "FG0917")["Balance"], 1150.5)
        self.assertEqual(n(self.li_words("25", None, "25"), "FG0999"), {})        # another item's row: nothing
        # the box, 2026-12-14 08:42 UTC: the upper grid's header "Qty" was not read (the lower grid's was)
        no_qty = lambda *a, **k: [w for w in self.li_words(*a, **k) if not (w["text"] == "Qty" and w["y"] == 163)]
        said = []
        self.assertEqual(n(no_qty("25", None, "25"), "FG0917", said), {"Qty": 25.0, "Balance": 25.0})
        self.assertIn("'Qty' was not read", said[0])
        self.assertEqual(n(no_qty("117", "117"), "FG0917"), {"Qty": 117.0, "Recieved": 117.0})
        self.assertEqual(n(no_qty("115", "40", "75", lower=True), "FG0917"), {"Qty": 115.0, "Recieved": 40.0, "Balance": 75.0})
        said = []
        n(self.li_words("25", None, "25"), "FG0917", said)
        self.assertEqual(said, [])                                                # read as usual: nothing to say
        for gone in ("QOH", "Recieved"):                                          # these two must be read
            self.assertEqual(n([w for w in self.li_words("25", None, "25") if w["text"] != gone], "FG0917"), {})
        self.assertEqual(n([w for w in self.li_words("25", None, "25") if w["text"] != "Balance"], "FG0917"), {})
        self.assertEqual(n([], "FG0917"), {})

    def test_used_up_never_guesses(self):
        self.assertEqual(S.sp_used_up({"Qty": 117.0, "Recieved": 117.0}), ("117", "117"))
        self.assertEqual(S.sp_used_up({"Qty": 117.0, "Recieved": 120.0, "Balance": 0.0}), ("117", "120"))
        self.assertIsNone(S.sp_used_up({"Qty": 25.0, "Balance": 25.0}))
        self.assertIsNone(S.sp_used_up({"Qty": 115.0, "Recieved": 40.0, "Balance": 75.0}))
        for nums in ({}, None, {"Recieved": 5.0}, {"Qty": 25.0}, {"Qty": 25.0, "Recieved": 5.0},
                     {"Qty": 25.0, "Balance": 5.0}, {"Qty": 25.0, "Recieved": 20.0, "Balance": 20.0}):
            with self.assertRaises(S.Stop):
                S.sp_used_up(nums)
        self.assertEqual(S.numbers_note({"Qty": 25.0, "Balance": 25.0}), "PACT shows Qty 25, received 0, balance 25")
        self.assertEqual(S.numbers_note({}), "PACT's Qty / received / balance not read")

    def test_draft_note(self):
        d = {"line": {"Product Code": "FG0700", "Stages": "Stage 1", "Units": "Carton", "Qty": "25", "UnitPrice": "9000"},
             "head": {"Batch Allocation": "", "Location": "Factory"}}
        n = S.draft_note(d)
        self.assertIn("PACT filled: Product Code FG0700, Stages Stage 1, Units Carton, Qty 25, UnitPrice 9000", n)
        self.assertIn("left empty: ManualBatch, BatchNo, Mfg.Date, Exp.Date, Warehouse", n)
        self.assertIn("Batch Allocation box: empty", n)
        self.assertIn("pop-up came after Ok", S.draft_note(dict(d, pop_up="Generate Batch Numbers")))
        self.assertEqual(S.draft_note({}), "the line was not read from the draft")


# ---- a pretend PACT for a job test: the walk, Link Info, the draft with its line, the tab's X
class _Draft:
    """close_asks: what PACT asks when the draft tab is closed (None = nothing). pop_after_ok: a
    pop-up PACT opens right after Link Info's Ok. pop_closes: Esc closes that pop-up."""
    SAVE_Q = "Do you want to save the changes? | Yes | No | Cancel"

    def __init__(self, close_asks=SAVE_Q, pop_after_ok=None, pop_closes=True, li=("25", None, "25"), ok_stalls=False):
        self.close_asks, self.pop_after_ok, self.pop_closes = close_asks, pop_after_ok, pop_closes
        self.li, self.ok_stalls = li, ok_stalls   # Link Info's Qty / Recieved / Balance as read; Ok "still open"
        self.dialogs, self.tab, self.line, self.did, self.past = [], False, False, [], None
        self.w = self.thing("pact", "Stock Secondary Packing [Draft] | Doc Date * | Batch Allocation *")

    def thing(self, name, text, esc=True):
        import types
        t = types.SimpleNamespace(name=name, text=text, esc=esc)
        t.rectangle = lambda: t
        return t

    def open(self, name, text, esc=True):
        self.dialogs.append(self.thing(name, text, esc))
        return self.dialogs[-1]

    def label(self, label):
        """A click on a pop-up's label: Cancel / Close / No close it; anything else is only noted."""
        self.did.append(label)
        if self.dialogs and label in ("Cancel", "Close", "No") and (self.dialogs[-1].esc or label == "No"):
            self.dialogs.pop()


def _line_fakes(p):
    import types
    cell = lambda left, text: types.SimpleNamespace(rectangle=lambda: types.SimpleNamespace(left=left), window_text=lambda: text)
    grow = lambda top, cells: types.SimpleNamespace(
        rectangle=lambda: types.SimpleNamespace(left=15, top=top, right=2951, bottom=top + 25), children=lambda: cells)

    def el(text, left, top, right, bottom):
        return types.SimpleNamespace(window_text=lambda: text, get_value=lambda: text,
                                     rectangle=lambda: types.SimpleNamespace(left=left, top=top, right=right, bottom=bottom))
    form = types.SimpleNamespace(descendants=lambda control_type=None: {
        "Text": [el("Batch Allocation *", 816, 393, 930, 409), el("Location", 1212, 393, 1260, 409)],
        "Edit": [el("", 819, 414, 1175, 430), el("Factory", 1215, 414, 1571, 430)],
        "ComboBox": [el("System.Data.DataRowView", 816, 411, 1195, 433)]}.get(control_type, []))

    def lines(rect):
        out = [{"text": t, "x": i, "y": 0, "w": 0, "h": 0} for i, t in enumerate(str(rect.text).split(" | "))]
        if rect.name == "link info":   # the words of its grid, with their places (for the balance read)
            out[0]["words"] = JobTest.li_words(*p.li, code="FG0700")
        return out

    def find_text(found, pattern):
        return next((l for l in found if re.fullmatch(pattern, l["text"])), None)

    def click(x, y, double=False):
        p.label(str(p.dialogs[-1].text).split(" | ")[x] if p.dialogs else "xy %s" % x)

    def keys(seq):
        p.did.append(seq)
        if seq == "{ESC}" and p.dialogs and p.dialogs[-1].esc:
            p.dialogs.pop()
    D = types.SimpleNamespace(
        pact_window=lambda: p.w, dialogs=lambda w: list(p.dialogs), shot=lambda name, rect=None: name, flush_shots=lambda: None,
        screen_tabs=lambda w: [(object(), "Stock Secondary Packing", True)] if p.tab else [],
        ocr_rect=lambda rect, **kw: lines(rect), center=lambda box: (box["x"], box["y"]), find_text=find_text, click=click,
        keys=keys, by_id=lambda root, auto_id, control_type=None: "grid" if auto_id == "GrdBody" else None)
    FD = types.ModuleType("fg_desktop")
    FD.D, FD.nap = D, (lambda s: None)
    FD.job_code = lambda name: "A003770"
    FD.link_info_used_up = lambda words: p.did.append("the FG form's rule was asked") or None
    FD.doc_state = lambda w: {"prefix": "26-27/", "no": "4515", "badge": "Draft"}
    FD.press = lambda x, y, label: p.label(label)

    def open_fg_receipt(w, log):
        p.tab = True
        return form, object()

    def open_pending_search(w, form_el, log):
        return p.open("search", "Detailed Search | Ok | Close")

    def search_pick_job(w, dlg, code, job, out_dir, log):
        p.dialogs.pop()
        return p.open("link info", "Stages | Add Rows | Ok | Close")

    def link_info(w, dlg, out_dir, log):
        p.past = FD.PAST_LINK_INFO
        item = ["FG0700", "Paneer", "Bhurji", "Samosa", "25", "0", "25", "Carton"]
        stage = FD.STAGE_PICK({"Stage 1": [item]})
        p.did.append("tick")
        out = {"stage": stage, "item": item, "by_stage": {"Stage 1": [item]}, "shot": ""}
        used = FD.link_info_used_up(item)   # asked as the real step does, right after the tick
        if used:
            p.did.append("Close")
            p.dialogs.pop()
            raise S.Stop("PACT already has %s of %s received for this batch (item %s): nothing left to receive; "
                         "nothing saved" % (used[1], used[0], item[0]))
        p.dialogs.pop()
        if not FD.PAST_LINK_INFO:
            p.did.append("Close")
            return out
        p.did += ["Add Rows", "Ok"]
        p.line = True
        if p.pop_after_ok:
            p.open("after ok", p.pop_after_ok, esc=p.pop_closes)
            if p.ok_stalls:   # the real step waits for "no pop-up" after Ok and stops when one is open
                raise S.Stop("Link Info still open after Ok")
        return dict(out, accepted=True)

    def close_fg_tabs(w):
        if not p.tab:
            return
        p.did.append("tab X")
        if p.line and p.close_asks:
            p.open("question", p.close_asks)
            if re.search("save", p.close_asks, re.I):      # the FG robot's step: "No" to a save question
                p.label("No")
            if p.dialogs:
                raise S.Stop("PACT asked something when closing the FG draft; left open for a person: " + p.close_asks)
        p.tab = False

    def grid_parts(grid):
        full = [cell(15, "1"), cell(0, "2591330"), cell(184, "FG0700"), cell(277, "Stage 1"), cell(693, "Carton"),
                cell(793, "25"), cell(570, ""), cell(1016, "9000")]
        return JobTest.HEADS, [grow(501, [cell(15, "2")]), grow(476, full if p.line else [cell(15, "1")])]
    FD.open_fg_receipt, FD.open_pending_search, FD.search_pick_job = open_fg_receipt, open_pending_search, search_pick_job
    FD.link_info, FD.close_fg_tabs, FD._grid_parts = link_info, close_fg_tabs, grid_parts
    W = types.ModuleType("wip_desktop")
    W.Stop, W.show_pact = type("Stop", (Exception,), {}), (lambda w, nap, log: "1920x1040")
    return {"fg_desktop": FD, "wip_desktop": W}


class LineWalk(unittest.TestCase):
    """A job test's step 2 against a pretend PACT: the line comes into a draft through Link Info's
    Add Rows / Ok only, is read, and the draft is closed without saving, whatever PACT answers."""
    NEVER = ("Yes", "Save", "Save & Add", "Save & Barcode", "Post", "Post & Print", "Submit", "Delete", "New")

    def go(self, p, line=True, form_text=None):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        fakes = _line_fakes(p)
        old = {k: sys.modules.get(k) for k in fakes}
        old_time, old_file, old_li = S.time, S.FORM_FILE, S.link_info_ssp
        import types
        import time as _t
        S.time = types.SimpleNamespace(sleep=lambda s: None, time=_t.time, strftime=_t.strftime)
        S.FORM_FILE = os.path.join(self.tmp.name, "sp-form.txt")
        # the Link Info step itself has its own tests (LinkInfo below); here it is the pretend one
        S.link_info_ssp = lambda w, dlg, FD, D, out_dir, log, line, qty=None: FD.link_info(w, dlg, out_dir, log)
        if form_text:
            with open(S.FORM_FILE, "w") as f:
                f.write(form_text)
        sys.modules.update(fakes)
        notes = []
        try:
            try:
                r = row(ref=JOB_REF, job_name=JOB_NAME, batch=1, qty=1)
                return (S.run_pact(r, self.tmp.name, notes.append, line=True) if line
                        else S.run_pact(r, self.tmp.name, notes.append)), None, notes
            except S.Stop as e:
                return getattr(e, "res", {}), str(e), notes
        finally:
            S.time, S.FORM_FILE, S.link_info_ssp = old_time, old_file, old_li
            for k, v in old.items():
                if v is None:
                    sys.modules.pop(k, None)
                else:
                    sys.modules[k] = v

    def clean(self, p):
        for never in self.NEVER:
            self.assertNotIn(never, p.did)

    def test_line_into_a_draft_read_and_the_draft_closed_unsaved(self):
        p = _Draft()
        res, stop, notes = self.go(p)
        self.assertIsNone(stop, notes)
        self.assertTrue(p.past)                                                # Add Rows / Ok only in this run
        self.assertEqual(p.did, ["tick", "Add Rows", "Ok", "tab X", "No"])     # "No" = close without saving
        self.clean(p)
        self.assertEqual(res["draft"]["line"], {"#": "1", "Product Code": "FG0700", "Stages": "Stage 1", "Units": "Carton",
                                                "Qty": "25", "UnitPrice": "9000"})
        self.assertEqual(res["draft"]["lines"], [res["draft"]["line"]])        # the empty grid lines are left out
        self.assertEqual(res["draft"]["head"], {"Batch Allocation": "", "Location": "Factory"})
        self.assertEqual(res["draft"]["doc"]["no"], "4515")
        self.assertIn("PACT filled: Product Code FG0700", res["note"])
        self.assertIn("left empty: ManualBatch, BatchNo, Mfg.Date, Exp.Date, Warehouse", res["note"])
        self.assertIn("nothing saved", res["note"])
        self.assertTrue(res["ok"])
        self.assertTrue(res["draft_closed"])
        self.assertNotIn("left_open", res)
        self.assertEqual((p.dialogs, p.tab), ([], False))

    def test_a_challan_test_run_still_stops_at_link_info(self):
        p = _Draft()
        res, stop, notes = self.go(p, line=False)
        self.assertIsNone(stop, notes)
        self.assertFalse(p.past)
        self.assertEqual(p.did, ["tick", "Close", "tab X"])                    # no Add Rows, no Ok
        self.assertNotIn("draft", res)
        self.assertIn("then Close; nothing saved", res["note"])
        self.assertEqual((p.dialogs, p.tab), ([], False))

    def test_only_on_the_secondary_packing_screen(self):
        for text in ("fg", "wip", "ssp-look"):
            p = _Draft()
            res, stop, notes = self.go(p, form_text=text)
            self.assertIn("only on the Stock Secondary Packing screen", stop)
            self.assertEqual((p.did, p.tab), ([], False))                      # PACT not touched

    def test_a_question_the_robot_does_not_know_is_cancelled_not_answered(self):
        p = _Draft(close_asks="Lines are linked to a job. Continue? | Yes | No")
        res, stop, notes = self.go(p)
        self.assertIsNone(stop, notes)
        self.assertEqual(p.did, ["tick", "Add Rows", "Ok", "tab X", "{ESC}"])  # the question is cancelled
        self.clean(p)
        self.assertEqual(p.dialogs, [])                                        # no pop-up left to block the other robots
        self.assertTrue(p.tab)                                                 # the draft is still there, unsaved
        self.assertFalse(res["ok"])
        self.assertIn("draft is still open", res["left_open"])
        self.assertIn("Continue?", res["close_question"])
        self.assertEqual(res["draft"]["line"]["Qty"], "25")                    # what was read is kept

    def test_a_pop_up_after_ok_is_kept_and_closed_without_ok(self):
        p = _Draft(pop_after_ok="Generate Batch Numbers | Save & Add | Save | Close")
        res, stop, notes = self.go(p)
        self.assertIsNone(stop, notes)
        self.assertEqual(p.did, ["tick", "Add Rows", "Ok", "{ESC}", "tab X", "No"])
        self.clean(p)
        self.assertIn("Generate Batch Numbers", res["draft"]["pop_up"])
        self.assertIn("pop-up came after Ok", res["note"])
        self.assertEqual(res["draft"]["line"]["Product Code"], "FG0700")
        self.assertTrue(res["ok"])
        self.assertEqual((p.dialogs, p.tab), ([], False))

    def test_balance_is_read_by_column_before_anything_is_brought_in(self):
        p = _Draft()
        res, stop, notes = self.go(p)
        self.assertEqual(res["link_numbers"], {"Qty": 25.0, "Balance": 25.0})  # "25 25" = received 0, balance 25
        self.assertIn("PACT shows Qty 25, received 0, balance 25", res["note"])
        self.assertNotIn("the FG form's rule was asked", p.did)
        p = _Draft(li=("25", "25", None))                                      # the same two words, nothing left
        res, stop, notes = self.go(p)
        self.assertIn("PACT already has 25 of 25 received", stop)
        self.assertEqual(p.did, ["tick", "Close", "tab X"])                    # no Add Rows, no Ok
        self.assertEqual(res["link_numbers"], {"Qty": 25.0, "Recieved": 25.0})
        self.assertEqual((p.dialogs, p.tab), ([], False))
        for li in ((None, None, None), ("25", "5", None), ("25", None, None)): # not read, or does not add up
            p = _Draft(li=li)
            res, stop, notes = self.go(p)
            self.assertRegex(stop, "were not read|do not add up")
            self.assertNotIn("Add Rows", p.did)
            self.assertNotIn("Ok", p.did)
            self.clean(p)
            self.assertEqual((p.dialogs, p.tab), ([], False))                  # Link Info and the screen closed
            self.assertNotIn("left_open", res)
        p = _Draft(li=(None, None, None))                                      # a challan's walk goes on to its Close
        res, stop, notes = self.go(p, line=False)
        self.assertIsNone(stop, notes)
        self.assertEqual(p.did, ["tick", "Close", "tab X"])

    def test_the_fg_and_wip_forms_keep_the_fg_robots_rule(self):
        p = _Draft()
        res, stop, notes = self.go(p, line=False, form_text="fg")
        self.assertIsNone(stop, notes)
        self.assertIn("the FG form's rule was asked", p.did)
        self.assertNotIn("link_numbers", res)

    def test_a_pop_up_right_after_ok_does_not_hide_the_line(self):
        p = _Draft(pop_after_ok="Generate Batch Numbers | Save & Add | Save | Close", ok_stalls=True)
        res, stop, notes = self.go(p)
        self.assertIsNone(stop, notes)
        self.assertEqual(p.did, ["tick", "Add Rows", "Ok", "{ESC}", "tab X", "No"])
        self.clean(p)
        self.assertIn("Generate Batch Numbers", res["draft"]["pop_up"])
        self.assertEqual(res["draft"]["line"]["Qty"], "25")
        self.assertEqual(res["stage"], "Stage 1")
        self.assertTrue(res["ok"])
        self.assertEqual((p.dialogs, p.tab), ([], False))

    def test_a_pop_up_found_at_the_start_is_not_touched(self):
        p = _Draft()
        p.open("someone else's", "A message from an earlier run | Ok")
        res, stop, notes = self.go(p)
        self.assertIn("already open; close it first", stop)
        self.assertEqual(p.did, [])                                            # no Esc, no click: it is not this run's
        self.assertEqual(len(p.dialogs), 1)
        self.assertIn("pop-up is still open", res["left_open"])

    def test_a_pop_up_that_will_not_close_is_left_and_said(self):
        p = _Draft(pop_after_ok="Something PACT wants | Ok", pop_closes=False)
        res, stop, notes = self.go(p)
        self.assertIn("left for a person", stop)
        self.clean(p)
        self.assertNotIn("Ok", p.did[3:])                                      # its Ok is never pressed
        self.assertNotIn("tab X", p.did)                                       # the screen is not closed over a pop-up
        self.assertFalse(res["ok"])
        self.assertIn("pop-up is still open", res["left_open"])
        self.assertIn("Something PACT wants", res["pop_up_at_end"])


# ---- a pretend Link Info (the Stock Secondary Packing screen's), laid out as on the box 2026-12-14
class _LinkInfo:
    """stages: what the Stages list holds; selected: what its box shows; items: the selected stage's
    rows (code, qty, received, balance) with None = that number is not read from the screen."""

    def __init__(self, stages=("Stage 1",), selected="Stage 1", items=(("FG01233", "25", None, "25.0000"),), add_works=True,
                 list_opens=True):
        self.stages, self.selected, self.items, self.add_works = list(stages), selected, list(items), add_works
        self.list_opens = list_opens
        self.list_open, self.ticked, self.added, self.open, self.did = False, False, False, True, []

    def words(self):
        wd = lambda text, x, y, w=None, h=10: {"text": text, "x": x, "y": y, "w": w or 7 * len(text), "h": h}
        rows = [[wd("Link", 30, 30), wd("Info", 62, 30)],
                [wd("Boms", 33, 64), wd("Stages", 250, 64, 38), wd("Input/Output", 467, 64)],
                [wd("Select", 41, 126), wd("All", 80, 126), wd("Product", 104, 126), wd("Code", 150, 126), wd("Contains", 320, 126),
                 wd("Search", 751, 123), wd("Filter", 798, 123)],
                [wd("Add", 829, 139, 18, 8), wd("Rows", 850, 139, 22, 8)],
                [wd("#", 34, 158), wd("Product", 88, 158, 42), wd("Code", 134, 158), wd("Product", 226, 158), wd("Name", 273, 158),
                 wd("QOH", 382, 158, 26), wd("Qty", 465, 158, 20), wd("Recieved", 531, 158, 48), wd("Balance", 615, 158, 41),
                 wd("Yield/Reci...", 683, 158, 63), wd("Units", 781, 158)],
                [wd("Bom", 64, 321), wd("Stage", 140, 321), wd("Product", 198, 321), wd("Code", 244, 321), wd("Qty", 481, 321, 20)],
                [wd("Ok", 434, 506, 12, 8), wd("Close", 467, 506, 24, 8)]]
        if self.selected:
            rows.append([wd("Stage", 254, 83), wd(self.selected.split()[1], 292, 83)])
        if self.list_open:   # the selected entry is white on blue: not read
            rows += [[wd("Stage", 254, 105 + 20 * i), wd(n.split()[1], 292, 105 + 20 * i)]
                     for i, n in enumerate(self.stages) if n != self.selected]
        for i, (code, qty, rec, bal) in enumerate(self.items if self.selected else ()):
            y = 184 + 22 * i
            row = [wd(code, 79, y, 42), wd("Inactive", 179, y), wd("Paneer", 240, y), wd("0.0000", 360, y), wd("carton", 758, y)]
            row += [wd(v, x, y) for v, x in ((qty, 440), (rec, 520), (bal, 600)) if v is not None]
            rows.append(row)
            if self.added:
                rows.append([wd("PANEER", 40, 347 + 22 * i), wd(code, 200, 347 + 22 * i, 42), wd(qty or "", 470, 347 + 22 * i)])
        return rows

    def ocr(self, left, top, right, bottom, scale=2):
        out = []
        for row in self.words():
            ws = [w for w in row if w["text"] and left <= w["x"] <= right and top <= w["y"] <= bottom]
            if ws:
                out.append({"text": " ".join(w["text"] for w in ws), "x": ws[0]["x"], "y": min(w["y"] for w in ws),
                            "w": ws[-1]["x"] + ws[-1]["w"] - ws[0]["x"], "h": 10, "words": ws})
        return out

    def click(self, x, y, double=False):
        if 250 < x < 450 and 76 < y < 100:
            self.did.append("stages box")
            self.list_open = self.list_opens and not self.list_open
        elif 50 < x < 70 and any(abs(y - (189 + 22 * i)) < 8 for i in range(len(self.items))):
            self.did.append("tick")
            self.ticked = not self.ticked
        elif 838 < x < 860 and 112 < y < 134:
            self.did.append("Add Rows")
            self.added = self.ticked and self.add_works
        elif 425 < x < 456 and 474 < y < 500:
            self.did.append("Ok")
            self.open = False
        elif 464 < x < 496 and 474 < y < 500:
            self.did.append("Close")
            self.open = False
        else:
            self.did.append("xy %d,%d" % (x, y))

    def keys(self, seq):
        self.did.append(seq)
        if seq == "{ESC}":
            if self.list_open:
                self.list_open = False
            else:
                self.open = False


class LinkInfo(unittest.TestCase):
    """The Secondary robot's own Link Info step: the Stages list is opened once and never searched
    again, the item is ticked only when PACT leaves no choice, and Add Rows / Ok only in a job test."""

    def li(self, p, line):
        import re
        import types
        # fg_desktop imports desk_lib (pywinauto / Pillow, Windows only): stand in for it as
        # test_fg_desktop does; only fg_desktop's pure helpers are used here.
        sys.modules.setdefault("desk_lib", types.SimpleNamespace(SHOTS="."))
        import fg_desktop

        def find_text(lines, pattern):   # as desk_lib.find_text: a whole word first, then a line
            rx = re.compile(pattern, re.I)
            for l in lines:
                for wd in l["words"]:
                    if rx.fullmatch(wd["text"].strip()):
                        return wd
            return next((l for l in lines if rx.search(l["text"])), None)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        dlg = types.SimpleNamespace(rectangle=lambda: types.SimpleNamespace(left=0, top=0, right=911, bottom=542))
        D = types.SimpleNamespace(ocr=p.ocr, ocr_rect=lambda r, **kw: p.ocr(r.left, r.top, r.right, r.bottom),
                                  find_text=find_text, click=p.click, keys=p.keys,
                                  shot=lambda name, rect=None: name, dialogs=lambda w: [dlg] if p.open else [],
                                  wait_until=lambda fn, timeout=20, step=0.4: fn())
        notes = []
        FD = types.SimpleNamespace(nap=lambda s: None, upper_code_header=fg_desktop.upper_code_header,
                                   grid_rows=fg_desktop.grid_rows, stage_name=fg_desktop.stage_name,
                                   link_info_used_up=S.used_up_reader(None, D, line, notes.append))
        S.SEEN.clear()
        try:
            return S.link_info_ssp(None, dlg, FD, D, self.tmp.name, notes.append, line), None, notes
        except S.Stop as e:
            return None, str(e), notes

    def test_the_walk_reads_and_closes(self):
        p = _LinkInfo()
        out, stop, notes = self.li(p, line=False)
        self.assertIsNone(stop, notes)
        self.assertEqual(p.did, ["stages box", "{ESC}", "tick", "Close"])       # the list: opened once, closed with Esc
        self.assertEqual((out["stage"], out["item"][0]), ("Stage 1", "FG01233"))
        self.assertNotIn("accepted", out)
        self.assertEqual(S.NUMS, {"Qty": 25.0, "Balance": 25.0})                # received 0 is not read: balance 25
        self.assertFalse(p.open)

    def test_a_job_test_brings_the_line_in_with_add_rows_and_ok(self):
        p = _LinkInfo()
        out, stop, notes = self.li(p, line=True)
        self.assertIsNone(stop, notes)
        self.assertEqual(p.did, ["stages box", "{ESC}", "tick", "Add Rows", "Ok"])
        self.assertTrue(out["accepted"])
        self.assertTrue(p.added)

    def test_more_than_one_stage_or_none_selected_is_the_owners_choice(self):
        p = _LinkInfo(stages=("Stage 1", "Stage 2"))
        out, stop, notes = self.li(p, line=True)
        self.assertIn("PACT offers Stage 1, Stage 2 and has Stage 1 selected", stop)
        self.assertEqual(p.did, ["stages box", "{ESC}"])                        # nothing ticked
        self.assertEqual(sorted(S.SEEN), ["Stage 1", "Stage 2"])
        p = _LinkInfo(selected=None)
        out, stop, notes = self.li(p, line=True)
        self.assertIn("has no stage selected", stop)
        self.assertEqual(p.did, ["stages box", "{ESC}"])
        p = _LinkInfo(items=(("FG01233", "25", None, "25.0000"), ("FG01234", "10", None, "10.0000")))
        out, stop, notes = self.li(p, line=True)
        self.assertIn("nothing ticked", stop)                                   # two items: no guess
        self.assertEqual(p.did, ["stages box", "{ESC}"])

    def test_nothing_left_or_not_read_means_no_add_rows(self):
        p = _LinkInfo(items=(("FG0917", "117", "117", None),))
        out, stop, notes = self.li(p, line=True)
        self.assertIn("PACT already has 117 of 117 received", stop)
        self.assertEqual(p.did, ["stages box", "{ESC}", "tick", "Close"])
        for item in (("FG0917", None, None, None), ("FG0917", "25", "5", None)):
            p = _LinkInfo(items=(item,))
            out, stop, notes = self.li(p, line=True)
            self.assertRegex(stop, "were not read|do not add up")
            self.assertEqual(p.did, ["stages box", "{ESC}", "tick"])            # no Add Rows, no Ok
        p = _LinkInfo(items=(("FG0917", None, None, None),))                     # the walk: goes on to its Close
        out, stop, notes = self.li(p, line=False)
        self.assertIsNone(stop, notes)
        self.assertEqual(p.did, ["stages box", "{ESC}", "tick", "Close"])

    def test_ok_only_when_the_row_is_seen_below(self):
        p = _LinkInfo(add_works=False)
        out, stop, notes = self.li(p, line=True)
        self.assertIn("not seen in the lower grid after Add Rows", stop)
        self.assertEqual(p.did, ["stages box", "{ESC}", "tick", "Add Rows"])    # Ok is not pressed

    def test_esc_that_closes_link_info_itself_stops_the_run(self):
        p = _LinkInfo(list_opens=False)                                         # the list did not open: Esc shut the window
        out, stop, notes = self.li(p, line=True)
        self.assertIn("Link Info closed when its Stages list was closed with Esc", stop)
        self.assertEqual(p.did, ["stages box", "{ESC}"])                        # nothing clicked on the screen behind

    def test_stages_offered(self):
        self.assertEqual(S.stages_offered("Stage 1", []), ["Stage 1"])
        self.assertEqual(S.stages_offered("Stage 2", ["Stage 1", "Stage 2", "Stage 1"]), ["Stage 1", "Stage 2"])
        self.assertEqual(S.stages_offered(None, ["Stage 1"]), ["Stage 1"])
        self.assertEqual(S.stages_offered(None, []), [])


class Runs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = (S.HERE, S.queue, S.run_pact, S.upload_run, S.ARM_FILE)
        S.HERE = self.tmp.name
        S.upload_run = lambda *a, **k: None
        self.calls = []
        self.cache = [{"job_code": "A003770", "name": JOB_NAME, "production_date": "2026-12-07"}]

        class JS:
            def sb(js, method, path, body=None):
                self.calls.append((method, path))
                if "pact_jobs_cache" in path:
                    return list(self.cache)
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
        was, S.SAVE_READY = S.SAVE_READY, False             # the code lock (to lock Secondary posting again)
        try:
            code, res = self.run_main(["--ref", "DASH-SP-30", "--save"])
        finally:
            S.SAVE_READY = was
        self.assertEqual(code, 1)
        self.assertTrue(res["not_ready"])
        self.assertFalse(res["saved"])
        self.assertEqual(self.calls, [])                    # queue not read, nothing claimed

    def test_save_run_without_the_arm_file_touches_nothing(self):   # 23 Dec: unlocked in code, the arm file still rules
        S.ARM_FILE = os.path.join(self.tmp.name, "ARM_SP_DESKTOP")   # not created
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened without the arm file")
        code, res = self.run_main(["--ref", "DASH-SP-30", "--save"])
        self.assertEqual(code, 1)
        self.assertIn("not armed", res["error"])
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

    def test_job_test_reads_the_job_list_and_never_the_queue(self):
        seen = {}

        def fake(r, out_dir, log, line=False):
            seen.update(row=r, line=line)
            return {"ok": True, "status": "checked", "note": "job test (no save): ok"}
        S.run_pact = fake
        code, res = self.run_main(["--ref", JOB_REF])
        self.assertEqual(code, 0)
        self.assertTrue(seen["line"])                                         # step 2: the line into a draft
        self.assertEqual((seen["row"]["job_name"], seen["row"]["batch"], seen["row"]["qty"]), (JOB_NAME, 1, 1))
        self.assertEqual(res["job_test"]["job_code"], "A003770")
        self.assertFalse(res["saved"])
        self.assertEqual(res["writes"], [])
        self.assertEqual([m for m, _ in self.calls], ["GET"])                 # one read of the job list ...
        self.assertIn("pact_jobs_cache", self.calls[0][1])
        self.assertIn("job_code=eq.A003770", self.calls[0][1])
        self.assertFalse(any("sp_pact_queue" in p for _, p in self.calls))    # ... and the queue is not touched
        code, res = self.run_main(["--ref", "DASH-SP-91003770010001"])        # step 1: the walk only
        self.assertEqual(code, 0)
        self.assertFalse(seen["line"])

    def test_job_test_needs_exactly_one_job(self):
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened")
        for cache in ([], self.cache * 2):
            self.cache = cache
            code, res = self.run_main(["--ref", JOB_REF])
            self.assertEqual(code, 1)
            self.assertIn("%d job(s) with code A003770" % len(cache), res["error"])

    def test_job_test_is_never_saved(self):
        S.ARM_FILE = os.path.join(self.tmp.name, "ARM_SP_DESKTOP")
        open(S.ARM_FILE, "w").close()                       # even armed
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened by a save run")
        code, res = self.run_main(["--ref", JOB_REF, "--save"])
        self.assertEqual(code, 1)
        self.assertIn("never saved", res["error"])
        self.assertFalse(res["saved"])
        self.assertEqual(self.calls, [])

    def test_job_test_that_leaves_something_open_says_so_first(self):
        S.run_pact = lambda r, out_dir, log, line=False: {
            "ok": False, "status": "checked", "note": "job test (no save): line read",
            "left_open": "the unsaved 'Stock Secondary Packing' draft is still open on the box (close it there without saving)"}
        code, res = self.run_main(["--ref", JOB_REF])
        self.assertEqual(code, 1)
        self.assertTrue(res["note"].startswith("NOT CLEAN: the unsaved 'Stock Secondary Packing' draft is still open"))
        self.assertIn("line read", res["note"])

    def test_unknown_or_foreign_ref(self):
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened")
        code, res = self.run_main(["--ref", "DASH-SP-999"])
        self.assertEqual(code, 1)
        self.assertIn("0 found", res["error"])
        code, res = self.run_main(["--ref", "DASH-FG-30"])
        self.assertIn("bad Secondary Packing challan ref", res["error"])


class FillRules(unittest.TestCase):
    """Owner 2026-12-16 "Use FG's rules": Qty = challan cartons, lot alias/DDMMYYBB, Mfg = challan date, Exp + 364."""
    LINE = {"Product Alias Code": "FNO1233", "Product Code": "FGO1233", "Qty": "25"}
    ROW = {"qty": 2, "batch": 1, "challan_date": "2026-12-16", "production_date": "2026-12-07"}

    def test_lot(self):
        self.assertEqual(S.sp_lot("FNO1233", "2026-12-16", 1), "FNO1233/16122601")
        self.assertEqual(S.sp_lot(" fno668 ", "2026-12-11", 12), "FNO668/11122612")
        for bad in (("", "2026-12-16", 1), ("FNO1233", "16/12/2026", 1), ("FNO1233", "2026-12-16", 0), ("A B/C", "2026-12-16", 1)):
            with self.assertRaises(S.Stop):
                S.sp_lot(*bad)

    def test_plan(self):
        row = dict(self.ROW, inside_lot="FNO840/07122601.", lot_mfg="2026-12-07")
        self.assertEqual(S.sp_fill_plan(self.LINE, row), [
            ("Qty", "2"), ("ManualBatch", "FNO840/07122601."), ("Mfg.Date", "07/12/2026"), ("Exp.Date", "06/12/2027"),
            ("Warehouse", "Ante cold room warehouse")])
        with self.assertRaises(S.Stop):                     # more than PACT's balance on the line
            S.sp_fill_plan(self.LINE, dict(row, qty=26))
        with self.assertRaises(S.Stop):                     # not the job's line (no alias code)
            S.sp_fill_plan({"Qty": "25"}, row)
        with self.assertRaises(S.Stop):                     # no FG receipt Batch No: never a made-up lot
            S.sp_fill_plan(self.LINE, self.ROW)

    def test_read_back(self):
        self.assertTrue(S.cell_shows("Mfg.Date", "16-12-2026 00:00", "16/12/2026"))
        self.assertFalse(S.cell_shows("Exp.Date", "16/12/2027", "15/12/2027"))
        self.assertTrue(S.cell_shows("Qty", "2.000", "2"))
        self.assertFalse(S.cell_shows("Qty", "25", "2"))
        self.assertTrue(S.cell_shows("ManualBatch", "fno1233/16122601 ", "FNO1233/16122601"))
        self.assertFalse(S.cell_shows("ManualBatch", "FNO1233/1612260", "FNO1233/16122601"))

    def test_lot_dates_open(self):
        folded = [{"text": "Add Batch"}, {"text": "Batch Number Manufactu... Expiry Date Quantity"}]
        self.assertFalse(S.lot_dates_open(folded))                # only the grid's cut header
        self.assertTrue(S.lot_dates_open(folded + [{"text": "Manufactury Date"}]))

    def test_step5_watched_voucher_only_a003770(self):
        t = S.job_test("DASH-SP-95003770010002")
        self.assertTrue(t["watched_post"] and t["fill"] and t["line"])
        for bad in ("DASH-SP-95003770010003", "DASH-SP-95003870010001"):
            with self.assertRaises(S.Stop):
                S.job_test(bad)

    def test_step4_only_watched_job(self):
        t = S.job_test("DASH-SP-94003770010002")
        self.assertTrue(t["save_add"] and t["fill"] and t["line"])
        for bad in ("DASH-SP-94003770010003", "DASH-SP-94003870010001"):   # 3 cartons / another job
            with self.assertRaises(S.Stop):
                S.job_test(bad)
        self.assertFalse(S.job_test("DASH-SP-93003770010002")["save_add"])

    def test_inside_lot(self):
        carton = "PANEER BHURJI SAMOSA APNI MANDI ( 300 GMS 12 CARTON) 25 CARTON SECONDRY 07-12-2026"
        r1 = {"job_name": "PANEER BHURJI SAMOSA - APNI MANDI  07-12-2026 5-batch", "batch_no": 1, "product_code": "FGO840",
              "entries": [{"doc": "FGRN-26-27/8366"}], "lots": [{"lot": "FNO840/07122601.", "qty": 300}]}
        fg = [r1, {"job_name": "PANEER BHURJI SAMOSA - APNI MANDI  07-12-2026 5-batch", "batch_no": 2, "product_code": "FGO840"},
              {"job_name": carton, "batch_no": 1, "product_code": "FGO1233", "lots": ["X/1"]}]
        lot, hit, mfg = S.inside_lot(carton, 1, fg)
        self.assertEqual((lot, mfg), ("FNO840/07122601.", "2026-12-07"))   # exactly as the FG receipt has it
        with self.assertRaises(S.Stop) as e:
            S.inside_lot(carton, 2, fg)          # FG receipt found but its Batch No not known: never made up
        self.assertIn("not in PACT", str(e.exception))
        two = [dict(r1, lots=["FNO840/07122601.", "FNO840/07122602."])]
        with self.assertRaises(S.Stop):
            S.inside_lot(carton, 1, two)         # two Batch Nos: not guessed
        with self.assertRaises(S.Stop):
            S.inside_lot(carton, 3, fg)          # no inside FG receipt for batch 3
        with self.assertRaises(S.Stop):
            S.inside_lot("PANEER BHURJI SAMOSA CARTON", 1, fg)   # no date in the name
        other = fg + [{"job_name": "PANEER BHURJI SAMOSA - APNI MANDI 07-12-2026 x", "batch_no": 1, "product_code": "FGO841", "lots": ["Y"]}]
        with self.assertRaises(S.Stop):
            S.inside_lot(carton, 1, other)       # two different FG products

    def test_stock_lots(self):
        carton = "PANEER BHURJI SAMOSA APNI MANDI ( 300 GMS 12 CARTON) 25 CARTON SECONDRY 07-12-2026"
        fg = [{"job_name": "PANEER BHURJI SAMOSA - APNI MANDI  07-12-2026 5-batch", "batch_no": 1, "product_code": "FGO840",
               "entries": [{"doc": "FGRN-26-27/8366"}]}]
        stock = [{"code": "FGO840", "batch": "FNO840/07122601", "doc": "FGRN-26-27/8366", "mfg": "07/Dec/2026", "exp": "06/Dec/2027",
                  "warehouse": "Ante cold room warehouse"},
                 {"code": "FGO840", "batch": "FNO840/01122601", "doc": "FGRN-26-27/8001"},          # another receipt
                 {"code": "FGO841", "batch": "ZZ", "doc": "FGRN-26-27/8366"}]                        # another product
        S.add_stock_lots(fg, stock)
        self.assertEqual(fg[0]["lots"], ["FNO840/07122601"])
        self.assertEqual(S.inside_lot(carton, 1, fg)[::2], ("FNO840/07122601", "2026-12-07"))
        self.assertEqual(S.stock_date("06/Dec/2027"), "2027-12-06")
        self.assertIsNone(S.stock_date("-"))
        S.add_stock_lots(fg, stock[1:])                     # receipt not in the stock report: no lot, stop
        with self.assertRaises(S.Stop) as e:
            S.inside_lot(carton, 1, fg)
        self.assertIn("BatchWise", str(e.exception))

    def test_plan_dots(self):
        row = {"qty": 2, "batch": 1, "challan_date": "2026-12-16", "inside_lot": "FNO840/07122601", "lot_mfg": "2026-12-07"}
        line = {"Product Alias Code": "FNO1233", "Qty": "25"}
        self.assertEqual(dict(S.sp_fill_plan(line, row))["ManualBatch"], "FNO840/07122601")
        self.assertEqual(dict(S.sp_fill_plan(line, dict(row, lot_dots=2)))["ManualBatch"], "FNO840/07122601..")
        self.assertTrue(S.job_test("DASH-SP-96003770010002")["redo_check"])

    def test_no_lot_no_plan(self):
        with self.assertRaises(S.Stop):
            S.sp_fill_plan({"Product Alias Code": "FNO1233", "Qty": "25"}, {"qty": 2, "batch": 1, "challan_date": "2026-12-16"})

    def test_plan_inside_lot(self):
        row = {"qty": 2, "batch": 1, "challan_date": "2026-12-16", "inside_lot": "FNO840/07122601", "lot_mfg": "2026-12-07"}
        p = dict(S.sp_fill_plan({"Product Alias Code": "FNO1233", "Qty": "25"}, row))
        self.assertEqual(p["ManualBatch"], "FNO840/07122601")
        self.assertEqual((p["Mfg.Date"], p["Exp.Date"]), ("07/12/2026", "06/12/2027"))

    def test_lot_box_shows(self):
        self.assertTrue(S.lot_box_shows("FNOUO/07122601.", "FNO840/07122601"))     # faint grey OCR, 16 Dec 11:28
        self.assertTrue(S.lot_box_shows("FNOUO/07122601..", "FNO840/07122601."))   # one more dot, 16 Dec 13:23
        self.assertTrue(S.lot_box_shows("FN0840/07122601.", "FNO840/07122601"))
        self.assertFalse(S.lot_box_shows(".", "FNO840/07122601"))
        self.assertFalse(S.lot_box_shows("FNO840/07122602.", "FNO840/07122601"))
        self.assertTrue(S.lot_box_shows("FGC834/26122601.", "FGO834/26122601"))     # 26 Dec DASH-SP-891: lots start with FG now
        self.assertTrue(S.lot_box_shows("FGOU4/26122601.", "FGO834/26122601"))
        self.assertFalse(S.lot_box_shows("FGC834/26122602.", "FGO834/26122601"))
        self.assertFalse(S.lot_box_shows("FNO834/26122601.", "FGO834/26122601"))    # FN is another lot
        self.assertFalse(S.lot_box_shows("XYZ834/26122601.", "XYO834/26122601"))

    def test_report_lot(self):   # owner 2026-12-26: stock list not synced since 12:38, cartons stopped
        rep = {"writes": ["lot FG0632/26122601", "lot FG0632/26122601 qty 61", "post"]}
        self.assertEqual(S.report_lot(rep, "FGO632", ["2026-12-26"], 1), "FGO632/26122601")      # exact code, not the screen read
        self.assertEqual(S.report_lot({"writes": ["lot FN0613/25122601", "post"]}, "FGO613", ["2026-12-25"], 1), "FNO613/25122601")
        self.assertEqual(S.report_lot(rep, "FGO632", ["2026-12-25", "2026-12-26"], 1), "FGO632/26122601")
        self.assertIsNone(S.report_lot(rep, "FGO632", ["2026-12-26"], 2))                         # another batch
        self.assertIsNone(S.report_lot(rep, "FGO633", ["2026-12-26"], 1))                         # another product
        self.assertIsNone(S.report_lot(rep, "FGO632", ["2026-12-27"], 1))                         # another day
        self.assertIsNone(S.report_lot({"writes": ["lot FG0632/26122601"]}, "FGO632", ["2026-12-26"], 1))   # never posted
        self.assertIsNone(S.report_lot({"writes": ["lot FG0632/26122601", "lot FG0632/26122602", "post"]}, "FGO632", ["2026-12-26"], 1))
        self.assertIsNone(S.report_lot(None, "FGO632", ["2026-12-26"], 1))
        self.assertIsNone(S.report_lot(rep, "RM0632", ["2026-12-26"], 1))

    def test_report_lots(self):
        carton = "VADA PAO - APNI MANDI (70 GMS/8 PCS/16 PACK) 26-12-2026 15-CARTON SECONDARY"
        mk = lambda: [{"job_name": "Created by AI - VADA PAO - APNI MANDI (70 GMS/8 PCS) 26-12-2026 4BATCH", "batch_no": 1,
                       "product_code": "FGO632", "product_name": "Vada Pao", "entries": [{"doc": "FGRN-26-27/9314", "date": "2026-12-26"}]},
                      {"job_name": "Created by AI - VADA PAO - APNI MANDI (70 GMS/8 PCS) 26-12-2026 4BATCH", "batch_no": 2,
                       "product_code": "FGO632", "entries": [{"doc": "FGRN-26-27/9318", "date": "2026-12-26"}]},
                      {"job_name": carton, "batch_no": 1, "product_code": "FGC632", "entries": [{"doc": "SSP-26-27/1"}]}]
        asked = []

        class JS:
            def sb(self, method, path):
                asked.append((method, path))
                return [{"ref": "DASH-FG-840", "batch": 1, "status": "done"}] if "9314" in path else []
        reads = []
        read = lambda ref: reads.append(ref) or {"writes": ["lot FG0632/26122601", "post"]}
        fg = S.add_stock_lots(mk(), [])                       # nothing synced
        with self.assertRaises(S.Stop) as e:
            S.inside_lot(carton, 1, fg)
        self.assertIn("BatchWise", str(e.exception))
        S.report_lots(JS(), carton, 1, fg, lambda *_: None, read=read)
        lot, hit, mfg = S.inside_lot(carton, 1, fg)
        self.assertEqual((lot, mfg, hit["product_code"]), ("FGO632/26122601", "2026-12-26", "FGO632"))
        self.assertIn("DASH-FG-840", hit["lot_from"])
        self.assertEqual(reads, ["DASH-FG-840"])              # only the inside pack of this batch is looked up
        self.assertTrue(all(m == "GET" and "status=eq.done" in p for m, p in asked), asked)
        self.assertTrue(any("pact_doc=eq.26-27%2F9314" in p for m, p in asked) and any("job_name=eq.Created%20by%20AI" in p for m, p in asked), asked)

        class JS2:   # the latest receipt left no report (26 Dec, DASH-FG-883): an earlier receipt of the same job and batch
            def sb(self, method, path):
                if "pact_doc=eq." in path:
                    return [{"ref": "DASH-FG-883", "batch": 1, "status": "done"}]
                return [{"ref": "DASH-FG-883", "batch": 1}, {"ref": "DASH-FG-880", "batch": 1}, {"ref": "DASH-FG-870", "batch": 2}, {"ref": "X", "batch": 1}]
        fg = S.add_stock_lots(mk(), [])
        S.report_lots(JS2(), carton, 1, fg, lambda *_: None,
                      read=lambda ref: {"DASH-FG-880": {"writes": ["lot FG0632/26122601 qty 100", "post"]}, "DASH-FG-870": {"writes": ["lot FG0632/26122602", "post"]}}.get(ref))
        self.assertEqual(S.inside_lot(carton, 1, fg)[0], "FGO632/26122601")
        self.assertIn("DASH-FG-880", fg[0]["lot_from"])
        fg = S.add_stock_lots(mk(), [{"code": "FGO632", "doc": "FGRN-26-27/9314", "batch": "FGO632/26122601", "mfg": "26/Dec/2026"}])
        reads[:] = []
        S.report_lots(JS(), carton, 1, fg, lambda *_: None, read=read)
        self.assertEqual(reads, [])                           # the stock list has it: the report is not asked
        fg = S.add_stock_lots(mk(), [])
        S.report_lots(JS(), carton, 1, fg, lambda *_: None, read=lambda ref: {"writes": ["lot FG0632/26122601"]})
        with self.assertRaises(S.Stop):                       # that receipt was never posted by the robot: still stops
            S.inside_lot(carton, 1, fg)

    def test_lot_seen(self):
        self.assertTrue(S.lot_seen("FN01233/16122601", "FNO1233/16122601"))
        self.assertFalse(S.lot_seen(".", "FNO1233/16122601"))
        self.assertFalse(S.lot_seen(None, "FNO1233/16122601"))

    def test_split_lines(self):
        W = lambda t, x, w=40: {"text": t, "x": x, "y": 9, "w": w, "h": 10}
        one = [{"text": "Batch Number * Manufactury Date *", "x": 17, "y": 9, "w": 900, "h": 10,
                "words": [W("Batch", 17), W("Number", 60, 50), W("*", 112, 5), W("Manufactury", 803, 70), W("Date", 876), W("*", 918, 5)]}]
        parts = S.split_lines(one)
        self.assertEqual([p["text"] for p in parts], ["Batch Number *", "Manufactury Date *"])
        self.assertEqual(parts[1]["x"], 803)
        self.assertTrue(S.lot_dates_open(parts))
        self.assertEqual(S.batch_box_label(parts)["x"], 17)

    def test_alias_from_clip(self):
        self.assertEqual(S.alias_from_clip("FNO1233", "FN01233"), "FNO1233")            # letter O kept
        self.assertEqual(S.alias_from_clip("1\tFN0008\tFG0008\tStage 2", "FN0008"), "FN0008")   # a row copy
        self.assertIsNone(S.alias_from_clip("", "FN01233"))
        self.assertIsNone(S.alias_from_clip("FNO1234", "FN01233"))                      # another code

    def test_batch_box_label(self):
        lines = [{"text": "Batch Number", "x": 16, "y": 108, "h": 10}, {"text": "Batch Number *", "x": 17, "y": 9, "h": 10},
                 {"text": "Batch Number", "x": 68, "y": 130, "h": 10}]
        self.assertEqual(S.batch_box_label(lines)["y"], 9)
        self.assertEqual(S.batch_box_label(lines[:1] + lines[2:])["y"], 108)   # no '*' read: the top one
        self.assertIsNone(S.batch_box_label([{"text": "Expiry Date *", "x": 1, "y": 1, "h": 1}]))

    def test_row1_from_ocr(self):
        W = lambda t, x, y, w=40, h=12: {"text": t, "x": x, "y": y, "w": w, "h": h}
        lines = [{"words": [W("#", 25, 383), W("Product", 58, 383), W("Alias", 108, 383), W("Code", 140, 383),
                            W("Product", 163, 383), W("Code", 210, 383), W("Qty", 646, 383, 18)]},
                 {"words": [W("1", 40, 404, 8), W("FNO1233", 52, 404, 52), W("FGO1233", 158, 404, 52),
                            W("Stage", 240, 404), W("1", 282, 404, 8), W("carton", 560, 404), W("25", 676, 404, 16)]}]
        lines[0]["words"] += [W("ManualBatch", 450, 383, 70), W("Product", 300, 383), W("Name", 345, 383), W("Warehouse", 760, 383, 60)]
        got = S.row1_from_ocr(lines)
        self.assertEqual(got["name"][1], 340)
        self.assertEqual(got["warehouse"][1], 790.0)
        self.assertEqual(got["alias"][0], "FNO1233")
        self.assertEqual(got["manual"][1], 485.0)
        self.assertEqual(got["qty"][:2], ("25", 684.0))
        self.assertNotIn("order", got)
        lines[0]["words"] += [W("Production", 680, 383, 60), W("Order", 745, 383, 30), W("Production", 900, 383, 60), W("Batch", 965, 383, 30)]
        self.assertEqual(S.row1_from_ocr(lines)["order"][1], 735.0)
        self.assertEqual(S.row1_from_ocr([]), {})

    def test_search_reread(self):
        import types
        FD = types.SimpleNamespace(D=types.ModuleType("desk_lib"))
        sys.modules["desk_lib"], old_dl = FD.D, sys.modules.get("desk_lib")
        self.addCleanup(lambda: sys.modules.__setitem__("desk_lib", old_dl) if old_dl else sys.modules.pop("desk_lib", None))
        W = lambda txt, x, y: {"text": txt, "x": x, "y": y, "w": 50, "h": 12}
        later = [{"y": 200, "words": [W("A003770", 100, 200), W("PANEER", 200, 200), W("BHURJI", 260, 200), W("SAMOSA", 320, 200),
                                      W("APNI", 380, 200), W("MANDI...", 420, 200)]}]
        reads = []
        saved = (None, S.SEARCH_WAIT, list(S.SEARCH_RECT))
        try:
            FD.D.ocr = lambda *box, scale=2: []                   # the Code column read alone: nothing either
            FD.D.ocr_rect = lambda R: (reads.append(R), later if len(reads) >= 2 else [])[1]
            S.SEARCH_WAIT, S.SEARCH_RECT[:] = 4.0, [types.SimpleNamespace(left=0, top=0, right=600, bottom=533)]
            job = "PANEER BHURJI SAMOSA APNI MANDI ( 300 GMS 12 CARTON) 25 CARTON SECONDRY 07-12-2026"
            hit = S.search_hit_sp([], "A003770", job, 100)       # list not filtered at first: read again
            self.assertEqual(hit["text"], "A003770")
            self.assertEqual(len(reads), 2)
            FD.D.ocr_rect = lambda R: []
            S.SEARCH_WAIT = 1.5
            with self.assertRaises(S.Stop):
                S.search_hit_sp([], "A003770", job, 100)
        finally:
            S.SEARCH_WAIT = saved[1]
            S.SEARCH_RECT[:] = saved[2]

    def test_close_word(self):
        W = lambda t, x: {"text": t, "x": x, "y": 30, "w": 30, "h": 10}
        joined = [{"text": "Generate Batch Numbers", "x": 10, "y": 10, "w": 200, "words": [W("Generate", 10)]},
                  {"text": "Save Close", "x": 2440, "y": 30, "w": 60, "words": [W("Save", 2440), W("Close", 2475)]}]
        self.assertEqual(S.close_word(joined)["x"], 2475)
        self.assertEqual(S.close_word([{"text": "Close", "x": 5, "y": 1, "w": 9, "words": []}])["x"], 5)
        self.assertIsNone(S.close_word([{"text": "Closed lots", "x": 1, "y": 1, "w": 9, "words": [W("Closed", 1)]}]))

    def test_save_add_from_lines(self):
        L = lambda t, x, y, w: {"text": t, "x": x, "y": y, "w": w, "h": 12}
        self.assertEqual(S.save_add_from_lines([L("Generate Batch Numbers", 100, 300, 200), L("Save&Add", 1240, 493, 50)]), (1265.0, 473))
        self.assertEqual(S.save_add_from_lines([L("Save & Add", 1240, 493, 50)]), (1265.0, 473))
        self.assertIsNone(S.save_add_from_lines([L("Save Close", 2350, 340, 60)]))
        self.assertIsNone(S.save_add_from_lines([L("Save & Add", 1, 1, 5), L("Save&Add", 9, 9, 5)]))

    def test_same_place(self):
        import types
        R = lambda l, t, r, b: types.SimpleNamespace(left=l, top=t, right=r, bottom=b)
        dlg = types.SimpleNamespace(rectangle=lambda: R(92, 301, 2448, 862))
        self.assertEqual(S.same_place({"save_add_first": (1264.5, 479.5), "first_rect": (92, 369, 2448, 795)}, dlg), (1264.5, 479.5))
        self.assertIsNone(S.same_place({"save_add_first": (1264.5, 900), "first_rect": (92, 301, 2448, 862)}, dlg))
        self.assertIsNone(S.same_place({}, dlg))

    def test_pre_post(self):
        plan = {"Qty": "2", "ManualBatch": "FNO840/07122601", "Mfg.Date": "07/12/2026", "Exp.Date": "06/12/2027"}
        good = {"cells": {"ManualBatch": {"ok": True}, "Qty": {"ok": True}}, "lot_as_rule": True,
                "lot_dates": {"Manufactury Date": "07/12/2026", "Expiry Date": "06/12/2027"},
                "warehouse": {"ok": True}, "batch_allocation": "Batch 1 chosen", "lines": [{"Qty": "2.0000"}]}
        self.assertIsNone(S.pre_post_problem_sp(good, plan))
        for k, v, word in (("lot_as_rule", False, "Batch No"), ("warehouse", {"ok": False}, "Warehouse"),
                           ("batch_allocation", "not chosen: x", "Batch Allocation"), ("lines", [{"Qty": "3"}], "Qty"),
                           ("lot_dates", {"Manufactury Date": "16/12/2026", "Expiry Date": "15/12/2027"}, "dates"),
                           ("cells", {"ManualBatch": {"ok": False, "shown": "x"}, "Qty": {"ok": True}}, "ManualBatch")):
            self.assertIn(word, S.pre_post_problem_sp(dict(good, **{k: v}), plan))
        self.assertIsNone(S.pre_post_problem_sp(dict(good, lot_dates={"shown by PACT": ["07/12/2026", "06/12/2027"]}), plan))

    def test_pre_post_staff_way(self):
        plan = {"Qty": "2", "ManualBatch": "FNO840/07122601", "Mfg.Date": "07/12/2026", "Exp.Date": "06/12/2027"}
        good = {"staff_way": True, "cells": {"ManualBatch": {"ok": True}, "Qty": {"ok": True}},
                "warehouse": {"ok": True}, "batch_allocation": "Batch 1 chosen",
                "lines": [{"Qty": "2.0000"}]}
        self.assertIsNone(S.pre_post_problem_sp(good, plan))   # no lot window, no lot dates: as staff
        self.assertIn("Warehouse", S.pre_post_problem_sp(dict(good, warehouse={"ok": False}), plan))

    def test_used_up_lost_dot(self):   # 22 Dec: Balance 9.0000 read as 90000
        self.assertIsNone(S.sp_used_up({"Qty": 81.0, "Recieved": 72.0, "Balance": 90000.0}))
        with self.assertRaises(S.Stop):
            S.sp_used_up({"Qty": 81.0, "Recieved": 72.0, "Balance": 80000.0})

    def test_manualbatch_shows(self):   # 1 Jan DASH-SP-1418: F1B048 read "Fl 3048"
        seen = "Carton Mandi (32 Fl 3048/31122601"
        self.assertTrue(S.manualbatch_shows(seen, "F1B048/31122601"))
        self.assertTrue(S.manualbatch_shows("20 Grns/l: FN0652/31122601 Carton", "FNO652/31122601"))   # as before
        self.assertTrue(S.manualbatch_shows("F1B048/31122601.", "F1B048/31122601."))
        for other in ("F1B048/30122601", "F1B048/31122602", "F1B049/31122601", "F2B048/31122601", "FNO652/31122601"):
            self.assertFalse(S.manualbatch_shows(seen, other), other)
        self.assertFalse(S.manualbatch_shows("", "F1B048/31122601"))
        self.assertFalse(S.manualbatch_shows("Carton Mandi (32", "F1B048/31122601"))
        self.assertFalse(S.manualbatch_shows(seen, ""))

    def test_used_up_lost_dot_nothing_received(self):   # 1 Jan DASH-SP-1398: Recieved not read (0), Balance 7.0000 read as 70000
        self.assertIsNone(S.sp_used_up({"Qty": 7.0, "Balance": 70000.0}))
        self.assertIsNone(S.sp_used_up({"Qty": 7.0, "Recieved": 0.0, "Balance": 70000.0}))
        self.assertEqual(S.sp_used_up({"Qty": 7.0, "Recieved": 70000.0}), ("7", "7"))
        with self.assertRaises(S.Stop):
            S.sp_used_up({"Qty": 7.0, "Balance": 60000.0})

    def test_lot_row_ok(self):   # 22 Dec: the lot window's row 1 after the lot is chosen from its list
        row = "1 F1B038/21122601. 21/12/2026 20/12/2027"
        self.assertTrue(S.lot_row_ok(row, "F1B038/21122601", "21/12/2026", "20/12/2027"))
        self.assertTrue(S.lot_row_ok("I FIB038/21122601. 21/12/2026 20/12/2027", "F1B038/21122601", "21/12/2026", "20/12/2027"))
        self.assertFalse(S.lot_row_ok("1 F1B038/20112601. 20/11/2026 19/11/2027", "F1B038/21122601", "21/12/2026", "20/12/2027"))
        self.assertFalse(S.lot_row_ok("1 F1B038/14102601. 14/10/2026 13/10/2027", "F1B038/21122601", "21/12/2026", "20/12/2027"))
        self.assertFalse(S.lot_row_ok(row, "F1B038/21122601", "22/12/2026", "21/12/2027"))   # dates not by the FG rules
        self.assertFalse(S.lot_row_ok("1", "F1B038/21122601", "21/12/2026", "20/12/2027"))
        self.assertTrue(S.lot_row_ok("Fl 3038/21122601. 21/12/2026 20/12/2027", "F1B038/21122601", "21/12/2026", "20/12/2027"))   # 13:10 read
        self.assertFalse(S.lot_row_ok("Fl 3038/19122601. 19/12/2026 18/12/2027", "F1B038/21122601", "21/12/2026", "20/12/2027"))
        self.assertFalse(S.lot_row_ok("FN0613/21122601. 21/12/2026 20/12/2027", "F1B038/21122601", "21/12/2026", "20/12/2027"))
        self.assertTrue(S.lot_row_ok("1 FNO618/15122601. 15/12/2026 14/12/2027", "FNO618/15122601", "15/12/2026", "14/12/2027"))
        self.assertEqual(S.qty_text(34560.0), "34560")
        self.assertEqual(S.qty_text(1000000.0), "1000000")
        self.assertEqual(S.qty_text(7680.5), "7680.5")

    def test_lot_text_and_blank(self):   # 22 Dec: the open list / row 1, new-lot step
        self.assertTrue(S.lot_text_is("F1B038/21122601.", "F1B038/21122601"))
        self.assertTrue(S.lot_text_is("Fl 3038/21122601.", "F1B038/21122601"))
        self.assertFalse(S.lot_text_is("F1B038/22102601.", "F1B038/22122601"))   # the list jumps to a near lot: not ours
        self.assertFalse(S.lot_text_is("Batch Number", "F1B038/21122601"))
        self.assertTrue(S.lot_row_blank("1"))
        self.assertTrue(S.lot_row_blank("1 0.00 0.00 0.00"))
        self.assertFalse(S.lot_row_blank("1 F1B038/22102601. 22/10/2026 21/10/2027"))
        self.assertFalse(S.lot_row_blank("22/10/2026"))

    def test_save_add_by_place(self):   # 22 Dec 13:44, Moong Dal Halwa's lot window (Add Batch open)
        lines = [{"text": "Batch Number *", "x": 126, "y": 388, "w": 88, "h": 13}, {"text": "Manufactury Date *", "x": 1274.5, "y": 388, "w": 110, "h": 13},
                 {"text": "Expiry Date *", "x": 126, "y": 421, "w": 72, "h": 13}, {"text": "Expiry Date", "x": 400, "y": 566, "w": 62, "h": 13}]
        self.assertEqual(S.save_add_by_place(lines), (1264.5, 483.0))   # screen px of the 13:53 run
        self.assertIsNone(S.save_add_by_place(lines[:2]))

    def test_reprint_ref_and_request(self):   # owner 2026-12-23 "add the reprint option same as fg"
        self.assertEqual(S.reprint_ref("DASH-SP-99004578030029"), ("4578", 29))
        for bad in ("DASH-SP-99004578030000", "DASH-SP-99000000030001", "DASH-SP-99004578020000", "DASH-SP-639", None):
            self.assertIsNone(S.reprint_ref(bad))
        self.assertIsNone(S.sticker_test_doc("DASH-SP-99004578030029"))   # not the sample test
        self.assertIsNone(S.job_test("DASH-SP-99004578030029"))           # never a job test (no draft, no post)
        dev = "911d2096-2405-43e9-bc19-c84346ae85c7"
        good = {"doc": "SSP-26-27/4578", "status": "pending", "at_s": 1000, "device": dev, "layout": "Large Label", "id": "x"}
        self.assertEqual(S.reprint_request(good, "4578", 1060), {"device": dev, "layout": "Large Label", "id": "x"})
        for ch, num in (({}, "4579"), ({"status": "done"}, "4578"), ({"at_s": 0}, "4578"), ({"at_s": None}, "4578"),
                        ({"device": "x"}, "4578"), ({"layout": "FG Label"}, "4578"), ({"doc": "FGRN-26-27/4578"}, "4578")):
            with self.assertRaises(S.Stop):
                S.reprint_request(dict(good, **ch), num, 1000 if "at_s" not in ch else 5000)
        with self.assertRaises(S.Stop):
            S.reprint_request(None, "4578", 1000)

    def test_step_log_tells_the_page_once(self):
        said, steps = [], []
        log = S.step_log(said.append, steps.append)
        for m in ("sticker: posted voucher 4578 on screen", "sticker: Barcode on posted voucher SSP-26-27/4578 (Large Label)",
                  "sticker: Barcode on posted voucher SSP-26-27/4578 (Large Label)"):
            log(m)
        self.assertEqual((len(said), steps), (3, ["make"]))

        def broken(step):
            raise OSError("no network")
        S.step_log(said.append, broken)("sticker: Barcode on posted voucher X")   # never stops the reprint
        self.assertIn("reprint step not written", said[-1])

    def test_first_labels(self):
        pic = b"PRINT 1,1\r\n" + b"\x00" * 5   # 16 bytes of picture that look like a command
        one = b"CLS\r\nBITMAP 0,0,2,8,1," + pic + b"\r\nPRINT 1,1\r\n"
        job = b"SIZE 101.6 mm,100 mm\r\nGAP 3 mm,0 mm\r\n" + one * 3
        for n in (1, 2, 3):
            cut, have = S.first_labels(job, n)
            self.assertEqual((have, cut), (3, b"SIZE 101.6 mm,100 mm\r\nGAP 3 mm,0 mm\r\n" + one * n))
        self.assertEqual(S.first_labels(job, 4), (None, 3))
        self.assertEqual(S.first_labels(b"CLS\r\nPRINT 2,1\r\n", 1), (None, 2))   # cannot be cut inside one PRINT
        self.assertEqual(S.first_labels(b"", 1), (None, 0))

    def test_sticker_reprint_sends_only_the_count(self):
        import label_paper
        one = b"CLS\r\nPRINT 1,1\r\n"
        real, put, got, made = S.sticker_test, label_paper.queue_job, [], {"ok": True, "queue": {"device": "d"}}

        def fake(num, out_dir, log, to_screen=False, conf=None, label=None):
            self.assertEqual((num, to_screen, conf["device"], conf["layout"], label), ("4578", True, "d", "Large Label", "SSP-4578"))
            try:
                label_paper.queue_job(one * 3, "d", label, "big", log)
            except Exception:
                pass   # the relay thread logs it
            return {"sticker": dict(made)}
        label_paper.queue_job = stand = lambda data, *a: got.append(data) or "path"
        S.sticker_test = fake
        req = {"device": "d", "layout": "Large Label"}
        try:
            self.assertEqual(S.sticker_reprint("4578", 2, req, "", lambda m: None)["path"], "path")
            self.assertEqual(got, [one * 2])
            self.assertIs(label_paper.queue_job, stand)
            with self.assertRaises(S.Stop):   # more than PACT made: nothing goes out
                S.sticker_reprint("4578", 5, req, "", lambda m: None)
            made.update(ok=False, error="voucher not opened")
            with self.assertRaises(S.Stop):
                S.sticker_reprint("4578", 5, req, "", lambda m: None)
            self.assertEqual(len(got), 1)
        finally:
            S.sticker_test, label_paper.queue_job = real, put

    def test_carton_sticker_parts(self):   # owner 2026-12-23: stickers for Secondary as FG
        self.assertEqual(S.doc_number("SSP-26-27/4591"), "4591")
        self.assertEqual(S.doc_number(None), "")
        self.assertEqual(S.sticker_test_doc("DASH-SP-99004594010000"), "4594")
        self.assertIsNone(S.sticker_test_doc("DASH-SP-97004195010002"))
        self.assertIsNone(S.sticker_test_doc("DASH-SP-99000000010000"))
        self.assertEqual(S.sticker_test_doc("DASH-SP-99004591020000"), "4591")
        self.assertTrue(S.sticker_test_to_screen("DASH-SP-99004591020000"))
        self.assertFalse(S.sticker_test_to_screen("DASH-SP-99004591010000"))
        self.assertIsNone(S.job_test("DASH-SP-99004594010000"))   # never a job test (no draft, no post)
        c = S.sp_sticker_conf({"device": " abc ", "layout": "Nope"})
        self.assertEqual(c, {"device": "abc", "layout": "Large Label", "printer": "SF-Landi-Label"})
        self.assertEqual(S.sp_sticker_conf(None)["device"], "")
        self.assertEqual(S.sp_sticker_conf({"layout": "Small Label"})["layout"], "Small Label")
        # toolbar: Post at x 1528; icons right of it; the small arrow is the right-most narrow one
        boxes = [("Button", 1508, 145, 40, 40), ("Text", 1550, 173, 12, 12), ("Button", 1552, 145, 40, 40),
                 ("ComboBox", 1594, 145, 21, 45), ("Tab", 1616, 143, 300, 809), ("Edit", 1626, 178, 285, 30)]
        self.assertEqual(S.toolbar_more_point(boxes, 1528, 165), (1604.5, 167.5))   # dev-2 23 Dec: the ComboBox
        self.assertIsNone(S.toolbar_more_point([("Button", 1400, 150, 40, 40)], 1520, 170))
        self.assertTrue(S.is_posted_viewer("[Posted] | x | Packing Material Consumptions | 0k | Cancel | Doc Date *"))
        self.assertFalse(S.is_posted_viewer("[Draft] | x | Packing Material Consumptions | 0k | Cancel"))
        self.assertFalse(S.is_posted_viewer("Print | Print Layout | Large Label"))
        self.assertTrue(S.viewer_only("a PACT window is still open after opening receipt 4594"))
        wd = lambda t, x: {"text": t, "x": x, "y": 200, "w": 30, "h": 10}
        panel = [{"text": "Print Print P... Cancel/... Contin... Barcode", "words": [wd("Print", 10), wd("Cancel/...", 90), wd("Barcode", 170)]}]
        self.assertEqual(S.barcode_label(panel)["x"], 170)   # never the Cancel/... (Suspend) icon
        self.assertIsNone(S.barcode_label([{"text": "Cancel/...", "words": [wd("Cancel/...", 90)]}]))
        self.assertTrue(S.sp_print_window_text("print | Print Layout | Large Label | 0K Cancel"))
        self.assertFalse(S.sp_print_window_text("Print | Print P... | Cancel/... | Barcode"))
        self.assertEqual(S.sp_layout_shown("Large Label  v"), "Large Label")
        self.assertEqual(S.sp_layout_shown("Allsure Label"), "Allsure Label")
        self.assertIsNone(S.sp_layout_shown("FG Label"))

    def test_module_names_used_by_the_save_run_exist(self):   # 23 Dec DASH-SP-610: NameError SAVE_LATEST
        import ast
        src = open(S.__file__, encoding="utf-8").read()
        tree = ast.parse(src)
        top = {n.id for st in tree.body if isinstance(st, ast.Assign) for n in st.targets if isinstance(n, ast.Name)}
        top |= {st.name for st in tree.body if isinstance(st, (ast.FunctionDef, ast.ClassDef))}
        for name in ("SAVE_LATEST", "RUN_T0", "WRITES_SP", "SAVED_SEEN", "CONSUMED", "PMC_CANCELLED", "STAFF_22DEC", "SAVE_READY"):
            self.assertIn(name, top)
        S.RUN_T0 = None
        self.assertFalse(S.too_late_to_save())

    def test_typed_keys(self):   # 23 Dec: no clipboard while someone watches dev-2
        self.assertEqual(S.typed_keys("Entered by AI - DASH-SP-610"), "Entered{SPACE}by{SPACE}AI{SPACE}-{SPACE}DASH-SP-610")
        self.assertEqual(S.typed_keys("F1B038/21122601"), "F1B038/21122601")
        self.assertEqual(S.typed_keys("a+b(1)"), "a{+}b{(}1{)}")

    def test_warehouse(self):
        lines = [{"text": "Name"}, {"text": "Ante cold room warehouse"}, {"text": "82B Cold Room 1"}, {"text": "Dry Store"}]
        self.assertEqual(S.warehouse_hit(lines)["text"], "Ante cold room warehouse")
        self.assertIsNone(S.warehouse_hit([{"text": "Dry Store"}]))
        self.assertTrue(S.warehouse_shows("Ante cold room w", "Ante cold room"))
        self.assertFalse(S.warehouse_shows("m warehousel", "Ante cold room"))
        self.assertTrue(S.warehouse_shows("2.9320 Ante cold roc", "Ante cold room"))   # 18 Dec 11:44
        self.assertFalse(S.warehouse_shows("82B Cold Room 2", "Ante cold room"))

    def test_note(self):
        n = S.fill_note({"cells": {"Qty": {"typed": "2", "shown": "2", "ok": True},
                                   "Exp.Date": {"typed": "15/12/2027", "shown": "", "ok": False}},
                         "batch_allocation": "Batch 1 chosen"})
        self.assertIn("typed and read back: Qty", n)
        self.assertIn("NOT as typed: Exp.Date", n)
        self.assertIn("Warehouse NOT set", n)



class Step3Verdict(unittest.TestCase):
    def test_staff_way_needs_cells_and_no_stop_reason(self):
        cells = {"ManualBatch": {"ok": True}, "Qty": {"ok": True}}
        self.assertTrue(S.step3_ok({"cells": cells, "staff_way": True, "pre_post_problem": None}))
        self.assertFalse(S.step3_ok({"cells": cells, "staff_way": True, "pre_post_problem": "Warehouse not set"}))
        self.assertFalse(S.step3_ok({"cells": dict(cells, Qty={"ok": False}), "staff_way": True}))
        self.assertFalse(S.step3_ok({"cells": {}, "staff_way": True}))
        self.assertFalse(S.step3_ok(None))

    def test_lot_window_way_still_needs_the_lot(self):
        cells = {"ManualBatch": {"ok": True}, "Qty": {"ok": True}}
        self.assertFalse(S.step3_ok({"cells": cells}))
        self.assertTrue(S.step3_ok({"cells": cells, "lot_as_rule": True}))



class DecantingStock(unittest.TestCase):
    STOCK = [{"code": "FGO618", "batch": "FNO618/15122601", "qty": 289000, "warehouse": "Ante cold room warehouse"},
             {"code": "FGO618", "batch": "FNO618/14072601", "qty": 91000, "warehouse": "De-Canting Area"},
             {"code": "FGO623", "batch": "FNO618/15122601", "qty": 5, "warehouse": "De-Canting Area"}]

    def test_none_in_decanting_gives_the_reason(self):
        d = S.decanting_stock(self.STOCK, "fgo618", "FNO618/15122601")
        self.assertEqual(d["qty"], 0)
        self.assertEqual(d["elsewhere"], {"Ante cold room warehouse": 289000.0})
        why = S.decanting_reason(d, "Aloo Sabji (1 Kg)", "FNO618/15122601", "2026-12-19T07:14:52+00:00")
        self.assertIn("not transferred to De-Canting Area", why)
        self.assertIn("Ante cold room warehouse (289000)", why)

    def test_stock_in_decanting_is_fine(self):
        st = self.STOCK + [{"code": "FGO618", "batch": "FNO618/15122601", "qty": "16,000", "warehouse": "de-canting area"}]
        d = S.decanting_stock(st, "FGO618", "FNO618/15122601")
        self.assertEqual(d["qty"], 16000.0)
        self.assertIsNone(S.decanting_reason(d, "x", "y", "z"))

    def test_no_stock_anywhere_and_sync_age(self):
        self.assertIn("no stock found", S.decanting_reason(S.decanting_stock([], "A", "B"), None, "B", None))
        self.assertAlmostEqual(S.sync_age_s("2026-12-19T07:00:00+00:00", 1797663600 + 600), S.sync_age_s("2026-12-19T07:00:00+00:00", 1797663600) + 600)
        self.assertIsNone(S.sync_age_s("not a date", 0))



class KeepPactWarehouse(unittest.TestCase):
    def test_steps_7_and_8_are_3_and_5_with_the_warehouse_left(self):
        t7, t8 = S.job_test("DASH-SP-97003969010002"), S.job_test("DASH-SP-98003969010002")
        self.assertTrue(t7["fill"] and t7["line"] and t7["keep_warehouse"] and not t7["watched_post"])
        self.assertTrue(t8["fill"] and t8["watched_post"] and t8["keep_warehouse"])
        self.assertFalse(S.job_test("DASH-SP-93003969010002")["keep_warehouse"])
        self.assertFalse(S.job_test("DASH-SP-95003969010002")["keep_warehouse"])
        with self.assertRaises(S.Stop):   # a watched save stays on the two named jobs, at most 2 cartons
            S.job_test("DASH-SP-98001234010002")
        with self.assertRaises(S.Stop):
            S.job_test("DASH-SP-98003969010003")
        self.assertIsNone(S.job_test("DASH-SP-99003969010002"))
        row = S.job_test_row("DASH-SP-98003969010002", t8, [{"job_code": "A003969", "name": "X 15-12-2026", "production_date": "2026-12-15"}])
        self.assertTrue(row["keep_warehouse"] and row["watched_post"])

    def test_fill_note_says_the_warehouse_was_left(self):
        n = S.fill_note({"cells": {}, "warehouse": {"ok": True, "kept": True, "shown": "B2B Cold Room 2"}})
        self.assertIn("left as PACT has it (cell shows 'B2B Cold Room 2')", n)
        self.assertIn("Ante set", S.fill_note({"cells": {}, "warehouse": {"ok": True, "picked": "Ante", "shown": "Ante cold"}}))



class ConsumptionWindow(unittest.TestCase):
    def test_label_is_the_one_header_warehouse(self):
        parts = [{"text": "Warehouse *", "x": 681, "y": 183, "h": 12}, {"text": "Batch Allocation *", "x": 55, "y": 183, "h": 12},
                 {"text": "De-Canting Area", "x": 685, "y": 200, "h": 12}]
        self.assertEqual(S.pmc_label(parts, 0, 480)["x"], 681)
        self.assertIsNone(S.pmc_label(parts + [{"text": "Warehouse", "x": 900, "y": 100, "h": 12}], 0, 480))   # two: not guessed
        self.assertIsNone(S.pmc_label([{"text": "Warehouse *", "x": 1, "y": 400, "h": 12}], 0, 480))            # not in the header
        self.assertIsNone(S.pmc_label([{"text": "Ante cold room warehouse", "x": 1, "y": 10, "h": 12}], 0, 480))

    def test_only_a_number_read_below_zero_stops(self):
        rm = [("RM0270", 1396.0), ("RM0443", 5527.0), ("RM0135", 423.25)]
        self.assertIsNone(S.pmc_ready(rm, [1193120.0, 1396.0, 5527.0, 423.25]))
        self.assertIsNone(S.pmc_ready(rm, [1396.0, 5527.0]))          # 19 Dec 19:02: row 1 not read, all four in stock on screen
        self.assertIsNone(S.pmc_ready([], []))                        # nothing read: PACT checks stock itself at Ok
        self.assertIn("FG0618", S.pmc_ready([("FG0618", -16000.0), ("RM0270", 26474.96)], [-16000.0, 26474.96]))   # De-Canting Area
        self.assertIn("-16000", S.pmc_ready(rm, [-16000.0, 1396.0, 5527.0, 423.25, None]))
        self.assertIn("RM0443", S.pmc_ready([("FG0618", 5.0), ("RM0443", -2.0)]))

    def test_var_column_is_read_without_the_codes(self):
        w = lambda t, x, y, wd=60: {"text": t, "x": x, "y": y, "w": wd, "h": 10}
        words = [w("VarQty", 726, 230, 36), w("QtyonHand", 562, 230), w("FGO618]", 88, 252), w("12,09,120.0000", 560, 252, 66),
                 w("16,000.000000", 636, 252, 64), w("11,93,120.00", 716, 252, 46), w("RM0270", 88, 272), w("1,456.00", 734, 272, 28),
                 w("RM0443", 88, 293), w("5,557.00", 734, 293, 28), w("RM0135", 88, 313), w("424.75", 740, 313, 22),
                 w("12,00,557.75", 716, 446, 46), w("0.05849300", 810, 252, 50)]
        self.assertEqual(S.pmc_var_column(words), [1193120.0, 1456.0, 5557.0, 424.75])
        neg = [dict(x, text="\u201416,000.00") if x["text"] == "11,93,120.00" else x for x in words]
        self.assertEqual(S.pmc_var_column(neg)[0], -16000.0)
        self.assertEqual(S.pmc_var_column([x for x in words if x["text"] != "VarQty"]), [])
        self.assertEqual(S.pmc_num("-16,000.00"), -16000.0)
        self.assertIsNone(S.pmc_num("Pcs"))


class _R:
    left, top, right, bottom = 0, 0, 1000, 400


class _Dlg:
    def __init__(self, text):
        self.text = text

    def rectangle(self):
        return _R()


class AfterOk(unittest.TestCase):
    """pmc_after_ok: what the robot does after the consumption window's Ok (21 Dec: PACT kept it open)."""

    def run_with(self, frames, wait=0.0):
        seq = list(frames)
        cur = {"d": []}

        class D:
            @staticmethod
            def dialogs(w):
                f = seq.pop(0) if seq else cur["d"]
                if isinstance(f, Exception):
                    raise f
                cur["d"] = f
                return [_Dlg(x) for x in f]

            @staticmethod
            def ocr_rect(R):
                return [{"text": "whole", "words": []}]

            @staticmethod
            def shot(*a):
                pass

        texts = {}

        def ocr(l, t, r, b, scale=None):   # one call per dialog, in order
            i = texts.get("i", 0)
            texts["i"] = i + 1
            ds = cur["d"]
            return [{"text": ds[i % len(ds)], "words": []}] if ds else []
        D.ocr = staticmethod(ocr)
        orig_dialogs = D.dialogs

        def dialogs(w):
            texts["i"] = 0
            return orig_dialogs(w)
        D.dialogs = staticmethod(dialogs)

        class FD:
            @staticmethod
            def nap(s):
                pass
        logs = []
        out = S.pmc_after_ok(None, FD, D, _Dlg("pk"), tempfile.gettempdir(), logs.append, wait=wait)
        return out, logs

    def test_window_closes(self):
        out, logs = self.run_with([["Packing Material Consumptions [Draft]"], []], wait=5.0)
        self.assertIsNone(out)
        self.assertTrue(any("closed after Ok" in l for l in logs))

    def test_message_over_the_window_goes_to_fg_loop(self):
        out, logs = self.run_with([["Packing Material Consumptions", "Saved as 26-27/4572 Ok"]])
        self.assertIsNone(out)

    def test_window_kept_open_is_cancelled(self):
        out, logs = self.run_with([["Packing Material Consumptions [Draft] Ok Cancel"]] * 3, wait=0.0)
        self.assertIn("kept the consumption window open", out)

    def test_not_answering_waits_without_pressing(self):
        out, logs = self.run_with([RuntimeError("busy"), RuntimeError("busy"), []], wait=0.0)
        self.assertIsNone(out)
        self.assertTrue(any("not answering" in l for l in logs))


class LinkYield(unittest.TestCase):
    def test_last_number_of_the_row(self):
        row = ["FG0623", "Aloo", "Sabji", "-", "Apni", "Mandi", "(8", "Pkt/C", "504,000.0000", "45", "2", "43.0000", "43.0000", "Carton"]
        self.assertEqual(S.link_yield_now(row), 43.0)
        self.assertEqual(S.link_yield_now(row[:-2] + ["2.0000", "Carton"]), 2.0)
        self.assertIsNone(S.link_yield_now(["FG0623", "Carton"]))

class SecondOk(unittest.TestCase):
    """22 Dec: the consumption window closed on Ok, the form stayed Draft; Post again reopens it filled -> Ok once."""
    ROWS = [("FG0618", 852000.0), ("RM0270", 564.0), ("RM0443", 5133.0), ("RM0135", 330.95)]
    TEXT = "Packing Material Consumptions | Batch Allocation * | Batch 1 | Warehouse * | Ante cold room warehouse"

    def test_ready(self):
        self.assertIsNone(S.pmc_second_ready(self.TEXT, self.ROWS, 4))

    def test_not_ready(self):
        self.assertIn("Ante", S.pmc_second_ready(self.TEXT.replace("Ante cold room", "De-Canting Area"), self.ROWS, 4))
        self.assertIn("Batch 1", S.pmc_second_ready(self.TEXT.replace("Batch 1", "Batch 12 x"), self.ROWS, 4))
        self.assertIn("lots on 3 of 4", S.pmc_second_ready(self.TEXT, self.ROWS, 3))
        self.assertIn("without stock", S.pmc_second_ready(self.TEXT, self.ROWS[:3] + [("RM0135", -1.0)], 4))
        self.assertIn("without stock", S.pmc_second_ready(self.TEXT, self.ROWS[:3] + [("RM0135", None)], 4))
        self.assertIn("not read", S.pmc_second_ready(self.TEXT, [], 4))

    def test_lot_words(self):
        for t in ("FNO618/2311260", "FDO179/0712260", "RP0056/0104260", "RD0044/0306260"):
            self.assertTrue(S.PMC_LOT_RE.match(t), t)
        for t in ("26-27/", "22/12/2026", "Batch"):
            self.assertFalse(S.PMC_LOT_RE.match(t), t)

    def flow(self, reopened_words, badge="Draft"):
        pressed, logs, cancels = [], [], []
        state = {"posted": False, "okd": False}

        class FD:
            WRITES = []
            nap = staticmethod(lambda s: None)
            packing_var_rows = staticmethod(lambda words: SecondOk.ROWS)

            @staticmethod
            def doc_state(w, badge_only=False):
                return {"badge": badge, "no": "4584"}

            @staticmethod
            def post_button(w):
                return ("uia", 10, 20)

            @staticmethod
            def press(x, y, label=""):
                pressed.append(label)
                if label == "Post":
                    state["posted"] = True
                if label == "Ok":
                    state["okd"] = True

        class D:
            @staticmethod
            def dialogs(w):
                return [_Dlg("Packing Material Consumptions")] if state["posted"] and not state["okd"] else []

            @staticmethod
            def ocr_rect(R):
                return [{"text": " ".join(x["text"] for x in reopened_words), "words": reopened_words}]

            @staticmethod
            def ocr(*a, **k):
                return []

            @staticmethod
            def shot(*a):
                pass

        def cancel(why, win=None):
            cancels.append(why)
            raise S.Stop(why)

        S.pmc_repost(_Dlg("form"), FD, D, tempfile.gettempdir(), logs.append, cancel)
        return pressed, logs, cancels

    def words(self, extra=()):
        ws = [{"text": t, "x": 100 + i * 50, "y": 300, "w": 40, "h": 12} for i, t in enumerate(
            ["Packing", "Material", "Consumptions", "Batch", "1", "Ante", "cold", "room", "warehouse",
             "FNO618/2311260", "FDO179/0712260", "RP0056/0104260", "RD0044/0306260"] + list(extra))]
        ws.append({"text": "Ok", "x": 900, "y": 5, "w": 20, "h": 12})
        return ws

    def test_flow_ok_pressed_once(self):
        pressed, logs, cancels = self.flow(self.words())
        self.assertEqual(pressed, ["Post", "Ok"])
        self.assertEqual(cancels, [])

    def test_flow_missing_lot_cancels(self):
        ws = [x for x in self.words() if x["text"] != "RD0044/0306260"]
        with self.assertRaises(S.Stop):
            self.flow(ws)

    def test_flow_saved_no_second_post(self):
        pressed, logs, cancels = self.flow(self.words(), badge="Posted")
        self.assertEqual(pressed, [])


def _w(t, x, y, w=None):
    return {"text": t, "x": x, "y": y, "w": w or max(8, 6 * len(t)), "h": 10}


class ConsumeFirst(unittest.TestCase):
    """22 Dec: the consumption voucher (ISP2) first, as staff do; Link Info read as PACT showed it for A003969."""
    HEAD = [("#", 488), ("Product", 520), ("Code", 562), ("Product", 610), ("Name", 652), ("QOH", 702), ("Qty", 752),
            ("Wastage", 790), ("Net", 840), ("Qty", 862), ("Issued", 888), ("Balance", 935), ("Yield/Iss...", 980), ("Units", 1040)]
    ROWS = [("FG0618", ["0.000000", "360,000.00000", "0", "360,000.00000", "16000", "344,000.0000", "16000"]),
            ("RM0270", ["31,255.95990", "90.000000", "0", "90.000000", "4", "86.000000", "4"]),
            ("RM0443", ["3,187.050000", "45.000000", "0", "45.000000", "2", "43.000000", "2"]),
            ("RM0135", ["665.802500", "2.250000", "0", "2.250000", "0.1", "2.150000", "0.1"])]
    XS = [688, 738, 787, 828, 878, 925, 975]

    def words(self, yields=None):
        ws = [_w(t, x, 293) for t, x in self.HEAD]
        for i, (code, vals) in enumerate(self.ROWS):
            y = 309 + 15 * i
            ws.append(_w(code, 516, y))
            vals = list(vals)
            if yields:
                vals[-1] = yields[i]
            ws += [_w(v, x, y) for v, x in zip(vals, self.XS)]
        return ws

    def test_rows(self):
        rows = S.pmc_link_rows(self.words())
        self.assertEqual([(r["code"], r["qty"], r["issued"], r["yield"]) for r in rows],
                         [("FG0618", 360000.0, 16000.0, 16000.0), ("RM0270", 90.0, 4.0, 4.0),
                          ("RM0443", 45.0, 2.0, 2.0), ("RM0135", 2.25, 0.1, 0.1)])

    def test_check(self):
        self.assertIsNone(S.pmc_link_check(43.0, 2.0, 2))
        self.assertIsNone(S.pmc_link_check(None, 2.0, 2))
        self.assertIn("shows 43", S.pmc_link_check(43.0, 43.0, 2))
        self.assertIn("shows None", S.pmc_link_check(43.0, None, 2))
        self.assertIn("more than", S.pmc_link_check(1.0, 2.0, 2))

    def test_form_rows(self):
        lines = [{"#": "1", "Product Code": "FG0618", "Qty": "16,000.000000", "VarQty": "8,52,000.00"},
                 {"#": "2", "Product Code": "RM0270", "Qty": "4.000000", "VarQty": "564.00"},
                 {"#": "3", "Product Code": "RM0443", "Qty": "2.000000", "VarQty": "5,133.00"},
                 {"#": "4", "Product Code": "RM0135", "Qty": "0.100000", "VarQty": "330.95"}]
        codes = ["FG0618", "RM0270", "RM0443", "RM0135"]
        got, why = S.pmc_form_rows(lines, codes)
        self.assertIsNone(why)
        self.assertEqual(got[0], ("FG0618", 16000.0, 852000.0))
        self.assertIn("3 lines", S.pmc_form_rows(lines[:3], codes)[1])
        self.assertIn("no Qty", S.pmc_form_rows(lines[:3] + [dict(lines[3], Qty="0")], codes)[1])

    def test_cut_cells(self):
        self.assertEqual(S.cell_num("360,000.0000("), 360000.0)
        self.assertEqual(S.cell_num("344,000.0000I"), 344000.0)
        self.assertEqual(S.cell_num("16000"), 16000.0)
        self.assertIsNone(S.cell_num("400*300*170"))
        self.assertIsNone(S.cell_num("Kg)"))
        self.assertIsNone(S.cell_num("(Green)"))

    def test_no_header(self):
        self.assertEqual(S.pmc_link_rows([w for w in self.words() if w["text"] != "Issued"]), [])

    def test_form_ready(self):
        t = "Packing Material Consumptions | Warehouse * | Ante cold room warehouse | Batch 1"
        rows = [("FG0618", 852000.0), ("RM0270", 564.0), ("RM0443", 5133.0), ("RM0135", 330.95)]
        self.assertIsNone(S.pmc_form_ready(t, rows, 4))
        self.assertIn("Warehouse", S.pmc_form_ready(t.replace("Ante cold room", "De-Canting Area"), rows, 4))
        self.assertIn("3 rows", S.pmc_form_ready(t, rows[:3], 4))
        self.assertIn("no stock", S.pmc_form_ready(t, rows[:3] + [("RM0135", -1.0)], 4))

    def test_consumption_saved(self):
        b = {"prefix": "26-27/", "no": "9957", "badge": "Draft"}
        self.assertEqual(S.consumption_saved(b, {"prefix": "26-27/", "no": "9958", "badge": "Draft"}), "ISP2-26-27/9957")
        self.assertIsNone(S.consumption_saved(b, dict(b)))
        self.assertIsNone(S.consumption_saved(b, {"no": "", "badge": "Draft"}))
        self.assertIsNone(S.consumption_saved(b, {"no": "9958", "badge": "Posted"}))

    def test_consumed_file(self):
        d = tempfile.mkdtemp()
        self.assertIsNone(S.consumed_doc("DASH-SP-98003969010002", d))
        S.note_consumed("DASH-SP-98003969010002", "ISP2-26-27/9950", d)
        self.assertEqual(S.consumed_doc("DASH-SP-98003969010002", d), "ISP2-26-27/9950")


class SpeedHelpersTest(unittest.TestCase):
    def test_pact_health_text(self):
        day = 86400
        self.assertEqual(S.pact_health_text(0, 4 * day, 2444, 97, 3994),
                         "PACT open since 01 Jan 00:00 UTC (4.0 days), uses 2444 MB; box memory 97% of 3994 MB used")
        self.assertIn("(0.5 h)", S.pact_health_text(0, 1800, 400, 60, 3994))

    def test_form_open_waits_while_pact_is_busy_and_uses_the_open_tab(self):
        class Busy(Exception):
            pass
        notes, calls = [], []
        class Tab:
            def is_selected(self): return True
        tab = Tab()
        class FakeD:
            n = 0
            @staticmethod
            def screen_tabs(w):
                FakeD.n += 1
                if FakeD.n < 3:
                    raise Busy()
                return [(object(), "Flows", False), (tab, "Stock Secondary Packing", True)]
            @staticmethod
            def wait_until(fn, secs, step=0.5):
                for _ in range(10):
                    v = fn()
                    if v:
                        return v
                return None
            @staticmethod
            def by_id(form, auto_id, kind): return "the list"
        class FakeFD:
            D, PACT_BUSY, FORM = FakeD, (Busy,), {"title": "Stock Secondary Packing"}
            @staticmethod
            def nap(s): pass
        def orig(w, log):
            calls.append(1)
            raise Busy()
        form, lst = S.make_open_form(FakeFD, orig)(None, notes.append)
        self.assertIs(form, tab)
        self.assertEqual(lst, "the list")
        self.assertEqual(len(calls), 1)                     # the menu was not clicked a second time
        self.assertIn("PACT not answering while the form opens", notes[0])
        self.assertEqual(S.make_open_form(FakeFD, lambda w, log: ("f", "l"))(None, notes.append), ("f", "l"))

    def test_row_highlighted(self):
        self.assertFalse(S.row_highlighted((255, 255, 255)))
        self.assertFalse(S.row_highlighted((250, 250, 248)))
        self.assertTrue(S.row_highlighted((254, 228, 160)))    # PACT's yellow band
        self.assertFalse(S.row_highlighted(None))

    def test_batch_allocation_uses_the_label_place_and_narration_falls_back(self):
        calls = []
        class FakeD:
            @staticmethod
            def find_text(lines, rx):
                return {"x": 100, "y": 200, "h": 10} if "Batch" in rx else None
        class FakeFD:
            D = FakeD
            @staticmethod
            def form_map(w): return []
            @staticmethod
            def set_batch_allocation(w, b, o, l, at=None): calls.append(("ba", b, at)); return "Batch %d" % b
            @staticmethod
            def set_narration(w, ref, o, l): calls.append(("narr", ref)); return "old"
        self.assertEqual(S.sp_batch_allocation(None, FakeFD, 1, "", print), "Batch 1")
        self.assertEqual(calls[0], ("ba", 1, (140, 222)))
        self.assertEqual(S.sp_narration(None, FakeFD, "DASH-SP-1", "", print), "old")   # label not read -> old way


class FreshStock(unittest.TestCase):
    """Owner 2026-12-26 "Build step 2": after "not in PACT's BatchWise stock" the robot asks for ONE fresh stock list
    (the row the dashboard's Inventory sync button makes), waits without touching PACT, and the challan then runs
    again from the start. Everything else stops exactly as before."""
    CARTON = "VADA PAO - APNI MANDI (70 GMS/8 PCS/16 PACK) 26-12-2026 15-CARTON SECONDARY"
    FG_JOB = "Created by AI - VADA PAO - APNI MANDI (70 GMS/8 PCS) 26-12-2026 4BATCH"
    LINE = {"code": "FGO632", "doc": "FGRN-26-27/9314", "batch": "FGO632/26122601", "mfg": "26/Dec/2026",
            "warehouse": "Ante cold room warehouse", "qty": "61"}
    OLD, NEW = "2026-12-26T07:08:00+00:00", "2026-12-26T13:20:00+00:00"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = (S.HERE, S.queue, S.run_pact, S.upload_run, S.ARM_FILE, S.STOCK_POLL_S, S.STOCK_WAIT_S, S.time.sleep)
        self.old_map = S.read_fg_map
        S.HERE = self.tmp.name
        S.STOCK_POLL_S = 0
        S.time.sleep = lambda s: None
        self.calls, self.posts, self.patches = [], [], []
        self.snaps = {self.OLD: [{"code": "RM0270", "doc": "X", "batch": "L1"}]}   # the list of 12:38: no Vada Pao lot
        self.arrives = self.NEW          # the snapshot a sync brings (None = nothing comes)
        self.fresh = [self.LINE]         # its lines
        self.job_status = "done"
        self.pending_job = None
        self.fail_post = False
        self.row = row(id=7, ref="DASH-SP-889", job_name=self.CARTON, batch=1, qty=15, production_date="2026-12-26")
        t = self

        class JS:
            SB_URL, SB_KEY = "http://x", "k"

            def sb(js, method, path, body=None, headers=None):
                t.calls.append((method, path))
                if path.startswith("pact_fg_receipts"):
                    return [{"job_name": t.FG_JOB, "batch_no": 1, "product_code": "FGO632", "product_name": "Vada Pao",
                             "entries": [{"doc": "FGRN-26-27/9314", "date": "2026-12-26"}]}]
                if path.startswith("inventory_snapshots") and "probe" in path:
                    return [{"synced_at": at, "probe": dict(d[0])} for at, d in sorted(t.snaps.items(), reverse=True)]
                if path.startswith("inventory_snapshots"):
                    from urllib.parse import unquote
                    at = unquote(path.split("synced_at=eq.")[1].split("&")[0])
                    return [{"synced_at": at, "data": t.snaps[at]}]
                if path.startswith("pact_jobs") and method == "POST":
                    if t.fail_post:
                        raise RuntimeError("Supabase POST pact_jobs -> HTTP 500: no")
                    t.posts.append(body)
                    if t.arrives:
                        t.snaps[t.arrives] = t.fresh
                    return []
                if path.startswith("pact_jobs") and "status=in." in path:
                    return [t.pending_job] if t.pending_job else []
                if path.startswith("pact_jobs"):
                    return [{"status": t.job_status, "error": "Login did not complete"}]
                if path.startswith(S.QUEUE) and method == "PATCH":
                    t.patches.append((path, body))
                    return [dict(t.row, status="processing")] if (body or {}).get("status") == "processing" else []
                if path.startswith(S.QUEUE):
                    return [dict(t.row)]
                return []   # fg_pact_queue: the FG robot left no report of this receipt
        self.js = JS()
        S.queue = lambda: self.js
        S.read_fg_map = lambda js: self.fg_map   # owner 2026-12-28: FG receipts chosen by hand (none here)
        self.fg_map = None
        S.upload_run = lambda *a, **k: None

    def tearDown(self):
        S.HERE, S.queue, S.run_pact, S.upload_run, S.ARM_FILE, S.STOCK_POLL_S, S.STOCK_WAIT_S, S.time.sleep = self.old
        S.read_fg_map = self.old_map
        self.tmp.cleanup()

    def lot(self, ask=True, **kw):
        r, res = dict(self.row, **kw), {}
        S.prepare_lot(self.js, r, res, lambda *_: None, ask=ask)
        return r, res

    def test_refusal_rules(self):
        self.assertIsNone(S.stock_ask_refusal(False, False, 5 * 3600))
        self.assertIsNone(S.stock_ask_refusal(False, False, None))            # age not readable: it asks
        self.assertIn("switched off", S.stock_ask_refusal(False, True, 5 * 3600))
        self.assertIn("already", S.stock_ask_refusal(True, False, 5 * 3600))
        self.assertIn("only 90 s ago", S.stock_ask_refusal(False, False, 90))
        self.assertIsNone(S.stock_ask_refusal(False, False, S.STOCK_FRESH_S))

    def test_only_the_no_lot_stop_is_marked(self):
        mk = lambda: [{"job_name": self.FG_JOB, "batch_no": 1, "product_code": "FGO632", "entries": [{"doc": "FGRN-26-27/9314"}]}]
        with self.assertRaises(S.Stop) as e:
            S.inside_lot(self.CARTON, 1, S.add_stock_lots(mk(), []))
        self.assertTrue(e.exception.no_lot)
        two = [dict(self.LINE), dict(self.LINE, batch="FGO632/26122602")]
        with self.assertRaises(S.Stop) as e:
            S.inside_lot(self.CARTON, 1, S.add_stock_lots(mk(), two))
        self.assertFalse(e.exception.no_lot)                                   # two lots: a fresh list is no answer
        with self.assertRaises(S.Stop) as e:
            S.inside_lot(self.CARTON, 3, S.add_stock_lots(mk(), []))
        self.assertFalse(getattr(e.exception, "no_lot", False))                # no FG receipt at all

    def test_lot_in_the_list_nothing_is_asked(self):                           # the usual path is untouched
        self.snaps[self.OLD] = [self.LINE]
        r, res = self.lot()
        self.assertEqual((r["inside_lot"], r["lot_mfg"]), ("FGO632/26122601", "2026-12-26"))
        self.assertNotIn("stock_ask", res)
        self.assertFalse([c for c in self.calls if "pact_jobs" in c[1]], self.calls)
        self.assertTrue(all(m == "GET" for m, _ in self.calls))

    def test_miss_then_fresh_list_sends_the_challan_round_again(self):
        with self.assertRaises(S.Later) as e:
            self.lot()
        self.assertTrue(str(e.exception).startswith(S.STOCK_NOTE))
        self.assertIn("18:50 IST", str(e.exception))
        self.assertIn("FGO632/26122601", str(e.exception))
        self.assertEqual(len(self.posts), 1)
        b = self.posts[0]                                                      # the row the dashboard button makes
        self.assertEqual({k: b[k] for k in ("invoice", "status", "dry_run", "payload")},
                         {"invoice": "sync:inventory", "status": "queued", "dry_run": False, "payload": {"__sync": "inventory"}})
        self.assertEqual(sorted(b), ["dry_run", "id", "invoice", "payload", "status"])
        writes = [c for c in self.calls if c[0] != "GET"]
        self.assertEqual(writes, [("POST", "pact_jobs")])                      # the only write, and not to a robot queue

    def test_test_run_never_asks(self):
        with self.assertRaises(S.Stop) as e:
            self.lot(ask=False)
        self.assertNotIsInstance(e.exception, S.Later)
        self.assertIn("is not in PACT's BatchWise stock", str(e.exception))
        self.assertIn("test run", str(e.exception))
        self.assertEqual(self.posts, [])
        self.assertTrue(all(m == "GET" for m, _ in self.calls))

    def test_no_second_ask_for_the_same_challan(self):
        with self.assertRaises(S.Stop) as e:
            self.lot(note=S.STOCK_NOTE + " at 18:50 IST: lot X is in it now")
        self.assertNotIsInstance(e.exception, S.Later)
        self.assertIn("already", str(e.exception))
        self.assertEqual(self.posts, [])

    def test_young_list_is_not_asked_for_again(self):
        import datetime as dt
        at = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(seconds=60)).isoformat()
        self.snaps = {at: self.snaps[self.OLD]}
        with self.assertRaises(S.Stop) as e:
            self.lot()
        self.assertNotIsInstance(e.exception, S.Later)
        self.assertIn("s ago", str(e.exception))
        self.assertEqual(self.posts, [])

    def test_off_file_means_as_before(self):
        open(os.path.join(self.tmp.name, S.STOCK_OFF_FILE), "w").close()
        with self.assertRaises(S.Stop) as e:
            self.lot()
        self.assertNotIsInstance(e.exception, S.Later)
        self.assertIn("switched off", str(e.exception))
        self.assertEqual(self.posts, [])

    def test_fresh_list_without_the_lot_stops_with_the_same_reason(self):
        self.fresh = [{"code": "RM0270", "doc": "X", "batch": "L1"}]
        with self.assertRaises(S.Stop) as e:
            self.lot()
        self.assertNotIsInstance(e.exception, S.Later)
        self.assertIn("is not in PACT's BatchWise stock", str(e.exception))
        self.assertIn("still not there", str(e.exception))
        self.assertEqual(len(self.posts), 1)

    def test_no_list_comes_stops_with_the_same_reason(self):
        self.arrives, S.STOCK_WAIT_S = None, 0.05
        S.time.sleep = self.old[-1]
        S.STOCK_POLL_S = 0.01
        with self.assertRaises(S.Stop) as e:
            self.lot()
        self.assertNotIsInstance(e.exception, S.Later)
        self.assertIn("is not in PACT's BatchWise stock", str(e.exception))
        self.assertIn("press Retry", str(e.exception))

    def test_asking_fails_stops_with_the_same_reason(self):
        self.fail_post = True
        with self.assertRaises(S.Stop) as e:
            self.lot()
        self.assertNotIsInstance(e.exception, S.Later)
        self.assertIn("is not in PACT's BatchWise stock", str(e.exception))
        self.assertIn("did not work", str(e.exception))

    def test_a_running_sync_is_waited_for_not_doubled(self):
        self.pending_job = {"id": "job-1", "status": "processing"}
        logs = []
        self.assertEqual(S.ask_stock_sync(self.js, logs.append), "job-1")
        self.assertEqual(self.posts, [])
        self.pending_job = None
        jid = S.ask_stock_sync(self.js, logs.append)
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(self.posts[0]["id"], jid)

    def test_wait_rules(self):
        now = [0.0]
        clock = lambda: now[0]
        sleep = lambda s: now.__setitem__(0, now[0] + 5)
        self.snaps[self.NEW] = self.fresh
        self.assertEqual(S.wait_stock_sync(self.js, "j", self.OLD, lambda *_: None, sleep, clock), (self.NEW, None))
        self.assertEqual(now[0], 5)
        now[0] = 0.0                                                            # nothing newer than what we had
        at, why = S.wait_stock_sync(self.js, "j", self.NEW, lambda *_: None, sleep, clock)
        self.assertEqual((at, why), (None, "no fresh stock list came from PACT in %d s" % S.STOCK_WAIT_S))
        self.assertGreaterEqual(now[0], S.STOCK_WAIT_S)
        self.assertLess(now[0], S.STOCK_WAIT_S + 6)                             # never longer than the limit
        now[0], self.job_status, self.arrives = 0.0, "failed", None             # PACT login failed: one more ask, then stop
        at, why = S.wait_stock_sync(self.js, "j", self.NEW, lambda *_: None, sleep, clock)
        self.assertIsNone(at)
        self.assertIn("failed (Login did not complete)", why)
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(now[0], 10)

    def test_limits_keep_a_waiting_run_far_from_the_420_s_stop(self):
        self.assertLessEqual(S.STOCK_WAIT_S + 2 * S.STOCK_POLL_S + 60, 200)

    def run_save(self):
        S.ARM_FILE = os.path.join(self.tmp.name, "ARM_SP_DESKTOP")
        open(S.ARM_FILE, "w").close()
        buf = io.StringIO()
        was, S.SAVE_READY = S.SAVE_READY, True
        try:
            with redirect_stdout(buf):
                code = S.main(["--ref", "DASH-SP-889", "--save"])
        finally:
            S.SAVE_READY = was
        return code, json.loads(buf.getvalue().strip().splitlines()[-1])

    def test_real_run_goes_back_to_pending_and_never_opens_pact(self):
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened in the run that waited for the stock list")
        code, res = self.run_save()
        self.assertEqual(code, 1)
        self.assertFalse(res["saved"])
        self.assertTrue(res["again"])
        self.assertEqual(res["writes"], [])
        self.assertTrue(res["stock_ask"]["asked"])
        claim, back = self.patches
        self.assertEqual(claim[1]["status"], "processing")
        self.assertIn("status=eq.processing", back[0])                         # only while it is still ours
        self.assertEqual(back[1]["status"], "pending")
        self.assertTrue(back[1]["note"].startswith(S.STOCK_NOTE))
        self.assertNotIn("finished_at", back[1])

    def test_second_run_posts_with_the_fresh_list_and_asks_nothing(self):
        self.snaps[self.NEW] = self.fresh
        self.row["note"] = S.STOCK_NOTE + " at 18:50 IST"
        seen = {}

        def pact(held, out_dir, log, line=False):
            seen.update(lot=held["inside_lot"], really=held["really"])
            return {"post": {"doc": "26-27/4700"}}
        S.run_pact = pact
        code, res = self.run_save()
        self.assertEqual((code, res["doc"], seen["lot"]), (0, "26-27/4700", "FGO632/26122601"))
        self.assertEqual(self.posts, [])
        self.assertEqual(self.patches[-1][1]["status"], "done")

    def test_real_run_without_a_fresh_list_fails_as_before(self):
        self.arrives, S.STOCK_WAIT_S = None, 0
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened without a lot")
        code, res = self.run_save()
        self.assertEqual(code, 1)
        self.assertNotIn("again", res)
        self.assertEqual(self.patches[-1][1]["status"], "failed")
        self.assertIn("is not in PACT's BatchWise stock", self.patches[-1][1]["note"])
        self.assertIn("press Retry", self.patches[-1][1]["note"])


class FgPick(unittest.TestCase):
    """Owner 2026-12-28: the FG receipt of a carton job chosen by hand (real names of DASH-SP-942)."""
    CARTON = "Created by AI - DAL DHABA - APNI MANDI (8 KG/CARTON) 26-12-2026 24-CARTON SECONDARY"
    FG = "Created by AI - DAL DHABA (1 KG) APNI MANDI 26-12-2026 2BATCH"

    def rows(self):
        return [{"job_name": self.FG, "batch_no": 1, "product_code": "FGO835", "product_name": "Dal Dhaba (1 Kg)",
                 "entries": [{"doc": "FGRN-26-27/9308"}], "lots": ["FNO835/26122601"],
                 "stock": [{"batch": "FNO835/26122601", "mfg": "2026-12-26"}]},
                {"job_name": self.FG, "batch_no": 2, "product_code": "FGO835", "entries": [{"doc": "FGRN-26-27/9311"}], "lots": []},
                {"job_name": self.CARTON, "batch_no": 1, "product_code": "FG0999", "lots": ["X/1"]}]

    def test_names_do_not_match_without_a_pick(self):
        with self.assertRaises(S.Stop) as c:
            S.inside_lot(self.CARTON, 1, self.rows())
        self.assertIn("0 FG product(s) found", str(c.exception))

    def test_pick_uses_pacts_own_lot(self):
        lot, hit, mfg = S.inside_lot(self.CARTON, 1, self.rows(), {"fg_job": self.FG, "fg_batch": 1})
        self.assertEqual((lot, hit["product_code"], mfg), ("FNO835/26122601", "FGO835", "2026-12-26"))

    def test_pick_never_makes_a_lot_up(self):
        with self.assertRaises(S.Stop) as c:   # receipt found, PACT shows no Batch No for it
            S.inside_lot(self.CARTON, 1, self.rows(), {"fg_job": self.FG, "fg_batch": 2})
        self.assertTrue(c.exception.no_lot)
        with self.assertRaises(S.Stop) as c:   # no such receipt
            S.inside_lot(self.CARTON, 1, self.rows(), {"fg_job": self.FG, "fg_batch": 7})
        self.assertIn("chosen by hand", str(c.exception))
        with self.assertRaises(S.Stop):        # a carton job is never the FG receipt
            S.inside_lot(self.CARTON, 1, self.rows(), {"fg_job": self.CARTON, "fg_batch": 1})

    def test_fg_pick_reads_the_dashboards_file(self):
        key = "CREATED BY AI - DAL DHABA - APNI MANDI (8 KG/CARTON) 26-12-2026 24-CARTON SECONDARY|1"
        data = {key: {"fg_job": " " + self.FG + " ", "fg_batch": "1", "at": "2026-12-28T10:00:00Z"}}
        self.assertEqual(S.fg_pick(data, "  " + self.CARTON.replace("DAL DHABA", "dal  dhaba"), 1), {"fg_job": self.FG, "fg_batch": 1})
        self.assertIsNone(S.fg_pick(data, self.CARTON, 2))
        self.assertIsNone(S.fg_pick(None, self.CARTON, 1))
        self.assertIsNone(S.fg_pick({key: {"fg_job": self.CARTON, "fg_batch": 1}}, self.CARTON, 1))
        self.assertIsNone(S.fg_pick({key: {"fg_job": self.FG, "fg_batch": "x"}}, self.CARTON, 1))
        self.assertIsNone(S.fg_pick({key: {"fg_job": "", "fg_batch": 1}}, self.CARTON, 1))

    def test_unreadable_list_stops_before_anything_is_read_or_typed(self):
        old = S.read_fg_map
        def boom(js):
            raise OSError("network down")
        S.read_fg_map = boom
        try:
            with self.assertRaises(S.Stop) as c:
                S.prepare_lot(None, {"job_name": self.CARTON, "batch": 1}, {}, lambda *_: None)
            self.assertIn("nothing saved", str(c.exception))
        finally:
            S.read_fg_map = old


if __name__ == "__main__":
    unittest.main()
