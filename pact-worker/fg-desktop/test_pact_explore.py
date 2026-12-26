import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pact_explore as X


class Target(unittest.TestCase):
    def test_pick(self):
        names = ["FG Receipt from Production", "Receipts From Production - WIP", "Material Return to Store",
                 "Material Return to Store Register", "Stock Secondary Packing"]
        self.assertEqual(X.pick_target(names, X.TARGETS["mr"]), "Material Return to Store")
        self.assertEqual(X.pick_target(names, X.TARGETS["sp"]), "Receipts From Production - WIP")
        self.assertEqual(X.pick_target(names, X.TARGETS["fg"]), "FG Receipt from Production")
        self.assertIsNone(X.pick_target(["Sales Order"], X.TARGETS["mr"]))
        self.assertIsNone(X.pick_target([], X.TARGETS["mr"]))


class BarcodeLook(unittest.TestCase):
    def test_close_choice_never_prints(self):
        self.assertEqual(X.close_choice([("Print", ""), ("", "Cancel")]), 1)
        self.assertEqual(X.close_choice([("OK", ""), ("Close", "")]), 1)
        self.assertEqual(X.close_choice([("No", ""), ("Yes", "")]), 0)
        self.assertIsNone(X.close_choice([("Print", ""), ("OK", ""), ("Yes", ""), ("Save", "")]))
        self.assertIsNone(X.close_choice([("Print & Close", ""), ("Cancel Print", "")]))
        self.assertIsNone(X.close_choice([]))

    def test_print_window_and_ok(self):
        self.assertTrue(X.is_print_window("Print | Print Layout | FG Label | 0K Cancel"))
        self.assertFalse(X.is_print_window("Print | Print Layout | Receipt | OK Cancel"))
        self.assertFalse(X.is_print_window("Warning | The Issue voucher posting process"))
        self.assertEqual(X.ok_choice([("", "Cancel"), ("", "OK")]), 1)
        self.assertEqual(X.ok_choice([("0K", "")]), 0)
        self.assertIsNone(X.ok_choice([("OK & Print", ""), ("Cancel", "")]))

    def test_pdf_pages(self):
        self.assertEqual(X.pdf_pages(b"<</Type /Pages /Count 2>> <</Type /Page>> <</Type/Page /X 1>>"), 2)
        self.assertEqual(X.pdf_pages(b""), 0)

    def test_target_step(self):
        self.assertEqual(X.target_step("8586", None, "Posted"), "stop")
        self.assertEqual(X.target_step("8587", None, "Draft"), "on")
        self.assertEqual(X.target_step("8585", "8582", "Posted"), "on")
        self.assertEqual(X.target_step("8582", "8582", "Posted"), "stop")
        self.assertEqual(X.target_step("8582", "8582", "Draft"), "past")
        self.assertEqual(X.target_step("8580", "8582", "Posted"), "past")

    def test_badge(self):
        self.assertEqual(X.badge_of("FG Receipt from Production [Draft]"), "Draft")
        self.assertEqual(X.badge_of("FG Receipt from Production [Posted] | Doc Date"), "Posted")
        self.assertEqual(X.badge_of("FG Receipt from Production"), "")
