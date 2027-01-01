import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { addDates, rowsToSave, startBatches } from "../src/lib/billDates.ts";
registerHooks({ resolve: (s, c, next) => next(s === "./billDates" ? "./billDates.ts" : s, c) });
const { asWritten, checkDates, itemOf, parseDateRead, settle } = await import("../src/lib/dateCheck.ts");

const names = ["Amul - Butter (Salted), 500 gm (Pack of 40)", "Ananda - Ghee, 900 ml", "Nutralite - Professional Fat Spread, 500 gm", "Soya Granules, 1 Kg"];
const bill = (d) => names.map((name, i) => ({ name, sno: String(i + 1), mfg: d[i][0], exp: d[i][1] }));
const paper = [["11/1226", "11/12/27"], ["5/12/26", "4/9/2027"], ["10/10/26", "9/7/27"], ["29/10/26", "29/10/27"]].map(([mfg, exp], i) => ({ no: String(i + 1), item: "", mfg, exp }));
const right = [["2026-12-11", "2027-12-11"], ["2026-12-05", "2027-09-04"], ["2026-10-10", "2027-07-09"], ["2026-10-29", "2027-10-29"]];
const dates = (items) => items.map((x) => [x.mfg, x.exp]);

test("dates as written: day first, a lost slash is put back and marked", () => {
  for (const [raw, iso, fixed] of [["5/12/26", "2026-12-05", false], ["04-09-2027", "2027-09-04", false], ["05/12/2026", "2026-12-05", false], ["MFG - 9/7/27", "2027-07-09", false], ["19 Dec 26", "2026-12-19", false],
    ["11/1226", "2026-12-11", true], ["5/1226", "2026-12-05", true], ["111226", "2026-12-11", true], ["11122026", "2026-12-11", true], ["11/1/226", "2026-12-11", true], ["11/122026", "2026-12-11", true]])
    assert.deepEqual([asWritten(raw, "mfg").iso, asWritten(raw, "mfg").fixed], [iso, fixed], raw);
  for (const raw of ["", "NA", "31/02/26", "12/28/26", "24 months", "11/1", "99/9999"]) assert.equal(asWritten(raw, "mfg").iso, "", raw);
  assert.equal(asWritten("8/27", "exp").month, true);
});
test("the bill of 28/12/2026: all four items, whatever the reading of the whole bill made of it", () => {
  for (const main of [right, [["2026-11-11", "2027-11-11"], ["2026-02-05", "2027-04-09"], right[2], right[3]]]) {
    const it = bill(main), w = checkDates(it, [paper, paper], "2026-12-28");
    assert.deepEqual(dates(it), right);
    assert.equal(it[0].mfgAsk, 'written "11/1226"');
    assert.ok(!it[2].mfgAsk && !it[2].expAsk && !it[3].mfgAsk && !it[3].expAsk);
    assert.equal(!!it[1].mfgAsk, main !== right);
    assert.equal(w.length, 1);
  }
});
test("readings that do not agree are asked about; one reading alone is never taken as sure", () => {
  const v = (iso) => ({ iso, month: false, fixed: false, raw: "x" });
  assert.deepEqual(settle([v("2026-12-05"), v("2026-12-05")], "2026-12-05"), { iso: "2026-12-05", month: false, ask: "" });
  assert.equal(settle([v("2026-12-05"), v("2026-11-05")], "2026-11-05").iso, "2026-11-05");
  assert.match(settle([v("2026-12-05"), v("2026-11-05")], "").ask, /05\/12\/2026 or 05\/11\/2026/);
  assert.ok(settle([null, null], "2026-12-05").ask);
  assert.deepEqual(settle([null, null], ""), { iso: "", month: false, ask: "" });
  assert.equal(settle([{ iso: "", month: false, fixed: false, raw: "1?/2" }], "").ask, 'written "1?/2"');
});
test("handwritten dates that agree: one question for the line; printed ones: none", () => {
  const go = (hand) => { const it = [{ name: "Oil", mfg: "2026-12-05", exp: "2027-09-04" }], d = [{ no: "", item: "", mfg: "5/12/26", exp: "4/9/27", ...(hand ? { hand } : {}) }]; checkDates(it, [d, d], "2026-12-28"); return [it[0].mfgAsk, it[0].expAsk]; };
  assert.deepEqual(go(true), ["handwritten, check both dates", undefined]);
  assert.deepEqual(go(false), [undefined, undefined]);
});
test("impossible dates are asked about", () => {
  const it = [{ name: "Oil", mfg: "2026-12-30", exp: "2026-12-01" }], d = [{ no: "", item: "", mfg: "30/12/26", exp: "1/12/26" }];
  checkDates(it, [d, d], "2026-12-28");
  assert.ok(it[0].mfgAsk && it[0].expAsk);
});
test("dates go to the item by serial number, then name; else to none, with a warning", () => {
  const items = [{ name: "Amul Butter", sno: "3" }, { name: "Soya Granules", sno: "7" }];
  assert.equal(itemOf({ no: "7", item: "" }, items), 1);
  assert.equal(itemOf({ no: "1", item: "" }, items), -1);
  assert.equal(itemOf({ no: "", item: "BUTTER" }, items), 0);
  assert.equal(itemOf({ no: "", item: "" }, items), -1);
  const it = items.map((x) => ({ ...x, mfg: "", exp: "" }));
  const w = checkDates(it, [[{ no: "", item: "", mfg: "1/2/26", exp: "" }], []], "2026-12-28");
  assert.deepEqual(dates(it), [["", ""], ["", ""]]);
  assert.match(w[0], /fit no item/);
});
test("several batches of one item", () => {
  const two = [{ no: "1", item: "", mfg: "1/2/26", exp: "1/2/27", qty: 4 }, { no: "1", item: "", mfg: "5/3/26", exp: "5/3/27", qty: 6 }];
  const it = [{ name: "Oil", sno: "1", mfg: "2026-02-01", exp: "2027-02-01", qty: 10 }];
  checkDates(it, [two, two], "2026-12-28");
  assert.equal(it[0].batches.length, 2); assert.equal(it[0].mfgAsk, undefined);   // alike twice, and 4 + 6 is the whole line (owner 2027-01-01)
  const less = [{ name: "Oil", sno: "1", mfg: "2026-02-01", exp: "2027-02-01", qty: 12 }];
  checkDates(less, [two, two], "2026-12-28"); assert.ok(less[0].mfgAsk);
  const same = [{ name: "Oil", sno: "1", mfg: "2026-02-01", exp: "2027-02-01", batches: [{ mfg: "2026-02-01", exp: "2027-02-01", qty: 4 }, { mfg: "2026-03-05", exp: "2027-03-05", qty: 6 }] }];
  checkDates(same, [two, two], "2026-12-28");
  assert.ok(!same[0].mfgAsk);
});
test("the question stays with the line until it is answered, and a person's date is never replaced", () => {
  const line = { qty: 1, mfg: "2026-12-11", exp: "2027-12-11", mfgAsk: 'written "11/1226"' }, rows = startBatches(line);
  assert.equal(rows[0].mfgAsk, 'written "11/1226"');
  assert.equal(rowsToSave(rows, 1).mfgAsk, 'written "11/1226"');
  assert.equal(rowsToSave([{ ...rows[0], mfgAsk: undefined }], 1).mfgAsk, undefined);
  assert.equal(addDates({ mfg: "2026-12-11", exp: "2027-12-11" }, { mfg: "2026-11-11", exp: "2027-11-11", mfgAsk: "x" }), null);
  assert.equal(addDates({}, line).mfgAsk, line.mfgAsk);
});
test("the answer of the AI is read safely", () => {
  assert.equal(parseDateRead("no"), null);
  assert.deepEqual(parseDateRead('{"dates":[{"no":"(2)","mfg":"5/12/26","exp":null},{"no":"3"}]}'), [{ no: "2", item: "", mfg: "5/12/26", exp: "" }]);
});
