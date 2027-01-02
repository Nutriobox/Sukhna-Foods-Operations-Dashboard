import test from "node:test"; import assert from "node:assert/strict";
import { fillCosts, unitLink, packSize } from "../src/lib/pactTally/recover.ts";
import { matcher } from "../src/lib/pactTally/automatch.ts";
const R = { costs: { "RM0504|rm0504/31102601": [3.65, "STI-26-27/2429"] }, units: { RM5036: ["Garbage Bag Big (Black-240 Lts)", ["Pcs", "Bunch", "5", "Bag", "25"]], RM5013: ["Duster", ["Pcs", "Pkt", "100", "Pkt", "10"]] } };
const line = (o) => ({ code: "RM0504", name: "500ml Plain Flat Bowl (50 Pcs/Pkt)", hsn: "", unit: "Pkt", qty: 2, baseQty: 100, rate: 0, amount: 0, cgst: 0, sgst: 0, igst: 0, cartons: 2, batches: 1, batchNos: ["RM0504/31102601"], split: [{ batch: "RM0504/31102601", qty: 2, amount: 0, tax: 0 }], ...o });
const inv = (lines, o = {}) => ({ documentId: "SOT-AF/26-27/1", register: "outward", lines, taxable: 10, total: 10, cgst: 0, sgst: 0, igst: 0, ...o });
test("a missing cost comes only from the purchase of the same product and batch", () => {
  const src = inv([line(), line({ code: "X", amount: 10 })]), a = fillCosts(src, R);
  assert.equal(a.inv.lines[0].amount, 365); assert.equal(a.inv.total, 375); assert.match(a.notes[0], /STI-26-27\/2429/); assert.equal(src.lines[0].amount, 0);
  for (const bad of [line({ code: "RM0505" }), line({ split: [{ batch: "RM0504/01112601", qty: 2, amount: 0, tax: 0 }] }), line({ split: [{ batch: "RM0504/31102601", qty: 1 }, { batch: "other", qty: 1 }] }), line({ split: [{ batch: "", qty: 2 }] }), line({ code: "" })]) assert.equal(fillCosts(inv([bad]), R).notes.length, 0);
  assert.equal(fillCosts(inv([line()], { register: "sales" }), R).notes.length, 0); assert.equal(fillCosts(inv([line()]), null).notes.length, 0);
  assert.equal(fillCosts(inv([line({ amount: 5, rate: 0.05 })]), R).inv.lines[0].amount, 5);
});
test("another unit only with PACT's own pack size, and only whole numbers", () => {
  const g = (o) => line({ code: "RM5036", name: "Garbage Bag Big (Black-240 Lts)", unit: "Pcs", qty: 10, baseQty: 10, ...o }), it = { name: "Garbage Bag Big (Black-240 Lts)", unit: "Bunch" };
  const u = unitLink([g()], it, R); assert.equal(u.basis, "base"); assert.equal(Math.round(10 * u.factor * 1e4) / 1e4, 2); assert.equal(u.pactUnit, "Pcs");
  assert.equal(unitLink([g({ qty: 7, baseQty: 7 })], it, R), null); assert.equal(unitLink([g(), g({ qty: 3, baseQty: 3 })], it, R), null);
  assert.equal(unitLink([g()], { ...it, unit: "Carton" }, R), null); assert.equal(unitLink([g({ baseQty: 20 })], it, R), null); assert.equal(unitLink([g({ code: "RM1" })], it, R), null); assert.equal(unitLink([g({ name: "Garbage Bag" })], it, R), null);
  assert.equal(packSize(R.units.RM5013[1], "pkt"), 0);   // two sizes for the same word: not certain
});
test("quotes do not make another item; a second item with the name does", () => {
  const m = matcher({ ledgers: [], items: [{ name: "7 Spoon Cornstarch (100 Pcs/Pkt)", unit: "pkt" }, { name: "Salt A", unit: "KG" }, { name: "Salt-A", unit: "bag" }] });
  assert.equal(m.item({ name: "7'' Spoon Cornstarch (100 Pcs/Pkt)", unit: "Pkt" })?.sure, true); assert.equal(m.item({ name: "6'' Spoon Cornstarch (100 Pcs/Pkt)", unit: "Pkt" })?.sure ?? false, false); assert.equal(m.named("Salt A"), null);
});
