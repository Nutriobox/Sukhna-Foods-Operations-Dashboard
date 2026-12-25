// node --test tests/history-match.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { BILL_NAMES, aliasOf, billCore, keyOf, knownVendor, matchLines, sameBillNo, tokens } from "../src/lib/historyMatch.ts";
import { chargeGstRate } from "../src/lib/charges.ts";
import { reviewLines } from "../src/lib/autoReview.ts";
const { toDate } = createRequire(import.meta.url)("../scripts/import-stock-history.js");

const row = (vendor, code, name, hsn = null, extra = {}) =>
  ({ vendor_key: keyOf(vendor), product_code: code, name, hsn, n: 5, last_date: "2026-12-01", rate_min: null, rate_max: null, gst: null, ...extra });
const ROWS = [
  row("Dairy", "RM1", "Milk (1 Ltr.)"), row("Dairy", "RM2", "Milk (Supreme)"), row("Dairy", "RM3", "Curd (Dahi)"),
  row("Spice", "RM4", "Lime Seasoning Powder", "21039040"), row("Spice", "RM5", "Pine Apple Slice", "20082000", { gst: 18 }),
  row("Rice", "RM6", "Brown Rice", "10064000"), row("Rice", "RM7", "Staff Rice (30Kg)"),
];
const one = (vendor, name, more = {}) => matchLines(ROWS, keyOf(vendor), [{ name, ...more }], () => undefined)[0];

