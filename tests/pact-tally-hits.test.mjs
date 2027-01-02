// node --test tests/pact-tally-hits.test.mjs    Many PACT messages, one document; and when it is finished.
import test from "node:test";
import assert from "node:assert/strict";
import { calm, contentText, finalFlag, fold, need, outwardFinal, salesFinal, settle, sign, unsign } from "../src/lib/pactTally/hits.ts";
const I = (name, qty = 1, o = {}) => ({ name, code: "C" + name, batch_no: "b1", qty, unit_name: "Box", base_qty: qty * 100, amount: qty * 10, ...o }), D = (...items) => ({ voucher_no: "FSIV-AF/26-27/1", voucher_date: "2026-12-31", party: { code: "9", name: "OM" }, items });
const run = (...hits) => hits.reduce((f, h) => fold(f, h), null), names = (raw) => raw.items.map((x) => x.name).join();
const momos = I("Momos"), pasta = I("Pasta"), pizza = I("Pizza");

test("cumulative: Momos, Momos + Pasta, Momos + Pasta + Pizza -> the last one", () => {
  const f = run(D(momos), D(momos, pasta), D(momos, pasta, pizza)); assert.deepEqual([names(f.raw), f.mode, f.doubt], ["Momos,Pasta,Pizza", "cumulative", ""]);
});
test("the same message twice changes nothing; a new price on the same lines is taken", () => {
  let f = run(D(momos), D(momos, pasta), D(momos, pasta)); assert.equal(f.kind, "repeat"); assert.equal(f.raw.items.length, 2);
  f = fold(f, D({ ...momos, amount: 99 }, pasta)); assert.equal(f.kind, "repeat"); assert.equal(f.raw.items[0].amount, 99);
});
test("two equal cartons are two lines, not a repeat", () => { assert.equal(run(D(momos), D(momos, momos)).raw.items.length, 2); });
test("late: 1, 3, 2 -> PACT's list says 3 lines, the full copy counts; without the list nobody guesses", () => {
  const f = run(D(momos), D(momos, pasta, pizza), D(momos, pasta)); assert.equal(f.doubt, "removed"); assert.equal(settle(f, null).sure, false); assert.equal(settle(f, 3).raw.items.length, 3); assert.equal(settle(f, 3).sure, true);
  assert.equal(settle(f, 2).raw.items.length, 2, "a line really removed"); assert.equal(settle(f, 7).sure, false); assert.equal(fold(f, D(momos, pasta, pizza, I("Soup"))).doubt, "");
});
test("single items: joined, but only sure when PACT's list has as many lines; an item sent again is not added twice", () => {
  let f = run(D(momos), D(pasta), D(pizza)); assert.deepEqual([names(f.raw), f.mode], ["Momos,Pasta,Pizza", "items"]); assert.equal(settle(f, null).sure, false); assert.equal(settle(f, 3).sure, true);
  f = fold(f, D(pasta)); assert.equal(f.raw.items.length, 3); f = fold(f, D(momos, pasta, pizza)); assert.equal(f.raw.items.length, 3);
});
const inv = { id: "FSIV-AF/26-27/10", branch: "AF", fy: "26-27", code: "9", name: "OM", at: "2026-12-31T10:00:00Z" }, O = (no, ...i) => ({ no, code: "9", name: "OM", need: need(D(...i)), at: "2026-12-31T08:00:00Z" }), other = (id, o = {}) => ({ id: "FSIV-AF/26-27/" + id, branch: "AF", fy: "26-27", code: "1", name: "Z", sig: "", first: "2026-12-31T11:00:00Z", ...o });
test("finished = all goods of a sales order; every half-scanned copy stays open", () => {
  const orders = [O("SO1", momos, pasta, pizza)];
  assert.equal(salesFinal(inv, D(momos), orders, []).final, false); assert.match(salesFinal(inv, D(momos, pasta), orders, []).why, /SO1 still has more/);
  const f = salesFinal(inv, D(momos, pasta, pizza), orders, []); assert.equal(f.final, true); assert.match(f.how, /SO1/);
  assert.equal(salesFinal(inv, D(momos, momos, pasta, pizza), orders, []).final, false, "more than ordered"); assert.equal(salesFinal(inv, D(momos, pasta, pizza), [{ ...orders[0], code: "8" }], []).final, false, "another customer"); assert.match(salesFinal(inv, D(momos), [], []).why, /cannot be confirmed/);
  for (const at of ["2026-12-31T10:30:00Z", "2026-10-01T00:00:00Z"]) assert.equal(salesFinal(inv, D(momos, pasta, pizza), [{ ...orders[0], at }], []).final, false, "an order that came later, or months before, proves nothing");
});
test("equal to a small order but maybe the start of a bigger one: waits until PACT has started the next invoice", () => {
  const orders = [O("SO1", momos), O("SO2", momos, pasta)]; assert.match(salesFinal(inv, D(momos), orders, []).why, /start of SO2/);
  assert.equal(salesFinal(inv, D(momos), orders, [other(11)]).final, true); assert.equal(salesFinal(inv, D(momos), orders, [other(11, { first: "2026-12-31T09:00:00Z" })]).final, false, "the next invoice was already open before");
});
test("one order proves one invoice", () => { const s = sign(need(D(momos))), used = other(9, { code: "9", name: "OM", sig: s }); assert.equal(salesFinal(inv, D(momos), [O("SO1", momos)], [used]).final, false); assert.equal(salesFinal(inv, D(momos), [O("SO1", momos), O("SO3", momos)], [used]).final, true); });
test("PACT's own sign wins, when it sends one", () => {
  assert.equal(finalFlag(D(momos)), null); assert.equal(finalFlag({ is_final: "true" }), true); assert.equal(finalFlag({ dispatch_status: "Partial" }), false); assert.equal(finalFlag({ dispatch_status: "Completed" }), true);
  assert.equal(salesFinal(inv, { ...D(momos), is_final: true }, [], []).final, true); assert.equal(salesFinal(inv, { ...D(momos), is_final: false }, [O("SO1", momos)], []).final, false);
});
test("stock outward: finished when PACT's report, read afterwards, has the same quantity", () => {
  const d = D(momos, pasta); assert.equal(outwardFinal(d, { qty: 2 }, true).final, true); assert.equal(outwardFinal(d, { qty: 2 }, false).final, false); assert.equal(outwardFinal(d, null, true).final, false); assert.match(outwardFinal(d, { qty: 3 }, true).why, /quantity of 3/);
});
test("quantities survive being stored, also with odd names", () => { const n = need(D(I("A = b | c (1 Kg)", 3), pasta)); assert.deepEqual([...unsign(sign(n))].sort(), [...n].sort()); });
test("a correction gives another content; another order of lines does not", () => {
  assert.equal(contentText(D(momos, pasta)), contentText(D(pasta, momos))); assert.notEqual(contentText(D(momos)), contentText(D({ ...momos, qty: 2 }))); assert.notEqual(contentText(D(momos)), contentText(D({ ...momos, amount: 11 })));
});

