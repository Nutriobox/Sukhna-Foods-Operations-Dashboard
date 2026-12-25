import test from "node:test";
import assert from "node:assert/strict";
import { lostDecimal } from "../src/lib/threeDecimals.ts";
test("30.000 kgs read as 30000 is found from the line amount", () => {
  assert.equal(lostDecimal(30000, "kgs", 240, 7200), true);
  assert.equal(lostDecimal(1500, "Ltr", 100, 150), true);
});
test("right quantities are left alone", () => {
  assert.equal(lostDecimal(30, "kgs", 240, 7200), false);
  assert.equal(lostDecimal(2000, "Kg", 50, 100000), false);
  assert.equal(lostDecimal(30000, "kgs", null, 7200), false);
  assert.equal(lostDecimal(30000, "kgs", 240, null), false);
});
test("pieces priced per thousand are left alone", () => assert.equal(lostDecimal(30000, "Pcs", 240, 7200), false));
