// node --test tests/sp-carton-bom.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as B from "../src/lib/sp-carton-bom.ts";

const H = ["Section", "Stage", "BOMCode", "BOM", "Product Code", "Product Name", "Unit", "Usage Qty", "Wastage", "Raw Qty", "OPQty", "BOMStatus"];
const bom = (code, name, out, outQty, ins, st = "Active") => [
  ...ins.map(([c, u, q, n]) => ["INPUT", "Stage 1", code, `${name}   (FP: x   Qty: 1   Units: Carton)`, c, n || (c === "FGO618" ? "Aloo Sabji - Apni Mandi (1 Kg)" : c), u, q, 0, q, null, st]),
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
  assert.equal(B.cartonPlan(JOB, lot(1), B.cartonBoms([H, ...bom("B1", "X", "FGO623", 1, [["FGO618", "Container", 3, "No size in this name"]])]), 1).status, "unit_differs");
  assert.equal(B.cartonPlan(JOB, lot(1, { status: "many" }), B.cartonBoms([H, ...SABJI]), 1).status, "many_lots");
  assert.equal(B.cartonBoms([H, ...bom("B1", "X", "FGO623", 10, [["FGO618", "Gms", 80000]])])[0].inputs[0].qty, 8000);
  assert.equal(B.cartonBoms(null).length, 0);
});
test("a BOM PACT holds wrongly is flagged, not used", () => {
  const less = B.cartonPlan(JOB, lot(212000), B.cartonBoms([H, ...bom("B1", "X", "FGO623", 1, [["FGO618", "Gms", 42]])]), 36);
  assert.equal(less.status, "bom_check"); assert.equal(less.proposed, null);
  // "8 PKT" of 1 kg in the name, 24,000 Gms in the BOM (Mint Chutney B000178): used as on the PMR page, with a warning
  const name = B.cartonPlan(JOB, lot(106000), B.cartonBoms([H, ...bom("B1", "ALOO SABJI - APNI MANDI (8 PKT/CARTON)", "RMO907", 1, [["FGO618", "Gms", 24000]])]), 13);
  assert.equal(name.status, "ok"); assert.equal(name.possible, 4); assert.match(name.warn, /8 packs/);
  assert.equal(B.cartonPlan(JOB, lot(289000), B.cartonBoms([H, ...SABJI]), 43).warn, "");
  // "(150 GMS/750 /6 PKT)": 6 packs of 750 = 4,500, no warning
  const lal = B.cartonBoms([H, ...bom("B1", "LAL MIRCH PARANTHA (150 GMS/750 /6 PKT)", "FGX", 1, [["FGO618", "Gms", 4500, "Lal Mirch Parantha (150 Gms)"]])]);
  assert.equal(B.cartonPlan("LAL MIRCH PARANTHA (150 GMS/750 /6 PKT) 10-12-2026 115 carton secondry", lot(9000), lal, null).warn, "");
});
test("units as the PMR page: grams through the pack size in the FG name", () => {
  const H2 = (u, q, n) => B.cartonBoms([H, ...bom("B1", "CORN STICK (40 GMS/240 GMS/16 PACK)", "FG0149", 1, [["FG0148", u, q, n]])]);
  const corn = (qty, units = "Gms") => ({ status: "one", note: "", fg_code: "FG0148", fg_name: "Corn Stick (40 Gms/240 Gms)", fgrn: [], lots: [{ batch: "L", qty, units, mfg: "", exp: "", warehouses: [] }] });
  const N = "Corn Stick (40 Gms/240 Gms)", J = "CORN STICK (40 GMS/240 GMS/16 PACK) 18-12-2026 78-carton secondary";
  assert.equal(B.cartonPlan(J, corn(300000), H2("Container", 3840, N), null).possible, 78); // "3840 Container" = 3840 g
  assert.equal(B.cartonPlan(J, corn(300000), H2("Container", 16, N), null).possible, 78);   // 16 containers of 240 g
  assert.equal(B.cartonPlan(J, corn(1250, "Container"), H2("Gms", 3840, N), null).possible, 78); // stock counted in packs
  assert.equal(B.cartonPlan(J, corn(300, "Kg"), H2("Gms", 3840, N), null).possible, 78);
  assert.deepEqual(B.packSize("Hot Chocolate (260 ML*5 PKT)"), { qty: 260, base: "ml" });
  assert.equal(B.packsInName("X (330 GMS/1000 GMS/6 PACK) 18-12-2026 119-CARTON SECONDARY"), 6);
  assert.equal(B.packsInName("RAJMA - APNI MANDI (8 KG/CARTON)"), null);
});
test("a carton coded RM... and a two-stage BOM", () => {
  assert.equal(B.cartonBoms([H, ...bom("B1", "X", "RMO907", 1, [["FGO618", "Gms", 8000]])]).length, 1);
  const two = bom("B2", "X", "FGO623", 1, [["FGO618", "Gms", 8000]]); two[0][1] = "Stage 2";
  assert.equal(B.cartonBoms([H, ...two]).length, 0);
});
