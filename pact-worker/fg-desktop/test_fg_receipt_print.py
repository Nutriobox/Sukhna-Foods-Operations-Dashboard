import os, sys, time, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fg_receipt_print as R

DEV = "24cbff2b-5270-4c5c-91b2-4738b2671895"
ID = "0a1b2c3d-0000-4000-8000-000000000001"


def req(**o):
    d = {"id": ID, "what": "stickers", "doc": "FGRN-26-27/9128", "code": "FG0045", "qty": 292, "device_id": DEV,
         "count": 5, "layout": "FG Label", "small": False, "batch_alloc": "Batch 1", "date": "2026-12-22",
         "status": "pending", "at": "2026-12-22T10:30:00.000Z"}
    d.update(o)
    return d


class Request(unittest.TestCase):
    def test_clean(self):
        r, why = R.clean_request(req())
        self.assertIsNone(why)
        self.assertEqual((r["prefix"], r["no"], r["code"], r["qty"], r["count"], r["layout"], r["small"]),
                         ("26-27/", 9128, "FG0045", 292.0, 5, "FG Label", False))
        self.assertEqual(R.clean_request(req(doc="26-27/9128"))[0]["no"], 9128)
        self.assertEqual(R.clean_request(req(count=600))[0]["count"], 600)      # owner 2026-12-29: no upper limit
        self.assertEqual(R.clean_request(req(count=12000))[0]["count"], 12000)
        self.assertEqual(R.clean_request(req(what="slip", count=None, layout=None))[0]["what"], "slip")
        for bad in (dict(id="x"), dict(what="post"), dict(doc="9128"), dict(doc="FGRN-26-27/"), dict(code="1"),
                    dict(qty=0), dict(qty="x"), dict(device_id=""), dict(count=0), dict(count=-5), dict(count="x"),
                    dict(layout="Other")):
            self.assertIsNone(R.clean_request(req(**bad))[0], bad)
        self.assertIsNone(R.clean_request(None)[0])

    def test_age(self):
        import calendar
        at = calendar.timegm(time.strptime("2026-12-22T10:30:00", "%Y-%m-%dT%H:%M:%S"))
        self.assertIsNotNone(R.clean_request(req(), at + 60)[0])
        r, why = R.clean_request(req(), at + 31 * 60)
        self.assertIsNone(r)
        self.assertIn("30 minutes", why)
        self.assertIsNone(R.clean_request(req(at="soon"), at)[0])

    def test_print_count(self):
        self.assertEqual(R.print_count("Sticker_Small", 3, 292), 3)
        self.assertEqual(R.print_count("Small Label", 292, 292), 292)
        self.assertIsNone(R.print_count("FG Label", 292, 292))      # Barcode button: one label per pack
        self.assertEqual(R.print_count("FG Label", 5, 292), 5)      # fewer: typed in Print Qty

    def test_routed(self):
        conf = {DEV: {"big": {"printer": "SF-Landi-Label", "host": "100.77.208.84", "port": 9102}},
                "_route": {"queue_devices": ["q-dev"], "queue_all": False}}
        self.assertTrue(R.routed(conf, DEV, False))
        self.assertFalse(R.routed(conf, DEV, True))
        self.assertTrue(R.routed(conf, "q-dev", True))
        self.assertFalse(R.routed(conf, "other", False))
        self.assertFalse(R.routed(None, DEV, False))
        self.assertTrue(R.routed({"_route": {"queue_all": True}}, "any", True))

    def test_pending(self):
        a, b = req(id="a", at="2026-12-22T10:31:00Z"), req(id="b", at="2026-12-22T10:30:00Z")
        self.assertEqual(R.pending([a, b, req(id="c", status="done", at="2026-12-22T10:00:00Z")], 0)["id"], "b")
        self.assertIsNone(R.pending([req(status="failed")], 0))
        self.assertIsNone(R.pending([], 0))


class AnyLot(unittest.TestCase):
    def test_hand_entered_receipt_matched_by_item_and_qty(self):
        import fg_desktop as F
        line = {"Product Code": "FGO045", "BatchNo": "FN0045/22122601", "Qty": "292"}
        want = {"code": "FG0045", "lot": None, "any_lot": True, "qty": 292}
        self.assertIsNone(F.own_receipt_problem(line, want))
        self.assertIn("Qty", F.own_receipt_problem(dict(line, Qty="291"), want))
        self.assertIn("item", F.own_receipt_problem(dict(line, **{"Product Code": "FG0046"}), want))
        self.assertTrue(F.own_receipt_problem(dict(line, Qty=""), want))
        # without any_lot the lot is still required, as before
        self.assertTrue(F.own_receipt_problem(line, {"code": "FG0045", "lot": "FN0045/21122601", "qty": 292}))


