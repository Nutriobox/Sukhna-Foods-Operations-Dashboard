import test from "node:test"; import assert from "node:assert/strict"; import { createRequire } from "node:module";
import * as V from "../src/lib/pactTally/validate.ts"; import { next } from "../src/lib/pactTally/auto.ts"; import { listFinal, salesFinal } from "../src/lib/pactTally/hits.ts"; import { mockTally } from "./helpers/mock-tally.mjs";
const C = createRequire(import.meta.url)("../connector/pact-tally/core.js"), ID = "FSIV-AF/26-27/900";
const item = (o = {}) => ({ code: "FG1", name: "Kebab", hsn: "2106", qty: 2, unit_name: "Carton", base_qty: 9600, rate: 0.25, amount: 2400, igsttax_amount: 120, cgsttax_amount: 0, sgsttax_amount: 0, batch_no: "B1", ...o });
const inv = (items, party = {}) => V.toInvoice({ voucher_no: ID, received_at: "x", token_ok: true, raw: { voucher_no: ID, voucher_date: "2026-12-01", company: "Factory", party: { code: "77", name: "Biryani", gstin: "06AAWCS0314E2ZG", ...party }, items } });
const led = (name, o = {}) => ({ name, parent: "", gstin: "", state: "", ...o });
const ctx = (items = [], n = 1, o = {}) => ({ pactItems: true, optional: true, hsn: { FG9: "1905" }, companyState: "09", dest: { name: "PACT Test Company", guid: "guid-test-1" }, vouchers: [], vouchersFrom: "2026-11-01", vouchersTo: "2026-12-31", posted: { from: "2026-04-01", to: "2026-12-24", syncedAt: "", docs: new Map([[ID, { party: "Biryani", date: "2026-12-01", items: n }]]) },
  masters: { ledgers: [led("P"), led("Sale Interstate"), led("Sale UP"), led("IGST"), led("CGST"), led("SGST")], items, voucherTypes: [{ name: "Sales", parent: "Sales", numbering: "", zero: true }], units: ["Kg"] },
  settings: { "party:77": { tally: "P" }, "role:sales_inter": { tally: "Sale Interstate" }, "role:sales_intra": { tally: "Sale UP" }, "role:igst": { tally: "IGST" }, "role:cgst": { tally: "CGST" }, "role:sgst": { tally: "SGST" }, "choice:voucher_type": { value: "Sales" }, "choice:numbering": { value: "tally" }, "choice:round_off": { value: "exact" }, reference: { entry: "inventory", type: "Sales" } }, approver: "AUTO", ...o });