class StickerLayout(unittest.TestCase):
    """Owner 2026-12-17: the sticker chosen on Submit & Print is picked in PACT's Print Layout box."""
    def test_layout_shown(self):
        self.assertEqual(X.layout_shown("FG Label"), "FG Label")
        self.assertEqual(X.layout_shown("Small Label"), "Small Label")
        self.assertEqual(X.layout_shown("Sticker_Small"), "Sticker_Small")
        self.assertEqual(X.layout_shown("Sticker Small"), "Sticker_Small")      # OCR drops the underscore
        self.assertEqual(X.layout_shown("AllSure Label"), "AllSure Label")
        self.assertEqual(X.layout_shown("Manufacture For"), "Manufacture For")
        self.assertIsNone(X.layout_shown(""))
        self.assertIsNone(X.layout_shown("FG Label | Small Label"))           # two = unsure
        self.assertTrue(X.is_print_window("Print | Print Layout | Small Label | OK Cancel"))
        self.assertTrue(X.is_print_window("Print | Print Layout | Sticker_Small | OK Cancel"))

    def _fake(self, shows_after):
        class R:
            left, top, right, bottom = 1240, 561, 1390, 582
        class Combo:
            def rectangle(self): return R()
        class Lay:
            def descendants(self, control_type=None): return [Combo()]
        state = {"shows": "FG Label", "keys": []}
        class D:
            @staticmethod
            def ocr(l, t, r, b, scale=2): return [{"text": state["shows"]}]
            @staticmethod
            def click(x, y, double=False): pass
            @staticmethod
            def keys(seq):
                state["keys"].append(seq)
                state["shows"] = shows_after(seq)
        return Lay(), D, state

    def test_choose_by_keys_and_checked(self):
        X.time.sleep = lambda s: None
        lay, D, st = self._fake(lambda seq: X.LAYOUTS[seq.count("{DOWN}")])
        self.assertIsNone(X.choose_layout(lay, "Small Label", D, lambda m: None))
        self.assertEqual(st["keys"], ["{HOME}{DOWN}{DOWN}{DOWN}{ENTER}"])
        self.assertEqual(st["shows"], "Small Label")

    def test_already_shown_no_keys(self):
        lay, D, st = self._fake(lambda seq: "Small Label")
        self.assertIsNone(X.choose_layout(lay, "FG Label", D, lambda m: None))
        self.assertEqual(st["keys"], [])

    def test_not_shown_stops(self):
        X.time.sleep = lambda s: None
        lay, D, st = self._fake(lambda seq: "FG Label")                       # the box never changes
        why = X.choose_layout(lay, "Sticker_Small", D, lambda m: None)
        self.assertIn("not Sticker_Small", why)
        self.assertEqual(len(st["keys"]), 2)
        self.assertIn("unknown", X.choose_layout(lay, "Big Label", D, lambda m: None))
class DriverPrint(unittest.TestCase):
    """Step 4 (owner 2026-12-18): PACT prints the sticker to a driver printer whose port is a file."""
    def test_conf(self):
        good = {"big": {"printer": "TE244-FG-BIG", "layout": "FG Label", "file": r"C:\pact-screen-print\out\TE244-FG-BIG\fg-sticker.prn"},
                "small": {"printer": "TE244-FG-SMALL", "layout": "Sticker_Small", "file": r"C:\x\fg-sticker.prn"}}
        self.assertEqual(set(X.screen_printers_conf(good)), {"big", "small"})
        self.assertEqual(X.screen_printers_conf({"big": dict(good["big"], layout="Big Label")}), {})     # not a PACT layout
        self.assertEqual(X.screen_printers_conf({"big": dict(good["big"], file="C:\\x.pdf")}), {})
        self.assertEqual(X.screen_printers_conf({"big": dict(good["big"], printer="")}), {})
        self.assertEqual(X.screen_printers_conf(None), {})
        self.assertEqual(X.screen_printers_conf([1, 2]), {})
        self.assertEqual(X.load_screen_printers(r"C:\no\such\file.json"), {})                      # missing = off

    def test_printer_shown_and_prints(self):
        self.assertTrue(X.printer_shown(" te244-fg-big ", "TE244-FG-BIG"))
        self.assertFalse(X.printer_shown("TE244-FG", "TE244-FG-BIG"))
        self.assertFalse(X.printer_shown("Microsoft Print to PDF", "TE244-FG-BIG"))
        self.assertEqual(X.tspl_prints(b"SIZE 1\r\nCLS\r\nPRINT 1,1\r\nCLS\r\nPRINT 1,1\r\n"), 2)
        self.assertEqual(X.tspl_prints(b"PRINT 1,3\r\n"), 1)
        self.assertEqual(X.tspl_prints(b"no print here"), 0)
