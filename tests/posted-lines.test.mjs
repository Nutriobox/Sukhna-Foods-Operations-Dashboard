// node --experimental-strip-types --test tests/posted-lines.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(/^\.\/(historyMatch|billDates|packing)$/.test(s) ? s + ".ts" : s, c) });
const { linesOnItems, patchesFrom, postedRow, surelyThis } = await import("../src/lib/postedLines.ts");

const codeOf = (it) => it.pactCode || "";
const line = (code, name, uom, qty, baseQty, batch, mfg, exp) => ({ code, name, uom, qty, baseQty, batch, mfg, exp });
const pack = (l2, s2, l3, s3) => ({ units: ["Gms", l2, l3], levels: { L1: { u: "Gms", s: 1 }, L2: { u: l2, s: s2 }, L3: { u: l3, s: s3 } }, printLevel: "L3" });
// Bill 172, ZBSUP27-00337424 as PACT has it (STI-26-27/3028).
const V3028 = { docNo: "STI-26-27/3028", date: "2026-12-30", supplier: "Hyperpure", billNo: "ZBSUP27-00337424", lines: [
  line("RM0028", "Ginger", "Kg", 15, 15000, "RC0028/30122601", "2026-12-30", "2027-01-06"), line("RM5078", "Dal Urad Chilka", "Kg", 10, 10000, "RD0265/30122601", "2026-12-07", "2027-04-06")] };
const bill172 = () => [{ name: "Ginger (Mixed Size), 950 gm - 1050 gm", qty: 15, uom: "Count", pactCode: "RM0028", uploaded: false }, { name: "Tripti - Urad Chilka, 1 Kg (IP Pack)", qty: 10, uom: "Count", pactCode: "RM5078", uploaded: false }];

test("a posted bill never needs its unit again: Ginger, bought as 15 Count of no fixed size", () => {
  const { of, extra } = linesOnItems(bill172(), V3028.lines, codeOf);
  assert.equal(extra.length, 0);
  assert.deepEqual(postedRow(of[0], pack("Kg", 1000, "Crate (30kg)", 30000)), { product: "Ginger", ok: true, purchaseUnit: "Kg", purchaseQty: 15, pkgUom: "Crate (30kg)", pkgSize: "30000", l1: "Gms", labels: 1 });
  assert.equal(postedRow(of[1], pack("Kg", 1000, "Bag", 30000)).labels, 1);
});

test("a bill PACT has but the dashboard missed is brought up to date, once", () => {
  const items = bill172(), v = surelyThis("ZBSUP27-00337424", items, [V3028], codeOf, []);
  assert.equal(v, V3028);
  const p = patchesFrom(items, v, codeOf), after = items.map((it, i) => ({ ...it, ...p[i] }));
  assert.equal(after[0].uploaded, true); assert.equal(after[0].pactDocNo, "STI-26-27/3028");
  assert.equal(after[0].pactBatch, "RC0028/30122601"); assert.equal(after[0].pactExp, "06/01/2027");
  assert.deepEqual(patchesFrom(JSON.parse(JSON.stringify(after)), v, codeOf), {});
  assert.deepEqual(patchesFrom(after.map((x) => ({ ...x, pactLines: x.pactLines.map((l) => Object.fromEntries(Object.entries(l).reverse())) })), v, codeOf), {});   // the database turns the keys round
});

test("not marked as posted when it is not sure", () => {
  const items = bill172(), sure = (inv, vs, taken = [], its = items) => surelyThis(inv, its, vs, codeOf, taken);
  assert.equal(sure("ZBSUP27-00337425", [V3028]), null);                                   // another bill number
  assert.equal(sure("00337424", [V3028]), null);                                           // only its end
  assert.equal(sure("ZBSUP27-00337424", [V3028], ["STI-26-27/3028"]), null);               // another copy of the bill was posted as it
  assert.equal(sure("ZBSUP27-00337424", [{ ...V3028, gone: true }]), null);                // cancelled in PACT
  assert.equal(sure("ZBSUP27-00337424", [V3028, { ...V3028, docNo: "STI-26-27/3029" }]), null);   // two vouchers
  assert.equal(sure("ZBSUP27-00337424", [{ ...V3028, lines: V3028.lines.slice(1) }]), null);      // a product is missing
  // A product not picked yet: only when the bill and the voucher are the same line for line (bill 125042).
  assert.equal(sure("ZBSUP27-00337424", [V3028], [], [{ ...items[0], pactCode: "" }, items[1]]), V3028);
  assert.equal(sure("ZBSUP27-00337424", [V3028], [], [{ ...items[0], pactCode: "" }]), null);
  assert.equal(sure("ZBSUP27-00337424", [V3028], [], [{ ...items[0], pactCode: "", qty: 1 }, { ...items[1], pactCode: "", qty: 2 }]), null);
});

test("a voucher corrected in PACT wins: 1 Carton posted, 40 Pkt now (STI-26-27/3000)", () => {
  const items = [{ name: "Amul Butter", pactCode: "RM0001", uploaded: true, pactDocNo: "STI-26-27/3000", pactBatch: "RC0001/28122601", mfg: "2026-10-01", pactMfg: "11/11/2026", pactExp: "11/11/2027", pactLines: [{ code: "RM0001", name: "Butter", unit: "Carton", qty: 1, base: 20000, batch: "RC0001/28122601", mfg: "2026-11-11", exp: "2027-11-11" }] }];
  const p = patchesFrom(items, { docNo: "STI-26-27/3000", lines: [line("RM0001", "Butter", "Pkt", 40, 20000, "RC0001/28122601", "2026-11-11", "2027-11-11")] }, codeOf);
  assert.deepEqual(Object.keys(p[0]), ["pactLines"]);   // the bill's own dates are never touched
  assert.equal(p[0].pactLines[0].qty, 40);
});

test("split batches, the same product twice, and a line PACT does not have", () => {
  const sleeve = [line("RM0458", "Sleeve", "Pcs", 40000, 40000, "RP0071/25122601"), line("RM0458", "Sleeve", "Pcs", 20000, 20000, "RP0071/25122602")];
  const one = linesOnItems([{ name: "Sleeve", pactCode: "RM0458", pactBatch: "RP0071/25122601, RP0071/25122602" }], sleeve, codeOf);
  assert.equal(postedRow(one.of[0]).purchaseQty, 60000);
  assert.equal(linesOnItems([{ name: "Sleeve", pactCode: "RM0458" }], sleeve, codeOf).of[0].length, 2);
  const cab = [line("RM0029", "Green Cabbage", "Crate (25Kg)", 2, 50000, "RC0029/16122601"), line("RM0029", "Green Cabbage", "Kg", 50, 50000, "RC0029/16122602")];
  assert.deepEqual(linesOnItems([{ name: "a", pactCode: "RM0029" }, { name: "b", pactCode: "RM0029" }], cab, codeOf).of.map((l) => l[0].unit), ["Crate (25Kg)", "Kg"]);
  const lost = linesOnItems([{ name: "Ginger", pactCode: "RM0028" }, { name: "Salt", pactCode: "RM0318" }], V3028.lines.slice(0, 1), codeOf);
  assert.equal(lost.of[1], null);
  // No product saved on the only line: it can only be the voucher's only line (bill 53).
  assert.equal(linesOnItems([{ name: "Veeba White Cheese Dressing 1kg" }], [line("RM0332", "White Cheese Dressing", "Kg", 84, 84000, "x")], codeOf).of[0][0].code, "RM0332");
});
