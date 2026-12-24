import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ load: (u, c, next) => next(u, u.endsWith(".json") ? { ...c, importAttributes: { type: "json" } } : c) });
const { matchSupplier, otherCompany, ALL_SUPPLIERS } = await import("../src/lib/suppliers.ts");

test("PACT's zero for the letter O in Om Solution's GSTIN", () => {
  assert.equal(matchSupplier("09AAEFO3820E1ZI", "OM SOLUTIONS").supplier?.name, "Om Solution");
  assert.equal(matchSupplier("07ADQPA3109H1ZT", "").supplier?.name, "Aakriti Packaging");
});
test("every supplier is still found by its own GSTIN", () => {
  for (const s of ALL_SUPPLIERS) if (s.gstin.trim()) assert.equal(matchSupplier(s.gstin, "").supplier?.gstin.trim().toUpperCase(), s.gstin.trim().toUpperCase(), s.name);
});
test("a supplier of another company is told apart, a branch is not", () => {
  assert.equal(otherCompany("07ADQPA3109H1ZT", "09AAEFO3820E1ZI"), true);
  assert.equal(otherCompany("09AAEF03820E1ZI", "09AAEFO3820E1ZI"), false);
  assert.equal(otherCompany("07AAEFO3820E1ZX", "09AAEFO3820E1ZI"), false);
  assert.equal(otherCompany("", "09AAEFO3820E1ZI"), false);
});