class ExistingTab(unittest.TestCase):
    def test_existing_tab(self):
        self.assertEqual(X.existing_tab(["Flows", "FG Receipt from Production"], X.TARGETS["fg"]), "FG Receipt from Production")
        self.assertIsNone(X.existing_tab(["Flows"], X.TARGETS["fg"]))
        self.assertIsNone(X.existing_tab([], X.TARGETS["fg"]))
class WalkDirection(unittest.TestCase):
    def test_walk(self):
        self.assertEqual(X.walk_direction("8942", "8949"), "next")
        self.assertEqual(X.walk_direction("8950", "8949"), "prev")
        self.assertEqual(X.walk_direction("8949", "8949"), "here")
        self.assertEqual(X.walk_direction("", "8949"), "prev")


class BlankPage(unittest.TestCase):
    def test_blank(self):
        self.assertTrue(X.pdf_blank(b"%PDF-1.7 5 0 obj <<\n>>\nendobj /Resources 5 0 R"))
        self.assertFalse(X.pdf_blank(b"/Resources << /Font << /F1 3 0 R >> >>"))
        self.assertFalse(X.pdf_blank(b"/XObject << /Im1 9 0 R >>"))

    def test_positions_window(self):
        self.assertTrue(X.is_positions_window("Print Barcode Positions | Row | II | Column | 1 | 0K Cancel"))
        self.assertFalse(X.is_positions_window("Print | Print Layout | FG Label | 0K Cancel"))
        self.assertFalse(X.is_positions_window("Print | Printer | Microsoft Print to PDF | Number of copies"))

    def test_line_one_point(self):
        w = lambda t, x: {"text": t, "x": x, "y": 435, "w": 50, "h": 12}
        L = [{"words": [w("Stages", 300), w("Product", 448), w("Name", 500), w("Units", 650)]}]
        self.assertEqual(X.line_one_point(L), (498, 463))
        self.assertIsNone(X.line_one_point([{"words": [w("Product", 100), w("Code", 150)]}]))

    def test_qty_cell_point(self):
        w = lambda t, x, y=435: {"text": t, "x": x, "y": y, "w": 20, "h": 12}
        L = [{"words": [w("TotalRecQty", 20, 300)]}, {"words": [w("Product", 448), w("Name", 500), w("Units", 650), w("Qty", 775), w("JobSize", 860)]}]
        self.assertEqual(X.qty_cell_point(L), (785, 463))
        self.assertIsNone(X.qty_cell_point(L[:1]))
        M = [{"words": [w("Units", 650)]}, {"words": [w("Qty", 775, 437)]}, {"words": [w("JobSize", 860, 434)]}]   # split OCR lines
        self.assertEqual(X.qty_cell_point(M), (785, 465))

    def test_reason(self):
        self.assertIn("Box_LabelQty", X.blank_reason("Sticker_Small"))
        self.assertIn("Box_LabelQty", X.blank_reason("Small Label"))
        self.assertNotIn("Box_LabelQty", X.blank_reason("Manufacture For"))


