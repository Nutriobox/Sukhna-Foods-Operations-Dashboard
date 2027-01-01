import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(s.startsWith("./") && !/\.\w+$/.test(s) ? s + ".ts" : s, c), load: (u, c, next) => next(u, u.endsWith(".json") ? { ...c, importAttributes: { type: "json" } } : c) });
const { batchFactor, isManual, qtyInUnit, qtyMoney, qtyToConfirm, savedDiffers, setQty } = await import("../src/lib/purchaseQty.ts");
const { lineFactor } = await import("../src/lib/units.ts");
const { rowQty, rowsToSave, startBatches } = await import("../src/lib/billDates.ts");
const { fromEarlier } = await import("../src/lib/knownUnits.ts");
const { batchParts } = await import("../src/lib/siBatches.ts");

const P = (levels) => ({ levels });
const curd = P({ L1: { u: "Gms", s: 1 }, L2: { u: "Matka", s: 4500 } }), cheese = P({ L1: { u: "Gms", s: 1 }, L2: { u: "Kg", s: 1000 }, L3: { u: "Carton", s: 12000 } }), butter = P({ L1: { u: "Gms", s: 1 }, L2: { u: "Pkt", s: 500 }, L3: { u: "Carton", s: 20000 } });
const dahi = { name: "skr", qty: 1, uom: "Nos", net: 23900, pactUnit: "Matka" }, kg = { name: "Cheese, 1 Kg", qty: 100, uom: "Kg", net: 36500, pactUnit: "Kg" };

test("15 Matka instead of 1: quantity, receipt and rate follow, the bill does not change", () => {
  const it = { ...dahi, ...setQty(curd, dahi, "Matka", 15, 1) };
  assert.deepEqual([it.qty, it.net, it.pactQty, it.qtyWas, it.qtyManual], [1, 23900, 15, 1, true]);
  assert.equal(it.qty * lineFactor(curd, it, "Matka"), 15);
  const m = qtyMoney(it, "Matka"); assert.equal(Math.round(m.rateNow * 100) / 100, 1593.33); assert.equal(m.atOldRate, 358500); assert.equal(m.diff, 334600);
  assert.ok(qtyToConfirm(it, "Matka")); assert.ok(!qtyToConfirm({ ...it, qtyOk: 15 }, "Matka")); assert.ok(qtyToConfirm({ ...it, qtyOk: 14 }, "Matka"));
});
test("also where the bill's unit converts by itself", () => {
  const it = { ...kg, ...setQty(cheese, kg, "Kg", 95.5, 100) };
  assert.equal(it.qty * lineFactor(cheese, it, "Kg"), 95.5); assert.ok(isManual(it, "Kg")); assert.ok(!isManual(it, "Carton"));
});
test("back to the bill: empty, 0, or the bill's own quantity", () => {
  const it = { ...kg, ...setQty(cheese, kg, "Kg", 95, 100) };
  for (const n of [null, 0, 100]) { const b = { ...it, ...setQty(cheese, it, "Kg", n, null) }; assert.equal(b.qtyManual, undefined); assert.equal(b.pactQty, undefined); assert.equal(b.qty * lineFactor(cheese, b, "Kg"), 100); }
  const box = { name: "Butter", qty: 1, uom: "Box", net: 11239, pactUnit: "Pkt", pactQty: 40 }, m = { ...box, ...setQty(butter, box, "Pkt", 38, 40) };   // 40 was counted or known from PACT, the bill has no conversion
  assert.equal({ ...m, ...setQty(butter, m, "Pkt", null, null) }.pactQty, 40);
});
test("a first count is an entry by hand, with no old quantity to compare", () => {
  const milk = { name: "SUPREME", qty: 1, uom: "Nos", net: 1600 }, p = setQty(P({ L1: { u: "ML", s: 1 } }), milk, "ML", 336960, null);
  assert.equal(p.qtyManual, true); assert.equal(p.qtyWas, undefined); assert.equal(qtyMoney({ ...milk, ...p }, "ML"), null);
});
test("batches keep their own quantities; only the total is compared", () => {
  const three = { ...kg, batches: [{ mfg: "2026-11-24", exp: "2027-11-23", qty: 40 }, { mfg: "2026-11-23", exp: "2027-11-22", qty: 24 }, { mfg: "2026-12-15", exp: "2027-12-14", qty: 36 }] };
  for (const it of [three, { ...three, ...setQty(cheese, three, "Kg", 90, 100) }]) {
    const rows = startBatches(it), f = batchFactor(cheese, it, "Kg"); assert.deepEqual(rows.map((r) => rowQty(r, f)), [40, 24, 36]);
    assert.deepEqual(rowsToSave(rows, f).batches.map((b) => b.qty), [40, 24, 36]);
    const typed = rowsToSave([{ ...rows[0], read: undefined, qty: 30 }, rows[1], rows[2]], f), again = startBatches({ ...it, ...typed });   // saved and opened again
    assert.deepEqual(again.map((r) => rowQty(r, f)), [30, 24, 36]);
  }
  const b = [40, 24, 36].map((qty) => ({ qty, mfg: "01/01/2027", exp: "" }));
  assert.match(batchParts(90, b), /add up to 100, but the line is 90/); assert.equal(batchParts(90, [{ ...b[0], qty: 30 }, b[1], b[2]]).length, 3);
});
test("another unit: the same goods; unknown size: the correction goes", () => {
  const it = { ...kg, ...setQty(cheese, kg, "Kg", 96, 100), qtyOk: 96 }, c = qtyInUnit(cheese, it, "Carton");
  assert.deepEqual([c.pactUnit, c.pactQty, c.qtyOk], ["Carton", 8, 8]); assert.equal(qtyInUnit(cheese, it, "Bag").qtyManual, undefined);
});
test("a corrected quantity teaches nothing about the next bill", () => {
  const prod = () => ({ name: "Curd", code: "RM0024", ...curd }), past = (o) => [{ id: 1, vendor: "Anada Dairy", dateFull: "01-Jan-2027", items: [{ ...dahi, name: "skm mat", uploaded: true, pactLines: [{ code: "RM0024", unit: "Matka", qty: 15, base: 67500 }], ...o }] }];
  const go = (o) => fromEarlier(past(o), { id: 2, vendor: "Anada Dairy", dateFull: "02-Jan-2027" }, { name: "skm mat", qty: 7, uom: "Nos" }, prod, (x) => x.vendor);
  assert.equal(go({ qtyManual: true, qtyWas: 1 }), null); assert.ok(go({}));
});
test("what PACT saved against what was sent", () => {
  const sent = [{ code: "RM1", qty: 40, baseQty: 40000 }, { code: "RM1", qty: 24, baseQty: 24000 }];
  assert.equal(savedDiffers(sent, [{ code: "rm1", baseQty: 64000 }]), ""); assert.match(savedDiffers(sent, [{ code: "RM1", baseQty: 100000 }]), /RM1: 100000 in PACT instead of 64000/); assert.match(savedDiffers(sent, []), /RM1: 0/);
});
