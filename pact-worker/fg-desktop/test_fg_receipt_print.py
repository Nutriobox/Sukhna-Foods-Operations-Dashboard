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
        self.assertEqual(R.clean_request(req(what="slip", count=None, layout=None))[0]["what"], "slip")
        for bad in (dict(id="x"), dict(what="post"), dict(doc="9128"), dict(doc="FGRN-26-27/"), dict(code="1"),
                    dict(qty=0), dict(qty="x"), dict(device_id=""), dict(count=0), dict(count=501), dict(count="x"),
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


if __name__ == "__main__":
    unittest.main()
