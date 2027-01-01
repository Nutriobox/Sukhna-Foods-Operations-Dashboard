// node --test tests/slip-qty.test.mjs   (quantity edited on a reprinted slip; WIP Reprint slip of a receipt entered in PACT; owner 2026-12-26)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rfpDoc, slipQty, slipQtyPath, slipQtyText, slipUnit, withSlipQty } from "../src/lib/slip-qty.ts";
import { slipLines } from "../src/lib/fg-print.ts";
import { wipSlipLines } from "../src/lib/wip-print.ts";

const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8").replace(/\r\n/g, "\n");   // a Windows checkout has CRLF

test("nothing typed is not a quantity; a typed quantity is any number above 0", () => {
  for (const v of [undefined, null, "", "   "]) assert.equal(slipQty(v), undefined);
  assert.equal(slipQty(500), 500);
  assert.equal(slipQty("1000"), 1000);
  assert.equal(slipQty(" 12.5 "), 12.5);
  assert.equal(slipQty(0.125), 0.125);
  assert.equal(slipQty(99999999), 99999999);          // more than any voucher: allowed (owner: any quantity)
  for (const v of [0, "0", -5, "-5", "abc", "1e3", "5,000", "1.2345", 1.2345, 1e8, NaN, Infinity, true, {}, []]) assert.equal(slipQty(v), null, String(v));
});

test("the slip prints it with three decimals, like PACT", () => {
  assert.equal(slipQtyText(500), "500.000");
  assert.equal(slipQtyText(12.5), "12.500");
});

test("only the quantity of the slip values changes; nothing typed changes nothing", () => {
  const v = { fgrn: "FGRN-26-27/9205", product: "Egg Curry", qty: "1500.000", uom: "Pcs" };
  assert.equal(withSlipQty(v, undefined), v);
  assert.equal(withSlipQty(v, null), v);
  assert.deepEqual(withSlipQty(v, 500), { ...v, qty: "500.000" });
  assert.equal(v.qty, "1500.000");                      // the voucher's own values are not written over
});

test("FG slip: the Quantity line shows only the typed quantity, every other line is the same", () => {
  const v = { fgrn: "FGRN-26-27/9205", product: "Egg Curry", batch_alloc: "Batch 1", batch_no: "FN0618/15122601", qty: "1500.000", uom: "Pcs",
    date_time: "26/12/2026 10:00", mfg: "", exp: "", mfg_iso: "", exp_iso: "", net_weight: "", qr: "" };
  const a = slipLines(v).map((l) => l.text), b = slipLines(withSlipQty(v, 500)).map((l) => l.text);
  assert.equal(a.length, b.length);
  const diff = a.map((t, i) => (t === b[i] ? null : i)).filter((i) => i !== null);
  assert.equal(diff.length, 1);
  assert.match(a[diff[0]], /^Quantity\s+: 1500\.000$/);
  assert.match(b[diff[0]], /^Quantity\s+: 500\.000$/);
  assert.ok(!b.join("\n").includes("1500"));            // owner: only the typed quantity
});

test("WIP slip: the same, on its own slip", () => {
  const v = { rfp: "RFP-26-27/11134", product: "Chilli Paneer", code: "WP0081", batch_alloc: "Batch 2", lot: "", mfg: "", exp: "", qty: "960.000", uom: "Kg",
    date_time: "26/12/2026 10:00", ref: "DASH-WIP-767" };
  const a = wipSlipLines(v).map((l) => l.text), b = wipSlipLines(withSlipQty(v, 1000)).map((l) => l.text);
  const diff = a.map((t, i) => (t === b[i] ? null : i)).filter((i) => i !== null);
  assert.equal(diff.length, 1);
  assert.ok(b[diff[0]].includes("1000.000") && !b.join("\n").includes("960"));
});

test("WIP keeps the edited quantity in one small file per challan", () => {
  assert.equal(slipQtyPath(767), "_print/slip-qty/wip-767.json");
});

