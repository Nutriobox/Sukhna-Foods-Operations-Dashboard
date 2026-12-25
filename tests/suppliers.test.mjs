import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ load: (u, c, next) => next(u, u.endsWith(".json") ? { ...c, importAttributes: { type: "json" } } : c) });
const { matchSupplier, otherCompany, ALL_SUPPLIERS } = await import("../src/lib/suppliers.ts");

test("PACT's zero for the letter O in Om Solution's GSTIN", () => {
  assert.equal(matchSupplier("09AAEFO3820E1ZI", "OM SOLUTIONS").supplier?.name, "Om Solution");
  assert.equal(matchSupplier("07ADQPA3109H1ZT", "").supplier?.name, "Aakriti Packaging");
});
test("a supplier missing from PACT's export is known by GSTIN and by name", () => {
  assert.equal(matchSupplier("07ABICS8984K1ZE", "").supplier?.name, "Sedna Horeca Pvt Ltd");
  assert.equal(matchSupplier("", "SEDNA HORECA PRIVATE LIMITED").supplier?.name, "Sedna Horeca Pvt Ltd");
});
test("a word said twice counts once, and a menu item is not what a supplier sells", async () => {
  const { matchProduct } = await import("../src/lib/pact.ts");
  assert.equal(matchProduct("Diet Coke - Cola Carbonated Soft Drink - box [24 can/box] [330 ml/can]").product.code, "RM0131");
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
test("a name spaced differently on the bill is the same supplier, part of a name is not", () => {
  assert.equal(matchSupplier("06AAHFC7366R1ZK", "COSMOS ECO FRIENDS").supplier?.name, "Cosmos Ecofriends");
  assert.equal(matchSupplier("", "Cosmos Eco Friends Pvt. Ltd.").supplier?.name, "Cosmos Ecofriends");
  assert.equal(matchSupplier("", "ECO FRIENDS").supplier, null);
});
test("one misread GSTIN character under the same name is not another company", () => {
  assert.equal(otherCompany("06AAHFC7866R1ZK", "06AAHFC7366R1ZK"), true);
  assert.equal(otherCompany("06AAHFC7866R1ZK", "06AAHFC7366R1ZK", true), false);
  assert.equal(otherCompany("07ADQPA3109H1ZT", "09AAEFO3820E1ZI", true), true);
});
