import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
// units.ts only needs canonUnit from pact.ts, which loads JSON the plain test runner cannot.
registerHooks({ resolve: (s, c, next) => (s === "./pact" ? { url: "data:text/javascript,export const canonUnit=(u)=>String(u).toLowerCase().replace(/[^a-z]/g,'').replace(/s$/,'')", shortCircuit: true } : next(s, c)) });
const { lineFactor, needsCount, pactPack } = await import("../src/lib/units.ts");
const film = { levels: { L1: { u: "Roll", s: 1 }, L2: { u: "Carton", s: 6 } } };
const pasta = { levels: { L1: { u: "Gms", s: 1 }, L2: { u: "Pkt", s: 500 }, L3: { u: "Carton", s: 12000 } } };
test("a weight never becomes a number of rolls by itself", () => {
  assert.equal(pactPack(film, 60, "Kgs."), null);
  assert.ok(needsCount(film, "Kgs.", "Roll"));
  assert.equal(lineFactor(film, { qty: 60, uom: "Kgs." }, "Roll"), null);
  assert.equal(60 * lineFactor(film, { qty: 60, uom: "Kgs.", pactUnit: "Roll", pactQty: 18 }, "Roll"), 18);
  assert.equal(lineFactor(film, { qty: 60, uom: "Kgs.", pactUnit: "Roll", pactQty: 18 }, "Carton"), null);
});
test("units that convert ignore a stale count", () => {
  assert.ok(!needsCount(pasta, "Kgs", "Pkt"));
  assert.equal(lineFactor(pasta, { qty: 100, uom: "Kgs", pactUnit: "Pkt", pactQty: 5 }, "Pkt"), 2);
  assert.deepEqual(pactPack(pasta, 100, "Kgs"), { unit: "Pkt", qty: 200 });
});
test("two sizes in the name: the one the product is weighed in counts", () => {
  const oil = { levels: { L1: { u: "Gms", s: 1 }, L2: { u: "Kg", s: 1000 }, L3: { u: "Tin", s: 15000 } } }, name = "Raag Gold - Refined Palmolein Oil (16.66 L), 15 Kg Tin";
  assert.deepEqual(pactPack(oil, 5, "Count", name), { unit: "Tin", qty: 5 });
  assert.equal(lineFactor(oil, { name, qty: 5, uom: "Count" }, "Kg"), 15);
  assert.ok(!needsCount(oil, "Count", "Kg", name));
});
test("pieces of unknown size are never taken for Kg", () => {
  const oil = { levels: { L1: { u: "Gms", s: 1 }, L2: { u: "Kg", s: 1000 } } };
  assert.ok(needsCount(oil, "Count", "Kg", "Palm Oil"));
  assert.equal(lineFactor(oil, { name: "Palm Oil", qty: 5, uom: "Count" }, "Kg"), null);
  assert.equal(5 * lineFactor(oil, { name: "Palm Oil", qty: 5, uom: "Count", pactUnit: "Kg", pactQty: 75 }, "Kg"), 75);
  assert.ok(!needsCount(oil, "Kgs.", "Kg", "Palm Oil"));
  assert.ok(!needsCount(film, "Nos", "Roll", "Film"));
});
test("pieces take the size printed in the name", () => {
  const milk = { levels: { L1: { u: "Gms", s: 1 }, L2: { u: "Kg", s: 1000 }, L3: { u: "Carton", s: 12000 } } };
  const name = "Maggi - Coconut Milk Powder, 1 Kg";
  assert.deepEqual(pactPack(milk, 10, "Count", name), { unit: "Kg", qty: 10 });
  assert.deepEqual(pactPack(milk, 12, "Count", name), { unit: "Kg", qty: 12 });
  assert.equal(lineFactor(milk, { name, qty: 10, uom: "Count" }, "Kg"), 1);
  assert.equal(lineFactor(milk, { name: "Milk Powder 500 g", qty: 10, uom: "Pcs" }, "Kg"), 0.5);
  assert.deepEqual(pactPack(pasta, 7, "Nos", "Pasta 500 gm"), { unit: "Pkt", qty: 7 });
  assert.equal(lineFactor(pasta, { name: "Pasta 510 g", qty: 7, uom: "Nos" }, "Pkt"), 1);
});
test("no size, several sizes, or a multipack stay unclear", () => {
  for (const name of [undefined, "Pasta", "Pasta 12 x 500 g", "Pasta 500 g x 12", "Pasta 500 g / 1 kg", "Oil 1 L"]) assert.equal(pactPack(pasta, 7, "Count", name), null, String(name));
  assert.equal(lineFactor(film, { name: "Film 2 Kg", qty: 6, uom: "Kgs" }, "Roll"), null);
});