class PactStateText(unittest.TestCase):
    """2026-12-21: when PACT's main window is not found the run says why (asked from Windows, read only)."""
    Q = " SESSION  USERNAME  ID  STATE\n services            0  Disc\n>console  Administrator  2  Active\n"

    def row(self, status, title, session="2", pid="4321"):
        return '"PACT.VIEW.exe","%s","Console","%s","410,000 K","%s","BOX\\Administrator","0:10:00","%s"\n' % (pid, session, status, title)

    def test_not_open(self):
        t = X.pact_state_text("INFO: No tasks are running which match the specified criteria.\n", self.Q, 2, ["fg watcher"])
        self.assertIn("PACT is not open", t)
        self.assertIn("session 2 is Active", t)

    def test_frozen(self):
        self.assertIn("frozen", X.pact_state_text(self.row("Not Responding", "PACT RevenU"), self.Q, 2, []))

    def test_login_screen(self):
        t = X.pact_state_text(self.row("Running", "Login"), self.Q, 2, ["Login"])
        self.assertIn("not on its main screen", t)
        self.assertIn('"Login"', t)

    def test_other_session(self):
        self.assertIn("another Windows sign-in (session 3)", X.pact_state_text(self.row("Unknown", "N/A", session="3"), self.Q, 2, []))

    def test_twice(self):
        t = X.pact_state_text(self.row("Not Responding", "PACT RevenU") + self.row("Running", "PACT RevenU", pid="99"), self.Q, 2, [])
        self.assertIn("open 2 times", t)

    def test_running_but_silent(self):
        self.assertIn("did not answer", X.pact_state_text(self.row("Running", "PACT RevenU - Allsure"), self.Q, 2, []))


class PrintQtyWindow(unittest.TestCase):
    """2026-12-21 look run on receipt 9043: Alt+Shift+L on Qty, Generate Batch closed -> PACT's Barcode window."""
    def w(self, text, x, y, wd=40, h=12):
        return {"text": text, "x": x, "y": y, "w": wd, "h": h}

    def lines(self):
        ws = [self.w("Barcode", 14, 22), self.w("Summary", 90, 28), self.w("Detail", 155, 28),
              self.w("OK", 1830, 34, 14), self.w("Cancel", 1857, 34),
              self.w("Copy", 562, 61, 28), self.w("Qty", 592, 61, 20),
              self.w("#", 28, 86, 8), self.w("Product", 56, 86), self.w("Code", 98, 86, 26),
              self.w("Quantity", 393, 86, 40), self.w("Print", 459, 86, 26), self.w("Qty", 488, 86, 20),
              self.w("1", 20, 105, 6), self.w("FGO709", 48, 105), self.w("Aloo-Pyaz", 131, 105, 60), self.w("2", 437, 105, 6)]
        return [{"text": " ".join(x["text"] for x in ws), "words": ws}]

    def test_window(self):
        self.assertTrue(X.is_print_qty_window("Barcode 0 | Summary | Detail | 0K | Cancel | Search Filter Copy Qty | Quantity Print Qty"))
        self.assertFalse(X.is_print_qty_window("Print | Print Layout | FG Label | 0K Cancel"))

    def test_cell(self):
        x, y = X.print_qty_cell(self.lines(), "FG0709")
        self.assertTrue(459 <= x <= 508)
        self.assertEqual(y, 111)
        self.assertIsNone(X.print_qty_cell(self.lines(), "FG0013"))
        self.assertIsNone(X.print_qty_cell([{"text": "", "words": [self.w("Quantity", 393, 86)]}], "FG0709"))

    def test_cell_letter_o_code_and_misread_one(self):
        # 2026-12-22 DASH-FG-587: item FGO1297; the reader may give the 1 as I, l or |
        head = [self.w("Print", 386, 73, 19), self.w("Qty", 407, 73, 15)]
        for seen in ("FG01297", "FGO1297", "FGOI297", "FG0l297", "FGO|297"):
            got = X.print_qty_cell([{"text": "", "words": head + [self.w(seen, 40, 89)]}], "FGO1297")
            self.assertEqual(got, (404, 95), seen)
        self.assertIsNone(X.print_qty_cell([{"text": "", "words": head + [self.w("FG01298", 40, 89)]}], "FGO1297"))
        self.assertIsNone(X.print_qty_cell([{"text": "", "words": head}], "FGO1297"))   # row not filled yet

    def test_cell_code_split_in_two_words(self):
        # the robot's own read on the box, 2026-12-22 07:28 (DASH-FG-587 reprint): "FGO1297" came back as "GOI" "297"
        seen = ("Barcode@151,452; 0@225,459; Summary@242,459; Detail@318,459; 0K@2327,466; Cancel@2357,465; "
                "Search@728,499; Filter@772,499; Copy@805,498; Qty@836,498; Full@154,501; Text@175,501; "
                "Contains@359,501; Product@199,528; Code@245,528; Product@397,528; Name@443,528; Quantity@602,528; "
                "Print@682,528; Qty@711,528; 1@155,551; GOI@190,551; 297@219,551; Gajar@289,551; Halwa@321,552; "
                "-@356,556; Apni@364,551; Mandi@392,552; (1@429,551; Kg)@443,551; 3@655,551")
        ws = []
        for part in seen.split("; "):
            t, xy = part.rsplit("@", 1)
            x, y = (int(v) for v in xy.split(","))
            ws.append(self.w(t, x, y, 7 * len(t), 12))
        lines = [{"text": "", "words": ws}]
        x, y = X.print_qty_cell(lines, "FGO1297")
        self.assertTrue(682 <= x <= 732, x)
        self.assertEqual(y, 557)
        self.assertIsNone(X.print_qty_cell(lines, "FGO1298"))       # another item's code: no cell
        self.assertIsNone(X.print_qty_cell(lines, "FG0709"))


