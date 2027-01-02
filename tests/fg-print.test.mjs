// node --test tests/   (Node 22.18+ / 23.6+ runs the .ts file directly)
import test from "node:test";
import assert from "node:assert/strict";
import * as P from "../src/lib/fg-print.ts";

const S = P.cleanSettings({}).settings;
const row = (o = {}) => ({
  ref: "DASH-FG-178", entry_id: 178, production_date: "2026-12-11", job_key: "A003853",
  job_name: "ALOO SAMOSA - APNI MANDI (125 GMS/500 GMS) 11-12-2026 3-BATCH", batch: 1, qty: 5,
  status: "done", pact_doc: "26-27/8575", finished_at: "2026-12-11T09:04:09+00:00", note: "posted", ...o,
});
const slip = (o = {}) => ({ product: "Aloo Samosa - Apni Mandi (125 Gms/500 Gms)", uom: "Container", batch_alloc: "Batch 1", batch_no: "FN0668/11122601", qty: 5, ...o });

test("dates: sticker format, +364 expiry, lot date", () => {
  assert.equal(P.stickerDate("2026-12-10"), "10-Dec-2026");
  assert.equal(P.addDays("2026-12-10", 364), "2027-12-09");          // owner's sticker photo: 10-Dec-2026 -> 09-Dec-2027
  assert.equal(P.addDays("2028-02-28", 364), "2029-02-26");          // leap year counted
  assert.equal(P.lotDate("FN0668/11122601"), "2026-12-11");
  assert.equal(P.lotDate("FGO911/10122601"), "2026-12-10");
  assert.equal(P.lotDate("no-date"), null);
});

test("net weight from the PACT product name", () => {
  assert.equal(P.netWeightFromName("Aloo Samosa - Apni Mandi (125 Gms/500 Gms)"), "500 Gms");
  assert.equal(P.netWeightFromName("Methi Paratha (200 Gm/1000 Gm) - Apni Mandi"), "1000 Gms");
  assert.equal(P.netWeightFromName("Lal Mirch Parantha (150 GMS/750 GMS)"), "750 Gms");
  assert.equal(P.netWeightFromName("Paneer Tikka (1 Kg)"), "1 Kg");
  assert.equal(P.netWeightFromName("Pizza Base 6 Pkt"), "");
});

test("a posted challan with matching values is ready; count = qty when the box is empty", () => {
  const d = P.buildPrintData(row(), slip(), null, S);
  assert.deepEqual(d.problems, []);
  assert.equal(d.ready, true);
  assert.equal(d.count, 5);
  assert.equal(d.count_from, "qty");
  assert.equal(d.values.fgrn, "FGRN-26-27/8575");
  assert.equal(d.values.mfg, "11-Dec-2026");
  assert.equal(d.values.exp, "10-Dec-2027");
  assert.equal(d.values.net_weight, "500 Gms");
  assert.equal(d.values.qty, "5.000");
  assert.equal(d.values.date_time, "11/12/2026 14:34:09");          // India time
  assert.equal(d.values.qr, "FN0668/11122601|11-Dec-2026|10-Dec-2027|500 Gms");
});

test("sticker count is always the challan qty (no Stickers box); bad counts block", () => {
  assert.equal(P.buildPrintData(row(), slip(), null, S).count, 5);
  assert.equal(P.buildPrintData(row(), slip(), 10, S).count, 5);           // old stored box value ignored
  assert.equal(P.buildPrintData(row(), slip(), 10, S).count_from, "qty");
  assert.equal(P.buildPrintData(row({ qty: 285 }), slip({ qty: 285 }), null, S).count, 285);
  assert.match(P.buildPrintData(row({ qty: 2.5 }), slip({ qty: 2.5 }), null, S).problems.join(), /not a whole number/);
  // owner 2026-12-29: no sticker limit (DASH-FG-1054, 600 Sticker_Small, was blocked at 500)
  for (const n of [501, 600, 5000, 12000]) {
    const d = P.buildPrintData(row({ qty: n }), slip({ qty: n }), null, S);
    assert.equal(d.count, n);
    assert.doesNotMatch(d.problems.join(), /limit/);
  }
});

