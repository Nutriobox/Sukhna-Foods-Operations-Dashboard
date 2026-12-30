// node --test tests/pact-tally-daily.test.mjs    The daily run: order, waiting, retries.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
// only the pure part is loaded: the rest needs the server
const src = fs.readFileSync(new URL("../src/lib/pactTally/daily.ts", import.meta.url), "utf8"), cut = src.slice(src.indexOf("export type Step"), src.indexOf("type Run =")), f = new URL("./.daily-pure.ts", import.meta.url); fs.writeFileSync(f, cut); const D = await import(f.href); fs.unlinkSync(f);
const T = (hm) => Date.parse(`2026-12-31T${hm}:00+05:30`), day = "2026-12-31";
test("each step waits for its time and for the one before it", () => {
  const s = D.newSteps(); assert.equal(D.stepNow(s, day, "scheduled", T("03:59")), null); assert.equal(D.stepNow(s, day, "scheduled", T("04:00")).key, "ledgers"); D.settle(s, "ledgers", { state: "wait" }, T("04:00")); assert.equal(D.stepNow(s, day, "scheduled", T("04:12")).key, "ledgers", "not finished: nothing else starts");
  D.settle(s, "ledgers", { state: "done" }, T("04:01")); assert.equal(D.stepNow(s, day, "scheduled", T("04:02")), null, "4:05 has not come"); assert.equal(D.stepNow(s, day, "scheduled", T("04:05")).key, "parties"); assert.equal(D.stepNow(s, day, "test", T("01:00")).key, "parties", "a test does not wait for the clock");
  assert.equal(D.stepNow(D.newSteps(), day, "scheduled", T("11:30")).key, "ledgers", "a missed run is done later the same day"); assert.deepEqual(D.PLAN.map((x) => x[2]), ["04:00", "04:05", "04:10", "04:15", "04:20", "04:30"]);
});
test("an error is tried five times, five minutes apart; then the rest is left out and the report still comes", () => {
  const s = D.newSteps(); let t = T("04:00"); for (let i = 1; i <= 4; i++) { D.settle(s, "ledgers", { state: "error", error: "x" }, t); assert.equal(s[0].status, "running"); assert.equal(D.stepNow(s, day, "scheduled", t + 60000), null); t += 5 * 60000; assert.equal(D.stepNow(s, day, "scheduled", t).key, "ledgers"); }
  D.settle(s, "ledgers", { state: "error", error: "x" }, t); assert.deepEqual(s.map((x) => x.status), ["failed", "skipped", "skipped", "skipped", "skipped", "waiting"]); assert.equal(D.stepNow(s, day, "scheduled", T("04:30")).key, "report"); D.settle(s, "report", { state: "done" }, T("04:30")); assert.equal(D.outcome(s), "failed");
});
test("a switched-off PC is waiting, not an error; India's date and time", () => { const s = D.newSteps(); for (let i = 0; i < 50; i++) D.settle(s, "ledgers", { state: "wait", error: "PC off" }, T("04:00") + i * 60000); assert.deepEqual([s[0].status, s[0].tries], ["running", 0]); assert.equal(D.istDay(Date.parse("2026-12-30T22:30:00Z")), "2026-12-31"); assert.equal(D.istTime(Date.parse("2026-12-30T22:30:00Z")), "04:00"); });
