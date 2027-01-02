// node --test tests/usage-monitor.test.mjs  (owner 2 Jan 2027: Live Usage Monitor on the Overview page, read-only)
import test from "node:test";
import assert from "node:assert/strict";
import * as M from "../src/lib/usage-monitor.ts";

const D = "2027-01-02";
const at = (hhmm, day = D) => new Date(Date.parse(`${day}T${hhmm}:00+05:30`)).toISOString();
const q = (o) => ({ ref: "DASH-FG-1", entry_id: 1, job_key: "A1", job_name: "Created by AI - ALOO TIKKI (125 GMS) 02-01-2027 1BATCH", batch: 1, qty: 10, pact_qty: null, status: "done", pact_doc: null, note: "", created_at: at("10:00"), finished_at: at("10:02"), ...o });
const base = (over = {}) => ({
  from: D, to: D,
  queues: { wip: [], fg: [], sp: [] },
  claimed: { wip: new Map(), fg: new Map(), sp: new Map() },
  receipts: { wip: [], fg: [], sp: [] },
  prints: [], devices: [{ id: "d-mis", name: "MIS Section" }, { id: "d-cold", name: "Cold Section" }, { id: "d-momo", name: "Momo Area" }],
  fgDevice: new Map(), otps: [], ...over,
});
const claim = (rows) => new Map(rows.filter((r) => r.pact_doc).map((r) => [M.docKey(r.pact_doc), r]));

test("voucher numbers match with or without prefix; job names give the product", () => {
  assert.equal(M.docKey("FGRN-26-27/9371"), "26-27/9371");
  assert.equal(M.docKey("26-27/9371"), "26-27/9371");
  assert.equal(M.productOf("Created by AI - VADA PAO (70 GMS/8 PCS PACK) 02-01-2027 10BATCH"), "VADA PAO (70 GMS/8 PCS PACK)");
  assert.equal(M.areaOf("MIS Screen WIP"), "MIS");
  assert.equal(M.areaOf("Cold Section Screen"), "Cold Section");
});

test("date range: today by default, at most 31 days, never reversed", () => {
  const now = Date.parse(`${D}T12:00:00+05:30`);
  assert.deepEqual(M.cleanRange(null, null, now), { from: D, to: D });
  assert.equal(M.cleanRange("2027-01-05", "2027-01-01", now), null);
  assert.equal(M.cleanRange("2026-11-01", "2027-01-02", now), null);
});

test("Dashboard vs Direct PACT: each voucher once, processing / failed shown but not counted, hand-entered = Direct", () => {
  const fg = [
    q({ ref: "DASH-FG-1", entry_id: 1, pact_doc: "26-27/100", pact_qty: 10 }),
    q({ ref: "DASH-FG-2", entry_id: 2, status: "processing", finished_at: null }),
    q({ ref: "DASH-FG-3", entry_id: 3, status: "failed", note: "Search shows 0 rows" }),
    q({ ref: "DASH-FG-4", entry_id: 4, pact_doc: "FGRN-26-27/103", note: "entered by hand in PACT as FGRN-26-27/103; not posted by the robot" }),
  ];
  const rec = [
    { module: "fg", doc: "FGRN-26-27/100", qty: 10, date: D, seen: at("10:03"), units: "Container", code: "FG1", product: "Aloo Tikki" },
    { module: "fg", doc: "FGRN-26-27/101", qty: 5, date: D, seen: at("11:00"), units: "Container", code: "FG2", product: "Samosa" },
    { module: "fg", doc: "FGRN-26-27/103", qty: 7, date: D, seen: at("12:00"), units: "Container", code: "FG3", product: "Dal" },
    { module: "fg", doc: "FGRN-26-27/099", qty: 7, date: "2027-01-01", seen: at("18:00", "2027-01-01"), units: "Container" },   // yesterday
  ];
  const r = M.build(base({ queues: { wip: [], fg, sp: [] }, claimed: { wip: new Map(), fg: claim(fg), sp: new Map() }, receipts: { wip: [], fg: rec, sp: [] } }));
  assert.deepEqual([r.comparison.fg.dashboard, r.comparison.fg.direct, r.comparison.fg.usage], [1, 2, 33.3]);   // 100 robot; 101 PACT; 103 linked = PACT
  assert.deepEqual([r.summary.processing, r.summary.failed], [1, 1]);
  const row100 = r.rows.find((x) => x.doc === "26-27/100");
  assert.deepEqual([row100.source, row100.status, row100.qty, row100.uom, row100.product, row100.code], ["Dashboard", "Successful", 10, "Container", "Aloo Tikki", "FG1"]);
  assert.equal(r.rows.filter((x) => M.docKey(x.doc) === "26-27/103").length, 1);                  // not twice
  assert.equal(r.rows.find((x) => x.doc === "FGRN-26-27/101").source, "Direct PACT");
});

