import test from "node:test";
import assert from "node:assert/strict";
const { driveJobs, driveRows, dayIST, fileName, DATA_HEAD } = await import("../src/lib/billDrive.ts");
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
test("the data sheet: a row per item, one bill per invoice, newest first, with the PDF's link", () => {
  const item = { name: "Mug", hsn: "1", qty: 2, uom: "Nos", price: null, net: 10, taxRate: "5%", gst: 0.5, gross: 10.5 };
  const x = (id, o = {}) => ({ ...b(id, o), bill: { vendorGst: "09A", dateFull: "23-Dec-2026", items: [item, item] } });
  const rows = driveRows([x(1), x(2), x(3, { invoice: "7" })], [{ bill_id: 1, file_id: "f1", name: "n" }]);
  assert.deepEqual(rows.map((r) => r[3]), ["7", "7", "CFE/GST/1266", "CFE/GST/1266"]);
  assert.ok(rows.every((r) => r.length === DATA_HEAD.length));
  assert.equal(rows[2].at(-1), "https://drive.google.com/file/d/f1/view");
  assert.equal(rows[0][9], "");
});
