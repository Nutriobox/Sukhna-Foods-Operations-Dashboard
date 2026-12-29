import test from "node:test";
import assert from "node:assert/strict";
import * as B from "../src/lib/pactTally/books.ts";
import * as V from "../src/lib/pactTally/validate.ts";
const G = "06AAACO5022H1ZU"; let n = 0;
const book = (o = {}) => ({ g: "g" + ++n, d: "2026-11-23", t: "Sales", n: "AS/" + n, r: "", rd: "", p: "OM", gst: G, a: 105, o: 0, c: 0, doc: "", nr: "", i: [], l: [], ...o });
const it = (...q) => q.map((x, k) => ["T" + k, x, "Box", "1/Box", x]);
const src = (id, o = {}) => ({ id, side: "sales", kind: "Sales Invoice", date: "2026-11-23", party: "Om Sweets", gstin: G, ledger: "", bill: "", total: null, taxable: null, gst: null, items: [], ...o });
const its = (...q) => q.map((x, k) => ({ name: "P" + k, qty: x, unit: "pack" }));
const run = (d, b, s = {}) => B.compareBooks(d, b, s, { from: "2026-06-01", to: "2026-12-31", booksTo: "2026-12-26" }), at = (r, id) => r.rows.find((x) => x.id === id);

test("sales are matched by party and all quantities, whatever the order and the number", () => {
  const r = run([src("F1", { items: its(60, 50, 40) })], [book({ n: "JUN383", i: it(40, 60, 50) }), book({ i: it(40, 60, 51) })]);
  assert.equal(at(r, "F1").status, "matched"); assert.equal(at(r, "F1").tally[0].n, "JUN383"); assert.equal(r.left.length, 1);
});
test("two that could both be right are never chosen by the program; equal look-alikes on both sides are paired one to one", () => {
  const two = [book({ i: it(10, 20) }), book({ i: it(20, 10) })];
  assert.equal(at(run([src("F1", { items: its(10, 20) })], two), "F1").status, "possible");
  const r = run([src("F1", { items: its(10, 20) }), src("F2", { items: its(20, 10) })], two);
  assert.deepEqual(r.rows.map((x) => x.status), ["matched", "matched"]); assert.notEqual(r.rows[0].tally[0].g, r.rows[1].tally[0].g);
});
test("one voucher is never used for two documents, and another party's voucher is never used", () => {
  const r = run([src("F1", { total: 105 }), src("F2", { total: 105, date: "2026-11-24" })], [book()]); assert.equal(r.rows.filter((x) => x.status === "matched").length, 1); assert.equal(at(r, "F1").status, "matched");
  assert.equal(at(run([src("F1", { total: 105 })], [book({ p: "X", gst: "07AAAAA0000A1Z5" })]), "F1").status, "unmatched");
});
test("cancelled and optional vouchers are not entries", () => { const r = run([src("F1", { total: 105 })], [book({ c: 1 }), book({ o: 1 })]); assert.equal(at(r, "F1").status, "unmatched"); assert.equal(r.skipped, 2); });
test("an invoice split over Sales and Bill of Supply is found", () => { const r = run([src("F1", { items: its(60, 20, 5, 7) })], [book({ i: it(60, 20), nr: "S50" }), book({ t: "Bill of Supply", i: it(5, 7), nr: "S50" })]); assert.equal(at(r, "F1").status, "matched"); assert.equal(at(r, "F1").tally.length, 2); });
test("vendor bills: same number, zeros and the running number", () => {
  assert.equal(B.billKey("inv-0349"), B.billKey("INV349")); assert.equal(B.billTail("DDK/26-27/2215"), "2215"); assert.equal(B.billTail("2163/QHB/26-27"), "2163"); assert.equal(B.billTail("26-27/77"), "");
  const p = (id, bill, o = {}) => src(id, { side: "purchase", bill, ...o }), t = (r, o = {}) => book({ t: "Purchase", r, rd: "2026-11-23", ...o });
  assert.equal(at(run([p("S1", "2215")], [t("DDK/26-27/2215"), t("DDK/26-27/2216")]), "S1").how, "Same vendor, same running number of the bill, date within 7 days");
  assert.equal(at(run([p("S1", "2215")], [t("DDK/26-27/2215", { d: "2026-10-01", rd: "2026-10-01" })]), "S1").status, "unmatched");
  assert.equal(at(run([p("S1", "A1")], [t("A1"), t("A1")]), "S1").status, "possible");
  const g = run([p("S1", "A1", { taxable: 60, items: its(6) }), p("S2", "A1", { taxable: 40, items: its(4) })], [t("A1", { a: 100, i: it(6, 4).map((x) => [x[0], x[1], "Box", "", x[1] * 10]) })]);
  assert.deepEqual(g.rows.map((x) => [x.status, x.amountDiff, x.qtyDiff]), [["matched", false, false], ["matched", false, false]]);
});
test("a similar party name can only make a possible pair, until the party is linked", () => {
  const b = [book({ t: "Purchase", p: "Om Solutions", gst: "", r: "D1403" })], d = { side: "purchase", party: "Om Solution", gstin: "", bill: "D1403" };
  const r = run([src("S1", { ...d, hint: "Om Solutions" })], b); assert.equal(at(r, "S1").status, "possible"); assert.match(at(r, "S1").how, /only similar/); assert.equal(at(run([src("S1", { ...d, ledger: "Om Solutions" })], b), "S1").status, "matched");
});
test("differences are written down; other units are not called a difference", () => {
  const a = at(run([src("S1", { side: "purchase", bill: "B77", taxable: 100, gst: 5, total: 105, items: its(10) })], [book({ t: "Purchase", r: "B77", a: 94.5, i: [["T", 9, "Box", "", 90]], l: [["IGST INPUT", 4.5]] })]), "S1");
  assert.ok(a.amountDiff && a.qtyDiff && !a.unitDiff); assert.match(a.diff.join(), /₹100\.00.*₹90\.00/);
  const u = at(run([src("S1", { side: "purchase", bill: "B77", items: [{ name: "Milk", qty: 56160, unit: "ML" }] })], [book({ t: "Purchase", r: "B77", i: [["Milk", 144, "litre", "", 1]] })]), "S1"); assert.ok(u.unitDiff && !u.qtyDiff);
});
test("a person's decision comes first", () => {
  const b = [book({ i: it(1, 2) }), book({ i: it(8, 9) })];
  const r = run([src("F1", { items: its(1, 2) })], b, { "pair:F1": { guids: [b[1].g], by: "a@b" } }); assert.equal(at(r, "F1").tally[0].g, b[1].g); assert.equal(at(r, "F1").by, "a@b");
  assert.equal(at(run([src("F1", { items: its(1, 2) })], b, { "pair:F1": { none: true, by: "a@b" } }), "F1").status, "unmatched");
});
test("numbers used twice are listed", () => { const d = B.duplicates([], [book({ n: "X1" }), book({ n: "X1" }), book({ t: "Purchase", r: "9", n: "1" }), book({ t: "Purchase", r: "77", n: "2" }), book({ t: "Purchase", r: "77", n: "3" })]); assert.equal(d.length, 2); });
test("posting stops when the invoice is, or may be, in the hand-filled books", () => {
  const stop = (d, b, s) => { const r = run([d], b, s); return B.bookStop(d, r.rows[0], b, r.used); };
  assert.match(stop(src("F1", { total: 105 }), [book()]), /^Already in Tally as Sales/); assert.match(stop(src("F1", { total: 900, taxable: 900 }), [book()]), /match no PACT invoice/);
  assert.equal(stop(src("F1", { total: 900 }), [book()], { "pair:F1": { none: true, by: "a" } }), ""); assert.equal(stop(src("F1", { total: 900 }), []), ""); assert.match(B.bookStop(src("F1"), undefined, [], new Map()), /not been compared/);
});
test("the checks use it: in Tally by hand = in Tally; not compared = blocked; the TEST company is as before", () => {
  const inv = V.toInvoice({ voucher_no: "FSIV-AF/26-27/900", received_at: "", token_ok: true, raw: { voucher_no: "FSIV-AF/26-27/900", voucher_date: "2026-12-07", party: { code: "1", name: "OM" }, items: [{ code: "F", name: "M", qty: 1, unit_name: "Box", base_qty: 1, rate: 5, amount: 5 }] } });
  const c = { companyState: "09", dest: { name: "Allsure PACT Import", guid: "g" }, vouchers: [], vouchersFrom: "2026-12-01", vouchersTo: "2026-12-31", posted: null, masters: null, settings: {} }, has = (r) => r.issues.some((x) => x.code === "books");
  assert.equal(has(V.check(inv, c)), false); assert.ok(has(V.check(inv, { ...c, book: new Map() }))); assert.equal(has(V.check(inv, { ...c, book: new Map([[inv.documentId, { stop: "" }]]) })), false);
  const r = V.check(inv, { ...c, book: new Map([[inv.documentId, { stop: "", in: { type: "Sales", number: "NOV259", date: "2026-12-07", amount: 5, party: "OM", guid: "x", how: "Same" } }]]) }); assert.equal(r.status, "in_tally"); assert.equal(r.voucher, null); assert.equal(r.inTally.number, "NOV259");
});
test("evidence for products comes only from matched pairs with a quantity that occurs once", () => {
  const d = [src("F1", { items: its(60, 50) }), src("F2", { items: its(30, 30), date: "2026-11-10" })], b = [book({ i: it(60, 50) }), book({ i: it(30, 30), d: "2026-11-10" })], r = run(d, b), e = B.evidence(d, r.rows, b);
  assert.deepEqual(e.items.get("p0"), { tally: "T0", same: 1, of: 1 }); assert.equal(e.items.get("p1").of, 1);
});
test("a PACT number on an optional voucher counts as in Tally, and a regular twin is pointed out", () => {
  const r = run([src("F1", { total: 100 })], [book({ o: 1, doc: "F1", a: 100 }), book({ n: "NOV380", a: 104 })]); assert.equal(at(r, "F1").status, "matched"); assert.match(at(r, "F1").how, /optional/); assert.match(at(r, "F1").diff[0], /NOV380.*entered twice/);
});