class DirectPrinters(unittest.TestCase):
    """2026-12-21 step 5: which Windows printer prints straight to the screen a challan came from."""
    CONF = {"36423e37-7c7a-4e36-8df9-f8ceb9a2b34f": {"big": {"printer": "SF-Landi-Label", "host": "100.77.208.84", "port": 9102}}}

    def test_found(self):
        c = X.direct_conf(self.CONF, "36423e37-7c7a-4e36-8df9-f8ceb9a2b34f", "big")
        self.assertEqual(c, {"printer": "SF-Landi-Label", "host": "100.77.208.84", "port": 9102})

    def test_not_set_up(self):
        self.assertIsNone(X.direct_conf(self.CONF, "36423e37-7c7a-4e36-8df9-f8ceb9a2b34f", "small"))
        self.assertIsNone(X.direct_conf(self.CONF, "0db7ca5c-ee42-4244-98fc-d1ac23405623", "big"))
        self.assertIsNone(X.direct_conf(None, "x", "big"))
        self.assertIsNone(X.direct_conf({"d": {"big": {"printer": "P", "host": "8.8.8.8", "port": 9102}}}, "d", "big"))
        self.assertIsNone(X.direct_conf({"d": {"big": {"printer": "P", "host": "100.1.2.3", "port": 22}}}, "d", "big"))
        self.assertIsNone(X.direct_conf({"d": {"big": {"printer": "", "host": "100.1.2.3", "port": 9102}}}, "d", "big"))

    def test_probe(self):
        import socket, threading
        srv = socket.socket(); srv.bind(("127.0.0.1", 0)); srv.listen(2); port = srv.getsockname()[1]
        def quiet():
            c, _ = srv.accept(); import time; time.sleep(1.5); c.close()
        threading.Thread(target=quiet, daemon=True).start()
        self.assertIsNone(X.probe_screen("127.0.0.1", port))
        def refuse():
            c, _ = srv.accept(); c.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b"\x01\x00\x00\x00\x00\x00\x00\x00"); c.close()
        threading.Thread(target=refuse, daemon=True).start()
        self.assertIsNotNone(X.probe_screen("127.0.0.1", port))
        srv.close()
        self.assertIsNotNone(X.probe_screen("127.0.0.1", port))



class _Box:
    """A text box of PACT's small window, as much of it as set_positions uses."""
    def __init__(self, aid, text, takes=True):
        self.aid, self.text, self.takes = aid, text, takes
        self.element_info = type("EI", (), {"automation_id": aid})()

    def rectangle(self):
        return type("R", (), {"left": 0, "right": 10, "top": 0 if self.aid == "txtRowPos" else 20, "bottom": 10 if self.aid == "txtRowPos" else 30})()

    def window_text(self):
        return self.text


class _Win:
    def __init__(self, boxes):
        self.boxes = boxes

    def descendants(self, control_type=None):
        return self.boxes


