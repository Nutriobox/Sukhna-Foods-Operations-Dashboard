import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fg_slip as S

MIS = "24cbff2b-5270-4c5c-91b2-4738b2671895"


class FakeW:
    def __init__(self, conf, device=MIS, sent=False):
        self.conf, self.device, self.sent, self.logs, self.posts = conf, device, sent, [], []

        class RA:
            pass
        RA.get_json = staticmethod(lambda path: self.conf)
        self.RA = RA

    def sb(self, method, path, body=None):
        if method == "GET" and path.startswith("fg_print_jobs"):
            return [{"device_id": self.device}]
        if method == "GET" and path.startswith("print_requests"):
            return [{"id": 1}] if self.sent else []
        self.posts.append((method, path, body))
        return []

    def log(self, m):
        self.logs.append(m)


class Slip(unittest.TestCase):
    def test_devices_and_ref(self):
        self.assertEqual(S.slip_devices({"_route": {"slip_devices": [MIS, " ", 5]}}), [MIS, "5"])
        self.assertEqual(S.slip_devices({"_route": {}}), [])
        self.assertEqual(S.slip_devices(None), [])
        self.assertEqual(S.slip_ref("DASH-FG-589"), "DASH-FG-589-SLIP")
        self.assertEqual(S.entry_of("DASH-FG-589"), 589)
        self.assertIsNone(S.entry_of("DASH-WIP-589"))

    def test_escpos(self):
        b = S.escpos([{"text": "Allsure", "bold": True, "center": True, "big": True}, {"text": "Qty : 2.000"}, "x"])
        self.assertTrue(b.startswith(b"\x1b@"))
        self.assertIn(b"\x1ba\x01\x1bE\x01\x1d!\x11Allsure\n", b)
        self.assertIn(b"\x1ba\x00\x1bE\x00\x1d!\x00Qty : 2.000\n", b)
        self.assertTrue(b.endswith(b"\x1dV\x42\x00"))
        self.assertIn(b"?", S.escpos([{"text": "caf\u00e9"}]))   # non-ASCII never breaks the slip

    def test_row(self):
        r = S.job_row(MIS, "DASH-FG-589", "_print/jobs/x.prn", 512)
        self.assertEqual((r["ref"], r["entry_id"], r["status"], r["bytes"]), ("DASH-FG-589-SLIP", None, "queued", 512))

    def test_off_unless_named(self):
        done = {"status": "done", "pact_doc": "26-27/9142"}
        S.slip_data = lambda e, timeout=30: self.fail("site asked while off")
        self.assertFalse(S.after_post(FakeW({"_route": {}}), "DASH-FG-589", done))
        self.assertFalse(S.after_post(FakeW({"_route": {"slip_devices": ["other"]}}), "DASH-FG-589", done))
        self.assertFalse(S.after_post(FakeW({"_route": {"slip_devices": [MIS]}}), "DASH-FG-589", {"status": "failed"}))
        self.assertFalse(S.after_post(FakeW({"_route": {"slip_devices": [MIS]}}, sent=True), "DASH-FG-589", done))

    def test_sends_once_when_named(self):
        done = {"status": "done", "pact_doc": "26-27/9142"}
        S.slip_data = lambda e, timeout=30: {"posted": True, "slip": [{"text": "Voucher No : FGRN-26-27/9142"}]}
        sent = []
        S.queue_slip = lambda W, ref, dev, lines: sent.append((ref, dev, lines)) or ("p", 10)
        w = FakeW({"_route": {"slip_devices": [MIS]}})
        self.assertTrue(S.after_post(w, "DASH-FG-589", done))
        self.assertEqual(sent[0][:2], ("DASH-FG-589", MIS))
        S.slip_data = lambda e, timeout=30: {"posted": False, "slip": [], "problems": ["no report"]}
        self.assertFalse(S.after_post(FakeW({"_route": {"slip_devices": [MIS]}}), "DASH-FG-590", done))


if __name__ == "__main__":
    unittest.main()
