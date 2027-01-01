// node --test tests/pact-tally-auto.test.mjs    Automatic posting.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as A from "../src/lib/pactTally/auto.ts";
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
test("review icon: wrong PACT data is red, open links or confirmations are orange, nothing open is green", () => {
  const R = (...i) => A.review({ status: i.length ? "review" : "ready", issues: i.map(([code, message = code]) => ({ code, message })) }).status;
  assert.equal(R(), "ok"); assert.equal(R(["party"], ["item"], ["final"], ["posted"], ["existing"]), "review"); assert.equal(R(["party"], ["amount"]), "failed"); for (const c of ["hsn", "gstin", "lines", "tax"]) assert.equal(R([c]), "failed", c);
  assert.equal(R(["tax", 'Tally item "X" has no GST rate, so the tax on it cannot be checked.']), "review"); assert.equal(A.review({ status: "in_tally", issues: [] }).status, "ok");
});
test("older documents: only a TEST company, never a real one", () => {
  const a = { ...auto(), since: "2026-12-30", history_from: "2026-04-01" };
  assert.equal(A.historyFrom(a, "PACT Test Company"), "2026-04-01");
  for (const c of ["Allsure Services Pvt Ltd", "Allsure PACT Import", "Attest Foods", "", null]) assert.equal(A.historyFrom(a, c), "");
  assert.equal(A.historyFrom({ ...a, history_from: null }, "PACT Test Company"), "");
  assert.equal(A.historyFrom({ ...a, history_from: "2027-02-01" }, "PACT Test Company"), "");
});
test("older documents: looked at again soon, daily or weekly", () => {
  const H = 3600000, t = (why, o = {}) => A.againIn({ go: false, green: false, why, ...o });
  assert.equal(t([], { go: true }), 60000); assert.equal(t([], { green: true }), 24 * H);
  assert.equal(t(["Tally has not been checked for this date yet."]), 5 * 60000);
  assert.equal(t(["2 item(s) not linked to a Tally item: a; b"]), 24 * H);
  assert.equal(t(["PACT sent no price: every line is 0."]), 7 * 24 * H);
});
test("a cost that cannot be right is not believed", async () => {
  const { oddCost } = await import("../src/lib/pactTally/validate.ts"), l = (name, unit, qty, baseQty, amount) => oddCost({ name, unit, qty, baseQty, amount });
  assert.ok(l("Penne Pasta (10 Kg)", "Carton", 1, 10000, 800000)); assert.ok(l("Mint Chutney (500 Gms*2 Pkt)", "Bunch", 1, 1000, 47586)); assert.ok(l("Oregano Spice Mix Sachet (150 Pcs)", "Pkt", 1, 300, 51000));
  assert.ok(!l("Rational Tablet (Blue)", "Box", 1, 100, 5743)); assert.ok(!l("Refined Oil", "Tin", 1, 15000, 2100)); assert.ok(!l("350ml Salsa Jar with Lid (72 Pcs/Carton)", "Carton", 1, 72, 784.8)); assert.ok(!l("Pizza Base (150 Gms/4 Pcs)", "Pkt", 2, 1200, 90));
});
test("an item only written differently is the same item, nothing more", async () => {
  const { matcher } = await import("../src/lib/pactTally/automatch.ts"), m = matcher({ ledgers: [], items: [{ name: "Pita Bread(6pcs)", unit: "pkt" }, { name: "PALAK GRAVY 1KG", unit: "KG" }, { name: "Dal 1.5 Kg", unit: "Pkt" }, { name: "Oats (1 Kg)", unit: "Pkt" }, { name: "Oats 1-Kg", unit: "Pkt" }] }), s = (name, unit) => { const x = m.item({ name, unit }); return x?.sure ? x.tally : ""; };
  assert.equal(s("Pita Bread (6 Pcs)", "Pkt"), "Pita Bread(6pcs)"); assert.equal(s("Palak Gravy (1 Kg)", "Kg"), "PALAK GRAVY 1KG"); assert.equal(m.renamed("Palak Gravy (1 Kg)", "Kg"), "PALAK GRAVY 1KG");
  assert.equal(s("Pita Bread (6 Pcs)", "Box"), ""); assert.equal(s("Dal 15 Kg", "Pkt"), ""); assert.equal(s("Oats 1 Kg", "Pkt"), ""); assert.equal(s("Pita Bread (8 Pcs)", "Pkt"), "");
});
