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