test("export dates: text is dd/mm/yyyy, numbers have day and month swapped", () => {
  assert.equal(toDate("29/04/2026"), "2026-04-29");
  assert.equal(toDate(46270), "2026-05-09"); // Excel shows 5 Sep 2026
  assert.equal(toDate(null), null);
});
test("Sedna's box of Diet Coke is known, a bottle or plain Coke is not", () => {
  assert.equal(aliasOf("Diet Coke - Cola Carbonated Soft Drink - box [24 can/box] [330 ml/can]", BILL_NAMES)?.code, "RM0131");
  for (const n of ["Diet Coke 1.25 L bottle", "Coke - box [24 can/box]"]) assert.equal(aliasOf(n, BILL_NAMES), undefined, n);
});
test("sizes become one token", () => {
  assert.deepEqual(tokens("Milk 1 Ltr."), tokens("MILK 1000 ML"));
});
test("a clear product is matched with its history", () => {
  const m = one("Spice", "Lime Seasoning 24*500g", { hsn: "21039040" });
  assert.equal(m.code, "RM4"); assert.equal(m.fromVendor, true); assert.equal(m.times, 5); assert.equal(m.hsn, "21039040");
});
test("split words, HSN and GST for blanks", () => {
  const m = one("Spice", "Fruit - Pineapple Slice, 840 gm");
  assert.equal(m.code, "RM5"); assert.equal(m.gst, 18);
});
test("near names of one vendor stay apart", () => {
  assert.equal(one("Dairy", "T20 MILK 1000 ML").code, "RM1");
  assert.equal(one("Dairy", "SUPREME MILK A2").code, "RM2");
});
test("unknown or unclear products go to review and are never auto-picked", () => {
  for (const name of ["Alidada Tibar Rice 30Kg", "DG Set Hire Charges", "", "1000 ML"]) {
    const m = one("Rice", name);
    assert.equal(m.status, "review", name); assert.equal(m.code, undefined);
  }
});
test("a vendor's own wording: longest alias wins, only for that vendor, unit comes along", () => {
  const al = [{ vendor: "Dairy", words: "farm drink", code: "RM1", unit: "Pkt" }, { vendor: "Dairy", words: "farm supreme drink", code: "RM2" }];
  const go = (v, name) => matchLines(ROWS, keyOf(v), [{ name }], () => undefined, al)[0];
  assert.equal(go("Dairy", "FARM DRINK PCS").code, "RM1"); assert.equal(go("Dairy", "FARM DRINK PCS").unit, "Pkt");
  assert.equal(go("Dairy", "FARM SUPREME DRINK").code, "RM2");
  assert.equal(go("Rice", "FARM DRINK").status, "review");
});
test("a word only one product has settles it, with the same vendor and HSN", () => {
  const rows = [row("Cafe", "P1", "Penne Pasta (10 Kg)", "19023010"), row("Cafe", "P2", "Spagheti Pasta (12 Kg)", "19023010"), ...ROWS];
  const go = (v, hsn) => matchLines(rows, keyOf(v), [{ name: "Vkl Spaghetti 500 Gm *20", hsn }], () => undefined)[0];
  assert.equal(go("Cafe", "19023010").code, "P2");
  assert.equal(go("Cafe", "").status, "review");
  assert.equal(go("Rice", "19023010").status, "review");
});
test("a model code settles a product PACT holds without an HSN", () => {
  const rows = [row("Om", "S1", "Suma D9 Cleaner", null), row("Om", "S2", "Suma Tablet", null), row("X", "S3", "Glass Cleaner", null), ...ROWS];
  const go = (name) => matchLines(rows, keyOf("Om"), [{ name, hsn: "34029099" }], () => undefined)[0];
  assert.equal(go("SUMA GRILL (D9) 1*5L").code, "S1");
  assert.equal(go("SUMA BAC (D10) 5L").status, "review");
});
test("the same bill number typed in different ways", () => {
  for (const n of ["D4170-2026-27", "d4170", "4170", "2026-27/04170"]) assert.equal(billCore(n), "4170");
  assert.equal(billCore("2026-27"), "");
  assert.equal(billCore("ZBSUP27-00125622"), "125622");
  assert.notEqual(billCore("4151"), billCore("4170"));
  assert.equal(billCore("UPN012627-022408"), "22408");
  assert.equal(billCore("123/345"), "");
  assert.equal(billCore("1021627IN/004220"), "");
});
const REVIEW_ROWS = [row("A", "C1", "Curd (Dahi)", null), row("B", "C2", "Paneer", null)];
const say = (...codes) => { let n = 0; return async () => JSON.stringify({ lines: [{ line: 1, code: codes[n++] }] }); };
test("automatic check: only used when both answers agree on a known product", async () => {
  const go = (ask) => reviewLines(ask, REVIEW_ROWS, "A", [{ name: "sk matka" }]);
  assert.deepEqual(await go(say("C1", "C1")), ["C1"]);
  assert.deepEqual(await go(say("C1", "C2")), [undefined]);
  assert.deepEqual(await go(say("ZZ", "ZZ")), [undefined]);
  assert.deepEqual(await go(async () => { throw new Error("down"); }), [undefined]);
});
test("vendor name one letter off is the same vendor, unless two fit", () => {
  const v = (...k) => k.map((vendor_key) => ({ vendor_key }));
  assert.equal(knownVendor(v("OMSOLUTION", "SSFOODS"), "OMSOLUTIONS"), "OMSOLUTION");
  assert.equal(knownVendor(v("OMSOLUTION", "OMSOLUTIONZ"), "OMSOLUTIONS"), "OMSOLUTIONS");
  assert.equal(knownVendor(v("SSFOODS"), "RSFOODS"), "RSFOODS");
});
test("a bill unit that means one piece is settled by the price paid before", () => {
  const holder = row("Sarva", "H1", "coffee cup holder (Corrugated box)", null, { rate_min: 7, rate_max: 7 });
  const lv = (c) => (c[0] === "H" ? { L1: { u: "pic", s: 1 }, L2: { u: "Bunch", s: 50 } } : undefined);
  const rows = [holder, row("Other", "P1", "Perforated Corrugated Box 400*300*170"), ...ROWS];
  const go = (price, qty = 5000, r = rows) => matchLines(r, "SARVA", [{ name: 'Corrugated Boxes 3 Ply,Size-3.375"', uom: "Box", qty, price }], lv)[0];
  assert.deepEqual([go(7).code, go(7).unit, go(7).pack], ["H1", "pic", "Bunch"]);
  assert.deepEqual([go(7, 2628).unit, go(7, 2628).pack], ["pic", "pic"]);
  assert.equal(go(12).status, "review");
  assert.equal(go(7, 5000, [...rows, { ...holder, product_code: "H2", name: "Corrugated tray" }]).status, "review");
});
test("GST on other charges comes from the part of the total nothing else explains", () => {
  assert.equal(chargeGstRate(300, 15), 5);
  assert.equal(chargeGstRate(300, 0), 0);
  assert.equal(chargeGstRate(300, 100), 0);
});
test("PACT holds only the last part of a long bill number", () => {
  assert.ok(sameBillNo("006869", "1020227IN/006869"));
  assert.ok(sameBillNo("D4170-2026-27", "4170"));
  assert.ok(!sameBillNo("1020227IN/006869", "1020227IN/004116"));
  assert.ok(!sameBillNo("123/345", "345"));
  assert.ok(!sameBillNo("", ""));
});
test("names with no word in common are noticed", async () => {
  const { shareWord } = await import("../src/lib/historyMatch.ts");
  assert.equal(shareWord("Measuring Mug, 1 L", "1 Boiled Egg"), false);
  assert.equal(shareWord("Oil 1 L", "Vinegar 1 L"), false);
  assert.equal(shareWord("Maggi - Coconut Milk Powder, 1 Kg", "Coconut Milk Powder"), true);
  assert.equal(shareWord("FRESH EGGS", "Egg (1 Crate)"), true);
});
