// node --test tests/sp-fg-map.test.mjs   (Secondary: FG receipt of a carton job chosen by hand)
import test from "node:test";
import assert from "node:assert/strict";
import { candidates, cleanMap, mapKey, pickFor, rowOf } from "../src/lib/sp-fg-map.ts";
import { insideFgLot } from "../src/lib/sp-fg-lot.ts";

// real names of 26 / 27 Dec 2026 (DASH-SP-942, DASH-SP-944: "0 FG product(s) found")
const CARTON = "Created by AI - DAL DHABA - APNI MANDI (8 KG/CARTON) 26-12-2026 24-CARTON SECONDARY";
const FG = "Created by AI - DAL DHABA (1 KG) APNI MANDI 26-12-2026 2BATCH";
const rows = [
  { job_name: FG, batch_no: 1, product_code: "FGO835", product_name: "Dal Dhaba (1 Kg)", entries: [{ doc: "FGRN-26-27/9308", qty: 96 }] },
  { job_name: FG, batch_no: 2, product_code: "FGO835", product_name: "Dal Dhaba (1 Kg)", entries: [{ doc: "FGRN-26-27/9311", qty: 78 }] },
  { job_name: "DAL DHABA (1 KG) APNI MANDI 23-12-2026 Batch - 3", batch_no: 1, product_code: "FGO835", entries: [{ doc: "FGRN-26-27/9193", qty: 96 }] },
  { job_name: "Created by AI - MOONG DAL HALWA - APNI MANDI (1 KG) 26-12-2026 1BATCH", batch_no: 1, product_code: "FGO686", entries: [{ doc: "FGRN-26-27/9307", qty: 64 }] },
  { job_name: "Created by AI - RAJMA - APNI MANDI (1 KG) 26-12-2026 1BATCH", batch_no: 1, product_code: "FGO900", entries: [{ doc: "FGRN-26-27/9300", qty: 50 }] },
  { job_name: CARTON, batch_no: 1, product_code: "FG09999", entries: [{ doc: "SSP-1" }] },
];
const stock = [
  { batch: "FNO835/26122601", doc: "FGRN-26-27/9308", warehouse: "Ante cold room", code: "FGO835", name: "Dal Dhaba (1 Kg)", units: "Kgs", qty: 96, mfg: "2026-12-26", exp: "2027-12-25" },
  { batch: "FNO835/26122602", doc: "FGRN-26-27/9311", warehouse: "Ante cold room", code: "FGO835", name: "Dal Dhaba (1 Kg)", units: "Kgs", qty: 78, mfg: "2026-12-26", exp: "2027-12-25" },
];

test("the real case: nothing is found by the names, the hand pick finds PACT's own lot", () => {
  assert.equal(insideFgLot(CARTON, 1, rows, stock).status, "no_fg");
  const lot = insideFgLot(CARTON, 1, rows, stock, { fg_job: FG, fg_batch: 1 });
  assert.equal(lot.status, "one");
  assert.equal(lot.fg_code, "FGO835");
  assert.deepEqual(lot.fgrn, ["FGRN-26-27/9308"]);
  assert.equal(lot.lots[0].batch, "FNO835/26122601");
  assert.deepEqual(lot.manual, { fg_job: FG, fg_batch: 1 });
  assert.equal(insideFgLot(CARTON, 1, rows, stock, { fg_job: FG, fg_batch: 2 }).lots[0].batch, "FNO835/26122602");
});

test("a pick never makes a lot up", () => {
  assert.equal(insideFgLot(CARTON, 1, rows, [], { fg_job: FG, fg_batch: 1 }).status, "none");           // receipt known, no stock line
  assert.equal(insideFgLot(CARTON, 1, rows, stock, { fg_job: FG, fg_batch: 9 }).status, "no_fg");       // no such receipt
  assert.equal(insideFgLot(CARTON, 1, rows, stock, { fg_job: CARTON, fg_batch: 1 }).status, "no_fg");   // a carton job is never the FG
  assert.equal(insideFgLot(CARTON, 1, rows, stock, null).manual, undefined);
});

test("candidates: no carton jobs, same date first, closest name first", () => {
  const c = candidates(CARTON, 1, rows);
  assert.deepEqual(c.map((x) => [x.fg_job === FG ? "DAL DHABA 26" : x.fg_job.slice(0, 24), x.fg_batch]),
    [["DAL DHABA 26", 1], ["DAL DHABA 26", 2], ["Created by AI - MOONG DA", 1], ["DAL DHABA (1 KG) APNI MA", 1]]);
  assert.equal(c[0].product_code, "FGO835");
  assert.deepEqual(c[0].fgrn, ["FGRN-26-27/9308"]);
  assert.equal(c[0].qty, 96);
  assert.equal(c[3].same_date, false);
  assert.equal(c.some((x) => /CARTON/.test(x.fg_job) || /RAJMA/.test(x.fg_job)), false);
});

test("stored picks: keyed by carton job + batch, bad entries dropped", () => {
  const k = mapKey("  created by ai - dal  dhaba 26-12-2026 carton ", 1);
  assert.equal(k, "CREATED BY AI - DAL DHABA 26-12-2026 CARTON|1");
  const m = cleanMap({ [k]: { fg_job: " " + FG + " ", fg_batch: "2", at: "2026-12-28T10:00:00Z", by: "Cold Section" },
    "X|1": { fg_job: "", fg_batch: 1 }, "Y|1": { fg_job: CARTON, fg_batch: 1 }, "Z": { fg_job: FG, fg_batch: 1 }, "W|1": { fg_job: FG, fg_batch: 0 } });
  assert.deepEqual(Object.keys(m), [k]);
  assert.deepEqual(pickFor(m, "Created by AI - DAL DHABA 26-12-2026 CARTON", 1), { fg_job: FG, fg_batch: 2, at: "2026-12-28T10:00:00Z", by: "Cold Section" });
  assert.equal(pickFor(m, "Created by AI - DAL DHABA 26-12-2026 CARTON", 2), null);
  assert.deepEqual(cleanMap(null), {}); assert.deepEqual(cleanMap([1]), {});
  assert.equal(rowOf(rows, FG, 1).length, 1); assert.equal(rowOf(rows, CARTON, 1).length, 0); assert.equal(rowOf(rows, FG, 7).length, 0);
});