class Stop(Exception):
    pass


class Frozen(Exception):
    pass


class FakePact:
    """Stand-ins for fg_desktop / desk_lib / pact_explore: a PACT that loads the receipt `load_s` seconds after the
    number is typed and is frozen (no window) from `freeze` seconds after typing until then."""
    Stop = Stop
    OPEN_YES = r"discard\s+changes|Load\s+Document"

    def __init__(self, load_s=0, freeze=None, start_frozen=0, shows=("9199", "Draft"), popup=None, never=False):
        self.t, self.typed_at, self.typed, self.log, self.formed = 0.0, None, 0, [], 0
        self.load_s, self.freeze, self.start_frozen, self.shows, self.popup, self.never = load_s, freeze, start_frozen, shows, popup, never
        self.clicked = []

    def clock(self):
        return self.t

    def sleep(self, s):
        self.t += s

    def frozen(self):
        if self.t < self.start_frozen:
            return True
        if self.typed_at is None or self.freeze is None:
            return False
        return self.freeze <= self.t - self.typed_at < self.load_s

    def pact_window(self):
        if self.frozen():
            raise Frozen("no PACT RevenU window")
        return self

    def set_focus(self):
        pass

    def doc_state_ocr(self, w):
        if self.frozen():
            raise Frozen()
        if self.typed_at is not None and not self.never and self.t - self.typed_at >= self.load_s:
            return {"no": "9181", "badge": "Posted"}
        return {"no": self.shows[0], "badge": self.shows[1]}

    def doc_state(self, w):   # PACT's own controls (only set in the 30 Dec FGRN 9404 test)
        if getattr(self, "uia_no", None) and self.typed_at is not None and self.t - self.typed_at >= self.load_s:
            return {"prefix": "26-27/", "no": self.uia_no, "badge": "Posted"}
        return {"prefix": "", "no": "", "badge": ""}

    def dialogs(self, w):
        if self.frozen():
            raise Frozen()
        return [self] if self.popup else []

    def rectangle(self):
        return (0, 0, 10, 10)

    def ocr_rect(self, r):
        return [{"text": self.popup}]

    def find_text(self, lines, pat):
        return {"x": 5, "y": 50, "w": 10} if "Yes" in (self.popup or "") else None

    def yes_on(self, D, x, lines, log, patient=False, sleep=None):   # the real one, on this stand-in
        import pact_explore
        return pact_explore.yes_on(D, x, lines, log, patient, sleep or self.sleep)

    def click(self, x, y):
        self.clicked.append((x, y))
        self.popup = None

    def reuse_fg_form_fast(self, w, log):
        self.formed += 1
        return True

    def by_id(self, w, aid, kind):
        return object()

    def open_by_number(self, w, D, vno, number, log, **kw):
        self.typed += 1
        self.typed_at = self.t
        self.t += 3
        if self.frozen():
            raise Frozen()
        return None

    def show(self, **kw):
        return R.show_receipt(self, self, self, 9181, self.log.append, clock=self.clock, sleep=self.sleep, **kw)


