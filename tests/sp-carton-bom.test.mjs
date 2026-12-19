// node --test tests/sp-carton-bom.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as B from "../src/lib/sp-carton-bom.ts";

const H = ["Section", "Stage", "BOMCode", "BOM", "Product Code", "Product Name", "Unit", "Usage Qty", "Wastage", "Raw Qty", "OPQty", "BOMStatus"];
const bom = (code, name, out, outQty, ins, st = "Active") => [
  ...ins.map(([c, u, q]) => ["INPUT", "Stage 1", code, `${name}   (FP: x   Qty: 1   Units: Carton)`, c, c, u, q, 0, q, null, st]),
  ["OUTPUT", "Stage 1", code, `${name}   (FP: x   Qty: 1   Units: Carton)`, out, out, "Carton", 0, 0, null, outQty, st]];
const SABJI = bom("B000037", "ALOO SABJI - APNI MANDI (8 PKT/CARTON)", "FGO623", 1, [["FGO618", "Gms", 8000], ["RM0270", "Pcs", 2], ["RM0443", "Pcs", 1], ["RM0135", "Pcs", 0.05]]);
const JOB = "ALOO SABJI - APNI MANDI (8 PKT/CARTON) 15-12-2026 45 Carton Secondary";
const lot = (qty, o = {}) => ({ status: "one", note: "", fg_code: "FGO618", fg_name: "Aloo Sabji", fgrn: [], lots: [{ batch: "L", qty, units: "Gms", mfg: "", exp: "", warehouses: [] }], ...o });

test("cartons follow the FG stock in BOM proportion, with packing material", () => {
  const p = B.cartonPlan(JOB, lot(289000), B.cartonBoms([H, ...SABJI]), 43);
  assert.equal(p.status, "ok"); assert.equal(p.bom_code, "B000037");
  assert.equal(p.possible, 36); assert.equal(p.proposed, 36);
  assert.deepEqual(p.materials.map((m) => [m.code, m.qty]), [["RM0270", 72], ["RM0443", 36], ["RM0135", 1.8]]);
});
test("never more than the cartons still pending; pending not known -> what the stock allows", () => {
  const b = B.cartonBoms([H, ...SABJI]);
  assert.equal(B.cartonPlan(JOB, lot(289000), b, 10).proposed, 10);
  assert.equal(B.cartonPlan(JOB, lot(289000), b, -3).proposed, 0);
  assert.equal(B.cartonPlan(JOB, lot(289000), b, null).proposed, 36);
  assert.equal(B.cartonPlan(JOB, lot(7999), b, 5).possible, 0);
});
test("FG entry not passed -> no cartons proposed", () => {
  const p = B.cartonPlan(JOB, { status: "no_fg", note: "no FG receipt", fg_code: null, fg_name: null, fgrn: [], lots: [] }, B.cartonBoms([H, ...SABJI]), 43);
  assert.equal(p.status, "no_fg_entry"); assert.equal(p.proposed, null);
});
test("several pack BOMs of the same FG: the job's own name decides, otherwise nothing is guessed", () => {
  const two = B.cartonBoms([H, ...SABJI, ...bom("B9", "ALOO SABJI - APNI MANDI (12 PKT/CARTON)", "FGX", 1, [["FGO618", "Gms", 12000]])]);
  assert.equal(B.cartonPlan(JOB, lot(24000), two, 45).possible, 3);
  assert.equal(B.cartonPlan("ALOO SABJI 15-12-2026 45 Carton Secondary", lot(24000), two, 45).status, "many_boms");
});
test("inactive BOM, other units, several lots, output quantity above one", () => {
  assert.equal(B.cartonPlan(JOB, lot(1), B.cartonBoms([H, ...bom("B1", "X", "FGO623", 1, [["FGO618", "Gms", 1]], "Inactive")]), 1).status, "no_bom");
  assert.equal(B.cartonPlan(JOB, lot(1), B.cartonBoms([H, ...bom("B1", "X", "FGO623", 1, [["FGO618", "Kg", 8000]])]), 1).status, "unit_differs");
  assert.equal(B.cartonPlan(JOB, lot(1, { status: "many" }), B.cartonBoms([H, ...SABJI]), 1).status, "many_lots");
  assert.equal(B.cartonBoms([H, ...bom("B1", "X", "FGO623", 10, [["FGO618", "Gms", 80000]])])[0].inputs[0].qty, 8000);
  assert.equal(B.cartonBoms(null).length, 0);
});
test("a BOM with grams that cannot be a carton is flagged, not used", () => {
  const p = B.cartonPlan(JOB, lot(212000), B.cartonBoms([H, ...bom("B1", "X", "FGO623", 1, [["FGO618", "Gms", 42]])]), 36);
  assert.equal(p.status, "bom_check"); assert.equal(p.proposed, null);
});
