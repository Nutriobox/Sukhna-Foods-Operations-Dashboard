import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(s === "./historyMatch" ? "./historyMatch.ts" : s, c) });
const { sameBill, repeatBill } = await import("../src/lib/sameBill.ts");
const B = { vendorGst: "09AALPA3122G1Z5", invoice: "1467", grandTotal: 1062 };
const irn = "421cb74d992528dc28a8f8cb7f82b4c014d71a80d3084a4e1afe0a14539ad3dc";
const c = (invoice, more = {}) => ({ supplier: "Sedna Horeca Pvt Ltd", invoice, dateFull: "23-Dec-2026", ...more });
test("the same bill entered twice, also with its number changed", () => {
  assert.ok(repeatBill(c("SD5TI-26-003714"), c("SD5TI-26-003714.")));
  assert.ok(repeatBill(c("GST-1444/2026-27"), c("GST-1444/2026-27k.")));
  assert.ok(repeatBill(c("A1", { note: `Cartons: 28 · IRN: ${irn} · Ack` }), c("ZZ9", { note: `IRN: ${irn}` })));
  assert.ok(!repeatBill(c("SD5TI-26-003714"), c("SD5TI-26-003715")));
  assert.ok(!repeatBill(c("SD5TI-26-00371"), c("SD5TI-26-003714")));
  assert.ok(!repeatBill(c("118/26"), c("118/26A", { dateFull: "24-Dec-2026" })));
  assert.ok(!repeatBill(c("118"), c("118", { supplier: "Food Line" })));
  assert.ok(!repeatBill(c(""), c("")));
});
test("a new photo must be of the same bill", () => {
  assert.ok(sameBill(B, { vendorGst: B.vendorGst, invoice: "1467", grandTotal: 1062 }));
  assert.ok(sameBill(B, { vendorGst: "", invoice: "1467", grandTotal: null }));
  assert.ok(sameBill(B, { vendorGst: B.vendorGst, invoice: "1487", grandTotal: 1062 })); // number misread
  assert.ok(!sameBill(B, { vendorGst: B.vendorGst, invoice: "1468", grandTotal: 500 }));
  assert.ok(!sameBill(B, { vendorGst: "09AAEFO3820E1ZI", invoice: "1467", grandTotal: 60226 }));
  assert.ok(!sameBill(B, {}));
});