class _Desk:
    """Clicks pick the box under the point; Ctrl+A then digits replace its text (when the box takes typing)."""
    def __init__(self, win):
        self.win, self.cur, self.sel, self.typed = win, None, False, []

    def click(self, x, y, double=False):
        self.cur = next(b for b in self.win.boxes if b.rectangle().top <= y <= b.rectangle().bottom)

    def keys(self, seq):
        self.typed.append(seq)
        if seq == "^a":
            self.sel = True
        elif seq.isdigit() and self.cur is not None:
            if self.cur.takes:
                self.cur.text = seq if self.sel else self.cur.text + seq
            self.sel = False


class Positions(unittest.TestCase):
    """Owner 2026-12-26: Allsure -> Row 2, Column 1 in PACT's 'Print Barcode Positions'; other layouts as before."""

    def test_only_allsure(self):
        self.assertEqual(X.positions_for("AllSure Label"), (2, 1))
        for lay in ("FG Label", "Manufacture For", "Small Label", "Sticker_Small", None, ""):
            self.assertIsNone(X.positions_for(lay), lay)
        self.assertTrue(set(X.POSITIONS) <= set(X.LAYOUTS))

    def test_typed_and_checked(self):
        win = _Win([_Box("txtRowPos", "1"), _Box("txtColPos", "1")])
        d = _Desk(win)
        ok, shown = X.set_positions(win, (2, 1), d, lambda m: None)
        self.assertTrue(ok)
        self.assertEqual(shown, ("2", "1"))
        self.assertEqual(d.typed[-1], "{TAB}")          # the cursor leaves the last box before OK
        self.assertNotIn("{ENTER}", d.typed)

    def test_not_taken_goes_back_to_pacts_values(self):
        win = _Win([_Box("txtRowPos", "1", takes=False), _Box("txtColPos", "1")])
        notes = []
        ok, shown = X.set_positions(win, (2, 1), _Desk(win), notes.append)
        self.assertFalse(ok)
        self.assertEqual(shown, ("1", "1"))
        self.assertTrue(notes)

    def test_boxes_missing(self):
        win = _Win([_Box("txtRowPos", "1")])
        self.assertEqual(X.set_positions(win, (2, 1), _Desk(win), lambda m: None), (False, None))

    def test_both_print_steps_answer_the_window(self):
        """2026-12-26: the print straight to a screen had no answer for 'Print Barcode Positions' and PACT waited
        on it (FGRN 9301 stickers, then DASH-FG-840 blocked). Both print steps now use the one shared answer."""
        here = os.path.dirname(os.path.abspath(__file__))
        src = open(os.path.join(here, "pact_explore.py"), encoding="utf-8").read()
        pdf = src[src.index("def print_to_pdf("):src.index("def screen_printers_conf(")]
        drv = src[src.index("def print_to_driver("):src.index("def queue_watch(")]
        self.assertEqual(pdf.count("answer_positions(w, D, before, chosen, log, res)"), 1)
        self.assertEqual(drv.count("answer_positions(w, D, before_win, chosen, log, res)"), 1)
        self.assertIn("cancel_positions(w, D, before_all, log)", drv)        # never left open when the step gives up
        self.assertEqual(drv.count("pop_ups(w, D, before_win)"), 1)          # a failed PACT lookup = "not yet"
        self.assertEqual(src.count("= set_positions(x, want, D, log)"), 1)   # typed in one place only
        fg = open(os.path.join(here, "fg_desktop.py"), encoding="utf-8").read()
        self.assertEqual(fg.count(r"Print\s*Qty|Generate\s+Batch|Barcode\s+Positions"), 2)   # a left-open one is closed at run start



class _R:
    def __init__(self, l, t, r, b):
        self.left, self.top, self.right, self.bottom = l, t, r, b