test("a receipt number is taken only in PACT's own form; a unit only as plain letters", () => {
  assert.equal(rfpDoc("RFP-26-27/11778"), "RFP-26-27/11778");
  assert.equal(rfpDoc(" 26-27/11778 "), "RFP-26-27/11778");
  assert.equal(rfpDoc("rfp-26-27/11778"), "RFP-26-27/11778");
  for (const v of ["", null, "FGRN-26-27/9274", "RFP-26-27/11778&status=eq.done", "26-27/", "11778", "RFP-26-27/11778-SLIP"]) assert.equal(rfpDoc(v), "", String(v));
  assert.equal(slipUnit("Gms"), "Gms");
  assert.equal(slipUnit(" Kg "), "Kg");
  for (const v of ["", null, "Gms<b>", "12", "a".repeat(20), "Kg\nVoucher No"]) assert.equal(slipUnit(v), "", String(v));
});

test("slip of a WIP receipt entered in PACT: no Challan line, no guessed Lot line, quantity as edited", () => {
  const v = { rfp: "RFP-26-27/11778", product: "Egg Curry (1 Kg) WIP", code: "WPO827", batch_alloc: "Batch 1", lot: "", mfg: "", exp: "",
    qty: slipQtyText(110000), uom: "Gms", date_time: "25/12/2026", ref: "" };
  const cut = (x) => wipSlipLines(x).filter((l) => !/^(Challan|Lot No)\s*:/.test(l.text)).map((l) => l.text);
  const a = cut(v), b = cut(withSlipQty(v, 100000));
  assert.ok(a.some((t) => /^Voucher No\s+: RFP-26-27\/11778$/.test(t)));
  assert.ok(a.some((t) => /^Quantity\s+: 110000\.000$/.test(t)) && a.some((t) => /^UOM\s+: Gms$/.test(t)));
  assert.ok(!a.some((t) => /^(Challan|Lot No)/.test(t)));
  assert.ok(b.some((t) => /^Quantity\s+: 100000\.000$/.test(t)) && !b.join("\n").includes("110000"));
});

test("the routes: Submit, the first slip, stickers, checks, queues and PACT values never get the edited quantity", () => {
  const fg = src("src/app/api/fg-print/route.ts"), wip = src("src/app/api/wip-print/route.ts"), page = src("public/wip/index.html");
  // FG: only the two Reprint slip paths; the data the robot reads for the first slip is PACT's own
  assert.match(fg, /slip: slipLines\(d\.data\.values\) \}\);/);
  assert.match(fg, /slipEscPos\(slipLines\(\{ \.\.\.withSlipQty\(d\.data\.values, typed\), \.\.\.sid \}\)\)/);     // challan Reprint slip (+ its Slip ID, 1 Jan 2027)
  assert.match(fg, /queueSlip\(d\.device_id, values\.fgrn, withSlipQty\(values, typed\)/);    // receipt entered by hand
  assert.equal((fg.match(/withSlipQty\(/g) || []).length, 2);
  // WIP: only a slip asked with Reprint, and after the PACT check, which stays on the voucher's quantity
  assert.match(wip, /const typed = d\.ready && \/\^\(re\)\?print requested\/i\.test\(j\.note \|\| ""\) \? await readSlipQty\(j\.entry_id\) : null;/);
  // every Reprint writes the note (an older edit never comes back by itself)
  assert.match(wip, /if \(!\(await noteSlipQty\(entryId, typeof typed === "number" && !same \? typed : null\)\)\) return json\(\{ ok: false, error: "unavailable" \}\);/);
  // Submit is as on main: the inbox routes and the page's Submit code do not know the slip quantity
  for (const f of ["src/app/api/fg-inbox/route.ts", "src/app/api/wip-inbox/route.ts"]) assert.ok(!/slip_qty|slipQty/.test(src(f)), f);
  assert.ok(!/jslip|slipRowVal|Slip qty/.test(page));
  // the slip of a receipt entered in PACT: its own action, never a WIP print job, never the WIP queue
  const act = wip.slice(wip.indexOf('body?.action === "reprint_receipt"'), wip.indexOf('if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);\n\n    if (body?.action === "result")'));
  assert.ok(act.length > 500 && !/JOBS|PATCH|method: "DELETE"/.test(act));
  assert.match(act, /size: "slip"/);
  // nothing in the slip-quantity code writes a table
  for (const f of ["src/lib/slip-qty.ts", "src/lib/slip-qty-server.ts"]) assert.ok(!/rest\/v1|sb\(/.test(src(f)), f);
});
