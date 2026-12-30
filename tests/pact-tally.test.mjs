// node --test tests/pact-tally.test.mjs      (a stand-in for Tally is used: see tests/helpers/mock-tally.mjs)
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as V from "../src/lib/pactTally/validate.ts";
import { mockTally } from "./helpers/mock-tally.mjs";
import { isToolsProtectedPath } from "../src/lib/tools-session.ts";
const C = createRequire(import.meta.url)("../connector/pact-tally/core.js");

const item = (o = {}) => ({ code: "FG1", name: "Kebab", hsn: "2106", qty: 1, unit_name: "Carton", base_qty: 9600, rate: 0.25, amount: 2400, igsttax_amount: 120, cgsttax_amount: 0, sgsttax_amount: 0, batch_no: "B1", ...o });
const post = (o = {}, items = [item(), item(), item({ batch_no: "B2" })]) => ({ voucher_no: "FSIV-AF/26-27/900", received_at: "2026-12-07T10:00:00Z", token_ok: true, times: 1, raw: { voucher_no: "FSIV-AF/26-27/900", voucher_date: "2026-12-07", company: "Factory", party: { code: "77", name: "Biryani", gstin: "06AAWCS0314E2ZG" }, warehouse: "W", items, ...o } });
const ctx = (o = {}) => ({ companyState: "09", dest: { name: "PACT Test Company", guid: "guid-test-1" }, vouchers: [], vouchersFrom: "2026-11-01", vouchersTo: "2026-12-31",
  posted: { from: "2026-04-01", to: "2026-12-24", syncedAt: "", docs: new Map([["FSIV-AF/26-27/900", { party: "Biryani", date: "2026-12-07", items: 3 }]]) },
  masters: { ledgers: ["Party HR", "Sale Interstate", "Sales Intrastate", "IGST OUTPUT", "CGST OUTPUT", "SGST OUTPUT", "Round Off"].map((name) => ({ name, parent: "", gstin: "", state: name === "Party HR" ? "Haryana" : "" })), items: [{ name: "Tally Kebab", unit: "Kg", gst: 5 }], voucherTypes: [{ name: "Sales", parent: "Sales", numbering: "" }], units: ["Kg"] },
  settings: { "party:77": { tally: "Party HR" }, "item:FG1": { tally: "Tally Kebab", basis: "pack", factor: 9.6, pactUnit: "Carton" }, "role:sales_inter": { tally: "Sale Interstate" }, "role:sales_intra": { tally: "Sales Intrastate" }, "role:igst": { tally: "IGST OUTPUT" }, "role:cgst": { tally: "CGST OUTPUT" }, "role:sgst": { tally: "SGST OUTPUT" }, "choice:voucher_type": { value: "Sales" }, "choice:numbering": { value: "pact" }, "choice:round_off": { value: "exact" }, reference: { entry: "inventory", type: "Sales" } }, approver: "a@b.co", ...o });
const go = (p, c = ctx()) => V.check(V.toInvoice(p), c);
const why = (r) => r.issues.map((i) => i.message).join(" | ");