test("nothing prints before the post; hand-entered rows are not printed", () => {
  const p = P.buildPrintData(row({ status: "processing", pact_doc: null }), null, null, S);
  assert.equal(p.posted, false);
  assert.equal(p.ready, false);
  assert.match(p.problems[0], /waiting for the robot/);
  assert.equal(P.buildPrintData(row({ note: "entered by hand in PACT" }), slip(), null, S).ready, false);
});

test("mismatches between challan and PACT block printing", () => {
  assert.match(P.buildPrintData(row(), slip({ qty: 6 }), null, S).problems.join(), /quantity differs: challan 5, PACT 6/);
  assert.match(P.buildPrintData(row(), slip({ batch_alloc: "Batch 2" }), null, S).problems.join(), /batch differs/);
  assert.match(P.buildPrintData(row(), slip({ batch_no: "FN0668/10122601" }), null, S).problems.join(), /dated 10-Dec-2026, but the manufacturing date is 11-Dec-2026/);
  assert.match(P.buildPrintData(row(), null, null, S).problems.join(), /report.json\) is missing/);
  assert.match(P.buildPrintData(row(), slip({ product: "Pizza Base 6 Pkt" }), null, S).problems.join(), /net weight not found/);
});

test("name cut short by the robot: net weight from the job name", () => {
  const d = P.buildPrintData(row(), slip({ product: "Aloo Samosa" }), null, S);      // DASH-FG-311
  assert.equal(d.values.net_weight, "500 Gms");
  assert.equal(d.ready, true);
});

test("next-day entry: lot dated the posting day prints, other dates do not", () => {
  const r = row({ finished_at: "2026-12-12T05:58:00+00:00" });                     // challan 11 Dec, posted 12 Dec
  assert.equal(P.buildPrintData(r, slip({ batch_no: "FN0668/12122601" }), null, S).ready, true);
  assert.match(P.buildPrintData(r, slip({ batch_no: "FN0668/13122601" }), null, S).problems.join(), /is dated/);
  assert.match(P.buildPrintData(r, slip({ batch_no: "FN0668/10122601" }), null, S).problems.join(), /is dated/);
});

test("net weight setting overrides the name", () => {
  const s = P.cleanSettings({ net_weights: { "pizza base 6 pkt": "6 x 150 Gms" } }).settings;
  const d = P.buildPrintData(row(), slip({ product: "Pizza Base 6 Pkt" }), null, s);
  assert.equal(d.values.net_weight, "6 x 150 Gms");
  assert.equal(d.ready, true);
});

test("settings are cleaned; printers are settings, not code", () => {
  const { settings, errors } = P.cleanSettings({ slip_printer_ip: "192.168.1.17", sticker_printer_ip: "300.1.1.1", sticker_printer: " TSC TE244 ", max_stickers: "40", offset_x_mm: 99 });
  assert.equal(settings.slip_printer_ip, "192.168.1.17");
  assert.equal(settings.sticker_printer_ip, "");
  assert.equal(errors.length, 1);
  assert.equal(settings.sticker_printer, "TSC TE244");
  assert.equal(settings.max_stickers, 40);
  assert.equal(settings.offset_x_mm, 0);
  assert.equal(P.DEFAULT_SETTINGS.slip_printer_ip, "");
});

test("layouts: sticker fields inside the 4 x 4 in label, slip 48 columns with the sign-off lines", () => {
  const v = P.buildPrintData(row(), slip(), null, S).values;
  const items = P.stickerLayout(v, S);
  const texts = items.filter((i) => i.kind === "text").map((i) => i.text);
  for (const t of ["FN0668/11122601", "11-Dec-2026", "10-Dec-2027", "500 Gms"]) assert.ok(texts.includes(t), t);
  const qr = items.find((i) => i.kind === "qr");
  assert.ok(qr.x + qr.size <= S.sticker_w_mm && qr.y + qr.size <= S.sticker_h_mm);
  const mfgCap = items.find((i) => i.kind === "text" && /Manufacturing/.test(i.text));
  // printed width: values 2 mm a character, captions 1 mm (TSC fonts "3" and "1" at 203 dpi)
  // (y = baseline; text height 3 mm / 1.5 mm): no text box may touch the QR box
  for (const t of items.filter((i) => i.kind === "text")) {
    const big = t.pt >= 8.5, right = t.x + t.text.length * (big ? 2 : 1), top = t.y - (big ? 3 : 1.5);
    const besideQr = t.y >= qr.y && top <= qr.y + qr.size;
    assert.ok(!besideQr || right <= qr.x - 1, `"${t.text}" ends at ${right} mm, into the QR code at ${qr.x} mm`);
  }
  assert.ok(mfgCap.y <= qr.y + qr.size, "QR is beside the Manufacturing / Expiry lines");
  const lines = P.slipLines(v).map((l) => l.text);
  assert.ok(lines.every((l) => l.length <= P.SLIP_COLS));
  assert.ok(lines.some((l) => l.startsWith("Voucher No") && l.endsWith("FGRN-26-27/8575")));
  assert.ok(lines.some((l) => /MIS/.test(l) && /Production/.test(l)));
  assert.ok(lines.some((l) => l.startsWith("Quantity") && l.endsWith("5.000")));
});

