// Hyperpure ZHPUP27-00306126 (2027-01-01): as it was really read, and what has to come out of it.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(s.startsWith("./") && !/\.\w+$/.test(s) ? s + ".ts" : s, c), load: (u, c, next) => next(u, u.endsWith(".json") ? { ...c, importAttributes: { type: "json" } } : c) });
const { checkDates, itemOf } = await import("../src/lib/dateCheck.ts");
const { afterReread, borrowed, reread } = await import("../src/lib/billDates.ts");
const { byHsnAlone, wrongKind } = await import("../src/lib/knownUnits.ts");
const { hsnKey, otherKind } = await import("../src/lib/historyMatch.ts");
const { provenByLife, shelfLife } = await import("../src/lib/shelfLife.ts");
const { leftBefore } = await import("../src/lib/confirmedPicks.ts");
const { matchProduct, productByCode } = await import("../src/lib/pact.ts");

const read = [["1", "Amul Butter", "11/12/26", "11/12/27"], ["2", "Anandam Diced Pizza Cheese", "24/11/26", "23/11/27", 40], ["3", "Diced Pizza Cheese", "23/11/26", "22/11/27", 24], ["4", "Diced Pizza Cheese", "15/12/26", "14/12/27", 36]]
  .map(([no, item, mfg, exp, qty]) => ({ no, item, mfg, exp, hand: true, ...(qty ? { qty } : {}) }));
const three = [{ mfg: "2026-11-24", exp: "2027-11-23", qty: 40 }, { mfg: "2026-11-23", exp: "2027-11-22", qty: 24 }, { mfg: "2026-12-15", exp: "2027-12-14", qty: 36 }];
const items = (o = {}) => [
  { sno: "1", name: "Amul - Butter (Salted), 500 gm (Pack of 40) (Institutional Pack)", qty: 1, mfg: "2026-12-11", exp: "2027-12-11" },
  { sno: "2", name: "Anandam - Diced Pizza Cheese, 1 Kg", qty: 100, mfg: "2026-11-24", exp: "2027-11-23", batches: three.map((x) => ({ ...x })), ...o },
  { sno: "3", name: "Measuring Mug, 1 L", qty: 4, mfg: "2026-11-23", exp: "2027-11-22" },
  { sno: "4", name: "Steel Scale, 12 Inch (Pack of 10)", qty: 1, mfg: "2026-12-15", exp: "2027-12-14" }];

test("the product written beside a date counts more than the number of the store's own list", () => {
  const it = items(); checkDates(it, [read, read], "2027-01-01", "");
  assert.deepEqual(it[1].batches, three); assert.equal(it[1].mfgAsk, undefined);
  assert.deepEqual([it[2].mfg, it[2].exp, it[2].mfgAsk, it[3].mfg, it[3].exp, it[3].mfgAsk], ["", "", undefined, "", "", undefined]);
  assert.equal(itemOf({ no: "3", item: "Coriander" }, it), 2);   // a word that fits nothing: the number
  assert.equal(itemOf({ no: "3", item: "" }, it), 2);
});
test("batches only the two close readings found: taken when they add up to the line, else asked", () => {
  const a = items({ batches: undefined }); checkDates(a, [read, read], "2027-01-01", ""); assert.equal(a[1].batches.length, 3); assert.equal(a[1].mfgAsk, undefined);
  const b = items({ batches: undefined, qty: 99 }); checkDates(b, [read, read], "2027-01-01", ""); assert.equal(b[1].mfgAsk, "compare the batches");
  const other = read.map((x, i) => (i === 2 ? { ...x, mfg: "28/11/26" } : x)), c = items(); checkDates(c, [read, other], "2027-01-01", ""); assert.equal(c[1].mfgAsk, "compare the batches");
});
test("a bill saved with the wrong dates is put right by one more look at the photo", () => {
  const saved = items({ mfgAsk: "compare the batches", expAsk: "compare the batches" }), now = items(); checkDates(now, [read, read], "2027-01-01", "");
  assert.ok(reread(saved)); assert.ok(borrowed(saved, 2)); assert.ok(!borrowed(saved, 0));
  assert.deepEqual(afterReread(saved, 1, now[1]), { mfgAsk: undefined, expAsk: undefined });
  assert.equal(afterReread(saved, 2, now[2]).mfg, ""); assert.equal(afterReread(saved, 0, now[0]), null);
  assert.equal(afterReread(saved, 1, { ...now[1], batches: three.slice(0, 2) }), null);   // read differently: the question stays
});
test("the cheese is Hyperpure's only product under 04062000, at a price it always had", () => {
  const bought = [{ code: "RM0045", rate: 0.4155, rates: [0.4155, 0.383, 0.3675, 0.35], hsn: ["4062000"], unit: "Kg" }, { code: "RM0003", rate: 0.4972, rates: [0.4972, 0.52], hsn: ["4063000"] }, { code: "RM0091", rate: 9, rates: [9, 13], hsn: [] }];
  const go = (o, l = bought) => byHsnAlone({ name: "Anandam - Diced Pizza Cheese, 1 Kg", price: 365, hsn: "04062000", uom: "Pack", qty: 100, ...o }, l, productByCode, () => "Kg");
  assert.deepEqual(go({}), { code: "RM0045", unit: "Kg" });
  assert.equal(go({ price: 250 }), null); assert.equal(go({ hsn: "0406" }), null); assert.equal(go({ name: "Paneer" }), null);
  assert.equal(go({}, [...bought, { ...bought[0], code: "RM0003" }]), null);
  assert.equal(hsnKey("4062000"), "04062000"); assert.equal(hsnKey("392410"), "392410"); assert.equal(hsnKey("4811"), "4811");
  assert.ok(otherKind("90172010", ["19059090"])); assert.ok(!otherKind("90172010", [])); assert.ok(wrongKind("392410", "RM0045", bought));
});
test("a steel scale is never a tortilla, a mug never an egg", () => {
  for (const n of ["Steel Scale, 12 Inch (Pack of 10)", "Measuring Mug, 1 L"]) assert.equal(Math.round(matchProduct(n).score * 100), 0, n + " -> " + matchProduct(n).product.name);
});
test("lengths seen on its packs before prove a pair of dates", () => {
  const l = (n, k) => Array.from({ length: k }, () => ({ doc_date: "2026-12-15", mfg_date: "2026-11-01", exp_date: new Date(Date.parse("2026-11-01") + n * 864e5).toISOString().slice(0, 10) }));
  const life = shelfLife([...l(365, 5), ...l(181, 4), ...l(191, 1)]);
  assert.ok(provenByLife(life, "2026-12-11", "2027-12-11")); assert.ok(!provenByLife(life, "2026-12-11", "2027-11-11"));
});
test("left out before, left out again; never when it was once booked", () => {
  const b = (o) => ({ id: 1, invoice: "A1", vendor: "Hyperpure", items: [{ name: "Oil", uploaded: true, pactDocNo: "STI-1" }, { name: "Measuring Mug, 1 L", uploaded: true, skip: true, ...o }] }), me = { id: 2, vendor: "Hyperpure" }, s = (x) => x.vendor;
  assert.equal(leftBefore([b()], me, "MEASURING MUG 1 L", s), "A1"); assert.equal(leftBefore([b({ skip: undefined })], me, "Measuring Mug, 1 L", s), undefined);
});
