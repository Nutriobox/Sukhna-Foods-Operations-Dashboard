// node --test tests/sp-reprint.test.mjs  (owner 2026-12-23: Secondary "Reprint stickers", same as FG)
import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../src/lib/sp-reprint.ts";

test("ref carries voucher and count the way the robot reads it", () => {
  assert.equal(R.reprintRef("4578", 29), "DASH-SP-99004578030029");
  assert.match(R.reprintRef("4578", 500), /^DASH-SP-99(\d{6})03(\d{4})$/);
});
test("financial year changes on 1 April, Indian time", () => {
  assert.equal(R.finYear(new Date("2026-12-23T11:00:00Z")), "26-27");
  assert.equal(R.finYear(new Date("2027-03-31T18:00:00Z")), "26-27");
  assert.equal(R.finYear(new Date("2027-03-31T19:00:00Z")), "27-28");
});
test("voucher is found in PACT's report only, quantities added up", () => {
  const rows = [
    { job_name: "A", batch: "Batch 1", ssp: [{ doc: "SSP-26-27/4578", qty: 20 }, { doc: "SSP-26-27/4579", qty: 1 }] },
    { job_name: "A", batch: "Batch 2", ssp: [{ doc: "SSP-26-27/4578", qty: 9 }] },
  ];
  assert.deepEqual(R.findVoucher(rows, "ssp-26-27/4578"), { doc: "SSP-26-27/4578", qty: 29, job: "A", batch: "Batch 1" });
  assert.equal(R.findVoucher(rows, "SSP-26-27/457"), null);
});
test("a waiting or running robot command is never replaced", () => {
  const now = Date.parse("2026-12-23T11:00:00Z"), t = (s) => new Date(now - s * 1000).toISOString();
  assert.equal(R.robotBusy({ id: "a", at: t(5) }, { id: "b", at: t(900), ok: true }, now), true);     // not taken yet
  assert.equal(R.robotBusy({ id: "a", at: t(60) }, { id: "a", at: t(60), result: "running" }, now), true);
  assert.equal(R.robotBusy({ id: "a", at: t(60) }, { id: "a", at: t(50), ok: false, result: "x" }, now), false);
  assert.equal(R.robotBusy({ id: "a", at: t(3600) }, { id: "b", at: t(900), ok: true }, now), false);  // old, robot was off
  assert.equal(R.robotBusy(null, null, now), false);
});
test("the lock window's step follows the robot, then the screen", () => {
  const S = R.reprintStage;
  assert.equal(S("pending", undefined, null), "wait");
  assert.equal(S("running", undefined, null), "open");   // robot without steps
  assert.equal(S("running", "open", null), "open");
  assert.equal(S("running", "make", null), "make");
  assert.equal(S("done", "make", null), "print");
  assert.equal(S("done", "make", "sending"), "print");
  assert.equal(S("done", "make", "printed"), "printed");
  assert.equal(S("done", "make", "failed"), "failed");
  assert.equal(S("failed", "open", null), "failed");
});
