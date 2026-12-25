import test from "node:test";
import assert from "node:assert/strict";
import { gstinsClose, isDaySwap, isMisreadOf, isNearOurName, isOurName, vendorGstin } from "../src/lib/buyer.ts";
const OURS = "09AANCA9064A1ZL";
test("our name with or without a space, not other companies", () => {
  for (const n of ["Allsure Services Pvt Ltd", "All Sure Services Pvt Ltd", "M/s ALL-SURE SERVICES"]) assert.ok(isOurName(n), n);
  for (const n of ["Sure Services", "All Services", "Ballsure Ltd", ""]) assert.ok(!isOurName(n), n);
});
test("our name misread by a letter, not other firms", () => {
  for (const n of ["Alisure Services Private Limited", "Allure Services Private Limited", "AI LUSURE SERVICES PVT LTD", "ALLUSURE SERVICES", "M/s Alisure Services", "All Sure Services"]) assert.ok(isNearOurName(n), n);
  for (const n of ["SS Foods", "NUTRIBOX NOIDA SECTOR-63", "All Services", "Sure Services", "Assure Foods", "Insure Services", ""]) assert.ok(!isNearOurName(n), n);
});
test("only look-alike characters count as a misread of our GSTIN", () => {
  assert.ok(isMisreadOf("09AANCA9064A1Z1", OURS));
  assert.ok(isMisreadOf("O9AANCA9O64A1ZL", OURS));
  assert.ok(!isMisreadOf(OURS, OURS));
  for (const g of ["09AANCA9064A1Z5", "07AANCA9064A1ZL", "09AANCA9054A1ZL", ""]) assert.ok(!isMisreadOf(g, OURS), g);
});
test("a vendor GSTIN off by a character, and a date with day and month swapped", () => {
  assert.ok(gstinsClose("07ADQPA3109H1ZY", "07ADQPA3109H1ZT"));
  assert.ok(!gstinsClose("07ADQPA3109H1ZY", OURS));
  assert.ok(isDaySwap("2026-12-09", "2026-09-12"));
  assert.ok(!isDaySwap("2026-12-09", "2026-12-08"));
  assert.ok(!isDaySwap("2026-12-12", "2026-12-12"));
});
test("a valid GSTIN printed on the bill is kept, a broken one is replaced", () => {
  assert.equal(vendorGstin("07ADQPA3109H1ZY", "07ADQPA3109H1ZT"), "07ADQPA3109H1ZT");
  assert.equal(vendorGstin("09AAGCC7979R1ZF", "07AAGCC7979R1ZJ"), "09AAGCC7979R1ZF");
});
