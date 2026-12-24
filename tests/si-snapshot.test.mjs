import test from "node:test";
import assert from "node:assert/strict";
const { fillSiDetails, withSiDetails } = await import("../src/lib/siSnapshot.ts");

const OLD = ["Doc No", "Doc Date", "Account Name", "Product Code", "Base Qty", "PurchaseRate", "Value"];
const NEW = [...OLD, "Bill No", "Product Name", "Purchase Units", "Approve Qty", "Batch No", "No Of Labels"];
const row = (doc, code, qty) => [doc, "2026-12-23T00:00:00", "Sedna", code, qty, "1", qty];
const full = [NEW, [...row("S/1", "RM1", 10), "3724", "Coke", "Carton", 5, "B1", 5], [...row("S/1", "RM1", 10), "3724", "Coke", "Carton", 5, "B2", 6]];

test("details come from the full copy, repeated products in order", () => {
  const out = fillSiDetails([OLD, row("S/1", "RM1", 10), row("S/1", "RM1", 10)], full);
  assert.deepEqual(out[0], NEW);
  assert.deepEqual(out.slice(1).map((r) => r.slice(7)), [["3724", "Coke", "Carton", 5, "B1", 5], ["3724", "Coke", "Carton", 5, "B2", 6]]);
});
test("changed quantity keeps the bill number only; a new voucher stays empty", () => {
  const out = fillSiDetails([OLD, row("S/1", "RM1", 99), row("S/2", "RM1", 10)], full);
  assert.deepEqual(out.slice(1).map((r) => r.slice(7)), [["3724", "", "", "", "", ""], ["", "", "", "", "", ""]]);
});
test("a full newest copy is used as it is, and a failed read changes nothing", async () => {
  assert.equal(await withSiDetails(full, () => assert.fail("not needed")), full);
  const old = [OLD, row("S/1", "RM1", 10)];
  assert.equal(await withSiDetails(old, async () => { throw new Error("offline"); }), old);
  assert.equal(await withSiDetails(old, async () => new Response("[]")), old);
});

test("vouchers older than the short copy's first day are kept from the full copy; newer ones it lacks are not", () => {
  const H = ["Doc No", "Doc Date", "Account Name", "Product Code", "Base Qty", "PurchaseRate", "Value"], D = ["Bill No", "Product Name", "Purchase Units", "Approve Qty", "Batch No", "No Of Labels"];
  const row = (n, d) => ["STI/" + n, d + "T00:00:00", "V", "RM1", 10, "1", 10];
  const full = [[...H, ...D], [...row(1, "2026-12-10"), "B1", "X", "Kg", 1, "L1", 1], [...row(2, "2026-12-14"), "B2", "X", "Kg", 1, "L2", 2], [...row(3, "2026-12-15"), "B3", "X", "Kg", 1, "L3", 3]];
  const out = fillSiDetails([H, row(2, "2026-12-14"), row(4, "2026-12-16")], full);
  assert.deepEqual(out.slice(1).map((r) => [r[0], r[7]]), [["STI/1", "B1"], ["STI/2", "B2"], ["STI/4", ""]]);
});
