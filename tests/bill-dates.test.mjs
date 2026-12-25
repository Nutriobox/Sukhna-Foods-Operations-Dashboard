import test from "node:test";
import assert from "node:assert/strict";
import { addDates, readDates, rowsToSave, sameLine, startBatches, rowQty, mfgState, expState } from "../src/lib/billDates.ts";

test("dates in the ways bills print them", () => {
  for (const [raw, iso] of [["2026-06-14", "2026-06-14"], ["14/10/26", "2026-10-14"], ["6-9-2026", "2026-09-06"], ["19-Dec-26", "2026-12-19"], ["05 Jan 2027", "2027-01-05"]])
    assert.deepEqual(readDates({ mfg: raw }), { mfg: iso, exp: "" }, raw);
  for (const raw of ["", null, undefined, "NA", "31/02/2026", "2026-13-01", "24 months", "1999-01-01", "12345"]) assert.equal(readDates({ mfg: raw }).mfg, "", String(raw));
});
test("month only: marked, and shown blank so the day is asked for, never made up", () => {
  const d = readDates({ mfg: "2026-06", exp: "2027-09" });
  assert.deepEqual(d, { mfg: "2026-06-01", exp: "2027-09-30", mfgMonth: true, expMonth: true });
  assert.deepEqual(startBatches({ qty: 1, ...d }), [{ id: 0, mfg: "", exp: "", month: "2026-06", expMonth: "2027-09", qty: 0 }]);
  assert.equal(readDates({ mfg: "6/26", exp: "Feb-28" }).exp, "2028-02-29");
});
test("typed dates are saved and come back the same", () => {
  const back = (rows, f) => startBatches({ qty: 10, ...rowsToSave(rows, f) });
  assert.deepEqual(back([{ id: 0, mfg: "2026-06-14", exp: "", expMonth: "2027-09", qty: 0 }], 1), [{ id: 0, mfg: "2026-06-14", exp: "", expMonth: "2027-09", qty: 0 }]);
  const two = back([{ id: 0, mfg: "2026-06-14", exp: "2027-06-13", qty: 48 }, { id: 1, mfg: "2026-07-01", exp: "", qty: 72 }], 12);
  assert.deepEqual(two.map((x) => [x.mfg, x.exp, rowQty(x, 12)]), [["2026-06-14", "2027-06-13", 48], ["2026-07-01", "", 72]]);
});
test("a second reading: each date goes to its own line, or to none", () => {
  const l = (name, qty, net) => ({ name, qty, net });
  assert.deepEqual(sameLine([l("Penne 500 gm", 230, 5), l("Jalapeno", 60, 9)], [l("JALAPENO", 60, 9), l("Penne 500gm", 230, 5)]), [1, 0]);
  assert.deepEqual(sameLine([l("Momozyme", 30, 27000)], [l("Momozyne", 30, 27000)]), [0]);       // name misread, same quantity and amount
  assert.deepEqual(sameLine([l("Oil", 5, 10), l("Oil", 5, 10)], [l("Oil", 5, 10), l("Oil", 5, 10)]), [-1, -1]);   // cannot be told apart
  assert.deepEqual(sameLine([l("Oil", 5, 10)], [l("Mug", 2, 7)]), [-1]);
  const many = Array.from({ length: 100 }, (_, i) => l("Item " + i, i + 1, i * 3));
  assert.deepEqual(sameLine(many, [...many].reverse()), many.map((_, i) => 99 - i));
});
test("a date that is there is never replaced", () => {
  assert.equal(addDates({ mfg: "2026-06-14", exp: "2027-01-01" }, { mfg: "2026-06-15", exp: "2027-02-01" }), null);
  assert.equal(addDates({ mfg: "2026-06-14" }, { mfg: "2026-07-01", exp: "2027-02-01" }), null);   // expiry of another date
  assert.deepEqual(addDates({ mfg: "2026-06-14" }, { mfg: "2026-06-14", exp: "2027-02-01" }), { exp: "2027-02-01", expMonth: false });
  assert.deepEqual(addDates({}, { mfg: "2026-06-14", exp: "" }), { mfg: "2026-06-14", mfgMonth: false, exp: "", expMonth: false });
  assert.deepEqual(addDates({ mfg: "2026-06-01", exp: "2027-09-30" }, { mfg: "2026-06-01", mfgMonth: true, exp: "2027-09-30" }), { mfgMonth: true });
  assert.equal(addDates({}, { mfg: "", exp: "" }), null);
});
test("nothing read stays blank: never today or the bill date", () => {
  assert.deepEqual(readDates({ name: "Onion" }), { mfg: "", exp: "" });
  assert.deepEqual(startBatches({ qty: 5 }), [{ id: 0, mfg: "", exp: "", qty: 0 }]);
});
test("several batches become rows with their own dates and quantities", () => {
  const d = readDates({ mfg: "2026-10-14", batches: [{ mfg: "2026-10-14", exp: "2027-10-13", qty: 40 }, { mfg: "2026-11-06", exp: "2027-11-05", qty: "20" }] });
  assert.equal(d.batches.length, 2);
  const rows = startBatches({ qty: 60, ...d });
  assert.deepEqual(rows.map((x) => [x.mfg, x.exp, rowQty(x, 12), rowQty(x, null)]), [["2026-10-14", "2027-10-13", 480, ""], ["2026-11-06", "2027-11-05", 240, ""]]);
});
test("same dates twice are one batch; one missing quantity is the rest of the line; two are left blank", () => {
  assert.deepEqual(readDates({ batches: [{ mfg: "2026-10-14", exp: "", qty: 4 }, { mfg: "2026-10-14", exp: "", qty: 6 }] }), { mfg: "2026-10-14", exp: "" });
  const a = { mfg: "2026-10-14", exp: "" }, b = { mfg: "2026-11-06", exp: "" };
  assert.deepEqual(startBatches({ qty: 10, batches: [{ ...a, qty: 4 }, b] }).map((x) => rowQty(x, 1)), [4, 6]);
  assert.deepEqual(startBatches({ qty: 10, batches: [a, b] }).map((x) => rowQty(x, 1)), ["", ""]);
  assert.equal(rowQty({ id: 0, mfg: "", exp: "", qty: 7 }, 12), 7);   // typed by a person: already in the purchase unit
});
test("a posted line shows what PACT saved", () => {
  assert.deepEqual(startBatches({ qty: 1, mfg: "2026-01-01", pactMfg: "05/12/2026", pactExp: "04/04/2027" })[0].exp, "2027-04-04");
  assert.equal(startBatches({ qty: 9, pactMfg: "05/12/2026", pactBatches: [{ mfg: "05/12/2026", exp: "04/04/2027", qty: 4 }, { mfg: "06/12/2026", exp: "05/04/2027", qty: 5 }] })[1].qty, 5);
});
test("checks", () => {
  const t = "2026-12-25";
  assert.deepEqual([mfgState("", t), mfgState("2026-12-26", t), mfgState(t, t)], ["missing", "future", ""]);
  assert.deepEqual([expState("", t, t), expState(t, t, t), expState("2026-12-01", "2026-06-01", t), expState("2027-01-01", t, t)], ["missing", "before", "expired", ""]);
});
