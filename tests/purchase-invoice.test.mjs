import test from "node:test";
import assert from "node:assert/strict";
const { libraryStatus, isoDate, nearInvoice } = await import("../src/lib/purchaseInvoice.ts");
const base = { voided: false, uploaded: false, pactDocs: [], failed: [], hasScan: true, stamp: { gateNo: true, storeChecked: true }, sameBills: [], alreadyInPact: [], posting: false };
const st = (x) => libraryStatus({ ...base, ...x }).status;
test("status of a bill", () => {
  assert.equal(st({}), "ok");
  assert.equal(st({ stamp: null }), "pending");
  assert.equal(st({ posting: true }), "pending");
  assert.equal(st({ stamp: { gateNo: true, storeChecked: false } }), "review");
  assert.equal(st({ failed: [{ label: "Totals", detail: "x" }], stamp: null }), "review");
  assert.equal(st({ hasScan: false, stamp: null }), "review");
  assert.equal(st({ sameBills: [{ id: 88, inPact: false }] }), "review");
  assert.equal(st({ alreadyInPact: ["STI-26-27/519"] }), "review");
  assert.equal(st({ uploaded: true, voided: true }), "pact"); // a posted bill is frozen as voided too
  assert.equal(st({ voided: true }), "void");
});
test("dates", () => {
  assert.equal(isoDate("04-Jun-2026"), "2026-06-04");
  assert.equal(isoDate(""), "");
  assert.ok(nearInvoice("2026-06-04", "2026-06-04") && !nearInvoice("2026-06-04", "2026-12-04") && !nearInvoice("", "2026-06-04"));
});
