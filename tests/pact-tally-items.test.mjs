import test from "node:test"; import assert from "node:assert/strict"; import { createRequire } from "node:module";
import * as V from "../src/lib/pactTally/validate.ts"; import * as P from "../src/lib/pactTally/pactItems.ts"; import { mockTally } from "./helpers/mock-tally.mjs";
const C = createRequire(import.meta.url)("../connector/pact-tally/core.js");
const item = (o = {}) => ({ code: "FG1", name: "Kebab", hsn: "2106", qty: 2, unit_name: "Carton", base_qty: 9600, rate: 0.25, amount: 2400, igsttax_amount: 120, cgsttax_amount: 0, sgsttax_amount: 0, batch_no: "B1", ...o });
const inv = (items, o = {}) => V.toInvoice({ voucher_no: "FSIV-AF/26-27/900", received_at: "2026-12-07T10:00:00Z", token_ok: true, raw: { voucher_no: "FSIV-AF/26-27/900", voucher_date: "2026-12-07", company: "Factory", party: { code: "77", name: "Biryani", gstin: "06AAWCS0314E2ZG" }, items, ...o } });
const led = (name, state = "") => ({ name, parent: "", gstin: "", state });
const ctx = (items = [], n = 1, o = {}) => ({ pactItems: true, companyState: "09", dest: { name: "PACT Test Company", guid: "guid-test-1" }, vouchers: [], vouchersFrom: "2026-11-01", vouchersTo: "2026-12-31", posted: { from: "2026-04-01", to: "2026-12-24", syncedAt: "", docs: new Map([["FSIV-AF/26-27/900", { party: "Biryani", date: "2026-12-07", items: n }]]) },
  masters: { ledgers: [led("Party HR", "Haryana"), led("Sale Interstate"), led("IGST OUTPUT")], items, voucherTypes: [{ name: "Sales", parent: "Sales", numbering: "" }], units: ["Kg", "Pkt"] },
  settings: { "party:77": { tally: "Party HR" }, "role:sales_inter": { tally: "Sale Interstate" }, "role:igst": { tally: "IGST OUTPUT" }, "choice:voucher_type": { value: "Sales" }, "choice:numbering": { value: "pact" }, "choice:round_off": { value: "exact" }, reference: { entry: "inventory", type: "Sales" } }, approver: "a@b.co", ...o });
