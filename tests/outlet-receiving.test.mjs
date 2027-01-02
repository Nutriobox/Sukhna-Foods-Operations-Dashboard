// Outlet Stock Receiving and Scanning: Stock Outward to Outlet documents (owner 2 Jan 2027).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, n) => n(s.startsWith(".") && !/\.\w+$/.test(s) ? s + ".ts" : s, c) });
const { documentLines, documentList } = await import("../src/lib/outletReceiving.ts");
const r = (product_name, outlet_qty, batch_no, x = {}) => ({ product_name, unit: "Pkt", outlet_qty, batch_no, outlet_issue_type: "Frozen", narration: "OMR 1", ...x });
const i = (name, qty, batch_no) => ({ name, qty, batch_no, unit_name: "Pkt", code: "X", exp_date: "2027-01-14" });
const p = (id, at, items, d = "2027-01-02") => ({ id, voucher_no: "SOT-AF/26-27/" + id, received_at: at, raw: { voucher_date: d, party: { name: "Nutriobox (Janakpuri)" }, items } });

test("repeated lines stay separate: ten times 1 is not one line of 10", () => {
  const d = documentLines([r("Paneer Peri-Peri", 10, "B1"), r("Vanilla", 8, "B2")], [p(1, "2027-01-02T06:30:00Z", [...Array(10).fill(i("Paneer  Peri-Peri ", 1, "B1")), i("Vanilla", 8, "B2")])], "2027-01-02T07:00:00Z");
  assert.equal(d.lines.length, 11); assert.equal(d.note, ""); assert.ok(d.exact); assert.equal(d.lines[0].type, "Frozen"); assert.equal(d.lines.reduce((a, l) => a + l.qty, 0), 18);
});
test("SOT 5056: a line taken out in PACT is not shown, and the difference is said", () => {
  const a = i("Flat Bowl", 1, "B1"), c = i("White Cheese Dressing", 1, "B9"), b = i("Pizza Box", 1, "B3");
  const d = documentLines([r("Flat Bowl", 2, "B1"), r("White Cheese Dressing", 2, "B9"), r("Pizza Box", 1, "B3")], [p(1, "2026-12-21T17:02:00Z", [a, a]), p(2, "2026-12-21T17:57:00Z", [a, a, c, c]), p(3, "2026-12-21T18:01:00Z", [a, a, b])], "2027-01-02T10:00:00Z");
  assert.deepEqual(d.lines.map((l) => l.name), ["Flat Bowl", "Flat Bowl", "Pizza Box"]); assert.match(d.note, /Taken out .*White Cheese Dressing \(B9\)/);
  assert.match(documentLines([r("A", 5, "B1")], [p(1, "2026-12-21T17:02:00Z", [i("A", 3, "B1")])], "2027-01-02T10:00:00Z").note, /differ.*3 here, 5 in the report/);
});
test("the same document sent again is one document with the same lines", () => {
  const its = [i("A", 2, "B1"), i("A", 2, "B1")], d = documentLines([r("A", 4, "B1")], [p(1, "2027-01-02T06:00:00Z", its), p(2, "2027-01-02T06:01:00Z", its)], null); assert.equal(d.lines.length, 2);
});
test("not in the report yet, changed since, or never sent", () => {
  assert.match(documentLines([], [p(1, "2027-01-02T06:00:00Z", [i("A", 1, "B")])], null).note, /not listed/);
  assert.match(documentLines([r("A", 1, "B")], [p(1, "2027-01-02T09:00:00Z", [i("A", 3, "B")])], "2027-01-02T08:00:00Z").note, /Changed in PACT/);
  const d = documentLines([r("A", 4, "B")], [], null); assert.equal(d.exact, false); assert.match(d.note, /added together/); assert.equal(d.lines[0].qty, 4);
});
test("list: one row per number, the newest first, new ones at once, dates kept to", () => {
  const rep = (doc_no, doc_time, doc_date = "2027-01-02") => ({ doc_no, doc_date, doc_time, transfer_location: "Nutriobox (Noida)", category: "Frozen", line_count: 5 });
  const L = documentList([rep("SOT-AF/26-27/5", "09:00:00"), rep("SOT-AF/26-27/6", "13:00:00")], [p(6, "2027-01-02T07:31:00Z", [i("A", 1, "B")]), p(7, "2027-01-02T08:30:00Z", [i("A", 1, "B"), i("A", 1, "B")]), p(7, "2027-01-02T08:31:00Z", [i("A", 1, "B")]), p(8, "2027-01-02T08:30:00Z", [i("A", 1, "B")], "2026-11-01")], "2026-12-03", "2027-01-02");
  assert.deepEqual(L.map((x) => x.doc.split("/").pop()), ["7", "6", "5"]); assert.equal(L[0].fresh, true); assert.equal(L[0].time, "14:00"); assert.equal(L[1].products, 5); assert.ok(!L[1].fresh);
});
test("read only", () => { const t = readFileSync(new URL("../src/app/api/outlet-receiving/route.ts", import.meta.url), "utf8"); assert.ok(!/export async function (POST|PUT|PATCH|DELETE)|method:\s*"/.test(t)); });
