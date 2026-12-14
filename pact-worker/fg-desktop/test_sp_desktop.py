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
        self.assertFalse(S.SAVE_READY)   # unlocked only with the owner's PACT steps + a watched post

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


class Runs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = (S.HERE, S.queue, S.run_pact, S.upload_run, S.ARM_FILE)
        S.HERE = self.tmp.name
        S.upload_run = lambda *a, **k: None
        self.calls = []

        class JS:
            def sb(js, method, path, body=None):
                self.calls.append((method, path))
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
        code, res = self.run_main(["--ref", "DASH-SP-30", "--save"])
        self.assertEqual(code, 1)
        self.assertTrue(res["not_ready"])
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

    def test_unknown_or_foreign_ref(self):
        S.run_pact = lambda *a, **k: self.fail("PACT must not be opened")
        code, res = self.run_main(["--ref", "DASH-SP-999"])
        self.assertEqual(code, 1)
        self.assertIn("0 found", res["error"])
        code, res = self.run_main(["--ref", "DASH-FG-30"])
        self.assertIn("bad Secondary Packing challan ref", res["error"])


if __name__ == "__main__":
    unittest.main()
