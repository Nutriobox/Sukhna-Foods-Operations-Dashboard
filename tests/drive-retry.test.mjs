import test from "node:test";
import assert from "node:assert/strict";
import { needsDrive, nextForDrive } from "../src/lib/driveRetry.ts";
const now = Date.parse("2026-12-26T12:00:00Z");
const bill = (id, item = {}, more = {}) => ({ id, scanUrl: "x.pdf", dateFull: "26-Dec-2026", addedAt: "2026-12-26T10:00:00Z", voided: false, items: [{ uploaded: false, ...item }], ...more });
test("what still goes to Google Drive", () => {
  assert.equal(needsDrive(bill(1), now, false), true);
  assert.equal(needsDrive(bill(1, { driveUrl: "u" }), now, false), false);
  assert.equal(needsDrive(bill(1, { driveUrl: "u", driveTest: true }), now, false), true);   // only in the test folder
  assert.equal(needsDrive(bill(1, { driveUrl: "u", driveTest: true }), now, true), false);
  assert.equal(needsDrive(bill(1, { driveUrl: "u", uploaded: true }, { voided: true }), now, false), true);   // posted: its mark changes
  assert.equal(needsDrive(bill(1, { driveUrl: "u", uploaded: true, drivePosted: true }, { voided: true }), now, false), false);
  assert.equal(needsDrive(bill(1, {}, { voided: true }), now, false), false);
  assert.equal(needsDrive(bill(1, {}, { scanUrl: "" }), now, false), false);
  assert.equal(needsDrive(bill(1, {}, { addedAt: "2026-12-01T10:00:00Z" }), now, false), false);
  assert.equal(needsDrive(bill(1, {}, { addedAt: undefined }), now, false), false);
});
test("a failed one waits longer each time and does not hold the others up", () => {
  const tries = new Map([[1, { n: 1, at: now - 30000 }]]);
  assert.equal(nextForDrive([bill(2), bill(1)], tries, now, false).id, 2);
  assert.equal(nextForDrive([bill(1)], tries, now, false), undefined);
  assert.equal(nextForDrive([bill(1)], tries, now + 31000, false).id, 1);
  assert.equal(nextForDrive([bill(1)], new Map([[1, { n: 30, at: 0 }]]), now, false), undefined);
});