test("only one print PC: the other gets standby until the first is silent 90 s (owner 2026-12-12 mini PC)", () => {
  const now = Date.parse("2026-12-12T10:00:00Z");
  const at = (s) => new Date(now - s * 1000).toISOString();
  assert.equal(P.leaseDecision(null, "MINI-PC", now).mine, true);
  assert.equal(P.leaseDecision({ pc: "MINI-PC", at: at(5) }, "MINI-PC", now).mine, true);
  const other = P.leaseDecision({ pc: "OFFICE-PC", at: at(5) }, "MINI-PC", now);
  assert.equal(other.mine, false);
  assert.equal(other.active, "OFFICE-PC");
  assert.equal(P.leaseDecision({ pc: "OFFICE-PC", at: at(91) }, "MINI-PC", now).mine, true);
});

test("slip_format: receipt unless label is chosen", () => {
  assert.equal(P.cleanSettings({}).settings.slip_format, "receipt");
  assert.equal(P.cleanSettings({ slip_format: "label" }).settings.slip_format, "label");
  assert.equal(P.cleanSettings({ slip_format: "x" }).settings.slip_format, "receipt");
});

test("big / small stickers (owner 2026-12-17): small <= qty, whole numbers, empty or 0 = all big", () => {
  assert.equal(P.BIG_LAYOUT, "FG Label");
  assert.equal(P.SMALL_LAYOUT, "Sticker_Small");
  assert.equal(P.smallOf(undefined, 10), null);
  assert.equal(P.smallOf("", 10), null);
  assert.equal(P.smallOf(0, 10), null);
  assert.equal(P.smallOf(4, 10), 4);
  assert.equal(P.smallOf("10", 10), 10);                              // all small
  assert.equal(P.smallOf(11, 10), "bad");                             // more than the packs
  assert.equal(P.smallOf(2.5, 10), "bad");
  assert.equal(P.smallOf(-1, 10), "bad");
  assert.equal(P.smallOf(2, 2.5), "bad");                             // qty not whole: no per-pack stickers
});

test("sticker type = PACT's Print Layout list; FG Label / empty = as before (owner 2026-12-19)", () => {
  assert.deepEqual([...P.STICKER_TYPES], ["AllSure Label", "FG Label", "Manufacture For", "Small Label", "Sticker_Small"]);
  assert.equal(P.layoutOf(undefined), null);
  assert.equal(P.layoutOf(""), null);
  assert.equal(P.layoutOf("FG Label"), null);
  for (const t of P.STICKER_TYPES) if (t !== "FG Label") assert.equal(P.layoutOf(t), t);
  assert.equal(P.layoutOf("Other"), "bad");
  assert.equal(P.layoutOf(3), "bad");
});

test("a saved receipt whose number is being confirmed is not 'entered by hand' (owner 2026-12-18)", () => {
  const d = P.buildPrintData(row({ pact_doc: null, note: "SAVED in PACT; receipt number to confirm: 26-27/8948-8949 (desktop robot)" }), null, null, S);
  assert.equal(d.posted, false);
  assert.match(d.problems[0], /confirming its receipt number/);
  const h = P.buildPrintData(row({ pact_doc: null, note: "entered by hand in PACT as FGRN-26-27/8886" }), null, null, S);
  assert.match(h.problems[0], /entered by hand/);
});

