import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(/^\.\/(historyMatch|purchaseInvoice)$/.test(s) ? s + ".ts" : s, c) });
const { billOfVoucher, billsWithoutVoucher, photoName, photoOf, photoPage, vouchersOfBill } = await import("../src/lib/voucherBill.ts");
const v = { docNo: "STI-26-27/2953", date: "2026-12-23", supplier: "Sedna Horeca Pvt Ltd", billNo: "3724" };
const bill = (id, x = {}) => ({ id, vendor: "Sedna Horeca Pvt Ltd", invoice: "SD5TI-26-003724", dateFull: "22-Dec-2026", scanUrl: "s" + id, items: [{}], ...x });
const find = (...b) => { const f = billOfVoucher(v, b, (x) => x.vendor); return f && [f.bill.id, f.sure]; };

test("the voucher number on the bill comes first", () => assert.deepEqual(find(bill(9), bill(3, { items: [{ pactDocNo: v.docNo }] })), [3, true]));
test("else supplier and bill number near the date, preferring one with a scan", () => {
  assert.deepEqual(find(bill(1), bill(2, { scanUrl: undefined })), [1, false]);
  assert.equal(find(bill(1, { vendor: "Hyperpure" })), null);
  assert.deepEqual(find(bill(1, { vendor: "Sedna Horeca" })), [1, false]);
  assert.equal(find(bill(1, { invoice: "SD5TI-26-003725" })), null);
  assert.equal(find(bill(1, { dateFull: "22-Jun-2026" })), null);
  assert.deepEqual(find(bill(9, { items: [{ pactDocNo: "STI-26-27/1" }] }), bill(1)), [1, false]);
});
test("only the end of the bill number typed in PACT", () => {
  const f = (billNo, invoice) => !!billOfVoucher({ ...v, billNo }, [bill(1, { invoice })], (x) => x.vendor);
  assert.equal(f("4355", "ZHPUP27-00294355"), true);
  assert.equal(f("1266", "CFE/GST/1266"), true);
  assert.equal(f("355", "ZHPUP27-00294355"), false);   // too short to trust
  assert.equal(f("2627", "2026-27/3391"), false);
  assert.equal(f("4356", "ZHPUP27-00294355"), false);
});
test("bills that no voucher stands for get their own row", () => {
  const ids = (...b) => billsWithoutVoucher([v], b.map((x) => ({ voided: false, ...x })), (x) => x.vendor).map((x) => x.id);
  assert.deepEqual(ids(bill(1), bill(2), bill(3, { invoice: "363" })), [3]);                       // 1 and 2 are copies of the voucher's bill
  assert.deepEqual(ids(bill(4, { items: [{ pactDocNo: v.docNo }], invoice: "x", voided: true })), []);
  assert.deepEqual(ids(bill(5, { invoice: "7", voided: true }), bill(6, { invoice: "8", voided: true, items: [{ uploaded: true }] })), [6]);
});
test("a photo's name leads back to its voucher, newest first", () => {
  const a = photoName("STI-26-27/2960", "my bill (1).jpg", 100), b = photoName("STI-26-27/2960", "b.pdf", 200);
  assert.equal(a, "STI-26-27-2960__100_my_bill_1_.jpg");
  assert.equal(photoOf("STI-26-27/2960", [a, b, "STI-26-27-29601__900_c.jpg"]), b);
  assert.equal(photoOf("STI-26-27/296", [a, b]), null);
});
test("the page of a PDF is kept in the photo's name", () => {
  const n = photoName("STI-26-27/2960", "scan.pdf", 5, 3);
  assert.equal(photoPage(n), 3);
  assert.equal(photoPage(photoName("STI-26-27/2960", "scan.pdf", 5)), 1);
  assert.equal(photoOf("STI-26-27/2960", [n]), n);
});
test("the vouchers of a photographed bill", () => {
  const vs = [["1", "4355", 5750], ["2", "sassa", 8695], ["3", "4355", 1, "Calpro"]].map(([docNo, billNo, value, supplier = "Hyperpure"]) => ({ docNo, billNo, value, supplier, date: "2026-12-23" }));
  const of = (x = {}) => { const r = vouchersOfBill({ vendor: "", invoice: "ZHPUP27-00294355", date: "2026-12-23", totals: [8695, 9214.9], ...x }, vs, "Hyperpure"); return [r.sure.map((v) => v.docNo), r.likely.map((v) => v.docNo)]; };
  assert.deepEqual(of(), [["1"], ["2"]]);
  assert.deepEqual(of({ invoice: "", totals: [0] }), [[], []]);
  assert.deepEqual(of({ date: "" }), [[], []]);   // no date read: a person chooses
});
