// node --test tests/pact-tally-auto.test.mjs    Automatic posting, and the printed Tax Invoice.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as A from "../src/lib/pactTally/auto.ts";
import * as T from "../src/lib/pactTally/taxInvoice.ts";
const C = createRequire(import.meta.url)("../connector/pact-tally/core.js");

const now = Date.parse("2026-12-31T12:00:00Z"), inv = (o = {}) => ({ documentId: "FSIV-AF/26-27/2000", branch: "AF", register: "sales", date: "2026-12-31", receivedAt: "2026-12-31T10:00:00Z", ...o });
const auto = (o = {}) => ({ enabled: true, since: "2026-12-30", edu: true, ...o }), posted = { from: "2026-04-01", to: "2026-12-31", syncedAt: "2026-12-31T11:00:00Z", docs: new Map() }, ready = { status: "ready", issues: [], inTally: null };
const go = (o = {}) => A.next(o.inv || inv(), o.e || ready, o.job, o.auto || auto(), "posted" in o ? o.posted : posted, o.stop || "", now);

test("goes by itself only when everything is right", () => {
  assert.equal(go().go, true); assert.equal(go().green, false);
  for (const [o, re] of [
    [{ auto: auto({ enabled: false }) }, /switched off/], [{ inv: inv({ date: "2026-12-29" }) }, /Older invoices are never posted/], [{ inv: inv({ date: "2027-01-05" }) }, /1st, 2nd or 31st/],
    [{ inv: inv({ receivedAt: "2026-12-31T11:30:00Z" }) }, /posted list to be read again/],
    [{ stop: "Offline." }, /Waiting for Tally: Offline/], [{ e: { status: "review", inTally: null, issues: [{ code: "hsn", message: "no HSN" }] } }, /no HSN/]]) { const r = go(o); assert.equal(r.go, false); assert.equal(r.green, false); assert.match(r.why.join(), re); }
  assert.equal(go({ inv: inv({ date: "2027-01-05" }), auto: auto({ edu: false }) }).go, true);
});
test("never twice: a sent, unclear or verified invoice is not sent again", () => {
  for (const status of ["queued", "posting", "unknown", "review", "verified"]) assert.equal(go({ job: { status, attempts: 1, updated_at: "2026-12-31T01:00:00Z" } }).go, false, status);
  assert.equal(go({ job: { status: "verified", attempts: 1 } }).green, true);
  const ch = go({ job: { status: "verified", attempts: 1, tally_voucher_no: "7" }, e: { status: "review", inTally: null, issues: [{ code: "existing", message: "Already in Tally (Sales 7) but different: total" }] } }); assert.deepEqual([ch.go, ch.green], [false, false]); assert.match(ch.why[0], /changed after that/);
  assert.equal(go({ e: { status: "in_tally", issues: [], inTally: { number: "5", optional: false } } }).green, true); assert.equal(go({ e: { status: "in_tally", issues: [], inTally: { number: "5", optional: true } } }).green, false);
});
test("a correction after posting: flagged and compared, never a second voucher", () => {
  const j = (o = {}) => ({ status: "verified", attempts: 1, tally_voucher_no: "129", src: "a", ...o }), r = go({ inv: inv({ content: "b" }), job: j() });
  assert.deepEqual([r.go, r.green, r.recheck], [false, false, true]); assert.match(r.why[0], /correction after this was posted as voucher 129/);
  assert.equal(go({ inv: inv({ content: "b", hold: "not finished" }), job: j() }).recheck, false, "an unfinished correction is not compared yet"); assert.equal(go({ inv: inv({ content: "a" }), job: j() }).green, true);
  assert.equal(go({ inv: inv({ content: "b" }), job: j({ status: "failed", tally_master_id: null }) }).go, true, "never reached Tally: the new content goes"); const gone = go({ job: { status: "failed", attempts: 1, tally_master_id: "9", updated_at: "2026-12-30T00:00:00Z" } }); assert.equal(gone.go, false); assert.match(gone.why[0], /is not there now/);
});
test("a refused invoice is tried again with longer waits, five times at most", () => {
  const f = (attempts, min) => go({ job: { status: "failed", attempts, error: "busy", updated_at: new Date(now - min * 60000).toISOString() } });
  assert.equal(f(1, 1).go, false); assert.equal(f(1, 3).go, true); assert.equal(f(4, 30).go, false); assert.equal(f(4, 61).go, true); assert.equal(f(5, 9999).go, false); assert.match(f(5, 9999).why[0], /5 times: busy/);
});
test("GST and round-off are compared on the voucher read back from Tally", () => {
  const v = { date: "2026-12-31", party: "P", total: 105, voucherType: "Sales", entry: "inventory", lines: [{ item: "Momos", qty: 1, unit: "Carton", amount: 100, ledger: "Sales" }], ledgers: [{ ledger: "IGST OUTPUT", amount: 5 }] }, f = { date: "2026-12-31", party: "P", amount: 105, type: "Sales", items: [{ item: "Momos", qty: 1, unit: "Carton", amount: 100 }] };
  assert.equal(C.differs({ ...f, ledgers: [{ ledger: "IGST OUTPUT", amount: 5 }] }, v), ""); assert.match(C.differs({ ...f, ledgers: [{ ledger: "CGST OUTPUT", amount: 5 }] }, v), /ledger/); assert.match(C.differs({ ...f, ledgers: [{ ledger: "IGST OUTPUT", amount: 4 }] }, v), /igst output 4/i);
});
test("amounts in words as Tally writes them", () => {
  assert.equal(T.inWords(5710), "INR Five Thousand Seven Hundred Ten Only"); assert.equal(T.inWords(271.92), "INR Two Hundred Seventy One and Ninety Two paise Only"); assert.equal(T.inWords(1234567), "INR Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Only");
});
test("the tax invoice shows only what is known and keeps every line over several pages", () => {
  const m = (s, f, z) => s.length * z * 0.018, d = (n, hsn = "20049000") => ({ number: "X/1", date: "2026-12-31", buyer: { name: "P", gstin: "", state: "", code: "", addr: [] }, terms: "", lines: Array.from({ length: n }, (_, i) => ({ name: "Item " + i, hsn, qty: 1, unit: "Carton", amount: 100, tax: 5 })), cgst: 0, sgst: 0, igst: 5 * n, roundOff: 0, total: 105 * n, names: { cgst: "", sgst: "", igst: "IGST OUTPUT", round: "" } });
  const one = T.layout(d(1, "-"), m), txt = (p) => p.flat().filter((x) => x.k === "t").map((x) => x.s); assert.equal(one.length, 1); assert.ok(txt(one).includes("105.00")); assert.ok(!txt(one).includes("undefined")); assert.ok(!/bank/i.test(txt(one).join()));
  const many = T.layout(d(90), m); assert.ok(many.length > 1); for (let i = 0; i < 90; i++) assert.equal(txt(many).filter((x) => x === "Item " + i).length, 1); assert.ok(many.flat().every((x) => (x.y ?? x.y2) < T.PAGE.h - 0.5));
});
test("review icon: wrong PACT data is red, open links or confirmations are orange, nothing open is green", () => {
  const R = (...i) => A.review({ status: i.length ? "review" : "ready", issues: i.map(([code, message = code]) => ({ code, message })) }).status;
  assert.equal(R(), "ok"); assert.equal(R(["party"], ["item"], ["final"], ["posted"], ["existing"]), "review"); assert.equal(R(["party"], ["amount"]), "failed"); for (const c of ["hsn", "gstin", "lines", "tax"]) assert.equal(R([c]), "failed", c);
  assert.equal(R(["tax", 'Tally item "X" has no GST rate, so the tax on it cannot be checked.']), "review"); assert.equal(A.review({ status: "in_tally", issues: [] }).status, "ok");
});
