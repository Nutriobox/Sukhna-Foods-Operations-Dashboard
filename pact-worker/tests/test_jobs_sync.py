# -*- coding: utf-8 -*-
"""
Offline test for the PACT Jobs -> cache mapping. Runs read_jobs_from_pact()
against a FAKE PACT (tests/fake_pact.py) over real HTTP, plus direct unit checks
of the pure helpers. No real PACT, no network beyond 127.0.0.1, no Supabase.

Run:  python3 -I -m unittest -v   (from pact-worker/)
  or: python3 -I tests/test_jobs_sync.py
"""

import os, sys, json, urllib.request, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PKG  = os.path.dirname(HERE)                 # pact-worker/
sys.path.insert(0, PKG)
sys.path.insert(0, HERE)

import jobs_sync          # the module under test
import fake_pact          # the stand-in PACT


def _fake_fetcher(base_url):
    """A fetcher that POSTs to the fake PACT like the real summary call, and
    returns the parsed JSON payload for read_jobs_from_pact()."""
    def fetch():
        url = base_url + "/api/Common/GetCostCenterSummary"
        req = urllib.request.Request(
            url, data=json.dumps({"al": "test"}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read().decode("utf-8"))
    return fetch


class ParseDateTests(unittest.TestCase):
    def test_day_first_slash(self):
        self.assertEqual(jobs_sync._parse_pact_date("02/12/2026"), "2026-12-02")

    def test_day_first_dash(self):
        self.assertEqual(jobs_sync._parse_pact_date("02-12-2026"), "2026-12-02")

    def test_month_name_slash(self):
        # PACT's actual Jobs-list format, confirmed from a live read
        self.assertEqual(jobs_sync._parse_pact_date("02/Dec/2026"), "2026-12-02")
        self.assertEqual(jobs_sync._parse_pact_date("28/Nov/2026"), "2026-11-28")
        self.assertEqual(jobs_sync._parse_pact_date("02 Dec 2026"), "2026-12-02")

    def test_already_iso(self):
        self.assertEqual(jobs_sync._parse_pact_date("2026-12-02"), "2026-12-02")

    def test_two_digit_year(self):
        self.assertEqual(jobs_sync._parse_pact_date("02/12/26"), "2026-12-02")

    def test_blank_and_garbage(self):
        self.assertIsNone(jobs_sync._parse_pact_date(""))
        self.assertIsNone(jobs_sync._parse_pact_date(None))
        self.assertIsNone(jobs_sync._parse_pact_date("NA"))
        self.assertIsNone(jobs_sync._parse_pact_date("32/13/2026"))  # invalid day/month


class RowsFromPayloadTests(unittest.TestCase):
    def test_tables_shape(self):
        rows = jobs_sync._rows_from_payload({"Tables": [[{"a": 1}, {"b": 2}]]})
        self.assertEqual(len(rows), 2)

    def test_rows_shape(self):
        rows = jobs_sync._rows_from_payload({"rows": [{"a": 1}]})
        self.assertEqual(rows, [{"a": 1}])

    def test_empty(self):
        self.assertEqual(jobs_sync._rows_from_payload(None), [])
        self.assertEqual(jobs_sync._rows_from_payload({}), [])


class MapSummaryRowsTests(unittest.TestCase):
    def setUp(self):
        self.mapped = jobs_sync._map_summary_rows(fake_pact.SAMPLE_TABLE)
        self.by_code = {r["job_code"]: r for r in self.mapped}

    def test_excludes_group_and_blank_code(self):
        codes = [r["job_code"] for r in self.mapped]
        self.assertNotIn("02-12-2026", codes)        # group folder excluded
        self.assertFalse(any(c == "" for c in codes))  # blank-code row skipped

    def test_dedup_by_nodeid(self):
        # J-1001 appears twice in the source (same NodeID) -> once in output
        self.assertEqual(sum(1 for r in self.mapped if r["job_code"] == "J-1001"), 1)

    def test_expected_jobs_present(self):
        self.assertEqual(set(self.by_code), {"J-1001", "J-1002", "J-1003"})

    def test_date_parsed(self):
        self.assertEqual(self.by_code["J-1001"]["production_date"], "2026-12-02")
        self.assertEqual(self.by_code["J-1002"]["production_date"], "2026-12-02")

    def test_unparseable_date_is_none_not_crash(self):
        self.assertIsNone(self.by_code["J-1003"]["production_date"])

    def test_order_code_from_parent_group(self):
        # ParentNodeID 100 is the group whose Code is "02-12-2026"
        self.assertEqual(self.by_code["J-1001"]["order_code"], "02-12-2026")

    def test_name_mapped(self):
        self.assertEqual(self.by_code["J-1002"]["name"], "PANEER (5 KG)")


class EndToEndAgainstFakePactTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv, cls.base = fake_pact.start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def test_read_jobs_from_pact_over_http(self):
        rows = jobs_sync.read_jobs_from_pact(fetcher=_fake_fetcher(self.base))
        by_code = {r["job_code"]: r for r in rows}
        self.assertEqual(set(by_code), {"J-1001", "J-1002", "J-1003"})
        self.assertEqual(by_code["J-1001"]["production_date"], "2026-12-02")
        self.assertEqual(by_code["J-1001"]["order_code"], "02-12-2026")
        self.assertIsNone(by_code["J-1003"]["production_date"])
        # mapping shape is exactly what upsert_cache expects
        for r in rows:
            self.assertEqual(set(r), {"job_code", "name", "production_date", "order_code"})

    def test_failed_read_raises_not_empty(self):
        def boom():
            raise RuntimeError("reader blew up")
        with self.assertRaises(RuntimeError):
            jobs_sync.read_jobs_from_pact(fetcher=boom)


if __name__ == "__main__":
    unittest.main(verbosity=2)