test("slip as ESC/POS bytes (Reprint slip on a screen, owner 2026-12-22)", () => {
  const b = P.slipEscPos([{ text: "Allsure", bold: true, center: true, big: true }, { text: "Qty : 2.000" }, { text: "caf\u00e9" }]);
  const hex = Buffer.from(b).toString("latin1");
  assert.ok(hex.startsWith("\x1b@"));
  assert.ok(hex.includes("\x1ba\x01\x1bE\x01\x1bM\x01\x1d!\x11Allsure\n"));
  assert.ok(hex.includes("\x1ba\x00\x1bE\x00\x1bM\x00\x1d!\x00Qty : 2.000\n"));
  assert.ok(hex.includes("caf?\n"));                    // non-ASCII never breaks the slip
  assert.ok(hex.endsWith("\x1dVB\x00"));               // feed + cut
  const d = P.buildPrintData(row(), slip(), null, S);
  assert.ok(P.slipEscPos(P.slipLines(d.values)).length > 300);
});

test("challan Reprint stickers with another type: only its own receipt, stickers only (owner 2026-12-28)", () => {
  const mine = [{ ref: "DASH-FG-983", entry_id: 983 }];
  assert.equal(P.ownChallanReprint("stickers", 983, mine), true);
  assert.equal(P.ownChallanReprint("stickers", 983, [{ ref: "DASH-FG-983", entry_id: "983" }]), true);
  assert.equal(P.ownChallanReprint("stickers", 984, mine), false);      // another challan's receipt
  assert.equal(P.ownChallanReprint("slip", 983, mine), false);          // the slip keeps its own button
  assert.equal(P.ownChallanReprint("stickers", NaN, mine), false);      // a receipt box that names no challan: refused as before
  assert.equal(P.ownChallanReprint("stickers", 0, mine), false);
  assert.equal(P.ownChallanReprint("stickers", "983", mine), false);
  assert.equal(P.ownChallanReprint("stickers", 983, []), false);        // no challan holds it: the caller goes on as before
});

test("FG popup: a first-print retry needs no MIS code only when nothing ever printed (owner 2026-12-29)", () => {
  assert.equal(P.neverPrinted("pending", []), true);
  assert.equal(P.neverPrinted("failed", ["failed", "queued", "cancelled"]), true);
  assert.equal(P.neverPrinted(null, ["failed"]), true);
  assert.equal(P.neverPrinted("printed", []), false);              // the print program printed them
  assert.equal(P.neverPrinted("pending", ["printed"]), false);     // a screen printed them once
  assert.equal(P.neverPrinted("pending", ["failed", "sending"]), false);   // a screen may be printing right now
});

test("FG popup: the robot's sticker step as the popup reads it (owner 2026-12-29)", () => {
  assert.equal(P.robotStickerOf(null), null);
  assert.deepEqual(P.robotStickerOf({ ok: true, print_qty: 600 }), { ok: true, error: null, print_qty: 600 });
  assert.deepEqual(P.robotStickerOf({ ok: false, error: "Print Qty did not show 600 after typing; closed, no sticker" }),
    { ok: false, error: "Print Qty did not show 600 after typing; closed, no sticker", print_qty: null });
  assert.equal(P.robotStickerOf({ ok: false }).error, "no reason given");
  assert.equal(P.robotStickerOf({ ok: false, error: "x".repeat(900) }).error.length, 300);
});


test("Mfg = the robot's typed FG entry day when it reports one; else the job date (owner 2026-12-30)", () => {
  // job 11-12, entered on 12-12: PACT's batch number and the typed Mfg are both 12-12
  const late = P.buildPrintData(row(), slip({ batch_no: "FG0911/12122601", mfg: "2026-12-12" }), null, S);
  assert.equal(late.values.mfg_iso, "2026-12-12");
  assert.equal(late.values.exp_iso, "2027-12-11");
  assert.ok(!late.problems.some((p) => /is dated/.test(p)), late.problems.join());
  // receipts posted before the change: no slip.mfg -> the job date they were typed with, as before
  const old = P.buildPrintData(row(), slip({ batch_no: "FG0911/11122601" }), null, S);
  assert.equal(old.values.mfg_iso, "2026-12-11");
  assert.ok(!old.problems.some((p) => /is dated/.test(p)));
  // a bad value is ignored
  assert.equal(P.buildPrintData(row(), slip({ batch_no: "FG0911/11122601", mfg: "12/12/2026" }), null, S).values.mfg_iso, "2026-12-11");
});