test("missing source = unavailable (null), never 0", () => {
  const r = M.build(base({ receipts: { wip: null, fg: [], sp: [] } }));
  assert.equal(r.comparison.wip.direct, null);
  assert.equal(r.comparison.wip.usage, null);
  assert.equal(r.summary.dashboard, null);
  const p = M.build(base({ prints: null }));
  assert.equal(p.summary.stickers, null);
});

test("stickers from printed jobs (small = 2 a row, voucher reprints included), slips and screen", () => {
  const fg = [q({ ref: "DASH-FG-7", entry_id: 7, pact_doc: "26-27/200", pact_qty: 50 })];
  const prints = [
    { id: 1, ref: "DASH-FG-7", size: "small", status: "printed", device_id: "d-cold", created_at: at("10:05"), labels: 25 },
    { id: 2, ref: "FGRN-200", size: "big", status: "printed", device_id: "d-cold", created_at: at("11:00"), labels: 3 },
    { id: 3, ref: "DASH-FG-7", size: "big", status: "failed", device_id: "d-cold", created_at: at("10:04"), labels: 50 },
    { id: 4, ref: "FGRN-26-27/200-SLIP", size: "slip", status: "printed", device_id: "d-mis", created_at: at("11:05") },
    { id: 5, ref: "DASH-FG-8", size: "big", status: "printed", device_id: "d-cold", created_at: at("10:06"), labels: null },
  ];
  const r = M.build(base({ queues: { wip: [], fg, sp: [] }, claimed: { wip: new Map(), fg: claim(fg), sp: new Map() }, prints }));
  const row = r.rows.find((x) => x.ref === "DASH-FG-7");
  assert.deepEqual([row.stickers, row.slips, row.slip_qty, row.screen], [53, 1, 50, "Cold Section"]);
});

test("operator from existing records only, otherwise a dash; FG job slips read from their print note", () => {
  const fg = [q({ ref: "DASH-FG-9", entry_id: 9, pact_doc: "26-27/300", pact_qty: 4 }), q({ ref: "DASH-FG-10", entry_id: 10, pact_doc: "26-27/301", pact_qty: 4 })];
  const prints = [{ id: 9, ref: "FGJS-ALOOTIKKI-3-SLIP", size: "slip", status: "printed", device_id: "d-momo", created_at: at("13:00"), note: "FG job slip 3 (120 Container) asked on the FG page by Rahul" }];
  const r = M.build(base({ queues: { wip: [], fg, sp: [] }, claimed: { wip: new Map(), fg: claim(fg), sp: new Map() }, prints, otps: [{ ref: "DASH-FG-9", operator: "Arzoo", created_at: at("12:00") }] }));
  assert.equal(r.rows.find((x) => x.ref === "DASH-FG-9").operator, "Arzoo");
  assert.equal(r.rows.find((x) => x.ref === "DASH-FG-10").operator, "—");
  const js = r.rows.find((x) => x.kind === "job_slip");
  assert.deepEqual([js.slips, js.slip_qty, js.uom, js.operator, js.screen], [1, 120, "Container", "Rahul", "Momo Area"]);
  assert.equal(r.comparison.fg.dashboard, 2);                                                       // a job slip is not a transaction
});
