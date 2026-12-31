// node --experimental-strip-types --test tests/known-units.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(/^\.\/(confirmedPicks|historyMatch)$/.test(s) ? s + ".ts" : s, c) });
const { byPrice, fromEarlier, fromLines } = await import("../src/lib/knownUnits.ts");
const P = { RM0042: ["Milk (1 Ltr.)", "ML", "Lts", 1000], RM0043: ["Milk (Supreme)", "ML", "Ltr", 1000], RM0041: ["Milk (1 Ltr Tetra)", "ML", "Lts", 1000], RM0557: ["Coconut Milk Can", "Gms", "Can", 400], RM9: ["Musk Melon Seeds", "Gms", "Kg", 1000] };
const prod = (c) => P[c] && { name: P[c][0], code: c, levels: { L1: { u: P[c][1], s: 1 }, L2: { u: P[c][2], s: P[c][3] } } }, sup = (b) => b.vendor;
const V = "Anada Dairy", bill = (id, day, name, qty, l, uom = "Nos") => ({ id, vendor: V, dateFull: day, items: [{ name, uom, qty, uploaded: true, pactLines: [l] }] });
test("the bill's own voucher: product, unit and quantity", () => {
  assert.deepEqual(fromLines([{ code: "RM0043", uom: "ML", qty: 97200, baseQty: 97200 }], prod), { code: "RM0043", unit: "ML", qty: 97200 });
  assert.deepEqual(fromLines([{ code: "RM0043", unit: "Ltr", qty: 2, base: 2000 }, { code: "RM0043", unit: "ML", qty: 500, base: 500 }], prod), { code: "RM0043", unit: "ML", qty: 2500 });
  assert.equal(fromLines([{ code: "RM0043", unit: "Ltr", qty: 2 }, { code: "RM0042", unit: "Lts", qty: 1 }], prod), null); assert.equal(fromLines([], prod), null);
});
test("an earlier bill with the same wording gives product, unit and size; sizes that differ give the product only", () => {
  const me = { id: 9, vendor: V, dateFull: "20-Dec-2026" }, it = { name: "SUPREME MILK A2", uom: "Nos", qty: 200 }, ml = (q) => ({ code: "RM0043", unit: "ML", qty: q, base: q });
  const dec = bill(1, "10-Dec-2026", "Supreme Milk A2", 100, ml(46800));
  assert.deepEqual(fromEarlier([dec], me, it, prod, sup), { code: "RM0043", unit: "ML", qty: 93600 });
  assert.deepEqual(fromEarlier([dec, bill(2, "01-Oct-2026", "SUPREME MILK A2", 100, ml(45000))], me, it, prod, sup), { code: "RM0043" });
  assert.equal(fromEarlier([bill(2, "04-Jun-2026", "SUPREME MILK A2", 216, ml(97200))], me, it, prod, sup), null);   // too long ago
  assert.equal(fromEarlier([{ ...dec, vendor: "Other Dairy Farm" }], me, it, prod, sup), null); assert.equal(fromEarlier([dec], me, { ...it, uom: "Box" }, prod, sup), null);
  assert.equal(fromEarlier([bill(1, "10-Dec-2026", "Melon Seeds 5 Kg", 2, { code: "RM9", unit: "Gms", qty: 2, base: 2 }, "Count")], me, { name: "Melon Seeds 5 Kg", uom: "Count", qty: 3 }, prod, sup), null);   // 2 bags booked as 2 Gms
});
test("the supplier's product at exactly this price", () => {
  const b = [{ code: "RM0042", rate: 0.0545 }, { code: "RM0043", rate: 0.072 }, { code: "RM0041", rate: 0.07952 }];
  assert.deepEqual(byPrice({ name: "T20 MILK", price: 54.5 }, b, prod), { code: "RM0042", unit: "Lts" });
  assert.equal(byPrice({ name: "T20 MILK", price: 55 }, b, prod), null); assert.equal(byPrice({ name: "SUPREME MILK A2", price: 31 }, b, prod), null);
  assert.equal(byPrice({ name: "Paneer", price: 54.5 }, b, prod), null); assert.equal(byPrice({ name: "Milk", price: 54.5 }, [...b, { code: "RM0043", rate: 0.0545 }], prod), null);
});
test("the pack named on the bill, cut short, at exactly the supplier's price: curd in a matka", () => {
  const curd = { name: "Curd (Dahi)", code: "RM0024", levels: { L1: { u: "Gms", s: 1 }, L2: { u: "Kg", s: 1000 }, L3: { u: "Matka", s: 4500 } } }, ghee = { name: "Desi Ghee", code: "RM0184", levels: { L1: { u: "Gms", s: 1 }, L2: { u: "Tin", s: 4500 } } };
  const p = (c) => ({ RM0024: curd, RM0184: ghee })[c], b = [{ code: "RM0024", rate: 0.0577 }, { code: "RM0184", rate: 0.0577 }];
  assert.deepEqual(byPrice({ name: "skm mat", price: 260 }, b, p), { code: "RM0024", unit: "Matka" });
  assert.equal(byPrice({ name: "skm mat", price: 300 }, b, p), null); assert.equal(byPrice({ name: "skm", price: 260 }, b, p), null);
  assert.equal(byPrice({ name: "tin", price: 260 }, b, p), null);   // a plain pack name says nothing
});
const { byHsnPrice, usualPack } = await import("../src/lib/knownUnits.ts");
test("same supplier, same HSN, a price paid before: the product whatever its name", () => {
  const c = (code, name, l2, s) => ({ code, name, levels: { L1: { u: "Pcs", s: 1 }, L2: { u: l2, s } } }), all = { RM0427: c("RM0427", "Cutlery Pouches (1000 Pcs/Bag)", "Bag", 1000), RM0401: c("RM0401", "50ml Dip Bowl", "Carton", 5000), RM5019: c("RM5019", "Tissue Paper", "Carton", 1000) }, p = (x) => all[x];
  const b = [{ code: "RM0427", rate: 1.6, rates: [1.6, 1.9], hsn: ["4811"] }, { code: "RM0401", rate: 1.25, rates: [1.25, 1.32], hsn: ["3923"] }, { code: "RM5019", rate: 0, rates: [], hsn: ["4818"] }];
  assert.deepEqual(byHsnPrice({ price: 1.9, hsn: "4811", uom: "Pcs" }, b, p), { code: "RM0427", unit: "Pcs" });
  assert.equal(byHsnPrice({ price: 1.75, hsn: "4811", uom: "Pcs" }, b, p), null); assert.equal(byHsnPrice({ price: 1.9, hsn: "", uom: "Pcs" }, b, p), null); assert.equal(byHsnPrice({ price: 1.9, hsn: "4811", uom: "Kg" }, b, p), null);
  assert.equal(byHsnPrice({ price: 1.9, hsn: "4811", uom: "Pcs" }, [...b, { code: "RM5019", rate: 1.9, rates: [1.9], hsn: ["4811"] }], p), null);   // two fit: nobody guesses
  assert.equal(usualPack(all.RM0427, 20000, "Pcs", "Bag"), "Bag"); assert.equal(usualPack(all.RM0427, 20500, "Pcs", "Bag"), null); assert.equal(usualPack(all.RM0427, 20000, "Pcs"), null); assert.equal(usualPack(all.RM0427, 20, "Bag", "Bag"), null);
});
