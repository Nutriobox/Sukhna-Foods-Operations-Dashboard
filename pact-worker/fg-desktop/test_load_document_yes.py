"""Owner 31 Dec 2026 (FGRN 9455 Amritsari Chole, FGRN 9457 Aloo Samosa): after posting, the sticker step opens the
receipt by number and PACT asks "Do you want Load Document?". The robot read the box before PACT drew its buttons
("Yes not read on 'Info Do you want Load Document?'") and stopped. patient=True (FG robot only) reads again, accepts a
misread Yes and last uses the box's own Yes button. Secondary (patient off) behaves as before. Stand-ins only."""
import os, sys, unittest
import unittest.mock as M
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pact_explore as X


class _Rect:
    left, top, right, bottom = 100, 100, 400, 250


class _Btn:
    def __init__(self, text, help=""):
        self.text = text
        self.element_info = type("EI", (), {"element": type("E", (), {"CurrentHelpText": help})()})()

    def window_text(self):
        return self.text

    def rectangle(self):
        r = _Rect(); r.left, r.top, r.right, r.bottom = 200, 200, 260, 230
        return r


class _Box:
    """One PACT question box. reads = what each OCR look sees (the last one repeats)."""
    def __init__(self, reads, buttons=("Yes", "No")):
        self.reads, self.n, self.buttons = list(reads), 0, [_Btn(b) for b in buttons]

    def rectangle(self):
        return _Rect()

    def descendants(self, control_type=None):
        return self.buttons if control_type == "Button" else []


class _D:
    def __init__(self, box):
        self.box, self.clicks = box, []

    def ocr_rect(self, r):
        t = self.box.reads[min(self.box.n, len(self.box.reads) - 1)]
        self.box.n += 1
        return [{"text": t, "words": [{"text": wd, "x": 150 + 40 * i, "y": 230, "w": 30, "h": 12} for i, wd in enumerate(t.split())],
                 "x": 100, "y": 230, "w": 200, "h": 12}]

    def find_text(self, lines, pattern):   # desk_lib.find_text (that module needs pywinauto, only on the robot box)
        import re
        rx = re.compile(pattern, re.I)
        for l in lines:
            for wd in l["words"]:
                if rx.fullmatch(wd["text"].strip()):
                    return wd
        for l in lines:
            if rx.search(l["text"]):
                return l
        return None


Q = "Info Do you want Load Document?"


class YesOnLoadDocument(unittest.TestCase):
    def run_yes(self, reads, patient, buttons=("Yes", "No")):
        box = _Box(reads, buttons); d = _D(box); notes = []
        lines = d.ocr_rect(box.rectangle())
        at = X.yes_on(d, box, lines, notes.append, patient=patient, sleep=lambda s: None)
        return at, notes, box

    def test_buttons_drawn_late_are_waited_for(self):
        at, notes, box = self.run_yes([Q, Q, Q + " Yes No"], True)
        self.assertIsNotNone(at)
        self.assertTrue(any("3. look" in n for n in notes))

    def test_misread_yes_is_accepted(self):
        at, notes, _ = self.run_yes([Q, Q + " Ves No"], True)
        self.assertIsNotNone(at)

    def test_box_own_yes_button_last(self):
        at, notes, _ = self.run_yes([Q], True)
        self.assertEqual(at, (230.0, 215.0))
        self.assertTrue(any("own Yes button" in n for n in notes))

    def test_pact_buttons_named_in_help_text(self):
        """31 Dec FGRN 9458: PACT's Yes / No have empty text and their name in HelpText."""
        box = _Box([Q], buttons=()); box.buttons = [_Btn("", "Yes"), _Btn("", "No")]
        d = _D(box); notes = []
        at = X.yes_on(d, box, d.ocr_rect(box.rectangle()), notes.append, patient=True, sleep=lambda s: None)
        self.assertEqual(at, (230.0, 215.0))
        self.assertTrue(any("own Yes button" in n for n in notes))

    def test_no_yes_anywhere_stops(self):
        at, _, _ = self.run_yes([Q], True, buttons=("OK", "Cancel"))
        self.assertIsNone(at)

    def test_secondary_unchanged_looks_once(self):
        at, _, box = self.run_yes([Q, Q + " Yes No"], False)
        self.assertIsNone(at)
        self.assertEqual(box.n, 1, "one look only, as before")

    def test_yes_read_first_time_as_before(self):
        at, notes, box = self.run_yes([Q + " Yes No"], True)
        self.assertIsNotNone(at); self.assertEqual(box.n, 1); self.assertEqual(notes, [])


class OpenByNumberCallers(unittest.TestCase):
    def test_fg_callers_patient_secondary_not(self):
        here = os.path.dirname(os.path.abspath(__file__))
        src = lambda f: open(os.path.join(here, f), encoding="utf8").read()
        self.assertIn("PX.open_by_number(w, D, vno, str(guess).strip(), log, patient=True)", src("fg_desktop.py"))
        self.assertIn("PX.open_by_number(w, D, vno, str(no), log, patient=True)", src("fg_receipt_print.py"))
        self.assertIn("why = PX.open_by_number(w, D, vno, num, log)\n", src("sp_desktop.py"))
        self.assertIn("def open_by_number(w, D, vno, number, log, record=None, patient=False):", src("pact_explore.py"))


if __name__ == "__main__":
    unittest.main()


class _Combo:
    """The Windows Print window's printer box (id 1139). fails = how many reads raise a Windows error first."""
    def __init__(self, names, sel, fails=0):
        self.names, self.sel, self.fails = names, sel, fails
        self.element_info = type("EI", (), {"automation_id": "1139"})()

    def _maybe(self):
        if self.fails:
            self.fails -= 1
            raise type("error", (Exception,), {})("pywintypes")

    def texts(self):
        return list(self.names)

    def select(self, t):
        self._maybe(); self.sel = t

    def selected_text(self):
        return self.sel


class _PD:
    def __init__(self, combo):
        self.combo = combo

    def descendants(self, control_type=None):
        return [self.combo] if control_type == "ComboBox" else []


class PrinterBoxRetry(unittest.TestCase):
    """31 Dec FGRN 9458: "Windows Print window shows printer 'not read (error)'" while the window was still loading."""
    P = "SF-Landi-Label-Small"

    def pick(self, fails, tries):
        c = _Combo(["Microsoft Print to PDF", self.P, "SF-Landi-Label-Big"], "Microsoft Print to PDF", fails)
        notes = []
        return X._pick_printer(_PD(c), self.P, notes.append, tries=tries, sleep=lambda s: None), notes

    def test_error_then_printer_chosen(self):
        shown, notes = self.pick(2, 3)   # 1st error is in the 'other printer' step (tolerated as before), 2nd on the real choice
        self.assertTrue(X.printer_shown(shown, self.P))
        self.assertTrue(any("trying again" in n for n in notes))

    def test_one_try_keeps_old_behaviour(self):
        shown, _ = self.pick(2, 1)
        self.assertTrue(shown.startswith("not read ("))

    def test_always_error_gives_up(self):
        shown, _ = self.pick(99, 3)
        self.assertTrue(shown.startswith("not read ("))

    def test_secondary_keeps_one_try(self):
        self.assertEqual(X.PRINTER_TRIES, 1, "the test runner is not an FG robot script: one try, as Secondary")