test("a dispatch PACT can still change is not finished yet: 24 quiet hours AND the report read after them (SOT-AF/26-27/5277)", () => {
  const H = 3600000, t0 = Date.parse("2027-01-01T18:08:10Z"), f = { final: true, how: "PACT's outward report has the same quantity", why: "" }, d = D(momos), z = (h) => new Date(t0 + h * H).toISOString(), go = (readH, nowH, x = d) => calm(f, x, z(0), z(readH), t0 + nowH * H);
  assert.equal(go(0.1, 0.2).final, false); assert.match(go(0.1, 0.2).why, /can still change/); assert.equal(go(0.1, 0.2).wait, undefined, "PACT is not asked again every minute meanwhile"); assert.equal(go(23.9, 23.95).final, false);
  const late = go(23, 24.5); assert.equal(late.final, false); assert.equal(late.wait, "list"); assert.equal(calm(f, d, z(0), null, t0 + 30 * H).final, false); assert.equal(go(24.2, 24.5).final, true); assert.match(go(24.2, 24.5).how, /24 hours/);
  assert.equal(go(0.1, 0.2, { ...d, is_final: true }).final, true, "PACT's own finished sign needs no waiting"); const no = { final: false, how: "", why: "x" }; assert.equal(calm(no, d, z(0), z(30), t0 + 31 * H), no);
});
