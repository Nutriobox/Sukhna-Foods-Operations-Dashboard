import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ load: (u, c, n) => n(u, u.endsWith(".json") ? { ...c, importAttributes: { type: "json" } } : c), resolve: (s, c, n) => { try { return n(s, c); } catch (e) { if (s.startsWith(".") && !/\.\w+$/.test(s)) return n(s + ".ts", c); throw e; } } });
const { confirmedCode, confirmedSupplier, exactProduct } = await import("../src/lib/confirmedPicks.ts");
const { matchSupplier, addPactSuppliers, ALL_SUPPLIERS } = await import("../src/lib/suppliers.ts");

const who = (x) => x.items[0]?.pactSupplier || x.vendor;
const bill = (id, vendor, item, more = {}) => ({ id, vendor, vendorGst: "", voided: false, items: [{ name: "Basa Fish Full Clean", pactCode: "RM0075", ...item }], ...more });
const me = { id: 9, vendor: "AMAL  ARMAN SEA-FOOD", vendorGst: "" };
const ask = (bills, m = me, name = "basa fish  full clean") => confirmedCode(bills, m, name, who);

test("a product a person confirmed is remembered for that supplier, whatever the spacing and capitals", () => {
  assert.equal(ask([bill(1, "Amal Arman Sea Food", { confirmed: true })]), "RM0075");
  assert.equal(ask([bill(1, "Amal Arman Sea Food", { confirmed: true })], { id: 9, vendor: "Other Fish House" }), undefined);
  assert.equal(ask([bill(1, "Amal Arman Sea Food", { confirmed: true })], me, "Basa Fish Half Clean"), undefined);
  assert.equal(ask([bill(9, "Amal Arman Sea Food", { confirmed: true })]), undefined);          // the bill itself
});
test("posted counts, merely filled in or picked by the machine does not", () => {
  assert.equal(ask([bill(1, "Amal Arman Sea Food", { uploaded: true, pactDocNo: "STI-1" }, { voided: true })]), "RM0075");   // posted bills are closed as voided
  assert.equal(ask([bill(1, "Amal Arman Sea Food", {})]), undefined);
  assert.equal(ask([bill(1, "Amal Arman Sea Food", { uploaded: true, pactDocNo: "STI-1", autoPick: true })]), undefined);
  assert.equal(ask([bill(1, "Amal Arman Sea Food", { confirmed: true }, { voided: true })]), undefined);
  assert.equal(ask([bill(1, "Amal Arman Sea Food", { confirmed: true, pactCode: "FG0088" })]), undefined);
});
test("two different picks are not settled by the machine", () => {
  assert.equal(ask([bill(1, "Amal Arman Sea Food", { confirmed: true }), bill(2, "Amal Arman Sea Food", { confirmed: true, pactCode: "RM0076" })]), undefined);
});
test("same GSTIN or same PACT supplier is the same supplier", () => {
  assert.equal(ask([bill(1, "A. Arman", { confirmed: true }, { vendorGst: "07ABCDE1234F1Z5" })], { ...me, vendorGst: "07ABCDE1234F1Z5" }), "RM0075");
  assert.equal(ask([bill(1, "A. Arman", { confirmed: true, pactSupplier: "Amal Arman Sea Food" })]), "RM0075");
});
test("a supplier picked by a person is remembered for the printed name", () => {
  const b = (id, s) => bill(id, "Amal Arman Sea Food", { pactSupplier: s });
  assert.equal(confirmedSupplier([b(1, "Arman Fish Co")], me), "Arman Fish Co");
  assert.equal(confirmedSupplier([b(1, "Arman Fish Co"), b(2, "SS Foods")], me), undefined);
  assert.equal(confirmedSupplier([bill(1, "Amal Arman Sea Food", {})], me), undefined);
});
test("only one PACT item with exactly the name is taken", () => {
  const c = [{ name: "Basa Fish", code: "RM0075" }, { name: "Curd", code: "RM1" }, { name: "CURD ", code: "RM2" }, { name: "Dal", code: "FG9" }];
  assert.equal(exactProduct(c, "BASA  FISH")?.code, "RM0075");
  assert.equal(exactProduct(c, "Basa Fish Full Clean"), undefined);
  assert.equal(exactProduct(c, "Curd"), undefined);
  assert.equal(exactProduct(c, "Dal"), undefined);
});
test("supplier names: spaces, capitals, dots and one wrong letter; two that fit equally are left to a person", () => {
  assert.equal(matchSupplier("", "S.S. FOODS").supplier?.name, "SS Foods");
  assert.equal(matchSupplier("", "  wonder   PACKAGING ").supplier?.name, "Wonder Packaging");
  assert.equal(matchSupplier("", "VRISHTY ENTERPRISES").supplier?.name, "Vrishty Enterprise");
  assert.equal(matchSupplier("", "Amal Arman Sea Food").supplier, null);
  assert.equal(addPactSuppliers(["Amal Arman SeaFood", "ss foods", ""]), true);                  // seen in a PACT voucher
  assert.equal(matchSupplier("", "AMAL ARMAN SEA FOOD").supplier?.name, "Amal Arman SeaFood");
  assert.equal(addPactSuppliers(["AMAL ARMAN SEA FOOD"]), false);
  assert.equal(ALL_SUPPLIERS.filter((s) => /^ss foods$/i.test(s.name)).length, 1);
});
