import test from "node:test";
import assert from "node:assert/strict";
import { EVERY, makeLive, newestPosts, packed, syncWords, waitAfter, withPosts } from "../src/lib/pactLive.ts";

const T = Date.parse("2027-01-01T05:00:00Z"), iso = (min) => new Date(T + min * 60e3).toISOString();
const line = (o = {}) => ({ code: "RM0001", name: "Butter", uom: "KG", qty: 20, baseQty: 20000, rate: 0, value: 11152, batch: "B1", mfg: "2026-12-30", exp: "2027-06-28", ...o });
const post = (id, no, min, o = {}) => ({ id, at: iso(min), docNo: "STI-26-27/" + no, date: "2027-01-01", supplier: "Sudha", billNo: "TI1", value: 11152, lines: [line()], ...o });
const bare = { code: "RM0001", name: "Butter", uom: "", qty: 0, baseQty: 20000, rate: 0.5576, value: 11152, batch: "", labels: null };
const list = (vouchers) => ({ from: "2026-12-18", synced_at: iso(0), vouchers });
const old = (no, lines = [bare], o = {}) => ({ docNo: "STI-26-27/" + no, date: "2027-01-01", supplier: "Sudha", billNo: "", value: 11152, lines, ...o });

test("a voucher posted after the report is on the list, newest first", () => {
  const v = withPosts(list([old(3064)]), [post(9, 3065, 20)]);
  assert.deepEqual(v.map((x) => x.docNo), ["STI-26-27/3065", "STI-26-27/3064"]);
  assert.equal(v[0].lines[0].mfg, "2026-12-30"); assert.equal(v[0].lines[0].rate, 0.5576);
});
test("the same voucher is never listed twice, and a later change wins", () => {
  const v = withPosts(list([old(3064)]), [post(9, 3064, 20, { value: 22304, billNo: "", lines: [line({ qty: 40, baseQty: 40000, value: 22304 })] })]);
  assert.equal(v.length, 1); assert.equal(v[0].value, 22304); assert.equal(v[0].lines[0].qty, 40);
});
test("an older post fills what the report left empty and changes nothing else", () => {
  const v = withPosts(list([old(3064)]), [post(9, 3064, -40, { value: 1 })])[0];
  assert.equal(v.billNo, "TI1"); assert.equal(v.value, 11152); assert.equal(v.lines[0].uom, "KG"); assert.equal(v.lines[0].batch, "B1"); assert.equal(v.lines[0].exp, "2027-06-28");
});
test("a label count of the report stays when the voucher is posted again unchanged, not when its quantity changed", () => {
  const l = [{ ...bare, batch: "B1", labels: 7 }];
  assert.equal(withPosts(list([old(3064, l)]), [post(9, 3064, 5)])[0].lines[0].labels, 7);
  assert.equal(withPosts(list([old(3064, l)]), [post(9, 3064, 5, { lines: [line({ baseQty: 1 })] })])[0].lines[0].labels, null);
});
test("a voucher cancelled in PACT does not come back from its old post", () => assert.equal(withPosts(list([old(3064)]), [post(8, 3060, -90)]).length, 1));
test("vouchers before the shown days are left out", () => assert.equal(withPosts(list([]), [post(8, 2509, 20, { date: "2026-11-14" })]).length, 0));
test("newest post of a voucher is kept", () => {
  const a = [post(1, 1, 0), post(2, 2, 0)];
  assert.equal(newestPosts(a, []), a);   // nothing new: the page is not redrawn
  assert.deepEqual(newestPosts(a, [post(3, 1, 1), post(1, 2, 1)]).map((p) => p.id), [2, 3]);
});
test("packing size only when it gives PACT's own number of labels", () => {
  const r = { pkgSize: "500", pkgUom: "Pkt", l1: "GM", labels: 40 };
  assert.equal(packed({ ...bare }, r).pack, "500 GM / Pkt"); assert.equal(packed({ ...bare }, r).labels, 40);
  assert.equal(packed({ ...bare, labels: 40 }, r).pack, "500 GM / Pkt"); assert.equal(packed({ ...bare, labels: 34 }, r).pack, undefined); assert.equal(packed({ ...bare, labels: 34 }, r).labels, 34);
});
test("the top bar tells the time of the last answer and when it is old", () => {
  assert.match(syncWords({ okAt: T, down: false, lastPostAt: iso(-10) }, T + 8000).text, /^PACT synced 10:30:00 am · last data 10:20 am$/);
  const w = syncWords({ okAt: T, down: true, lastPostAt: "" }, T + 60e3);
  assert.equal(w.old, true); assert.match(w.text, /not reached since 10:30 am/);
  assert.equal(syncWords({ okAt: 0, down: true, lastPostAt: "" }, T).old, true);
});

function bench() {
  const asked = [], timers = [], b = { asked, timers, hidden: false, answer: null };
  b.live = makeLive({ ask: (a) => { asked.push(a); return new Promise((ok, no) => { b.ok = ok; b.no = no; }); }, hidden: () => b.hidden, later: (f, ms) => { timers.push(ms); b.f = f; return 1; }, cancel: () => {}, now: () => T });
  return b;
}
const tick = () => new Promise((r) => setImmediate(r));
test("one question at a time, and only for what is newer", async () => {
  const b = bench(); const stop = b.live.start();
  b.live.check(); b.live.check();
  assert.deepEqual(b.asked, [null]);
  b.ok({ ok: true, last: 9, posts: [post(9, 3065, 0)] }); await tick();
  assert.equal(b.live.get().posts.length, 1); assert.equal(b.timers.at(-1), EVERY); assert.ok(EVERY < 15000);
  b.f(); assert.deepEqual(b.asked, [null, 9]);
  const before = b.live.get().posts; b.ok({ ok: true, last: 9, posts: [] }); await tick(); assert.equal(b.live.get().posts, before);
  b.hidden = true; b.f(); assert.equal(b.asked.length, 2);
  b.hidden = false; b.live.check(); assert.equal(b.asked.length, 3); stop();
});
test("it goes on by itself after PACT could not be reached, from where it was", async () => {
  const b = bench(); b.live.start();
  b.ok({ ok: true, last: 9, posts: [] }); await tick();
  b.f(); b.no(new Error("offline")); await tick();
  assert.equal(b.live.get().down, true); assert.equal(b.live.get().okAt, T); assert.equal(b.timers.at(-1), 3000);
  b.f(); b.ok({ ok: false }); await tick(); assert.equal(b.timers.at(-1), 6000);
  b.f(); assert.equal(b.asked.at(-1), 9); b.ok({ ok: true, last: 12, posts: [post(12, 3066, 0)] }); await tick();
  assert.equal(b.live.get().down, false); assert.equal(b.live.get().posts.length, 1);
  assert.equal(waitAfter(20), 30000);
});