class ShowReceipt(unittest.TestCase):
    def test_is_loaded(self):
        self.assertTrue(R.is_loaded({"no": "9181", "badge": "Posted"}, 9181))
        self.assertTrue(R.is_loaded({"no": "9181", "badge": "Approved"}, "9181"))
        self.assertFalse(R.is_loaded({"no": "9181", "badge": "Draft"}, 9181))    # the typed number on the blank draft
        self.assertFalse(R.is_loaded({"no": "9181", "badge": ""}, 9181))
        self.assertFalse(R.is_loaded({"no": "9199", "badge": "Posted"}, 9181))
        self.assertFalse(R.is_loaded(None, 9181))

    def test_number_from_controls_when_ocr_misses_it(self):
        # 2026-12-30 FGRN 9404: [Posted] read, the number not (OCR read "26-27/" only) -> PACT's controls give it
        p = FakePact(load_s=4)
        p.never = True                 # OCR never shows the number ...
        p.shows = ("", "Posted")       # ... only the badge
        p.uia_no = "9181"              # PACT's Doc No box holds it
        self.assertIs(p.show(), p)
        self.assertTrue(any("PACT's controls show 26-27/9181" in l for l in p.log))
        q = FakePact(load_s=4)         # controls with another number: still not this receipt
        q.never, q.shows, q.uia_no = True, ("", "Posted"), "9199"
        with self.assertRaises(R.F.Stop if hasattr(R, "F") else Exception):
            q.show(wait=200)
        self.assertEqual(R.form_state(type("X", (), {"doc_state_ocr": lambda self, w: {"no": "9181", "badge": "Posted"}})(), None, print),
                         {"no": "9181", "badge": "Posted"})   # OCR read it: controls not asked

    def test_quick_load(self):
        p = FakePact(load_s=4)
        self.assertIs(p.show(), p)
        self.assertEqual((p.typed, p.formed), (1, 1))

    def test_frozen_three_minutes_after_load_document(self):
        # 23 Dec, FGRN 9181 / 9179: PACT gone for ~3 minutes after "Load Document? Yes"; the old run ended at ~90 s
        p = FakePact(load_s=185, freeze=2)
        self.assertIs(p.show(), p)
        self.assertEqual(p.typed, 1)                       # the number is NOT typed again while PACT is frozen
        self.assertTrue(any("not answering" in m for m in p.log))
        self.assertTrue(any("answers again" in m for m in p.log))
        self.assertGreater(p.t, 180)

    def test_frozen_at_the_start(self):
        p = FakePact(load_s=5, start_frozen=150)           # still frozen from the request before
        self.assertIs(p.show(), p)
        self.assertEqual(p.typed, 1)

    def test_already_on_the_form(self):
        p = FakePact(shows=("9181", "Posted"))
        self.assertIs(p.show(), p)
        self.assertEqual((p.typed, p.formed), (0, 0))      # no second load of the same receipt

    def test_gives_up(self):
        p = FakePact(load_s=10 ** 6, freeze=2)
        with self.assertRaises(Stop) as e:
            p.show()
        self.assertIn("within %d s" % R.OPEN_WAIT, str(e.exception))
        self.assertIn("nothing posted", str(e.exception))
        self.assertLess(p.t, R.OPEN_WAIT + 10)
        self.assertLess(R.OPEN_WAIT + 240, R.RUN_TIMEOUT)
        self.assertIn("too slow right now", str(e.exception))  # the sticker step still has time after the longest wait

    def test_number_typed_twice_at_most(self):
        p = FakePact(never=True)                           # PACT answers but never shows the receipt
        with self.assertRaises(Stop) as e:
            p.show()
        self.assertEqual(p.typed, 2)
        self.assertIn("not opened by its number", str(e.exception))

    def test_popup_before_anything(self):
        p = FakePact(popup="Something else?  Yes  No")
        with self.assertRaises(Stop) as e:
            p.show()
        self.assertEqual(p.typed, 0)
        self.assertIn("left for a person", str(e.exception))

    def test_late_question(self):
        p = FakePact(load_s=6)
        orig = p.open_by_number

        def slow(*a, **k):
            r = orig(*a, **k)
            p.popup = "Do you want Load Document?  Yes  No"   # asked after open_by_number stopped looking
            return r
        p.open_by_number = slow
        self.assertIs(p.show(), p)
        self.assertEqual((p.typed, len(p.clicked)), (1, 1))

    def test_other_question_left_open(self):
        p = FakePact(load_s=6)
        orig = p.open_by_number

        def odd(*a, **k):
            r = orig(*a, **k)
            p.popup = "Do you want to delete?  Yes  No"
            return r
        p.open_by_number = odd
        with self.assertRaises(Stop) as e:
            p.show()
        self.assertEqual(p.clicked, [])
        self.assertIn("left open", str(e.exception))


class COMError(Exception):
    pass


class ElementNotFoundError(Exception):
    pass


class Waits:
    """Stand-ins for a PACT that is frozen for `frozen` seconds of the clock, then answers."""
    Stop = Stop

    def __init__(self, frozen=0):
        self.t, self.frozen_until, self.logs, self.notes = 0.0, frozen, [], []

    def clock(self):
        return self.t

    def sleep(self, s):
        self.t += s

    def pact_window(self):
        if self.t < self.frozen_until:
            raise ElementNotFoundError("{'title_re': 'PACT RevenU.*'}")
        return "w%d" % self.t

    def dialogs(self, w):
        return []

    def P(self, total=600):
        return R.Patience(self, self, self.logs.append, total=total, clock=self.clock, sleep=self.sleep,
                          progress=self.notes.append)


