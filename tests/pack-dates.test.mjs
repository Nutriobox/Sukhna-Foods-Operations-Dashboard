import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(/^\.\/(billDates|dateCheck)$/.test(s) ? s + ".ts" : s, c) });
const { lastGood, packDates, parsePack } = await import("../src/lib/packDates.ts");
const R = (mfg, exp, best = null) => ({ mfg, exp, best }), T = "2026-12-30";
test("both readings alike: taken as they are, day first", () => assert.deepEqual(packDates([R("05/12/26", "04/09/27"), R("05/12/26", "04/09/27")], T), { mfg: "2026-12-05", exp: "2027-09-04" }));
test("readings that differ, or only one, are asked about", () => {
  assert.match(packDates([R("05/12/26", ""), R("05/11/26", "")], T).mfgAsk, /05\/12\/2026 or 05\/11\/2026/);
  assert.equal(packDates([R("05/12/26", ""), null], T).mfgAsk, "hard to read"); assert.deepEqual(packDates([R("", ""), null], T), { mfg: "", exp: "" });
});
test("best before a number of months from packaging", () => {
  assert.equal(lastGood("2026-12-05", { n: 9, unit: "month" }), "2027-09-04"); assert.equal(lastGood("2026-12-01", { n: 1, unit: "month" }), "2026-12-31");
  assert.equal(lastGood("2026-08-31", { n: 6, unit: "month" }), "2027-02-28"); assert.equal(lastGood("2026-12-05", { n: 2, unit: "year" }), "2028-12-04"); assert.equal(lastGood("2026-12-05", { n: 10, unit: "day" }), "2026-12-15");
  const b = { n: 9, unit: "month" }; assert.equal(packDates([R("05/12/26", "", b), R("05/12/26", "", b)], T).exp, "2027-09-04"); assert.equal(packDates([R("05/12/26", "", b), R("05/12/26", "")], T).exp, "");
});
test("month only, future and unreadable answers", () => {
  const m = packDates([R("12/2026", "08/2027"), R("12/2026", "08/2027")], T); assert.ok(m.mfgMonth && m.expMonth);
  assert.equal(packDates([R("05/01/27", ""), R("05/01/27", "")], T).mfgAsk, "in the future"); assert.equal(parsePack("sorry"), null);
  assert.deepEqual(parsePack('{"mfg":"5/12/26","exp":null,"best":{"n":9,"unit":"months"}}'), R("5/12/26", "", { n: 9, unit: "month" }));
});
