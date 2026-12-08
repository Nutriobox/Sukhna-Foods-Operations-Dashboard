# -*- coding: utf-8 -*-
"""Offline tests for reports_sync.py: mapping and window replace, with Supabase stubbed.
No PACT, no network.  Run:  python3 -I -m unittest tests.test_reports_sync -v  (from pact-worker/)
"""
import os, sys, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
os.environ.setdefault("JOBS_SYNC_ENV", os.path.join(HERE, "no-such.env"))
os.environ.setdefault("JOBS_SYNC_LOG_DIR", os.path.join(HERE, "_logs"))

import reports_sync as rs
import jobs_sync as js

FG_ROW = {"job_name": "TBG 29-11-2026 2-batch", "batch_no": 1, "product_code": "FG0003", "product_name": "That Brown Girl",
          "qty": 83, "docs": 1, "last_doc_date": "2026-11-29", "entries": [{"doc": "FGRN-26-27/8132", "date": "2026-11-29", "qty": 83}]}


class Calls:
    def __init__(self, fail_on=None):
        self.calls, self.fail_on = [], fail_on

    def __call__(self, method, path, body=None, headers=None):
        if self.fail_on and self.fail_on in path:
            raise RuntimeError("boom")
        self.calls.append((method, path, body))
        return []


class ReportsSyncTest(unittest.TestCase):
    def setUp(self):
        self._sb = js.sb
        js.SB_URL, js.SB_KEY = "http://sb.invalid", "k"
        self.c = Calls()
        js.sb = self.c

    def tearDown(self):
        js.sb = self._sb

    def payload(self, **reports):
        return {"ok": True, "reports": reports, "blocked": []}

    def test_fg_upsert_then_delete_window(self):
        res = rs.apply_payload(self.payload(fg={"ok": True, "from": "2026-11-24", "to": "2026-12-03", "lines": 1, "rows": [FG_ROW]}), ("fg",))
        self.assertEqual(res["fg"][0], "ok")
        (m0, p0, _), (m1, p1, b1), (m2, p2, _) = self.c.calls
        self.assertEqual((m0, p0), ("GET", "pact_fg_receipts?select=entries&last_doc_date=gte.2026-11-24"))
        self.assertEqual(b1[0]["entries"][0]["seen"], b1[0]["synced_at"])   # new voucher: seen now
        self.assertEqual(m1, "POST")
        self.assertTrue(p1.startswith("pact_fg_receipts?on_conflict=job_name,batch_no,product_code"))
        self.assertEqual(b1[0]["qty"], 83)
        self.assertIn("synced_at", b1[0])
        self.assertEqual(m2, "DELETE")
        self.assertIn("last_doc_date=gte.2026-11-24", p2)
        self.assertIn("last_doc_date=lte.2026-12-03", p2)
        self.assertIn("synced_at=lt.", p2)

    def test_mat_return_upsert_then_delete_window(self):
        row = {"doc_no": "MRT-26-27/288", "doc_date": "2026-11-19", "product_code": "RM0132", "stage": "Stage 1",
               "product_name": "Caramel Color", "units": "Gms", "qty": 50, "value": 2.5, "unit_price": 0.05, "lines": 5,
               "lots": [{"lot": "RD0041/15042601", "qty": 50}], "batch_label": "Batch 2", "batch_no": 2,
               "bom": "WHOLE WHEAT CHICKEN MOMOS (32G/16 PCS)", "production_order": None, "warehouse": "De-Canting Area"}
        res = rs.apply_payload(self.payload(mat_return={"ok": True, "from": "2026-11-07", "to": "2026-12-08", "lines": 5, "rows": [row, dict(row, doc_no="")]}), ("mat_return",))
        self.assertEqual(res["mat_return"][0], "ok")
        (m1, p1, b1), (m2, p2, _) = self.c.calls
        self.assertTrue(p1.startswith("pact_material_returns?on_conflict=doc_no,product_code,stage"))
        self.assertEqual(len(b1), 1)
        self.assertEqual((b1[0]["qty"], b1[0]["lines"], b1[0]["bom"]), (50, 5, row["bom"]))
        self.assertEqual(m2, "DELETE")
        self.assertIn("doc_date=gte.2026-11-07", p2)
        self.assertIn("doc_date=lte.2026-12-08", p2)

    def test_mat_return_empty_window_is_ok_and_writes_nothing(self):
        res = rs.apply_payload(self.payload(mat_return={"ok": True, "from": "a", "to": "b", "rows": []}), ("mat_return",))
        self.assertEqual(res["mat_return"][0], "ok")
        self.assertEqual(self.c.calls, [])

    def test_empty_receipts_still_an_error(self):
        res = rs.apply_payload(self.payload(fg={"ok": True, "from": "a", "to": "b", "rows": []}), ("fg",))
        self.assertEqual(res["fg"][0], "error")

    def test_wip_key_includes_stage(self):
        r = dict(FG_ROW, product_code="WP0047", stage="Stage 1")
        rows = rs.map_receipts([r, dict(r, stage="Stage 2")], "wip", "t")
        self.assertEqual(len(rows), 2)
        rs.apply_payload(self.payload(wip={"ok": True, "from": "a", "to": "b", "rows": [r]}), ("wip",))
        self.assertIn("on_conflict=job_name,batch_no,stage,product_code", self.c.calls[1][1])

    def test_failed_or_empty_report_leaves_table_alone(self):
        res = rs.apply_payload(self.payload(
            fg={"ok": False, "error": "no data"},
            wip={"ok": True, "from": "a", "to": "b", "rows": []}), ("fg", "wip", "process_flow"))
        self.assertEqual([res[k][0] for k in ("fg", "wip", "process_flow")], ["error"] * 3)
        self.assertEqual(self.c.calls, [])

    def test_one_report_failing_does_not_stop_others(self):
        js.sb = Calls(fail_on="pact_wip_receipts")
        res = rs.apply_payload(self.payload(
            wip={"ok": True, "from": "a", "to": "b", "rows": [dict(FG_ROW, stage="Stage 1")]},
            fg={"ok": True, "from": "a", "to": "b", "rows": [FG_ROW]}), ("wip", "fg"))
        self.assertEqual(res["wip"][0], "error")
        self.assertEqual(res["fg"][0], "ok")

    def test_process_flow_mapping(self):
        rows = rs.map_process_flow([{"job_name": " J ", "batch": "Batch 2", "production_date": "2026-12-03", "issued": 1, "produced": 1, "lines": 4},
                                    {"job_name": "", "production_date": "2026-12-03"}], "t")
        self.assertEqual(rows, [{"job_name": "J", "batch": "Batch 2", "production_date": "2026-12-03",
                                 "issued": True, "produced": True, "lines": 4, "synced_at": "t"}])

    def test_process_flow_without_produced_column_still_syncs(self):
        calls = []
        def sb(method, path, body=None, headers=None):
            if method == "POST" and body and "produced" in body[0]:
                raise RuntimeError("HTTP 400: Could not find the 'produced' column of 'pact_process_flow_cache'")
            calls.append((method, path, body))
            return []
        js.sb = sb
        rows = rs.map_process_flow([{"job_name": "J", "batch": "Batch 1", "production_date": "2026-12-05", "issued": 1, "produced": 0}], "t")
        rs.replace_window("process_flow", rows, "2026-12-04", "2026-12-05", "t")
        self.assertEqual([c[0] for c in calls], ["POST", "DELETE"])
        self.assertNotIn("produced", calls[0][2][0])
        self.assertTrue(calls[0][2][0]["issued"])

    def test_sync_once_logs_each_report(self):
        res = rs.sync_once(("fg",), fetcher=lambda kinds: self.payload(fg={"ok": True, "from": "a", "to": "b", "rows": [FG_ROW]}))
        self.assertEqual(res["fg"][0], "ok")
        runs = [c for c in self.c.calls if c[1] == "pact_jobs_sync_runs"]
        self.assertEqual(len(runs), 1)
        self.assertEqual(runs[0][2][0]["status"], "ok")
        self.assertTrue(runs[0][2][0]["note"].startswith("report fg:"))

    def test_reader_crash_is_logged_not_raised(self):
        def boom(kinds):
            raise RuntimeError("login failed")
        res = rs.sync_once(("fg", "wip"), fetcher=boom)
        self.assertEqual({k: v[0] for k, v in res.items()}, {"fg": "error", "wip": "error"})

    def test_full_sync_marks_page_requests_done(self):
        rs.sync_once(rs.KINDS, fetcher=lambda kinds: self.payload(
            process_flow={"ok": True, "from": "a", "to": "b", "rows": [{"job_name": "J", "batch": "Batch 1", "production_date": "2026-12-03"}]},
            wip={"ok": True, "from": "a", "to": "b", "rows": [dict(FG_ROW, stage="Stage 1")]},
            fg={"ok": True, "from": "a", "to": "b", "rows": [FG_ROW]}))
        req = [c for c in self.c.calls if c[1].startswith("pact_sync_requests")]
        self.assertEqual(len(req), 1)
        self.assertEqual(req[0][0], "PATCH")
        self.assertIn("status=in.(queued,running)", req[0][1])
        self.assertEqual(req[0][2]["status"], "done")

    def test_partial_sync_does_not_close_requests(self):
        rs.sync_once(("fg",), fetcher=lambda kinds: self.payload(fg={"ok": True, "from": "a", "to": "b", "rows": [FG_ROW]}))
        self.assertFalse([c for c in self.c.calls if c[1].startswith("pact_sync_requests")])

    def test_pending_does_nothing_without_request(self):
        called = []
        self.assertIsNone(rs.run_pending(fetcher=lambda k: called.append(k)))
        self.assertEqual(called, [])

    def test_pending_runs_when_queued(self):
        class Q(Calls):
            def __call__(s2, method, path, body=None, headers=None):
                super().__call__(method, path, body, headers)
                return [{"id": 7, "requested_at": "x"}] if method == "GET" and path.startswith("pact_sync_requests") else []
        js.sb = q = Q()
        res = rs.run_pending(fetcher=lambda kinds: self.payload(fg={"ok": False, "error": "x"}))
        self.assertEqual(set(res), set(rs.KINDS))
        marks = [c for c in q.calls if c[0] == "PATCH" and c[1].startswith("pact_sync_requests")]
        self.assertEqual(marks[0][2]["status"], "running")
        self.assertEqual(marks[-1][2]["status"], "error")

    def test_date_files_uploaded_after_table_write(self):
        sent = []
        orig = rs.upload_date_files
        rs.upload_date_files = lambda files: sent.append(files) or len(files)
        try:
            res = rs.apply_payload(self.payload(process_flow={"ok": True, "from": "a", "to": "b", "files": {"2026-12-03": "/x.csv"},
                "rows": [{"job_name": "J", "batch": "Batch 1", "production_date": "2026-12-03"}]}), ("process_flow",))
        finally:
            rs.upload_date_files = orig
        self.assertEqual(sent, [{"2026-12-03": "/x.csv"}])
        self.assertIn("1 date file(s) saved", res["process_flow"][2])

    def test_seen_time_only_for_new_vouchers(self):
        class P(Calls):
            def __call__(s2, method, path, body=None, headers=None):
                super().__call__(method, path, body, headers)
                if method == "GET":
                    return [{"entries": [{"doc": "OLD-1"}, {"doc": "OLD-2", "seen": "t0"}]}]
                return []
        js.sb = P()
        rows = [{"entries": [{"doc": "OLD-1"}, {"doc": "OLD-2"}, {"doc": "NEW-3"}]}]
        rs.carry_seen("wip", rows, "2026-12-01", "t1")
        self.assertEqual([e.get("seen") for e in rows[0]["entries"]], [None, "t0", "t1"])

    def test_seen_skipped_when_prior_unreadable(self):
        js.sb = Calls(fail_on="pact_fg_receipts")
        rows = [{"entries": [{"doc": "X"}]}]
        rs.carry_seen("fg", rows, "2026-12-01", "t1")
        self.assertNotIn("seen", rows[0]["entries"][0])

    # ---- dry-store balance riding on the Process Flow read (owner 2026-12-08) ----
    def _pf(self, **extra):
        rep = {"ok": True, "from": "2026-12-03", "to": "2026-12-08", "lines": 3,
               "rows": [{"job_name": "J", "batch": "Batch 1", "production_date": "2026-12-07"}]}
        rep.update(extra)
        return rs.apply_payload(self.payload(process_flow=rep), ("process_flow",))

    def test_dry_rows_upserted_then_window_cleared(self):
        dry = [{"job_name": "J", "production_date": "2026-12-07", "batches": 2, "batches_produced": 2, "product_code": "RM0002",
                "product_name": "Salt", "units": "Gms", "issued": 1000, "used": 700, "excess": 100, "balance": 200,
                "produced": True, "status": "to_return", "issue_nos": ["SIP-1"], "production_nos": ["ITP-1"], "excess_nos": []}]
        res = self._pf(dry=dry)
        self.assertEqual(res["process_flow"][0], "ok")
        self.assertIn("dry store 1 item rows", res["process_flow"][2])
        dc = [c for c in self.c.calls if "pact_dry_store_balance" in c[1]]
        self.assertEqual([c[0] for c in dc], ["POST", "DELETE"])
        self.assertIn("on_conflict=job_name,product_code", dc[0][1])
        self.assertEqual(dc[0][2][0]["batches"], 2)
        self.assertEqual(dc[0][2][0]["last_production_date"], "2026-12-07")
        self.assertEqual(dc[0][2][0]["balance"], 200)
        self.assertEqual(dc[0][2][0]["status"], "to_return")
        self.assertIn("production_date=gte.2026-12-03", dc[1][1])
        self.assertIn("production_date=lte.2026-12-08", dc[1][1])

    def test_dry_table_missing_keeps_jobs_list_ok(self):
        self.c.fail_on = "pact_dry_store_balance"
        res = self._pf(dry=[{"job_name": "J", "production_date": "2026-12-07", "product_code": "RM1"}])
        self.assertEqual(res["process_flow"][0], "ok")
        self.assertIn("dry store NOT saved", res["process_flow"][2])
        self.assertTrue(any(c[1].startswith("pact_process_flow_cache?on_conflict") for c in self.c.calls))

    def test_dry_read_error_writes_nothing(self):
        res = self._pf(dry_error="needs the 36-column report")
        self.assertEqual(res["process_flow"][0], "ok")
        self.assertIn("dry store NOT read", res["process_flow"][2])
        self.assertFalse(any("pact_dry_store_balance" in c[1] for c in self.c.calls))

    def test_no_dry_key_no_dry_calls(self):
        self._pf()
        self.assertFalse(any("pact_dry_store_balance" in c[1] for c in self.c.calls))


if __name__ == "__main__":
    unittest.main()
