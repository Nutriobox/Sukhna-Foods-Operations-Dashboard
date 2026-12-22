import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(s === "./historyMatch" ? "./historyMatch.ts" : s, c) });
const { sameBill } = await import("../src/lib/sameBill.ts");
const B = { vendorGst: "09AALPA3122G1Z5", invoice: "1467", grandTotal: 1062 };
test("a new photo must be of the same bill", () => {
  assert.ok(sameBill(B, { vendorGst: B.vendorGst, invoice: "1467", grandTotal: 1062 }));
  assert.ok(sameBill(B, { vendorGst: "", invoice: "1467", grandTotal: null }));
  assert.ok(sameBill(B, { vendorGst: B.vendorGst, invoice: "1487", grandTotal: 1062 })); // number misread
  assert.ok(!sameBill(B, { vendorGst: B.vendorGst, invoice: "1468", grandTotal: 500 }));
  assert.ok(!sameBill(B, { vendorGst: "09AAEFO3820E1ZI", invoice: "1467", grandTotal: 60226 }));
  assert.ok(!sameBill(B, {}));
});