const why = (r) => r.issues.map((i) => i.message).join(" | "), cfg = { writeMode: "test", companyName: "PACT Test Company", companyGuid: "guid-test-1" };
test("a product Tally does not have gets its own item with PACT's unit, quantity, HSN and GST", () => {
  const r = V.check(inv([item()]), ctx()); assert.equal(r.status, "ready", why(r));
  assert.deepEqual(r.voucher.newItems, [{ key: "PACT|FG1|CARTON", name: "Kebab [FG1 - Carton]", unit: "Carton", gst: 5, hsn: "2106" }]); assert.deepEqual([r.voucher.lines[0].item, r.voucher.lines[0].qty, r.voucher.lines[0].unit], ["Kebab [FG1 - Carton]", 2, "Carton"]);
});
test("an item in another unit, without GST or with a converting link is not used and not changed", () => {
  for (const old of [{ name: "Kebab", unit: "Kg", gst: 5 }, { name: "Kebab", unit: "Carton", gst: null }, { name: "Kebab", unit: "Carton", gst: 18 }]) { const r = V.check(inv([item()]), ctx([old], 1, {})); assert.equal(r.voucher.lines[0].item, "Kebab [FG1 - Carton]", JSON.stringify(old)); }
  const c = ctx([{ name: "K2", unit: "Kg", gst: 5 }]); c.settings["item:FG1"] = { tally: "K2", basis: "base", factor: 0.001, pactUnit: "Carton" }; assert.equal(V.check(inv([item()]), c).voucher.lines[0].qty, 2);
  const g = ctx([{ name: "K3", unit: "carton", gst: 5 }]); g.settings["item:FG1"] = { tally: "K3", basis: "pack", factor: 1, pactUnit: "Carton" }; const r = V.check(inv([item()]), g); assert.equal(r.voucher.lines[0].item, "K3"); assert.equal(r.voucher.newItems, undefined);
});
test("the same product in two units is two items; an item made before is used again", () => {
  const two = [item(), item({ unit_name: "Pkt", qty: 24, base_qty: 9600 })], r = V.check(inv(two), ctx([], 2)); assert.equal(r.status, "ready", why(r)); assert.deepEqual(r.voucher.newItems.map((x) => x.key), ["PACT|FG1|CARTON", "PACT|FG1|PKT"]);
  const again = V.check(inv([item({ name: "Kebab new name" })]), ctx([{ name: "Kebab [FG1 - Carton]", unit: "Carton", gst: 5, key: "PACT|FG1|CARTON" }])); assert.equal(again.status, "ready", why(again)); assert.equal(again.voucher.lines[0].item, "Kebab [FG1 - Carton]"); assert.equal(again.voucher.newItems, undefined);
});
test("nothing is invented: no GST, an odd GST, no unit, no code and no price all stop the invoice; a missing HSN is only written down", () => {
  const bad = (i, re, c = ctx()) => { const r = V.check(inv([i]), c); assert.equal(r.status, "review"); assert.match(why(r), re); assert.ok(!r.voucher.newItems); };
  bad(item({ igsttax_amount: 0 }), /price but no GST/); bad(item({ igsttax_amount: 200 }), /not a known GST rate/); bad(item({ unit_name: "" }), /sent no unit/); bad(item({ code: "" }), /no product code/); bad(item({ rate: 0, amount: 0, igsttax_amount: 0 }), /no price/);
  bad(item(), /PACT GST is 5%, Tally item has 18%/, ctx([{ name: "Kebab [FG1 - Carton]", unit: "Carton", gst: 18, key: "PACT|FG1|CARTON" }]));
  const r = V.check(inv([item({ hsn: "-" })]), ctx()); assert.equal(r.status, "ready", why(r)); assert.equal(r.voucher.newItems[0].hsn, ""); assert.match(r.notes.join(" "), /without an HSN code/);
});
test("only for sales invoices, a TEST company and a connector that can do it", () => {
  assert.ok(P.canMakeItems("1.8.0", "PACT Test Company")); assert.ok(P.canMakeItems("1.10.0", "x TEST")); for (const [v, c] of [["1.7.0", "PACT Test Company"], ["1.8.0", "Allsure Services"], ["1.8.0", "Allsure PACT Import"], ["", "PACT Test Company"], [null, "Test"]]) assert.ok(!P.canMakeItems(v, c));
  const o = { ...inv([item()]), register: "outward" }; assert.ok(!V.check(o, ctx()).voucher.newItems); assert.match(why(V.check(inv([item()]), ctx([], 1, { pactItems: false }))), /not linked to a Tally item/);
});
const job = (items, c) => { const r = V.check(inv(items), c || ctx([], items.length)); assert.equal(r.status, "ready", why(r)); return { companyGuid: "guid-test-1", voucher: r.voucher }; };
test("the PC makes group, unit and item once, reads them back, then posts; the next invoice makes nothing", async () => {
  const T = mockTally(); let r = await C.importOne(T.send, cfg, job([item(), item({ code: "FG2", name: 'Roll 7" & dip', unit_name: "Pkt", qty: 1 })])); assert.deepEqual([r.outcome, r.madeItems], ["verified", 2], r.message);
  assert.deepEqual(T.groups, ["All PACT New Data"]); assert.ok(T.units.some((u) => u.name === "Carton" && u.dec === 0)); assert.deepEqual(T.items.map((i) => [i.name, i.unit, i.gst, i.parent, i.hsn]), [["Kebab [FG1 - Carton]", "Carton", 5, "All PACT New Data", "2106"], ['Roll 7" & dip [FG2 - Pkt]', "Pkt", 5, "All PACT New Data", "2106"]]);
  const sends = T.masterSends, j = job([item(), item({ code: "FG2", name: 'Roll 7" & dip', unit_name: "Pkt", qty: 1 })]); j.voucher.docNo = "FSIV-AF/26-27/901"; r = await C.importOne(T.send, cfg, j); assert.equal(r.outcome, "verified", r.message); assert.equal(T.masterSends, sends); assert.equal(T.items.length, 2);
  const M = await C.masters(T.send, "PACT Test Company"); assert.equal(M.items.find((i) => i.key === "PACT|FG1|CARTON").gst, 5);
});
test("nothing is posted when an item cannot be made, would change something, or the company is not a TEST company", async () => {
  const no = async (t, j, re, c = cfg) => { const T = mockTally(t), r = await C.importOne(T.send, c, j); assert.equal(r.outcome, "failed"); assert.match(r.message, re); assert.equal(T.vouchers.length, 0); return T; };
  await no({ mode: "nomasters" }, job([item()]), /did not make the stock group/); await no({ items: [{ name: "Kebab [FG1 - Carton]", unit: "Kg", gst: 5 }] }, job([item()]), /not made from PACT/);
  await no({ items: [{ name: "Renamed", parent: "All PACT New Data", alias: "PACT|FG1|CARTON", unit: "Carton", gst: 5 }] }, job([item()]), /already/); await no({ units: [{ name: "Carton", dec: 0 }] }, job([item({ qty: 2.5 })]), /decimals/);
  const T = mockTally({ companies: [{ name: "Allsure PACT Import", guid: "guid-test-1" }] }), r = await C.importOne(T.send, { ...cfg, companyName: "Allsure PACT Import" }, job([item()])); assert.match(r.message, /only in a company with TEST/); assert.equal(T.masterSends, 0);
});
