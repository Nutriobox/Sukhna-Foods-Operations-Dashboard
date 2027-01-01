// node --experimental-strip-types --test tests/packing.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { packForPact, packLabels, packsOf, withPacks } from "../src/lib/packing.ts";
const paneer = { L1: { u: "Gms", s: 1 }, L2: { u: "Kg", s: 1000 }, L3: { u: "pKT", s: 2000 } };
test("a changed packing size is kept per batch row and comes back on the same row", () => {
  const rows = [{ id: 0 }, { id: 1, pk: { l: "L2", s: "600" } }], saved = packsOf(rows);
  assert.deepEqual(saved, [null, { l: "L2", s: 600 }]); assert.equal(packsOf([{}, {}]), undefined); assert.equal(packsOf([{ pk: { l: "L2", s: "" } }]), undefined);
  assert.deepEqual(withPacks([{ id: 0 }, { id: 5 }], saved), [{ id: 0 }, { id: 5, pk: { l: "L2", s: "600" } }]); assert.deepEqual(withPacks([{ id: 0 }]), [{ id: 0 }]);
});
test("what PACT gets", () => {
  assert.deepEqual(packForPact({ l: "L2", s: "600" }, paneer), { level: "L2", unit: "Kg", size: 600 }); assert.deepEqual(packForPact({ l: "L3", s: "2000" }, paneer), { level: "L3", unit: "pKT", size: 2000 });
  assert.equal(packForPact(undefined, paneer), null); for (const s of ["", "0", "-5", "abc"]) assert.match(packForPact({ l: "L2", s }, paneer), /more than 0/); assert.match(packForPact({ l: "L9", s: "5" }, paneer), /no packing level/);
});
test("labels follow the changed size", () => {
  assert.deepEqual(packLabels([150000], [{ l: "L2", s: 600 }], paneer.L2, paneer), { uom: "Kg", size: "600", labels: 250 });
  assert.equal(packLabels([150000], [{ l: "L2", s: 1700 }], paneer.L2, paneer).labels, 89); assert.equal(packLabels([150000], undefined, paneer.L2, paneer), null);
  assert.deepEqual(packLabels([4000, 6000], [null, { l: "L2", s: 600 }], paneer.L2, paneer), { uom: "Kg", size: "1000 / 600", labels: 14 });
  assert.equal(packLabels([4000, 6000], [{ l: "L2", s: 500 }], paneer.L2, paneer).labels, 20);   // one size for a line PACT holds in two batches
});
