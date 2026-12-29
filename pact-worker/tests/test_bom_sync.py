# Offline tests for bom_sync.py (no PACT, no Supabase).  Run: python tests/test_bom_sync.py
import os, sys, json, unittest
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import bom_sync as bs


class T(unittest.TestCase):
    def setUp(self):
        self.calls = []
        bs.js.sb = lambda m, p, body=None, headers=None: self.calls.append((m, p, body)) or []

    def test_key_parity_with_node(self):
        with open(os.path.join(HERE, "bom_keys.json"), encoding="utf-8") as f:
            for name, key in json.load(f):
                self.assertEqual(bs.product_key(name), key, name)

    def test_wanted_keys(self):
        jobs = ["ORIGINAL CHICKEN MOMOS (32 GMS/500 GMS) 04-12-2026 5-batch.",
                "ORIGINAL CHICKEN MOMOS (32 GMS/500 GMS) 03-12-2026 2-batch",
                "BROWN RICE (10 PKT/BUNCH) 04-12-2026 Batch - 2",
                "DAL MAKHANI (8 PKT/BUNCH) 03-12-2026 1-batch", "", None]
        boms = ["BROWN RICE (10 PKT/BUNCH)"]
        now = 1_000_000.0
        self.assertEqual(bs.wanted_keys(jobs, boms, {}, now),
                         ["DAL MAKHANI(8 PKT/BUNCH)", "ORIGINAL CHICKEN MOMOS(32 GMS/500 GMS)"])
        tried = {"DAL MAKHANI(8 PKT/BUNCH)": now - 3600}           # tried 1 h ago: wait
        self.assertEqual(bs.wanted_keys(jobs, boms, tried, now, 20), ["ORIGINAL CHICKEN MOMOS(32 GMS/500 GMS)"])
        tried = {"DAL MAKHANI(8 PKT/BUNCH)": now - 21 * 3600}      # 21 h ago: try again
        self.assertEqual(len(bs.wanted_keys(jobs, boms, tried, now, 20)), 2)

    def test_apply_payload(self):
        keys = ["A(1 KG)", "B(1 KG)", "C(1 KG)", "D(1 KG)", "E(1 KG)"]   # E: not reached (BOM_MAX)
        payload = {"list": 1249,
                   "rows": [{"bom_code": "BOM1", "bom_name": "A (1 KG)", "ideal_qty": 10},
                            {"bom_code": "BOM9", "bom_name": "junk", "ideal_qty": 0}],
                   "no_wip": ["BOM2"], "no_wip_keys": ["B(1 KG)"], "missing": ["C(1 KG)"],
                   "failed": [{"code": "BOM4", "key": "D(1 KG)", "error": "timeout"}]}
        tried = {"A(1 KG)": 5.0}
        n, note = bs.apply_payload(payload, keys, tried, now=100.0)
        self.assertEqual(n, 1)
        (m, p, body), = self.calls
        self.assertEqual((m, p), ("POST", "pact_bom_ideal?on_conflict=bom_code"))
        self.assertEqual([r["bom_code"] for r in body], ["BOM1"])
        self.assertIn("synced_at", body[0])
        # saved -> forgotten; packing/missing -> wait; a failed read waits too (2026-12-29: the same few BOMs that time
        # out stopped every run after 3 in a row); not reached (BOM_MAX) -> retry next run
        self.assertEqual(tried, {"B(1 KG)": 100.0, "C(1 KG)": 100.0, "D(1 KG)": 100.0})
        self.assertIn("saved 1", note); self.assertIn("failed 1", note)

    def test_nothing_to_save_writes_nothing(self):
        bs.apply_payload({"rows": [], "missing": ["X"]}, ["X"], {}, now=1.0)
        self.assertEqual(self.calls, [])


class Daily(unittest.TestCase):
    """2026-12-29: a changed BOM in PACT reaches the dashboard within a day; a BOM that will not open does not block."""

    def test_old_row_is_read_again(self):
        import time, datetime
        now = time.time()
        iso = lambda h: datetime.datetime.fromtimestamp(now - h * 3600, datetime.timezone.utc).isoformat()
        jobs = ["SHAHI PANEER GRAVY - APNI MANDI (1 KG) 29-12-2026 1BATCH", "VADA PAO - APNI MANDI (70 GMS/8 PCS) 29-12-2026 6BATCH"]
        rows = [{"bom_name": "SHAHI PANEER GRAVY - APNI MANDI (1 KG)", "synced_at": iso(22 * 24)},
                {"bom_name": "VADA PAO - APNI MANDI (70 GMS/8 PCS)", "synced_at": iso(1)}]
        self.assertEqual(bs.wanted_keys(jobs, rows, {}, now=now), [bs.product_key(jobs[0])])
        self.assertEqual(bs.wanted_keys(jobs, [r["bom_name"] for r in rows], {}, now=now), [])   # names only: as before
        self.assertEqual(bs.wanted_keys(jobs, rows, {bs.product_key(jobs[0]): now - 60}, now=now), [])   # tried recently

    def test_failed_read_waits_but_skipped_ones_stay(self):
        bs.js.sb = lambda *a, **k: []
        tried = {}
        bs.apply_payload({"rows": [], "failed": [{"key": "A", "error": "page.waitForResponse: Timeout 30000ms"},
                                                 {"key": "B", "error": "skipped after 3 failures in a row"}]},
                         ["A", "B", "C"], tried, now=1000)
        self.assertEqual(sorted(tried), ["A"])


if __name__ == "__main__":
    unittest.main(verbosity=1)