test("carton lines are grouped into one invoice and the totals are kept", () => {
  const i = V.toInvoice(post());
  assert.deepEqual([i.lines.length, i.sourceLines, i.lines[0].qty, i.taxable, i.igst, i.total, i.branch, i.financialYear], [1, 3, 3, 7200, 360, 7560, "AF", "26-27"]);
});
test("a complete invoice is Ready and its voucher balances", () => {
  const r = go(post()); assert.equal(r.status, "ready", why(r));
  assert.deepEqual([r.voucher.lines[0].qty, r.voucher.lines[0].unit, r.voucher.total], [28.8, "Kg", 7560]);
  assert.deepEqual(C.voucherProblems(r.voucher), []);
});
test("each problem is written on the invoice, and nothing is guessed", () => {
  const bad = (p, c, re) => { const r = go(p, c); assert.equal(r.status, "review"); assert.match(why(r), re); };
  const S = (k) => { const c = ctx(); delete c.settings[k]; return c; };
  bad(post(), S("party:77"), /"Biryani" is not linked to a Tally ledger/); bad(post(), S("item:FG1"), /1 item\(s\) not linked.*Kebab/);
  bad(post(), S("role:igst"), /IGST output ledger is not chosen/); bad(post(), S("choice:numbering"), /numbering is not chosen/); bad(post(), S("reference"), /confirmed as the pattern/);
  { const c = ctx(); c.masters.voucherTypes[0].numbering = "Default"; bad(post(), c, /gives its own numbers/); c.settings["choice:numbering"].value = "tally"; assert.equal(go(post(), c).status, "ready"); }
  bad(post(), ctx({ dest: null }), /No Tally company is connected/);
  bad(post({}, [item({ rate: 0, amount: 0, igsttax_amount: 0 })]), ctx(), /every line is 0/); bad(post({}, [item({ amount: 9999 })]), ctx(), /not rate x quantity/);
  bad(post({}, [item({ igsttax_amount: 0 })]), ctx(), /PACT GST is 0%, Tally item has 5%/); bad(post({}, [item({ igsttax_amount: 0, cgsttax_amount: 60, sgsttax_amount: 60 })]), ctx(), /Other-state customer/);
  bad({ ...post(), token_ok: false }, ctx(), /old key/); bad(post({ party: { code: "77", name: "Biryani", gstin: "09AANCA9064A12P" } }), ctx(), /not a valid GSTIN/);
  bad(post(), ctx({ posted: null }), /not confirmed/); bad(post(), ctx({ posted: { ...ctx().posted, docs: new Map() } }), /Not in PACT's posted invoice list/); bad(post({ voucher_date: "2025-12-07" }), ctx(), /not in financial year/);
  bad(post(), ctx({ vouchers: null }), /not been checked/);
});
test("old entries are recognised by narration tag or PACTDocNo, regular or optional", () => {
  const v = { guid: "g", date: "2026-12-07", type: "Sales", number: "5", party: "Party HR", amount: 7560, optional: true, cancelled: false, tagRegister: "sales", tagDoc: "FSIV-AF/26-27/900", udfDoc: "", udfKind: "" };
  assert.equal(go(post(), ctx({ vouchers: [v] })).status, "in_tally");
  assert.equal(go(post(), ctx({ vouchers: [{ ...v, tagDoc: "", tagRegister: "", udfDoc: "FSIV-AF/26-27/900", udfKind: "Sales" }] })).status, "in_tally");
  assert.match(why(go(post(), ctx({ vouchers: [{ ...v, amount: 1 }] }))), /but different: amount/);
  assert.match(why(go(post(), ctx({ vouchers: [v, { ...v, guid: "h" }] }))), /2 vouchers in Tally/);
  assert.match(why(go(post(), ctx({ vouchers: [{ ...v, tagDoc: "", tagRegister: "" }] }))), /May be a duplicate/);
});
test("a change in the invoice, a link or the company ends the approval; a plain re-send does not", () => {
  const d = { guid: "guid-test-1" }, f = (p, c = ctx(), x = d) => { const i = V.toInvoice(p); return V.fingerprintText(i, V.check(i, c), x); }, base = f(post());
  assert.equal(f({ ...post(), times: 9, received_at: "2026-12-09T00:00:00Z" }), base);
  const c2 = ctx(); c2.settings["item:FG1"].factor = 5;
  for (const other of [f(post({}, [item(), item()])), f(post(), c2), f(post(), ctx(), { guid: "other" })]) assert.notEqual(other, base);
});
test("another person reading other dates does not wipe this reading, and an unread date does not end an approval", () => {
  assert.deepEqual(V.readWindow({ from: "2026-12-13", to: "2027-01-12" }, { from: "2026-11-16", to: "2026-12-17" }), { from: "2026-11-16", to: "2027-01-12" });
  assert.deepEqual(V.readWindow({ from: "2026-12-13", to: "2027-01-12" }, { from: "2026-04-01", to: "2026-05-01" }), { from: "2026-12-13", to: "2027-01-12" });
  assert.deepEqual(V.readWindow({ from: "a", to: "b" }, null), { from: "a", to: "b" });
  const inv = V.toInvoice(post()), ok = V.check(inv, ctx()), un = V.check(inv, ctx({ vouchersFrom: "2026-12-13" })), c = ctx({ vouchersFrom: "2026-12-13" }); delete c.settings["party:77"]; const both = V.check(inv, c);
  assert.equal(un.status, "review"); assert.ok(V.onlyUnread(un.issues)); assert.equal(V.fingerprintText(inv, un, { guid: "g" }), V.fingerprintText(inv, ok, { guid: "g" }));
  assert.ok(!V.onlyUnread(both.issues)); assert.ok(!V.onlyUnread([]));
});
test("rupee round-off only when chosen", () => { const c = ctx(); c.settings["choice:round_off"].value = "rupee"; c.settings["role:round_off"] = { tally: "Round Off" }; const r = go(post({}, [item({ rate: 0.2503, amount: 2402.88, igsttax_amount: 120.14 })]), c); assert.equal(r.total, 2523); assert.equal(r.roundOff, -0.02); assert.deepEqual(C.voucherProblems(r.voucher), []); });
test("day/month dates are read; nonsense is refused", () => { assert.equal(V.parseDate("27/10/2026"), "2026-10-27"); for (const x of ["31/02/2026", "Oct 5", "", null]) assert.equal(V.parseDate(x), ""); });
test("PACT to Tally opens without the email code; Factory Costing and Salary Structure still need it", () => { assert.ok(!isToolsProtectedPath("/pact-to-tally")); for (const p of ["/costing/index.html", "/salary/index.html", "/api/salary-data"]) assert.ok(isToolsProtectedPath(p)); });

// ---- the part that runs on the Tally PC
const cfg = { writeMode: "test", companyName: "PACT Test Company", companyGuid: "guid-test-1" };
const job = () => ({ companyGuid: "guid-test-1", voucher: go(post()).voucher });
test("one voucher, once: posted, read back, and a repeat finds it instead of posting", async () => {
  const T = mockTally(); let r = await C.importOne(T.send, cfg, job());
  assert.equal(r.outcome, "verified", r.message); r = await C.importOne(T.send, cfg, job());
  assert.deepEqual([r.outcome, r.already, T.imports, T.vouchers.length, T.vouchers[0].amount], ["verified", true, 1, 1, "7560.00"]);
});
test("same unit keeps the quantity exactly; three parties give three vouchers, several items stay in one", async () => {
  const c = ctx(); c.masters.items = ["Veg Momos", "Chicken Momos", "Paneer Momos"].map((name) => ({ name, unit: "Box", gst: 5 })); c.masters.ledgers.push(...["A", "B", "C"].map((x) => ({ name: "Party " + x, parent: "", gstin: "", state: "Haryana" })));
  const box = (n, q) => ({ code: n, name: n + " Momos", hsn: "20049000", qty: q, unit_name: "Box", base_qty: q * 1000, rate: 0.2, amount: q * 200, igsttax_amount: q * 10, cgsttax_amount: 0, sgsttax_amount: 0 });
  for (const n of ["Veg", "Chicken", "Paneer"]) c.settings["item:" + n] = { tally: n + " Momos", basis: "pack", factor: 1, pactUnit: "Box" };
  const T = mockTally(), want = [["A", [box("Veg", 3)]], ["B", [box("Chicken", 1)]], ["C", [box("Paneer", 1), box("Veg", 2)]]];
  for (const [i, [p, items]] of want.entries()) { const id = "FSIV-TEST/26-27/" + (i + 1); c.settings["party:" + p] = { tally: "Party " + p };
    const r = V.check(V.toInvoice({ voucher_no: id, received_at: "", token_ok: true, raw: { ...post().raw, voucher_no: id, party: { code: p, name: "Party " + p, gstin: "" }, items } }), c); assert.equal(r.status, "ready", why(r)); assert.deepEqual(r.voucher.lines.map((l) => [l.qty, l.unit]), items.map((x) => [x.qty, "Box"]));
    assert.equal((await C.importOne(T.send, cfg, { companyGuid: "guid-test-1", voucher: r.voucher })).outcome, "verified"); }
  assert.deepEqual(T.vouchers.map((v) => v.party), ["Party A", "Party B", "Party C"]);
  c.settings["item:Veg"].factor = 12; assert.match(why(V.check(V.toInvoice(post({ party: { code: "A", name: "x", gstin: "" } }, [box("Veg", 3)])), c)), /quantity must stay the same/);
  assert.match(why(V.check(V.toInvoice({ ...post(), voucher_no: "FSIV-TEST/26-27/9", raw: { ...post().raw, voucher_no: "FSIV-TEST/26-27/9" } }), ctx({ dest: { name: "Allsure", guid: "x" } }))), /only go into a (TEST|demo) company/);
  const live = { writeMode: "live", companyName: "Allsure Services", companyGuid: "L" }; assert.equal(C.writeBlock(live, "L", "FSIV-AF/26-27/1"), ""); assert.match(C.writeBlock(live, "L", "FSIV-TEST/26-27/1"), /made-up/); assert.match(C.writeBlock({ ...live, writeMode: "test" }, "L"), /word TEST/);
});
test("vouchers of a period are found whatever its days are, also in Tally's Educational mode", async () => {
  const v = (id, date) => ({ guid: "g" + id, id, date, type: "Sales", number: String(id), party: "P", amount: "1.00" });
  const T = mockTally({ vouchers: [v(1, "20261130"), v(2, "20261201"), v(3, "20261231"), v(4, "20270102"), v(5, "20270131")] }), got = async (a, b) => (await C.vouchers(T.send, "PACT Test Company", a, b)).map((x) => +x.number);
  assert.deepEqual(await got("2026-11-16", "2027-01-12"), [1, 2, 3, 4]); assert.deepEqual(await got("2026-12-01", "2026-12-17"), [2]); assert.deepEqual(await got("2026-12-13", "2026-12-31"), [3]);
});
test("a test exception lets one invoice through, only in test mode and only for a TEST company", async () => {
  const lines = [item(), item({ code: "FG2", name: "Dal", rate: 0, amount: 0, igsttax_amount: 0 })], p = post({ party: { code: "77", name: "Biryani", gstin: "" }, voucher_date: "2026-12-28" }, lines);
  const mk = (o = {}) => { const c = ctx(o); c.settings["item:FG2"] = { tally: "Tally Kebab", basis: "pack", factor: 9.6, pactUnit: "Carton" }; c.masters.ledgers.find((l) => l.name === "Party HR").state = ""; c.settings["test:FSIV-AF/26-27/900"] = { date: "2026-12-31", zeroItems: ["FG2"], supply: "inter", notInListYet: true }; return c; };
  const inv = V.toInvoice(p), r = V.check(inv, mk({ testMode: true })); assert.equal(r.status, "ready", why(r)); assert.equal(r.notes.filter((n) => n.startsWith(V.TEST_ONLY)).length, 4);
  assert.deepEqual([r.voucher.date, r.voucher.total, r.voucher.lines[1].amount, r.voucher.lines[1].free], ["2026-12-31", 2520, 0, true]);
  assert.equal(V.check(inv, mk()).status, "review"); assert.equal(V.check(inv, mk({ testMode: true, dest: { name: "Allsure", guid: "guid-test-1" } })).status, "review");
  const v = { ...r.voucher, approvedBy: "a@b" }; assert.deepEqual(C.voucherProblems(v), []); assert.match(C.voucherXml(v), /\[PACT:sales:FSIV-AF\/26-27\/900\] TEST entry\. PACT invoice date 2026-12-28\./);
  const T = mockTally(), live = await C.importOne(T.send, { writeMode: "live", companyName: "Allsure", companyGuid: "guid-test-1" }, { companyGuid: "guid-test-1", voucher: v }); assert.match(live.message, /only go into a (TEST|demo) company/); assert.equal(T.imports, 0);
  assert.notDeepEqual(C.voucherProblems({ ...v, lines: v.lines.map(({ free, ...l }) => l) }), []);
});
test("Carton and carton are the same unit; Box and Carton are not", () => {
  assert.equal(go(post({}, [item({ unit_name: "carton" })]), ctx({ posted: { ...ctx().posted, docs: new Map([["FSIV-AF/26-27/900", { party: "Biryani", date: "2026-12-07", items: 1 }]]) } })).status, "ready");
  assert.match(why(go(post({}, [item({ unit_name: "Box" })]))), /linked for unit Carton, but PACT sent Box/);
});
test("read-back compares every item, not only the total", () => {
  const v = { party: "P", date: "2026-12-31", total: 100, voucherType: "Sales", entry: "inventory", lines: [{ item: "A", qty: 2, unit: "Carton", amount: 100 }, { item: "B", qty: 3, unit: "Carton", amount: 0 }] }, f = { party: "P", date: "2026-12-31", amount: 100, type: "Sales" };
  const A = { item: "A", qty: 2, unit: "Carton", amount: 100 }, B = { item: "B", qty: 3, unit: "Carton", amount: 0 };
  assert.equal(C.differs({ ...f, items: [A, B] }, v), ""); assert.match(C.differs({ ...f, items: [A] }, v), /item b/); assert.match(C.differs({ ...f, items: [{ ...A, qty: 1 }, B] }, v), /item a/);
});
test("lost reply: read back, not sent again; not there = unknown, not failed", async () => {
  let T = mockTally({ mode: "lost" }), r = await C.importOne(T.send, cfg, job()); assert.deepEqual([r.outcome, r.replyLost, T.vouchers.length], ["verified", true, 1]);
  T = mockTally({ mode: "vanish" }); r = await C.importOne(T.send, cfg, job()); assert.deepEqual([r.outcome, T.imports], ["unknown", 1]);
  T = mockTally({ mode: "refuse" }); r = await C.importOne(T.send, cfg, job()); assert.equal(r.outcome, "failed"); assert.match(r.message, /does not exist/);
});
test("wrong, ambiguous, live or closed company: nothing is sent", async () => {
  for (const [t, c, re] of [[{ companies: [{ name: "Allsure Services", guid: "live" }] }, cfg, /Wrong company/], [{ companies: [{ name: "PACT Test Company", guid: "copy" }] }, cfg, /id is different/], [{ companies: [{ name: "PACT Test Company", guid: "guid-test-1" }, { name: "PACT Test Company", guid: "b" }] }, cfg, /Two open companies/],
    [{ companies: [] }, cfg, /no company is open/], [{ mode: "closed" }, cfg, /not answering/], [{ companies: [{ name: "Allsure Services", guid: "guid-test-1" }] }, { ...cfg, companyName: "Allsure Services" }, /only into a demo company/], [{}, { ...cfg, writeMode: "off" }, /switched off/], [{}, { ...cfg, companyGuid: "zzz" }, /another company/]]) {
    const T = mockTally(t), r = await C.importOne(T.send, c, job()); assert.equal(r.outcome, "failed"); assert.match(r.message, re); assert.equal(T.imports, 0);
  }
  const T = mockTally(), r = await C.importOne(T.send, cfg, job(), { otherImporter: async () => true }); assert.match(r.message, /old PACT Import app/); assert.equal(T.imports, 0);
});
test("an unbalanced or odd voucher is refused on the PC too, and text cannot break out of the XML", () => {
  const v = job().voucher; assert.ok(C.voucherProblems({ ...v, total: 1 }).length && C.voucherProblems({ ...v, docNo: 'X" OR 1' }).length && C.voucherProblems({ ...v, register: "purchase" }).length);
  assert.ok(!C.voucherXml({ ...v, party: "A</PARTYNAME><VOUCHER>" }).includes("</PARTYNAME><VOUCHER>"));
  const xml = C.voucherXml(v); assert.match(xml, /<NARRATION>\[PACT:sales:FSIV-AF\/26-27\/900\]<\/NARRATION>/); for (const u of ["PACTDOCNO", "PACTKIND", "PACTAPPRBY"]) assert.ok(xml.includes("<UDF:" + u));
});

const R = await import("../src/lib/pactTally/registers.ts");
const xml = (o) => `<?xml version="1.0"?><string xmlns="x">${JSON.stringify(o).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`;
test("PACT's report API: rows, no data, and a refusal are three different answers", () => {
  const row = (n, d) => ({ DocNO: "STI-26-27/" + n, DocDate: d, BillNo: "A&B", BillDate: "", GSTNo: "09x" });
  assert.deepEqual(R.readReport(xml({ ReportData: { Status: "Success", Message: { StockInwardAPI: { Row: [row(1, "12/29/2026 12:00:00 AM"), row(1, "12/29/2026 12:00:00 AM")] } } } })), [{ id: "STI-26-27/1", date: "2026-12-29", billNo: "A&B", billDate: "", gstin: "09X" }]);
  assert.equal(R.readReport(xml({ ReportData: { Message: { StockInwardAPI: { Row: row(2, "") } } } })).length, 1);
  assert.deepEqual(R.readReport(xml({ ReportData: { Status: "Failed", Message: "Data not found" } })), []);
  for (const bad of ["<html>down</html>", xml({}), xml({ ReportData: { Status: "Failed", Message: "Invalid" } }), xml({ ReportData: { Message: {} } })]) assert.throws(() => R.readReport(bad));
});
test("a period is cut at month ends without a gap or an overlap", () => { assert.deepEqual(R.months("2026-10-30", "2027-01-02"), [["2026-10-30", "2026-10-31"], ["2026-11-01", "2026-11-30"], ["2026-12-01", "2026-12-31"], ["2027-01-01", "2027-01-02"]]); assert.deepEqual(R.months("2026-12-29", "2026-12-29"), [["2026-12-29", "2026-12-29"]]); });
test("an invoice PACT sent again after its list was read is not a mismatch; a real difference still is", () => {
  const at = "2026-12-29T04:55:00Z", th = [["A", { items: 993 }], ["B", { items: 5 }], ["C", { items: 2 }]];
  const a = R.compare([{ id: "A", lines: 1392, receivedAt: "2026-12-29T08:08:00Z" }, { id: "B", lines: 5, receivedAt: "2026-12-29T09:00:00Z" }], th, at);
  assert.deepEqual(a.newer, [{ id: "A", lines: 1392, listed: 993 }]); assert.deepEqual([a.invoices, a.pactInvoices, a.lines, a.pactLines, a.missing, a.differs], [1, 2, 5, 7, ["C"], []]);
  const b = R.compare([{ id: "A", lines: 1392, receivedAt: "2026-12-28T08:00:00Z" }, { id: "Z", lines: 1, receivedAt: "" }], th, at); assert.deepEqual([b.newer, b.differs, b.extra], [[], [{ id: "A", lines: 1392, listed: 993 }], ["Z"]]);
});
test("stock movements and returns are never read as sales invoices", () => { assert.equal(R.regOf("STI-26-27/3011"), "inward"); assert.equal(R.regOf("SOT-AF/26-27/5183"), "outward"); assert.equal(R.regOf("GRR-26-27/1"), "purchase_return"); assert.equal(R.regOf("FSIV-AF/26-27/1393"), null); assert.ok(["purchase", "credit_note", "debit_note"].every((x) => R.REGISTERS[x].none && !R.REGISTERS[x].events.length)); });

const { matcher } = await import("../src/lib/pactTally/automatch.ts");
test("automatic matching: only the same GSTIN or exactly the same name and unit is sure; the rest is flagged", () => {
  const g = "09AAACZ8867B1ZY", m = matcher({ ledgers: [{ name: "Hyperpure", parent: "", gstin: g, state: "" }, { name: "SS Foods", parent: "", gstin: "", state: "" }, { name: "Twin A", parent: "", gstin: "09AACCO8695A1Z7", state: "" }, { name: "Twin B", parent: "", gstin: "09AACCO8695A1Z7", state: "" }], items: [{ name: "Maida", unit: "Bag", gst: 0 }, { name: "Capsicum Yellow (2 Kg)", unit: "Pkt", gst: 0 }] });
  assert.deepEqual(m.party({ name: "Zomato Hyperpure Pvt Ltd", gstin: g }), { tally: "Hyperpure", how: "same GSTIN", sure: true }); assert.equal(m.party({ name: " ss  FOODS" }).sure, true);
  assert.equal(m.party({ name: "Someone", gstin: "09AACCO8695A1Z7" }).sure, false); assert.equal(m.party({ name: "Hyperpure", gstin: "07AAACZ8867B1ZY" }).sure, false); assert.equal(m.party({ name: "Unknown" }), null);
  assert.equal(m.item({ name: "maida", unit: "bag" }).sure, true); assert.equal(m.item({ name: "Maida", unit: "Kg" }).sure, false); assert.equal(m.item({ name: "Capsicum Yellow (1 Kg)", unit: "Pkt" }).sure, false); assert.equal(matcher(null).item({ name: "Maida", unit: "Bag" }), null);
});

const { toImported } = await import("../src/lib/pactTally/imports.ts");
test("Allsure PACT Import: vouchers are read from Tally with items, GST and approver; nothing is sent to be written", async () => {
  const u = (n, v) => `<UDF:${n}.LIST><UDF:${n} DESC="x">${v}</UDF:${n}></UDF:${n}.LIST>`, led = (n, a) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${n}</LEDGERNAME><AMOUNT>${a}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
  const vch = (id, date, doc, kind, o = "No", c = "No") => `<VOUCHER VCHTYPE="Sales"><DATE>${date}</DATE><GUID>${id}</GUID><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>7</VOUCHERNUMBER><REFERENCE>B-1</REFERENCE><PARTYLEDGERNAME>P &amp; Co</PARTYLEDGERNAME><AMOUNT>-105.25</AMOUNT><NARRATION>x [PACT:sales:${doc}]</NARRATION><ISOPTIONAL>${o}</ISOPTIONAL><ISCANCELLED>${c}</ISCANCELLED>${u("PACTDOCNO", doc)}${u("PACTKIND", kind)}${u("PACTAPPRBY", "a@b.c")}<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Kebab</STOCKITEMNAME><RATE>10.00/Pcs</RATE><AMOUNT>100.00</AMOUNT><BILLEDQTY> 10 Pcs</BILLEDQTY><ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>Sales</LEDGERNAME><AMOUNT>100.00</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>${led("P &amp; Co", "-105.25")}${led("IGST OUTPUT", "5.00")}${led("Round Off", "0.25")}${(led("P &amp; Co", "-105.25") + led("IGST OUTPUT", "5.00") + led("Round Off", "0.25") + led("Sales", "100.00")).replaceAll("ALLLEDGER", "LEDGER")}</VOUCHER>`;
  let sent = ""; const send = async (x) => { sent = x; return `<ENVELOPE>${vch("a", "20261201", "D/1", "Sales")}${vch("b", "20261202", "D/2", "Purchases", "Yes")}${vch("c", "20261202", "D/3", "Sales", "No", "Yes")}${vch("d", "20270115", "D/4", "Sales")}</ENVELOPE>`; };
  const got = await C.imports(send, "PACT Test Company", "2026-11-05", "2026-12-31"); assert.match(sent, /<TALLYREQUEST>Export/); assert.match(sent, /1-Nov-2026/); assert.match(sent, /1-Jan-2027/); assert.equal(got.length, 3);
  const r = toImported([...got, got[0]], new Map([["D/1", { status: "verified", approved_by: "z", approved_at: "2026-12-01T00:00:00Z" }]]));
  assert.deepEqual(r.map((x) => [x.doc, x.kind, x.optional]), [["D/2", "Purchases", true], ["D/1", "Sales", false]]);
  const v = r[1]; assert.deepEqual([v.party, v.taxable, v.igst, v.gst, v.amount, v.approvedBy, v.onDashboard, v.test], ["P & Co", 100, 5, 5, 105.25, "a@b.c", true, false]); assert.equal(v.balanced, true); assert.deepEqual(v.other, [{ ledger: "Round Off", amount: 0.25 }]); assert.deepEqual(v.items, [{ item: "Kebab", qty: 10, unit: "Pcs", rate: "10.00/Pcs", amount: 100 }]);
});

test("the demo copy may be posted to in test mode; the original company, which has the same id, may not", async () => {
  const real = "Allsure Service Pvt Ltd  FY 2026-27 - (from 1-Apr-26)", c = { writeMode: "test", companyGuid: "guid-test-1" };
  assert.equal(C.writeBlock({ ...c, companyName: "Allsure PACT Import" }, "guid-test-1", "X"), ""); assert.match(C.writeBlock({ ...c, companyName: real }, "guid-test-1", "X"), /demo company/); assert.match(C.writeBlock({ ...c, companyName: "Allsure PACT Import" }, "guid-test-1", "FSIV-TEST/26-27/1"), /TEST company/);
  const T = mockTally({ companies: [{ name: real, guid: "guid-test-1" }] }), r = await C.importOne(T.send, { ...c, companyName: "Allsure PACT Import" }, job()); assert.match(r.message, /Wrong company/); assert.equal(T.imports, 0);
});
test("books: one month, only sales, purchase and notes, nothing written", async () => {
  let sent = ""; const v = (d) => `<VOUCHER VCHTYPE="Purchase"><DATE>${d}</DATE><GUID>g${d}</GUID><VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME><VOUCHERNUMBER>9</VOUCHERNUMBER><REFERENCE>B/7</REFERENCE><PARTYLEDGERNAME>V</PARTYLEDGERNAME><AMOUNT>105.00</AMOUNT></VOUCHER>`;
  const r = await C.books(async (x) => { sent = x; return `<ENVELOPE>${v("20261105")}${v("20261201")}</ENVELOPE>`; }, "Allsure PACT Import", "2026-11"); assert.equal(r.length, 1); assert.deepEqual([r[0].r, r[0].a, r[0].d], ["B/7", 105, "2026-11-05"]);
  for (const k of ["IsSales", "IsPurchase", "IsCreditNote", "IsDebitNote"]) assert.ok(sent.includes("$$" + k)); assert.ok(!/Import Data/.test(sent)); await assert.rejects(C.books(async () => "", "x", "2026-13"));
});

// ---- Stock Outward (owner, 30 Dec 2026): same state = branch transfer, other state = sale
const outPost = (gst = 0, o = {}) => ({ ...post({ voucher_no: "SOT-AF/26-27/5300", party: { code: "NB06", name: "Nutriobox (Noida)", gstin: "" }, ...o }, [item({ igsttax_amount: gst, hsn: "" })]), voucher_no: "SOT-AF/26-27/5300" });
const outCtx = (state) => { const c = ctx(); c.masters.ledgers.push({ name: "Branch", parent: "Sundry Debtors", gstin: "", state }, { name: "Branch Transfer", parent: "Sales Accounts", gstin: "", state: "" }); c.masters.voucherTypes.push({ name: "Branch Transfer-Frozen", parent: "Sales", numbering: "" }); Object.assign(c.settings, { "party:NB06": { tally: "Branch" }, "role:transfer": { tally: "Branch Transfer" }, "choice:transfer_type": { value: "Branch Transfer-Frozen" } }); return c; };
const outInv = (p, o = {}) => ({ ...V.toInvoice(p, "outward"), ...o });
test("outward in the same state is a Branch Transfer without GST, posted once", async () => {
  const c = outCtx("Uttar Pradesh"), r = V.check(outInv(outPost()), c); assert.equal(r.status, "ready", why(r)); const v = r.voucher;
  assert.deepEqual([v.register, v.voucherType, v.party, v.lines[0].ledger, v.ledgers.length, v.total], ["outward", "Branch Transfer-Frozen", "Branch", "Branch Transfer", 0, 2400]);
  const x = C.voucherXml(v); assert.match(x, /\[PACT:outward:SOT-AF\/26-27\/5300\]/); assert.match(x, />Outward to Outlets</);
  const old = { guid: "g", date: "2026-12-07", type: "Branch Transfer-Frozen", number: "1", party: "Branch", amount: 2400, optional: false, cancelled: false, tagRegister: "outward", tagDoc: "SOT-AF/26-27/5300", udfDoc: "SOT-AF/26-27/5300", udfKind: "Outward to Outlets" }; assert.equal(V.check(outInv(outPost()), { ...c, vouchers: [old] }).status, "in_tally");
  c.masters.voucherTypes[1].numbering = "Manual"; assert.equal(V.check(outInv(outPost()), c).voucher.number, "SOT-AF/26-27/5300", "manual numbering in Tally: the PACT number is used");
  const zero = outPost(); zero.raw.items.push(item({ code: "FG1", rate: 0, amount: 0, igsttax_amount: 0 })); assert.match(why(V.check(outInv(zero), c)), /have no price/);
});
test("outward to another state waits for sale price and GST, then it is a Sale with IGST", () => {
  const c = outCtx("Delhi"); assert.match(why(V.check(outInv(outPost()), c)), /no sale price and no GST/); const p = outPost(120); p.raw.items[0].hsn = "2106"; const r = V.check(outInv(p), c); assert.equal(r.status, "ready", why(r)); assert.deepEqual([r.voucher.voucherType, r.voucher.lines[0].ledger, r.voucher.total], ["Sales", "Sale Interstate", 2520]);
});
test("a document that is not proven finished is never ready", () => { const r = V.check({ ...V.toInvoice(post()), hold: "Dispatch is not finished." }, ctx()); assert.equal(r.status, "review"); assert.deepEqual(r.issues.map((x) => x.code), ["final"]); });