class _Btn:
    def __init__(self, win, help_, rect, invokes=True):
        self.win, self.help, self.rect, self.invokes = win, help_, rect, invokes
        self.element_info = type("EI", (), {"automation_id": "", "element": type("E", (), {"CurrentHelpText": help_})()})()

    def window_text(self):
        return ""

    def rectangle(self):
        return self.rect

    def invoke(self):
        if not self.invokes:
            raise RuntimeError("no invoke")
        self.win.press(self.help)


class _Pop:
    """A top window of PACT: 'pos' = Print Barcode Positions, 'print' = the Windows Print window, 'other'."""
    def __init__(self, kind, handle, left, pid=7, ok_closes=True, invokes=True):
        self.kind, self.handle, self.pid, self.ok_closes, self.open, self.pressed = kind, handle, pid, ok_closes, True, []
        self.rect = _R(left, 0, left + 200, 200)
        self.boxes = [_PBox("txtRowPos", "1", _R(left + 80, 40, left + 160, 55)), _PBox("txtColPos", "1", _R(left + 80, 70, left + 160, 85))] if kind == "pos" else []
        self.buttons = [_Btn(self, "OK", _R(left + 60, 120, left + 90, 150), invokes), _Btn(self, "Cancel", _R(left + 100, 120, left + 130, 150), invokes)]
        self.combos = [type("C", (), {"element_info": type("EI", (), {"automation_id": "1139"})()})()] if kind == "print" else []

    def press(self, what):
        self.pressed.append(what)
        if what == "Cancel" or self.ok_closes or self.pressed.count("OK") > 1:
            self.open = False

    def rectangle(self):
        return self.rect

    def process_id(self):
        return self.pid

    def descendants(self, control_type=None):
        return {"Edit": self.boxes, "Button": self.buttons, "ComboBox": self.combos}.get(control_type, [])


class _PBox(_Box):
    def __init__(self, aid, text, rect):
        _Box.__init__(self, aid, text)
        self.rect = rect

    def rectangle(self):
        return self.rect


class _PDesk:
    """PACT's main window cannot be looked up (dialogs raises); clicks and keys land on the open top windows."""
    def __init__(self, wins):
        self.wins, self.cur, self.sel, self.typed = wins, None, False, []

    def dialogs(self, w):
        raise RuntimeError("{'title_re': 'PACT RevenU.*', 'class_name': 'Window'}")

    def ocr_rect(self, r):
        x = next((v for v in self.wins if v.open and v.rect is r), None)
        text = {"pos": "Print Barcode Positions | Row | 1 | Column | 1 | 0K Cancel", "print": "Print | Printer | Print to file",
                "other": "Something else"}.get(x.kind if x else "", "")
        return [{"text": t, "x": 0, "y": 0, "w": 1, "h": 1} for t in text.split(" | ") if t]

    def find_text(self, lines, rx):
        return None

    def click(self, x, y, double=False):
        for v in self.wins:
            if not v.open or not (v.rect.left <= x <= v.rect.right):
                continue
            for b in v.boxes:
                if b.rect.left <= x <= b.rect.right and b.rect.top <= y <= b.rect.bottom:
                    self.cur = b
            for b in v.buttons:
                if b.rect.left <= x <= b.rect.right and b.rect.top <= y <= b.rect.bottom:
                    v.press(b.help)

    def keys(self, seq):
        self.typed.append(seq)
        if seq == "^a":
            self.sel = True
        elif seq.isdigit() and self.cur is not None:
            self.cur.text = seq if self.sel else self.cur.text + seq
            self.sel = False


class _Clock:
    def __init__(self):
        self.t = 1000.0

    def time(self):
        return self.t

    def sleep(self, s):
        self.t += s

    def strftime(self, *a):
        return "00:00:00"


