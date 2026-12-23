import test from "node:test";
import assert from "node:assert/strict";
const { driveJobs, dayIST, fileName } = await import("../src/lib/billDrive.ts");
const b = (id, o = {}) => ({ id, received: "2026-12-23T10:00:00Z", vendor: "Calpro Pvt. Ltd.", vendorKey: "CALPRO", invoice: "CFE/GST/1266", voided: false, hasScan: true, ...o });
test("day in India, and safe names", () => {
  assert.equal(dayIST("2026-12-22T19:00:00Z"), "2026-12-23");
  assert.equal(fileName(b(1)), "CFE-GST-1266 - Calpro Pvt. Ltd..pdf");
  assert.match(fileName(b(7, { invoice: "" })), /^No invoice no - bill 7 - /);
});
test("one file per invoice; voided, old and scanless bills are left out; a corrected number renames", () => {
  assert.deepEqual(driveJobs([b(3), b(2), b(1, { voided: true })], []).map((j) => j.id), [2]);
  assert.equal(driveJobs([b(1, { received: "2026-12-20T10:00:00Z" }), b(2, { hasScan: false })], []).length, 0);
  assert.equal(driveJobs([b(1, { voided: true }), b(2)], [{ bill_id: 1, file_id: "f", name: fileName(b(1)) }]).length, 0);
  assert.equal(driveJobs([b(1)], [{ bill_id: 1, file_id: "f", name: "old.pdf" }])[0].fileId, "f");
});
