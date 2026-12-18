// node --test tests/sp-fg-lot.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as L from "../src/lib/sp-fg-lot.ts";
import * as D from "../src/lib/sp-data.ts";

const HEAD = ["Batch Number", "Doc No", "Location", "Warehouse", "Doc Date", "Product Code", "Product Name", "Units", "Quantity", "Rate", "Value", "Exp. Date", "Mfg. Date"];
const bs = (...rows) => [HEAD, ...rows.map((r) => [r[0], r[1], "Factory", r[2], "2026-12-07T00:00:00", r[3], r[4] || "x", r[5] || "Gms", r[6], 0, 0, "2027-12-06T00:00:00", "2026-12-07T00:00:00"])];
const CARTON = "PANEER BHURJI SAMOSA APNI MANDI ( 300 GMS 12 CARTON) 25 CARTON SECONDRY 07-12-2026";
const FG = [
  { job_name: "PANEER BHURJI SAMOSA - APNI MANDI  07-12-2026 5-batch", batch_no: 1, product_code: "FGO840", product_name: "Paneer Bhurji Samosa - Apni Mandi (30 Gms)", entries: [{ doc: "FGRN-26-27/8366" }] },
  { job_name: "PANEER BHURJI SAMOSA - APNI MANDI  07-12-2026 5-batch", batch_no: 2, product_code: "FGO840", entries: [{ doc: "FGRN-26-27/8400" }] },
  { job_name: "PANEER BHURJI SAMOSA APNI MANDI 25 CARTON SECONDRY 07-12-2026", batch_no: 1, product_code: "FGO1233", entries: [{ doc: "X" }] },
  { job_name: "Created by AI - TOMATO CONCASSE (20 PKT/BUNCH) 07-12-2026 1BATCH", batch_no: 1, product_code: "FG0021", entries: [{ doc: "FGRN-26-27/8344" }] },
];

test("the inside FG lot of a carton job: same date, batch, first three words; stock per warehouse", () => {
  const stock = L.bsLines(bs(
    ["FNO840/07122601", "FGRN-26-27/8366", "Ante cold room warehouse", "FGO840", "Paneer", "Container.", 90000],
    ["FNO840/07122601", "DCV-26-27/9", "De-Canting Area", "FGO840", "Paneer", "Container.", 500],
    ["FNO840/07122601.", "SSP-26-27/1", "B2B Cold Room 1", "FGO1233", "carton", "Carton", 3],   // the carton, another product
    ["FNO840/08122601", "FGRN-26-27/8400", "Ante cold room warehouse", "FGO840", "Paneer", "Container.", 7],
  ));
  const r = L.insideFgLot(CARTON, 1, FG, stock);
  assert.equal(r.status, "one");
  assert.equal(r.fg_code, "FGO840");
  assert.deepEqual(r.fgrn, ["FGRN-26-27/8366"]);
  assert.equal(r.lots.length, 1);
  assert.equal(r.lots[0].batch, "FNO840/07122601");
  assert.equal(r.lots[0].qty, 90500);
  assert.deepEqual(r.lots[0].warehouses, [{ name: "Ante cold room warehouse", qty: 90000 }, { name: "De-Canting Area", qty: 500 }]);
  assert.equal(r.lots[0].exp, "2027-12-06");
  // batch 2 -> its own receipt's lot
  assert.equal(L.insideFgLot(CARTON, 2, FG, stock).lots[0].batch, "FNO840/08122601");
});

test("never guesses: several lots shown, none / no FG / several FG / no date said so", () => {
  const two = L.bsLines(bs(
    ["FNO840/07122601", "FGRN-26-27/8366", "Ante cold room warehouse", "FGO840", "", "", 10],
    ["FNO840/07122602", "FGRN-26-27/8366", "Ante cold room warehouse", "FGO840", "", "", 20],
  ));
  const m = L.insideFgLot(CARTON, 1, FG, two);
  assert.equal(m.status, "many");
  assert.deepEqual(m.lots.map((x) => x.batch), ["FNO840/07122601", "FNO840/07122602"]);
  assert.match(m.note, /nothing is guessed/);
  assert.equal(L.insideFgLot(CARTON, 1, FG, []).status, "none");
  assert.equal(L.insideFgLot(CARTON, 3, FG, two).status, "no_fg");
  assert.equal(L.insideFgLot("NO DATE 25 CARTON SECONDRY", 1, FG, two).status, "no_date");
  const twoFg = [...FG, { job_name: "PANEER BHURJI SAMOSA FRESH 07-12-2026", batch_no: 1, product_code: "FGO999", entries: [] }];
  assert.equal(L.insideFgLot(CARTON, 1, twoFg, two).status, "many_fg");
});

test("'Created by AI - ' FG jobs match by their own first words", () => {
  const stock = L.bsLines(bs(["FN0021/07122601", "FGRN-26-27/8344", "N.B Cold Room", "FG0021", "", "", 5]));
  const r = L.insideFgLot("TOMATO CONCASSE (20 PKT/BUNCH) 4 CARTON SECONDARY 07-12-2026", 1, FG, stock);
  assert.equal(r.status, "one");
  assert.equal(r.lots[0].batch, "FN0021/07122601");
});

test("bad stock data -> no lines; the page job carries sp_fg_lot only when given", () => {
  assert.deepEqual(L.bsLines(null), []);
  assert.deepEqual(L.bsLines([["a", "b"], [1, 2]]), []);
  const row = { job_code: "", job_name: CARTON, batch: "Batch 1", batch_no: 1, issued: true, product_code: null, product_name: null, unit: "Carton", ideal: 25, ideal_source: "", punched: 0, pending: 25, ssp: [] };
  assert.equal("sp_fg_lot" in D.toPageJob(row), false);
  assert.deepEqual(D.toPageJob(row, "A003770", { status: "none" }).sp_fg_lot, { status: "none" });
  const g = D.groupsFrom([{ production_date: "2026-12-07", data: [row] }], {}, (j, b) => ({ job: j, b }));
  assert.deepEqual(g[0].jobs[0].sp_fg_lot, { job: CARTON, b: 1 });
});
