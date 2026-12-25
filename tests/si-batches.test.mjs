import test from "node:test";
import assert from "node:assert/strict";
const { batchParts, batchesByItem } = await import("../src/lib/siBatches.ts");

test("one batch carries the whole line", () => {
  assert.deepEqual(batchParts(10, [{ qty: 0, mfg: "2026-06-01", exp: "" }]), [{ qty: 10, mfg: "2026-06-01", exp: "" }]);
  assert.match(batchParts(10, [{ qty: 0, mfg: "", exp: "" }]), /manufactured date/);
  assert.match(batchParts(0, [{ qty: 0, mfg: "2026-06-01", exp: "" }]), /more than 0/);
});
test("a split line becomes one part per batch, each with its own dates", () => {
  assert.deepEqual(batchParts(10, [{ qty: 4, mfg: "2026-06-01", exp: "2027-05-31" }, { qty: 6, mfg: "2026-07-15", exp: "" }]),
    [{ qty: 4, mfg: "2026-06-01", exp: "2027-05-31" }, { qty: 6, mfg: "2026-07-15", exp: "" }]);
  assert.equal(batchParts(1, [{ qty: 0.333, mfg: "a", exp: "" }, { qty: 0.333, mfg: "a", exp: "" }, { qty: 0.334, mfg: "a", exp: "" }]).length, 3);
});
test("a split that is incomplete is refused with the reason", () => {
  assert.match(batchParts(10, [{ qty: 4, mfg: "2026-06-01", exp: "" }, { qty: "", mfg: "2026-07-15", exp: "" }]), /batch 2 has no quantity/);
  assert.match(batchParts(10, [{ qty: 4, mfg: "2026-06-01", exp: "" }, { qty: 6, mfg: "", exp: "" }]), /batch 2 has no manufactured date/);
  assert.match(batchParts(10, [{ qty: 4, mfg: "a", exp: "" }, { qty: 5, mfg: "a", exp: "" }]), /add up to 9, but the line is 10/);
});
test("PACT's batches go back to the right bill items", () => {
  // bill items 0 (split in two) and 2 (item 1 was left out of PACT): PACT lines 1, 2, 3
  const m = batchesByItem([0, 0, 2], [{ line: 3, batch: "C", mfg: "m3", exp: "e3" }, { line: 1, batch: "A", mfg: "m1", exp: "e1" }, { line: 2, batch: "B", mfg: "m2", exp: "e2" }]);
  assert.deepEqual(m.get(0), { batch: "A, B", mfg: "m1", exp: "e1" });
  assert.deepEqual(m.get(2), { batch: "C", mfg: "m3", exp: "e3" });
  assert.equal(m.has(1), false);
  assert.equal(batchesByItem([0], null).size, 0);
});
