import test from "node:test"; import assert from "node:assert/strict"; import { createRequire } from "node:module";
import * as V from "../src/lib/pactTally/validate.ts"; import * as N from "../src/lib/pactTally/manual.ts"; import { next } from "../src/lib/pactTally/auto.ts"; import { mockTally } from "./helpers/mock-tally.mjs";
const C = createRequire(import.meta.url)("../connector/pact-tally/core.js");
const item = (o = {}) => ({ code: "FG1", name: "Kebab", hsn: "2106", qty: 2, unit_name: "Carton", base_qty: 9600, rate: 0, amount: 0, igsttax_amount: 0, cgsttax_amount: 0, sgsttax_amount: 0, batch_no: "B1", ...o });
const inv = (items, o = {}, reg = "sales") => V.toInvoice({ voucher_no: "FSIV-AF/26-27/900", received_at: "x", token_ok: true, raw: { voucher_no: "FSIV-AF/26-27/900", voucher_date: "2026-12-01", company: "Factory", party: { code: "77", name: "Biryani", gstin: "06AAWCS0314E2ZG" }, items, ...o } }, reg);
const led = (name, state = "") => ({ name, parent: "", gstin: "", state }), M = (items = []) => ({ ledgers: ["Party HR", "Sale Interstate", "Sale UP", "Transfer", "IGST OUTPUT", "CGST", "SGST", "RO"].map((n) => led(n, n === "Party HR" ? "Haryana" : "")), items, voucherTypes: [{ name: "Sales", parent: "Sales", numbering: "" }, { name: "BT", parent: "Sales", numbering: "" }], units: ["Kg"] });
const S = { "party:77": { tally: "Party HR" }, "role:sales_inter": { tally: "Sale Interstate" }, "role:sales_intra": { tally: "Sale UP" }, "role:transfer": { tally: "Transfer" }, "role:igst": { tally: "IGST OUTPUT" }, "role:cgst": { tally: "CGST" }, "role:sgst": { tally: "SGST" }, "role:round_off": { tally: "RO" }, "choice:voucher_type": { value: "Sales" }, "choice:transfer_type": { value: "BT" }, "choice:numbering": { value: "tally" } };
const start = (i, m = M(), supply = "inter") => N.formOf(i, { supply, roundOff: 0 }, S, m), make = (i, f, m = M(), edu = true) => N.makeVoucher(i, N.readForm(JSON.parse(JSON.stringify(f))), { masters: m, settings: S, edu, approver: "a@b.co" });
const cfg = { writeMode: "test", companyName: "PACT Test Company", companyGuid: "guid-test-1" };
const good = () => { const i = inv([item()]), f = start(i); Object.assign(f.lines[0], { amount: 2400, gst: 5 }); f.igst = 120; return [i, f]; };
test("the form starts with PACT's own values and nothing is filled in", () => {
  const i = inv([item()]), f = start(i), r = make(i, f); assert.deepEqual([f.date, f.party, f.kind, f.lines[0].qty, f.lines[0].unit, f.lines[0].amount, f.lines[0].gst, f.lines[0].tally], ["2026-12-01", "Party HR", "inter", 2, "Carton", 0, null, ""]);
  assert.equal(r.voucher, null); assert.match(r.errors.join("|"), /no price/); assert.match(r.errors.join("|"), /Choose its GST rate/); assert.match(r.errors.join("|"), /total is ₹0/);
});
test("edited and approved: an optional voucher with the new item, and every change is known", () => {
  const [i, f] = good(), r = make(i, f); assert.deepEqual(r.errors, []); const v = r.voucher; assert.deepEqual([v.optional, v.manual, v.total, v.lines[0].ledger], [true, true, 2520, "Sale Interstate"]); assert.deepEqual(v.newItems, [{ key: "PACT|FG1|CARTON", name: "Kebab [FG1 - Carton]", unit: "Carton", gst: 5, hsn: "2106" }]); assert.equal(C.voucherProblems(v).length, 0);
  assert.deepEqual(N.changesOf(start(i), f).map((c) => [c.field, c.from, c.to]), [["IGST", "0", "120"], ["Amount", "0", "2400"], ["GST %", "(empty)", "5"], ["Rate", "0", "1200"]]);
});
test("Tally's own needs stay: licence dates, existing ledger and item, same unit, balance of lines", () => {
  const no = (ch, re, m) => { const [i, f] = good(); ch(f); const r = make(i, f, m); assert.equal(r.voucher, null); assert.match(r.errors.join("|"), re); };
  no((f) => (f.date = "2026-12-07"), /no licence/); no((f) => (f.party = "Nobody"), /not a ledger in Tally/); no((f) => (f.party = ""), /Choose the Tally ledger/); no((f) => (f.kind = ""), /Choose how/); no((f) => (f.kind = "transfer"), /cannot be posted as a branch transfer/);
  no((f) => (f.lines[0].tally = "Other"), /not an item in Tally/); no((f) => (f.lines[0].tally = "K"), /kept in Kg/, M([{ name: "K", unit: "Kg", gst: 5 }])); no((f) => (f.lines[0].qty = 0), /quantity above 0/); no((f) => (f.lines[0].unit = ""), /enter the UOM/); no((f) => (f.lines[0].code = ""), /product code/); no((f) => (f.lines[0].gst = 7), /not a GST rate/); no((f) => (f.lines = []), /no product line/); no((f) => (f.lines[0].n = 9), /not those of this document/); no((f) => (f.roundOff = 50), /round-off/); no((f) => (f.igst = -1), /IGST is not/);
  const [i, f] = good(); f.date = "2026-12-07"; assert.ok(make(i, f, M(), false).voucher);
});
test("what stops the automatic posting is only a warning here", () => {
  const i = inv([item(), item({ code: "FG2", name: "Dip", batch_no: "B2" })], { party: { code: "77", name: "Biryani", gstin: "09AANCA9064A12P" } }), f = start(i); Object.assign(f.lines[0], { amount: 2400, gst: 5, hsn: "" }); f.lines[1].gst = 0; f.zero = true; f.igst = 500; const r = make(i, f); assert.deepEqual(r.errors, []); assert.match(r.warnings.join("|"), /not valid, so it is left out/); assert.match(r.warnings.join("|"), /rates of the lines give 120/); assert.equal(r.voucher.gstin, ""); assert.equal(r.voucher.lines[1].free, true); assert.equal(r.voucher.newItems[1].gst, 0);
});
test("a dispatch as branch transfer; the unit of PACT makes its own item", () => {
  const i = inv([item({ rate: 0.25, amount: 2400 })], {}, "outward"), f = start(i, M(), "intra"); assert.equal(f.kind, "transfer"); f.lines[0].gst = 5; const r = make(i, f); assert.deepEqual(r.errors, []); assert.deepEqual([r.voucher.voucherType, r.voucher.total, r.voucher.ledgers.length], ["BT", 2400, 0]);
});
test("the PC saves it as Optional, makes the items, reads it back and never sends it twice", async () => {
  const [i, f] = good(), T = mockTally(), p = { companyGuid: "guid-test-1", voucher: make(i, f).voucher }; let r = await C.importOne(T.send, cfg, p); assert.deepEqual([r.outcome, r.voucher.optional, r.madeItems], ["verified", true, 1], r.message); assert.equal(T.vouchers[0].optional, true);
  r = await C.importOne(T.send, cfg, p); assert.equal(r.already, true); assert.equal(T.imports, 1); assert.equal(T.vouchers.length, 1);
  const o = inv([item({ rate: 0.25, amount: 2400 })], {}, "outward"), g = start(o, M(), "intra"); g.lines[0].gst = 0; const U = mockTally(), q = await C.importOne(U.send, cfg, { companyGuid: "guid-test-1", voucher: make(o, g).voucher }); assert.equal(q.outcome, "verified", q.message); assert.equal(U.items[0].gst, 0);
});
test("the PC refuses it for another company or as a Regular voucher, and sees when Tally did not keep it Optional", async () => {
  const [i, f] = good(), v = make(i, f).voucher, T = mockTally({ companies: [{ name: "Other TEST", guid: "guid-test-1" }] }); assert.match((await C.importOne(T.send, { ...cfg, companyName: "Other TEST" }, { companyGuid: "guid-test-1", voucher: v })).message, /only go into PACT Test Company/);
  const U = mockTally(); assert.match((await C.importOne(U.send, cfg, { companyGuid: "guid-test-1", voucher: { ...v, optional: false } })).message, /as an Optional/); assert.equal(U.imports + T.imports, 0);
  const W = mockTally(), bad = async (x) => { const r = await W.send(x); W.vouchers.forEach((y) => (y.optional = false)); return r; }; assert.match((await C.importOne(bad, cfg, { companyGuid: "guid-test-1", voucher: v })).message, /not as an Optional/);
});
test("the automatic posting leaves it alone", () => {
  const i = inv([item()]), a = { enabled: true, since: "2026-12-01", edu: false }, ready = { status: "ready", issues: [], inTally: null }, diff = { status: "review", inTally: null, issues: [{ code: "existing", message: "Already in Tally (Sales 9, optional) but different: amount 1." }] }, j = (status) => ({ status, manual: "true", attempts: 1, error: "x" });
  assert.equal(next(i, diff, j("verified"), a, null, "").green, true); for (const s of ["failed", "queued", "unknown", "review"]) assert.equal(next(i, ready, j(s), a, null, "").go, false, s); assert.equal(next(i, { ...ready, issues: [{ code: "existing", message: "2 vouchers in Tally carry this PACT number." }] }, j("verified"), a, null, "").green, false);
  assert.ok(N.atLeast("1.9.0", N.MANUAL_FROM) && N.atLeast("1.10.0", N.MANUAL_FROM) && !N.atLeast("1.8.0", N.MANUAL_FROM) && !N.atLeast(undefined, N.MANUAL_FROM));
});