class Waiting(unittest.TestCase):
    def test_busy_errors(self):
        self.assertTrue(R.is_busy_error(COMError(-2146233083)))           # 23 Dec, FGRN 9190: line-1 read
        self.assertTrue(R.is_busy_error(ElementNotFoundError("x")))
        self.assertFalse(R.is_busy_error(ValueError("x")))
        self.assertFalse(R.is_busy_error(KeyError("Qty")))

    def test_sticker_error_busy(self):
        for e in ("(-2146233083, None, (None, None, None, 0, None))", "{'title_re': 'PACT RevenU.*'}", "",
                  "PACT's Print window (FG Label) did not open", None):
            self.assertTrue(R.sticker_error_busy(e), e)
        for e in ("Print Qty cell for FGO1297 not read in PACT's Barcode window; closed, no sticker",
                  "our receipt (item X, lot Y, qty 3) not found at 9190: check its number in PACT"):
            self.assertFalse(R.sticker_error_busy(e), e)

    def test_wait_until_pact_answers(self):
        x = Waits(frozen=120)
        self.assertEqual(x.P().wait("reading line 1"), "w120")
        self.assertTrue(any("answers again" in m for m in x.logs))
        self.assertTrue(x.notes and "do not press Reprint" in x.notes[0])   # the page says why it takes long

    def test_budget_used_up(self):
        x = Waits(frozen=10 ** 6)
        with self.assertRaises(Stop) as e:
            x.P(total=300).wait("reading line 1")
        self.assertIn("too slow right now", str(e.exception))
        self.assertIn("reading line 1", str(e.exception))
        self.assertLess(x.t, 310)

    def test_budget_shared(self):
        x = Waits(frozen=250)
        P = x.P(total=300)
        P.wait("opening")
        x.frozen_until = x.t + 100                 # a second freeze: only ~50 s of the budget is left
        with self.assertRaises(Stop):
            P.wait("sticker")

    def test_run_again_after_freeze(self):
        x = Waits()
        calls = []

        def read(w):
            calls.append(w)
            if len(calls) == 1:
                x.frozen_until = x.t + 60
                raise COMError(-2146233083)
            return {"Qty": "63"}
        self.assertEqual(x.P().run("reading line 1", read, "w0"), {"Qty": "63"})
        self.assertEqual(len(calls), 2)
        self.assertNotEqual(calls[1], "w0")          # the window was found again after the freeze

    def test_real_error_not_retried(self):
        x = Waits()
        calls = []

        def read(w):
            calls.append(w)
            raise KeyError("Qty")
        with self.assertRaises(KeyError):
            x.P().run("reading line 1", read, "w0")
        self.assertEqual(len(calls), 1)


class StickerRetry(unittest.TestCase):
    def setUp(self):
        self.x = Waits()
        self.runs = []

    def F(self, results):
        x, runs = self.x, self.runs

        class F:
            Stop = Stop

            @staticmethod
            def pact_sticker(w, doc, out_dir, log, want=None):
                runs.append(w)
                r = results[min(len(runs), len(results)) - 1]
                for m in r.get("logs", []):
                    log(m)
                return dict(r["out"])
        return F

    def go(self, results):
        PX = type("PX", (), {"_close_window": staticmethod(lambda x, D, log: None)})
        return R.sticker_with_retry(self.F(results), self.x, PX, self.x.P(), "w0", "26-27/9190", ".", self.x.logs.append, {})

    def test_ok_first_time(self):
        st = self.go([{"out": {"ok": True, "printed_direct": True}}])
        self.assertTrue(st["ok"])
        self.assertEqual(len(self.runs), 1)

    def test_freeze_before_print_tried_again(self):
        st = self.go([{"out": {"ok": False, "error": "(-2146233083, None, (None, None, None, 0, None))"},
                       "logs": ["sticker: Qty cell clicked, Alt+Shift+L (FG Label, 3 sticker(s))"]},
                      {"out": {"ok": True, "printed_direct": True}}])
        self.assertTrue(st["ok"])
        self.assertEqual(len(self.runs), 2)

    def test_never_again_after_print_started(self):
        # PACT froze AFTER the Windows Print OK: a second run could print the stickers twice
        st = self.go([{"out": {"ok": False, "error": "(-2146233083, None, None)"},
                       "logs": ["Windows Print window: printer TSC-SMALL chosen and checked; OK pressed"]},
                      {"out": {"ok": True, "printed_direct": True}}])
        self.assertFalse(st.get("ok"))
        self.assertEqual(len(self.runs), 1)
        self.assertIn("Check the screen first", st["error"])

    def test_real_error_not_tried_again(self):
        st = self.go([{"out": {"ok": False, "error": "Print Qty cell for FGO1297 not read in PACT's Barcode window"}},
                      {"out": {"ok": True}}])
        self.assertFalse(st.get("ok"))
        self.assertEqual(len(self.runs), 1)

    def test_tries_limited(self):
        st = self.go([{"out": {"ok": False, "error": ""}}])
        self.assertFalse(st.get("ok"))
        self.assertEqual(len(self.runs), R.STICKER_TRIES)

    def test_times_fit(self):
        self.assertLessEqual(R.OPEN_WAIT, R.PACT_WAIT_TOTAL)
        self.assertGreaterEqual(R.RUN_TIMEOUT - R.PACT_WAIT_TOTAL, 400)   # left for the work itself


if __name__ == "__main__":
    unittest.main()