const why = (r) => r.issues.map((i) => i.message).join(" | "), cfg = { writeMode: "test", companyName: "PACT Test Company", companyGuid: "guid-test-1" };
const opt = (i, re, c = ctx()) => { const r = V.check(i, c); assert.equal(r.status, "ready", why(r)); assert.equal(r.voucher.optional, true); assert.match(r.verify.join(" | "), re); assert.match(r.voucher.testNote, /to be verified by Accounts/); return r; };
test("a complete invoice stays a Regular voucher, also when the Tally item has no GST rate", () => {
  for (const c of [ctx(), ctx([{ name: "Kebab [FG1 - Carton]", unit: "Carton", gst: null, key: "PACT|FG1|CARTON" }])]) { const r = V.check(inv([item()]), c); assert.equal(r.status, "ready", why(r)); assert.equal(r.voucher.optional, undefined); assert.equal(r.verify, undefined); assert.equal(r.total, 2520); }
});
test("missing price, GST, HSN, GSTIN or product code: an Optional voucher with PACT's own values, nothing filled in", () => {
  let r = opt(inv([item({ rate: 0, amount: 0, igsttax_amount: 0 })]), /every line is 0/); assert.equal(r.total, 0); assert.deepEqual([r.voucher.lines[0].qty, r.voucher.lines[0].unit, r.voucher.lines[0].amount], [2, "Carton", 0]); assert.deepEqual(r.voucher.newItems.map((x) => [x.gst, x.hsn]), [[null, "2106"]]);
  r = opt(inv([item({ igsttax_amount: 0 })]), /price but no GST/); assert.equal(r.total, 2400); assert.equal(r.voucher.ledgers.length, 0); assert.equal(r.voucher.newItems[0].gst, null);
  r = opt(inv([item(), item({ code: "FG2", name: "Dip", rate: 0, amount: 0, igsttax_amount: 0 })]), /1 item\(s\) have no price/, ctx([], 2)); assert.equal(r.total, 2520);
  opt(inv([item({ hsn: "-" })]), /no HSN code/); r = opt(inv([item({ code: "" })]), /no product code/); assert.match(r.voucher.newItems[0].key, /^PACT\|NAME-[0-9A-Z]+\|CARTON$/); assert.equal(r.voucher.newItems[0].name, "Kebab [Carton]");
  r = opt(inv([item()], { gstin: "09AANCA9064A12P" }), /not a valid GSTIN/); assert.equal(r.voucher.gstin, ""); assert.equal(r.voucher.lines[0].ledger, "Sale Interstate");   // PACT charged IGST
  r = opt(inv([item({ rate: 0, amount: 0, igsttax_amount: 0 })], { gstin: "09AANCA9064A12P" }), /until the state is verified/); assert.equal(r.voucher.lines[0].ledger, "Sale UP"); assert.equal(r.voucher.state, "");
});
test("HSN from PACT's own list is used; PACT's empty lines are left out; an item in Tally with another rate is marked", () => {
  const r = V.check(inv([item({ code: "FG9", hsn: "" })]), ctx()); assert.equal(r.voucher.optional, undefined, r.verify?.join()); assert.equal(r.voucher.newItems[0].hsn, "1905");
  const z = opt(inv([item(), item({ qty: 0, base_qty: 1, rate: 0, amount: 0, igsttax_amount: 0 })]), /quantity 0 and no value/, ctx([], 2)); assert.equal(z.voucher.lines.length, 1);
  const k = opt(inv([item({ igsttax_amount: 0 })]), /PACT GST is 0%, Tally item has 5%/, ctx([{ name: "K", unit: "Carton", gst: 5, key: "PACT|FG1|CARTON" }])); assert.equal(k.voucher.newItems, undefined); assert.equal(k.total, 2400);
});
test("what Tally needs, an unfinished invoice and a possible duplicate still stop it", () => {
  const no = (i, re, c = ctx()) => { const r = V.check(i, c); assert.equal(r.status, "review"); assert.match(why(r), re); };
  no(inv([item({ unit_name: "" })]), /no unit/); no(inv([item({ qty: 0 })]), /quantity is 0/); no({ ...inv([item()]), hold: "Dispatch is not finished" }, /not finished/); no({ ...inv([item()]), authentic: false }, /old key/); const s = ctx(); delete s.settings["party:77"]; no(inv([item()]), /not linked to a Tally ledger/, s);
  no(inv([item({ rate: 0, amount: 0, igsttax_amount: 0 })]), /no price/, ctx([], 1, { optional: false })); no(inv([item()]), /May be a duplicate/, ctx([], 1, { vouchers: [{ type: "Sales", number: "5", party: "P", date: "2026-12-01", amount: 2520 }] }));
  const o = { ...inv([item({ rate: 0, amount: 0, igsttax_amount: 0 })]), register: "outward" }, a = V.check(o, ctx()), b = V.check(o, ctx([], 1, { optional: false, hsn: undefined })); assert.deepEqual(a.issues, b.issues); assert.equal(a.voucher.optional, undefined);   // Stock Outward as before
});
test("the PC saves it as Optional, with an item that has no GST rate, once", async () => {
  const T = mockTally({ zero: true }), go = async (i, doc) => { const v = { ...V.check(i, ctx()).voucher, docNo: doc }; return C.importOne(T.send, cfg, { companyGuid: "guid-test-1", voucher: v }); };
  let r = await go(inv([item({ rate: 0, amount: 0, igsttax_amount: 0 })]), ID); assert.deepEqual([r.outcome, r.voucher.optional, r.madeItems], ["verified", true, 1], r.message); assert.equal(T.items[0].gst, null); r = await go(inv([item({ rate: 0, amount: 0, igsttax_amount: 0 })]), ID); assert.equal(r.already, true); assert.equal(T.vouchers.length, 1); assert.equal(T.items.length, 1);
  const v = V.check(inv([item({ igsttax_amount: 0 })]), ctx()).voucher; assert.match((await C.importOne(mockTally().send, { ...cfg, companyName: "Other TEST" }, { companyGuid: "guid-test-1", voucher: v })).message, /only go into PACT Test Company/); assert.match(C.voucherProblems({ ...v, optional: undefined, total: 0, lines: [{ ...v.lines[0], amount: 0, free: true }] }).join(), /do not match/);
});
test("automatic posting: says it will be Optional, and Accounts may complete it in Tally", () => {
  const i = inv([item()]), a = { enabled: true, since: "2026-12-01", edu: true }, e = { status: "ready", issues: [], inTally: null, verify: ["no price"] }; let n = next(i, e, undefined, a, null, ""); assert.equal(n.go, true); assert.match(n.why.join(), /Optional voucher/);
  n = next({ ...i, date: "2026-12-07" }, e, undefined, a, null, ""); assert.equal(n.go, false); assert.match(n.why.join(), /no licence.*Optional voucher/); const d = { status: "review", inTally: null, issues: [{ message: "Already in Tally (Sales 9) but different: amount 1." }] };
  assert.equal(next(i, d, { status: "verified", optional: "true", attempts: 1 }, a, null, "").green, true); assert.equal(next(i, d, { status: "verified", attempts: 1 }, a, null, "").green, false);
});
test("finished: PACT's own list, read a day after the last message, with the same lines; never the time alone", () => {
  const raw = { items: [{ name: "Kebab", base_qty: 5 }] }, f = salesFinal({ id: ID, branch: "AF", fy: "26-27", code: "77", name: "x", at: "2026-12-01T10:00:00Z" }, raw, [], []), L = "2026-12-01T10:00:00Z"; assert.equal(f.final, false);
  assert.equal(listFinal(f, raw, L, { items: 1 }, "2026-12-02T10:00:01Z").final, true); for (const [l, t, r] of [[{ items: 2 }, "2026-12-09T00:00:00Z", raw], [{ items: 1 }, "2026-12-02T09:00:00Z", raw], [undefined, "2026-12-09T00:00:00Z", raw], [{ items: 1 }, null, raw], [{ items: 1 }, "2026-12-09T00:00:00Z", { ...raw, is_final: false }]]) assert.equal(listFinal(f, r, L, l, t).final, false);
});
test("Tally drops lines of 0 unless the voucher type allows them: nothing is sent before that", async () => {
  const i = inv([item(), item({ code: "FG2", name: "Dip", rate: 0, amount: 0, igsttax_amount: 0 })]), off = ctx([], 2), v = V.check(i, ctx([], 2)).voucher; off.masters.voucherTypes[0].zero = false; const r = V.check(i, off); assert.equal(r.status, "review"); assert.match(why(r), /^Tally does not keep product lines of ₹0/); assert.equal(V.check(inv([item({ igsttax_amount: 0 })]), (() => { const c = ctx(); c.masters.voucherTypes[0].zero = false; return c; })()).status, "ready");
  const T = mockTally(), q = await C.importOne(T.send, cfg, { companyGuid: "guid-test-1", voucher: v }); assert.match(q.message, /does not keep product lines/); assert.equal(T.imports + T.masterSends, 0); const M = async (z) => (await C.masters(mockTally({ zero: z }).send, "PACT Test Company")).voucherTypes[0].zero; assert.deepEqual([await M(true), await M(false)], [true, undefined]);
});