class PositionsOnASlowPact(unittest.TestCase):
    """2026-12-26 14:47 IST, FGRN 9299 (AllSure): PACT was slow, the lookup of its main window failed as the Row /
    Column window opened, the print step ended there and the window stayed open with Row 1. Owner: "i want row 2
    column 1 then click ok and continue next process"."""

    def run_it(self, wins, fn):
        import unittest.mock as M
        d = _PDesk(wins)
        with M.patch.object(X, "time", _Clock()), M.patch.object(X, "_top_windows", lambda: {v.handle: v for v in wins if v.open}):
            return d, fn(d)

    def test_failed_lookup_still_types_row_2_and_presses_ok(self):
        pos, notes, res = _Pop("pos", 11, 0), [], {}
        d, ok = self.run_it([pos], lambda d: X.answer_positions(object(), d, set(), "AllSure Label", notes.append, res))
        self.assertTrue(ok)
        self.assertEqual([b.text for b in pos.boxes], ["2", "1"])
        self.assertEqual(pos.pressed, ["OK"])
        self.assertFalse(pos.open)
        self.assertEqual(res["positions"]["set"], True)
        self.assertNotIn("{ENTER}", d.typed)

    def test_ok_clicked_again_when_the_window_stays(self):
        pos, notes = _Pop("pos", 11, 0, ok_closes=False), []
        d, ok = self.run_it([pos], lambda d: X.answer_positions(object(), d, set(), "AllSure Label", notes.append, {}))
        self.assertTrue(ok)
        self.assertEqual(pos.pressed, ["OK", "OK"])
        self.assertFalse(pos.open)
        self.assertEqual([b.text for b in pos.boxes], ["2", "1"])
        self.assertTrue(any("clicked again" in m for m in notes))

    def test_other_layout_gets_ok_with_pacts_own_values(self):
        pos = _Pop("pos", 11, 0)
        d, ok = self.run_it([pos], lambda d: X.answer_positions(object(), d, set(), "FG Label", lambda m: None, {}))
        self.assertTrue(ok)
        self.assertEqual([b.text for b in pos.boxes], ["1", "1"])
        self.assertEqual((pos.pressed, pos.open, d.typed), (["OK"], False, []))

    def test_no_window_no_answer(self):
        other = _Pop("other", 12, 0)
        d, ok = self.run_it([other], lambda d: X.answer_positions(object(), d, set(), "AllSure Label", lambda m: None, {}))
        self.assertFalse(ok)
        self.assertEqual((other.pressed, d.typed), ([], []))

    def test_left_open_print_windows_closed_with_cancel_only(self):
        main = type("W", (), {"handle": 1, "process_id": lambda self: 7})()
        pos, prn, other, foreign = _Pop("pos", 11, 0), _Pop("print", 12, 300), _Pop("other", 13, 600), _Pop("pos", 14, 900, pid=99)
        notes = []
        d, n = self.run_it([pos, prn, other, foreign], lambda d: X.close_print_leftovers(main, d, notes.append))
        self.assertEqual(n, 2)
        self.assertEqual((pos.pressed, prn.pressed), (["Cancel"], ["Cancel"]))   # never OK: nothing printed
        self.assertEqual((other.pressed, foreign.pressed), ([], []))              # nothing else is touched
        self.assertEqual(d.typed, [])

    def test_print_step_never_leaves_the_window_open(self):
        import unittest.mock as M
        pos, notes = _Pop("pos", 11, 0), []
        d = _PDesk([pos])
        with M.patch.object(X, "time", _Clock()), M.patch.object(X, "_top_windows", lambda: {11: pos} if pos.open else {}), \
                M.patch.object(X, "_print_to_driver", lambda *a: (_ for _ in ()).throw(RuntimeError("PACT RevenU not found"))):
            with M.patch.object(X, "_top_windows", side_effect=[{}] + [{11: pos}] * 5):
                with self.assertRaises(RuntimeError):
                    X.print_to_driver(object(), None, d, "", notes.append, "SF-Landi-Label", None)
        self.assertEqual(pos.pressed, ["Cancel"])
        self.assertTrue(any("still open" in m for m in notes))


if __name__ == "__main__":
    unittest.main()
