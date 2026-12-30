// node --experimental-strip-types --test tests/voucher-dates.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(s === "./billDates" ? "./billDates.ts" : s, c) });
const { fromVoucher, isStamp, pairLines, stampDates, startBatches, voucherDates } = await import("../src/lib/billDates.ts");
const { checkDates } = await import("../src/lib/dateCheck.ts");
const { expiryFor, provenByLife } = await import("../src/lib/shelfLife.ts");

// Bill 125042 of Anada Dairy: no dates on the paper, three stamps of 04/06/26. In PACT as STI-26-27/520.
const NOTE = "Handwritten: Mob No 9958176926, Satya Prakash, UP16GT1984; GATE NO. 01; INWARD; STORE CHECKED S.No 208 Date 04/06/26; MIS ENTRY; Received 8,331.00 · EXP: 2026-06-04", DAY = "2026-06-04";
const V520 = [{ code: "RM0043", qty: 30, mfg: "2026-06-04", exp: "2026-06-06" }, { code: "RM0043", qty: 97200, mfg: "2026-06-04", exp: "2026-06-06" }];
test("a stamp's date is no expiry date", () => {
  const st = stampDates(NOTE, DAY);
  assert.deepEqual([...st], [DAY]);
  assert.ok(isStamp({ exp: DAY }, st, DAY)); assert.ok(isStamp({ exp: "2026-06-01" }, st, DAY));
  assert.ok(!isStamp({ exp: "2026-06-05" }, st, DAY)); assert.ok(!isStamp({ mfg: "2026-06-01", exp: DAY }, st, DAY));
  assert.deepEqual([...stampDates("Handwritten: M-25/12/26, E-2/2/27; Gate No. 02 INWARD, Date 29/12/26; MFG 1/12/26 EXP 5/6/27", "2026-12-29")], ["2026-12-29"]);
  const it = [{ name: "T20 MILK", sno: "1", mfg: "", exp: "" }, { name: "SUPREME MILK A2", sno: "2", mfg: "", exp: DAY }], read = [{ no: "1", item: "", mfg: "", exp: "4-6-26", hand: true }];
  assert.deepEqual(checkDates(it, [read, read], DAY, NOTE), []);
  assert.deepEqual(it.map((x) => [x.mfg, x.exp, x.expAsk]), [["", "", undefined], ["", "", undefined]]);
});
test("the bill's date from the whole-page reading alone is no manufactured date; one copied with its label is", () => {
  const go = (r) => { const it = [{ name: "Oil", mfg: "2026-12-28", exp: "" }]; checkDates(it, [r, r], "2026-12-28", ""); return it[0].mfg; };
  assert.equal(go([]), ""); assert.equal(go([{ no: "", item: "", mfg: "28/12/26", exp: "" }]), "2026-12-28");
  assert.equal(go([{ no: "", item: "", mfg: "28/12/26", exp: "", hand: true }]), "");
});
test("the dates of the bill's own voucher go to the right items", () => {
  const v = voucherDates([{ qty: 30, code: "" }, { qty: 216, code: "RM0043" }], V520);
  assert.deepEqual(v.map((x) => x.map((l) => l.qty)), [[30], [97200]]);
  assert.deepEqual(fromVoucher({ qty: 30 }, v[0], "STI-26-27/520"), { mfg: DAY, exp: "2026-06-06", mfgMonth: false, expMonth: false, mfgAsk: undefined, expAsk: undefined, datesFrom: "STI-26-27/520" });
  const L = (code, qty, mfg, exp) => ({ code, qty, mfg, exp });
  // two batches of one product, another product beside it
  const two = voucherDates([{ qty: 60000, code: "A" }, { qty: 5, code: "B" }], [L("A", 40000, "2026-12-01", "2027-12-01"), L("A", 20000, "2026-12-05", "2027-12-05"), L("B", 5, "2026-11-01", "2027-01-01")]);
  assert.equal(two[0].length, 2); assert.equal(two[1][0].mfg, "2026-11-01");
  assert.deepEqual(fromVoucher({ qty: 60 }, two[0], "X").batches, [{ mfg: "2026-12-01", exp: "2027-12-01", qty: 40 }, { mfg: "2026-12-05", exp: "2027-12-05", qty: 20 }]);
  // not known which line it is: nothing
  assert.deepEqual(voucherDates([{ qty: 7, code: "" }, { qty: 8, code: "" }], [L("A", 1, "2026-12-01", "x"), L("B", 2, "2026-12-02", "y")]), [null, null]);
  assert.deepEqual(voucherDates([{ qty: 7, code: "C" }], [L("A", 7, "2026-12-01", "x")]), [null]);
});
test("PACT answers a question, never replaces a date read without doubt, and says so when it differs", () => {
  const v = [{ mfg: "2026-10-10", exp: "2027-07-09", qty: 200 }], go = (own) => fromVoucher({ qty: 200, ...own }, v, "STI-1");
  assert.equal(go({ mfg: "2026-10-10", exp: "2027-07-09" }), null);
  const d = go({ mfg: "2026-10-10", exp: "2027-07-09", mfgAsk: "handwritten, check both dates" });
  assert.ok("mfgAsk" in d && d.mfgAsk === undefined);
  assert.equal(go({ mfg: "2026-10-11", exp: "2027-07-09" }), null);
  const q = go({ mfg: "2026-10-11", exp: "2027-07-09", mfgAsk: "could be" });
  assert.deepEqual(q, { mfgAsk: "STI-1 has 10/10/2026 to 09/07/2027" }); assert.equal(go({ mfg: "2026-10-11", exp: "2027-07-09", ...q }), null);
  assert.equal(fromVoucher({ qty: 1, mfg: "2026-10-10" }, [{ mfg: "2026-10-10", exp: "", qty: 1 }], "X"), null);
});
test("a posted bill shows its voucher's dates, batch by batch", () => {
  const pactLines = [{ mfg: "2026-12-01", exp: "2027-12-01", qty: 40 }, { mfg: "2026-12-05", exp: "2027-12-05", qty: 20 }];
  assert.deepEqual(startBatches({ qty: 60, mfg: "2020-01-01", pactLines }).map((x) => [x.mfg, x.exp, x.qty]), [["2026-12-01", "2027-12-01", 40], ["2026-12-05", "2027-12-05", 20]]);
});
test("expiry from the product's shelf life; the same days apart proves a reading", () => {
  const life = { usual: 2, typed: 273 };
  assert.equal(expiryFor(life, "2026-06-04", "2026-12-30", "2026-06-04"), "2026-06-06"); assert.equal(expiryFor(life, "2026-06-03", "2026-12-30", "2026-06-04"), "2027-03-03");
  assert.equal(expiryFor({ usual: 2 }, "2026-06-03", "2026-12-30", "2026-06-04"), "");
  assert.ok(provenByLife(life, "2026-12-05", "2027-09-04")); assert.ok(!provenByLife(life, "2026-12-05", "2027-09-05")); assert.ok(!provenByLife(undefined, "2026-12-05", "2027-09-04"));
});
test("a wrong product saved on the bill never crosses two lines (bill 1250791)", () => {
  const L = [{ code: "RM0042", qty: 20 }, { code: "RM0043", qty: 180940 }, { code: "RM0024", qty: 42 }];
  assert.deepEqual(pairLines([{ qty: 20, code: "RM0043" }, { qty: 436, code: "" }, { qty: 42, code: "RM0024" }], L).of, [null, null, null]);
  assert.deepEqual(pairLines([{ qty: 20, code: "" }, { qty: 436, code: "" }, { qty: 42, code: "RM0024" }], L).of.map((x) => x[0].code), ["RM0042", "RM0043", "RM0024"]);
});
