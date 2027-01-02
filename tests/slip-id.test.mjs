// node --test tests/slip-id.test.mjs   (Unique Slip ID + QR code on WIP and FG slips, owner 1 Jan 2027; test data only)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import QRCode from "qrcode";
import { SLIP_ID_RE, cleanCode, formatSlipId, isSlipId, istDay, plainQty, qrBody, qrText, slipKey } from "../src/lib/slip-id.ts";
import { qrRaster, qrRowsOk, qrSignRaster, slipEscPos, slipLines } from "../src/lib/fg-print.ts";
import { wipSlipLines } from "../src/lib/wip-print.ts";
import { jobSlipPrint, jobSlipTotals, jobSlipView } from "../src/lib/fg-job-slip.ts";
import { memoryIO } from "./helpers/slip-memory-io.mjs";

const require = createRequire(import.meta.url);
const SP = require("../pact-worker/wip-print/slip_picture.js");
const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
// the same rows slip-id-server.ts qrRowsFor makes (that file needs the server's env, so the test builds them itself)
const rowsFor = (text) => { const q = QRCode.create(text, { errorCorrectionLevel: "M" }); const n = q.modules.size; return Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => (q.modules.get(y, x) ? "1" : "0")).join("")); };

const FG = { fgrn: "FGRN-26-27/9455", product: "Amritsari Chole (1 Kg)", batch_alloc: "Batch 1", batch_no: "FN0412/01012701", mfg: "", exp: "", mfg_iso: "", exp_iso: "",
  net_weight: "", qty: "138.000", uom: "Kg", date_time: "01/01/2027 15:08:10", qr: "" };
const WIP = { rfp: "RFP-26-27/12001", product: "CHILLI PANEER MOMOS (32 GMS/500 GMS)", code: "WP0123", batch_alloc: "Batch 2", lot: "WP0123/010127", mfg: "01/01/2027", exp: "07/01/2027",
  qty: "5000.000", uom: "Pcs", date_time: "01/01/2027 11:20:05", ref: "DASH-WIP-1391" };

test("the ID: KIND-YYYYMMDD-NNNNNN, India day, one key per print reference", () => {
  assert.equal(formatSlipId("WIP", "20270101", 1), "WIP-20270101-000001");
  assert.equal(formatSlipId("FG", "20270101", 123456), "FG-20270101-123456");
  assert.ok(isSlipId("WIP-20270101-000001") && isSlipId("FG-20270101-000001"));
  // owner 2 Jan 2027: DDMMYYYY-XXXXX, one running number for WIP and FG; the earlier forms stay valid
  assert.ok(isSlipId("01012027-00021") && isSlipId("02012027-00022") && isSlipId("WIP-WP0261-20270101-000047"));
  for (const bad of ["0101202-00021", "01012027-0002", "01012027-000021", "WIP-01012027-00021", "01012027_00021"]) assert.ok(!isSlipId(bad), bad);
  const SP0 = createRequire(import.meta.url)("../pact-worker/wip-print/slip_picture.js");
  assert.ok(SP0.SLIP_ID_RE.test("02012027-00022") && SP0.SLIP_ID_RE.test("FG-FGO501-20270101-000019") && !SP0.SLIP_ID_RE.test("02012027-022"));
  for (const bad of ["SP-20270101-000001", "WIP-2027011-000001", "WIP-20270101-00001", "wip-20270101-000001", " WIP-20270101-000001", "WIP-20270101-000001\n", 5, null]) assert.ok(!isSlipId(bad), String(bad));
  assert.equal(istDay("2026-12-31T18:29:59Z"), "20261231");       // 23:59:59 in India
  assert.equal(istDay("2026-12-31T18:30:00Z"), "20270101");       // midnight in India
  assert.equal(slipKey("WIP", " dash-wip-1391-slip "), "WIP:DASH-WIP-1391-SLIP");
  assert.equal(slipKey("FG", "FGRN-26-27/9455-SLIP"), "FG:FGRN-26-27/9455-SLIP");
  assert.ok(SLIP_ID_RE.source === SP.SLIP_ID_RE.source);            // the office slip drawer checks the same format
});

test("a slip without an ID is exactly the slip of before (lines and printer bytes)", () => {
  const fg0 = slipLines(FG), wip0 = wipSlipLines(WIP);
  assert.ok(!fg0.some((l) => /Slip ID/.test(l.text) || l.qr) && !wip0.some((l) => /Slip ID/.test(l.text) || l.qr));
  assert.deepEqual(slipLines({ ...FG, slip_id: undefined, slip_qr: undefined }), fg0);
  // an ID without its QR rows (the FG robot's text lines): the Slip ID line only, every other line the same
  const idOnly = slipLines({ ...FG, slip_id: "FG-20270101-000001" });
  assert.deepEqual(idOnly.filter((l) => !/^Slip ID/.test(l.text)), fg0);
  assert.equal(idOnly.filter((l) => /^Slip ID\s+: FG-20270101-000001$/.test(l.text)).length, 1);
  assert.ok(!Buffer.from(slipEscPos(fg0)).includes(Buffer.from([0x1d, 0x76, 0x30])));   // no picture in the old slip
  assert.deepEqual(SP.wipItems(WIP), SP.wipItems({ ...WIP, slip_id: "WIP-20270101-000001" }));   // ID without QR rows: as before
  assert.deepEqual(SP.wipItems(WIP), SP.wipItems({ ...WIP, slip_id: "nonsense", slip_qr: rowsFor("nonsense") }));
});

test("a slip with an ID: the ID line, then ONE block (QR left, MIS / Production right) in place of the signature lines", () => {
  for (const [kind, id, base, lines] of [["FG", "FG-20270101-000001", FG, slipLines], ["WIP", "WIP-20270101-000001", WIP, wipSlipLines]]) {
    const rows = rowsFor(id);
    assert.ok(qrRowsOk(rows) && rows.length === 21, kind);                            // the smallest QR code (21 x 21) holds the ID
    const L = lines({ ...base, slip_id: id, slip_qr: rows }), L0 = lines(base);
    const iRule = L.findIndex((l) => /^-+$/.test(l.text));
    assert.match(L[iRule + 1].text, new RegExp("^Slip ID\\s+: " + id + "$"));       // first line of the voucher block
    const iq = L.findIndex((l) => l.qr);
    assert.deepEqual([L[iq].qr, L[iq].qrDot, L[iq].sign], [rows, 3, true]);
    assert.ok(iq > L.findIndex((l) => /^UOM/.test(l.text)));                          // after the quantity block
    assert.ok(!L.some((l) => /MIS/.test(l.text)));                                    // the signatures are inside the block
    // every other line as on the slip without an ID, the text signature lines (and their blank lines) left out
    const sig = (l) => /MIS|^\s+-{16}\s+-{16}$/.test(l.text);
    const iSig = L0.findIndex(sig);
    const L0kept = L0.filter((l, i) => !sig(l) && !(i >= iSig - 3 && i < iSig && !l.text) && !(i === iSig + 2 && !l.text));
    assert.deepEqual(L.filter((_, i) => i !== iRule + 1 && i !== iq), L0kept);
    // printer bytes: one picture (GS v 0), 576 dots wide, height = the QR code's at 3 dots (at least 150)
    const b = Buffer.from(slipEscPos(L)), at = b.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0]));
    assert.ok(at > 0);
    assert.deepEqual([...b.subarray(at + 4, at + 8)], [72, 0, 150, 0]);             // (21 + 8) * 3 = 87 -> 150
    assert.ok(b.includes(Buffer.from(id)));
  }
});

test("second request: product code in the ID, slip details as plain text in the QR code", () => {
  assert.equal(formatSlipId("WIP", "20270101", 47, "WP0261"), "WIP-WP0261-20270101-000047");
  assert.equal(formatSlipId("FG", "20270101", 48, "fg0356"), "FG-FG0356-20270101-000048");
  assert.equal(formatSlipId("FG", "20270101", 48, ""), "FG-20270101-000048");         // no code known: the older form
  assert.ok(isSlipId("WIP-WP0261-20270101-000047") && isSlipId("FG-FG0356-20270101-000048") && isSlipId("FG-A004464-20270101-000001"));
  assert.ok(isSlipId("WIP-20270101-000047"));                                          // IDs issued before stay valid
  for (const bad of ["WIP-wp0261-20270101-000047", "WIP-WP 0261-20270101-000047", "WIP-W-20270101-000047", "WIP-WP0261-WP0261-20270101-000047", "SP-WP0261-20270101-000047"]) assert.ok(!isSlipId(bad), bad);
  assert.deepEqual([cleanCode(" wp0261 "), cleanCode("WP-0261"), cleanCode("W"), cleanCode(null), cleanCode("X".repeat(17))], ["WP0261", "WP0261", "", "", ""]);
  assert.deepEqual([plainQty("200.000"), plainQty("1.500"), plainQty("0.250"), plainQty("1,200.000"), plainQty("abc")], ["200", "1.5", "0.25", "1200", "abc"]);
  const body = qrBody({ code: "WP0261", product: "Created by AI - VEG. SPRING ROLL - APNI MANDI (36 GMS/500 GMS)", batch: "Batch 4", qty: "200.000", uom: "Pcs", date: "01/01/2027 18:26:29" });
  assert.equal(qrText("WIP-WP0261-20270101-000047", body),
    "Slip ID: WIP-WP0261-20270101-000047\nProduct Code: WP0261\nProduct Name: Created by AI - VEG. SPRING ROLL - APNI MANDI (36 GMS/500 GMS)\nBatch: Batch 4\nQuantity: 200 Pcs\nDate: 01/01/2027");
  assert.equal(qrBody({ code: "", product: "X", batch: "Batch 1", qty: "1", uom: "Kg", date: "01/01/2027" }), "");      // no code: the QR code is the ID alone
  assert.equal(qrText("WIP-20270101-000047", ""), "WIP-20270101-000047");
  // the longest slip (16-letter code, 90-letter name, three batches) still fits the printer's QR size
  const long = qrText("FG-" + "X".repeat(16) + "-20270101-000001", qrBody({ code: "X".repeat(16), product: "W".repeat(200), batch: "Batch 1, Batch 2, Batch 3, Batch 4, Batch 5, Batch 6, Batch 7, Batch 8", qty: "123456.789", uom: "Container", date: "01/01/2027" }));
  assert.ok(qrRowsOk(rowsFor(long)), String(rowsFor(long).length));
  assert.equal(qrRaster(rowsFor(long)).length, 8 + 72 * (rowsFor(long).length + 8) * 5);
  // control characters and other alphabets never reach the QR text
  assert.ok(!/[^\x20-\x7e\n]/.test(qrBody({ code: "WP1", product: "Momo\u0000 \u0915 (x)\n", batch: "B\t1", qty: "1", uom: "Pcs", date: "01/01/2027" })));
});

test("the QR picture: every module is printed where the QR code has it, white all around", () => {
  const rows = rowsFor("WIP-20270101-000001"), r = qrRaster(rows), dot = 5, left = Math.floor((576 - 29 * dot) / 2);
  const px = (x, y) => (r[8 + y * 72 + (x >> 3)] >> (7 - (x & 7))) & 1;
  for (let my = 0; my < 21; my++) for (let mx = 0; mx < 21; mx++) {
    for (const [dx, dy] of [[0, 0], [4, 4], [2, 3]]) assert.equal(px(left + (mx + 4) * dot + dx, (my + 4) * dot + dy), Number(rows[my][mx]), `${mx},${my}`);
  }
  for (let y = 0; y < 145; y++) for (const x of [0, left - 1, left, left + 19, left + 125, left + 144, left + 145, 575]) assert.equal(px(x, y), 0);   // outside + quiet zone
  for (let x = 0; x < 576; x++) for (const y of [0, 19, 125, 144]) assert.equal(px(x, y), 0);
  assert.deepEqual(qrRaster(["01", "10"]), []);                                       // not a QR code: nothing is printed
  assert.ok(!qrRowsOk(rows.slice(1)) && !qrRowsOk(rows.map((x) => x.replace(/1/g, "2"))));
});

test("the office slip drawer (picture slip): Slip ID line first, QR item above the signatures, nothing else moves", () => {
  for (const [id, base, items] of [["WIP-20270101-000001", WIP, SP.wipItems], ["FG-20270101-000001", FG, SP.fgItems]]) {
    const rows = rowsFor(id), a = items(base), b = items({ ...base, slip_id: id, slip_qr: rows });
    assert.equal(b.length, a.length + 2);
    const i1 = b.findIndex((x) => x.label === "Slip ID"), i2 = b.findIndex((x) => x.t === "qr");
    assert.deepEqual(b[i1], { t: "field", label: "Slip ID", value: id });
    assert.equal(b[i1 + 1].label, "Voucher No");
    assert.deepEqual(b[i2], { t: "qr", rows, text: id });
    assert.equal(b[i2 - 1].label, "UOM"); assert.equal(b[i2 + 2].t, "sign");
    assert.deepEqual(b.filter((_, i) => i !== i1 && i !== i2), a);
    assert.equal(SP.itemsProblem(b), null);
  }
});

const JOB = "TEST JAMUN KALA KHATTA (300 ML) 01-01-2027 2BATCH", DEV = "11111111-2222-3333-4444-555555555555";
const seed = (more = {}) => memoryIO({
  receipts: [{ job: JOB, doc: "FGRN-26-27/9404", batch: 1, qty: 300, date: "2027-01-01", seen: "2027-01-01T05:00:00Z", units: "Pcs", product: "Test Jamun", code: "FG0356" },
    { job: JOB, doc: "FGRN-26-27/9410", batch: 2, qty: 400, date: "2027-01-01", seen: "2027-01-01T06:00:00Z", units: "Pcs", product: "Test Jamun", code: "FG0356" }],
  challans: [{ job: JOB, ref: "DASH-FG-10", entry_id: 10, batch: 1, qty: 300, pact_doc: "FGRN-26-27/9404", finished_at: "2026-12-31T18:40:00Z" },
    { job: JOB, ref: "DASH-FG-11", entry_id: 11, batch: 2, qty: 400, pact_doc: "FGRN-26-27/9410", finished_at: "2027-01-01T05:59:20Z" }],
  posts: [{ voucher_no: "FGRN-26-27/9404", received_at: "2027-01-01T04:59:05Z", production_order: JOB, items: [{ batch: "FN0356/01012701", quantity: 300, unit: "Pcs" }] },
    { voucher_no: "FGRN-26-27/9410", received_at: "2027-01-01T05:59:15Z", production_order: JOB, items: [{ batch: "FN0356/01012702", quantity: 400, unit: "Pcs" }] }],
  slipIds: rowsFor, ...more });

test("FG job slip: gets its ID when it is issued, prints it with its QR code, and History shows the same ID for ever", async () => {
  const { io, db } = seed();
  const r1 = await jobSlipPrint(io, { job: JOB, qty: 350, device_id: DEV, operator: "rahul", now: "2027-01-01T09:00:00.000Z" });
  assert.ok(r1.ok);
  assert.equal(r1.values.slip_id, "01012027-00001");                      // owner 2 Jan 2027: DDMMYYYY-XXXXX (the code stays in the QR text)
  const p = db.printed[0];
  assert.equal(p.values.slip_id, "01012027-00001");
  assert.ok(Buffer.from(p.bytes).includes(Buffer.from("Slip ID         : 01012027-00001")));
  // the QR code holds the ID and the slip's own details, as plain text
  const text = "Slip ID: 01012027-00001\nProduct Code: FG0356\nProduct Name: Test Jamun\nBatch: Batch 1, Batch 2\nQuantity: 350 Pcs\nDate: 01/01/2027";
  assert.equal(db.slipQr.get("FGJS-" + r1.ref.slice(5)), text);
  assert.deepEqual(p.values.slip_qr, rowsFor(text));
  const n = p.values.slip_qr.length;
  const hh = Math.max((n + 8) * 3, 150);
  assert.ok(n > 21 && n <= 77 && Buffer.from(p.bytes).includes(Buffer.from([0x1d, 0x76, 0x30, 0, 72, 0, hh & 255, hh >> 8])));
  // linked to the slip's own details
  assert.deepEqual(db.slipAsked[0].details, { job: JOB, product: "Test Jamun", batch: "Batch 1, Batch 2", qty: "350.000", uom: "Pcs", receipt: "FGRN-26-27/9404, FGRN-26-27/9410", lots: "FN0356/01012701, FN0356/01012702",
    date: r1.values.date_time, code: "FG0356" });
  const r2 = await jobSlipPrint(io, { job: JOB, qty: 100, device_id: DEV, operator: "rahul", now: "2027-01-01T09:05:00.000Z" });
  assert.equal(r2.values.slip_id, "01012027-00002");
  for (let i = 0; i < 3; i++) {                                                       // History read again and again: the same IDs
    const v = await jobSlipView(io, JOB, true);
    assert.deepEqual(v.rows.map((x) => [x.slip_id, x.qty]), [["01012027-00002", 100], ["01012027-00001", 350]]);
    assert.deepEqual([v.count, v.issued, v.available, v.punched], [2, 450, 250, 700]);  // the summary is as before
  }
  assert.equal(db.slipIds.size, 2);
  assert.equal(db.printed.length, 2);                                                  // reading History prints nothing
});

test("two screens at once: each slip its own ID, never the same one", async () => {
  const { io, db } = seed();
  db.beforeCreate = async () => { db.beforeCreate = null; await jobSlipPrint(io, { job: JOB, qty: 50, device_id: DEV, operator: "b", now: "2027-01-01T09:00:00.500Z" }); };
  const a = await jobSlipPrint(io, { job: JOB, qty: 60, device_id: DEV, operator: "a", now: "2027-01-01T09:00:00.000Z" });
  assert.ok(a.ok);
  const ids = db.printed.map((x) => x.values.slip_id);
  assert.equal(ids.length, 2); assert.equal(new Set(ids).size, 2);
  assert.ok(ids.every(isSlipId));
});

test("slips issued before the ID existed: a stable ID in History, with its own issue day, and nothing is printed or made", async () => {
  const { io, db } = seed({ requests: [
    { ref: "DASH-FG-10-SLIP", status: "printed", created_at: "2026-12-31T18:41:00Z", device_id: DEV, note: null },
    { ref: "DASH-FG-10-SLIP", status: "printed", created_at: "2027-01-01T03:00:00Z", device_id: DEV, note: "slip reprint requested on the FG page" },   // a reprint: the same slip
    { ref: "DASH-FG-11-SLIP", status: "failed", created_at: "2027-01-01T06:00:00Z", device_id: DEV, note: "no printer" }] });   // never issued
  const files = db.files.size, reqs = db.requests.length;
  const v = await jobSlipView(io, JOB, true);
  const old = v.rows.find((x) => x.ref === "DASH-FG-10-SLIP"), failed = v.rows.find((x) => x.ref === "DASH-FG-11-SLIP");
  assert.equal(old.slip_id, "01012027-00001");          // posted 31 Dec 18:40 UTC = 1 Jan 00:10 in India
  assert.equal(failed.slip_id, "");                          // a slip that never printed has no ID
  assert.equal(v.rows.filter((x) => x.ref === "DASH-FG-10-SLIP").length, 1);   // original + reprint = one slip, one ID
  assert.equal((await jobSlipView(io, JOB, true)).rows.find((x) => x.ref === "DASH-FG-10-SLIP").slip_id, "01012027-00001");
  assert.deepEqual([db.files.size, db.requests.length, db.printed.length], [files, reqs, 0]);
  // the Jobs List totals and a view without ids never take an ID
  const { io: io2, db: db2 } = seed({ requests: [{ ref: "DASH-FG-10-SLIP", status: "printed", created_at: "2026-12-31T18:41:00Z", device_id: DEV, note: null }] });
  await jobSlipTotals(io2, [JOB]); await jobSlipView(io2, JOB);
  assert.equal(db2.slipIds.size, 0);
});

test("no ID service (table not there, or down): slips and History work exactly as before", async () => {
  const { io, db } = seed({ slipIds: undefined });
  const r = await jobSlipPrint(io, { job: JOB, qty: 10, device_id: DEV, operator: "x", now: "2027-01-01T09:00:00.000Z" });
  assert.ok(r.ok && r.values.slip_id === undefined);
  assert.deepEqual([...db.printed[0].bytes], [...slipEscPos(slipLines(r.values))]);
  const { io: io3, db: db3 } = seed();
  io3.slipIds = async () => { throw new Error("down"); };
  const r3 = await jobSlipPrint(io3, { job: JOB, qty: 10, device_id: DEV, operator: "x", now: "2027-01-01T09:00:00.000Z" });
  assert.ok(r3.ok && !r3.values.slip_id && db3.printed.length === 1);
  assert.equal((await jobSlipView(io3, JOB, true)).rows[0].slip_id, "");
});

test("the page: Slip History shows Unique Slip ID first, no FGRN / lot numbers; the summary is untouched", () => {
  const page = src("public/wip/index.html");
  assert.match(page, /<th>Unique Slip ID<\/th><th>Quantity<\/th><th>Date \/ Time<\/th><th>Operator<\/th><th>Status<\/th>/);
  assert.ok(!page.includes("Receipts / Lots</th>"));
  const paint = page.slice(page.indexOf("function fgJsHistPaint"), page.indexOf("/* ---- Reprint for a receipt entered in PACT by hand"));
  assert.ok(paint.length > 800 && !/r\.vouchers|r\.lots/.test(paint));
  assert.match(paint, /Total slips: ' \+ v\.count \+ '<\/span><span>Total issued: ' \+ fgJsNum\(v\.issued\)[^\n]+Remaining: ' \+ fgJsNum\(v\.available\)[^\n]+Punched FG: ' \+ fgJsNum\(v\.punched\)/);
  // no Slip Tracking page, scanner or export
  assert.ok(!/Slip Tracking|slip-tracking|getUserMedia|BarcodeDetector|\.xlsx/i.test(paint));
  // the routes: the ID is only read / taken where a slip is built; queues and PACT values are not written by it
  const lib = src("src/lib/slip-id-server.ts");
  assert.deepEqual([...lib.matchAll(/sb\(([^,)]+)/g)].map((m) => m[1].slice(0, 22)), ['"rpc/slip_issue"', '"rpc/slip_id_for"', "`print_requests?select"]);
  assert.ok(!/method: "(PATCH|DELETE)"/.test(lib));
});

// Owner 2 Jan 2027: "Allsure Services Pvt. Ltd." on one line (it wrapped: 26 letters on a 24-letter line), QR code 20-25 % smaller.
test("formatting: the company name fits one line; the QR code is about a quarter smaller and holds the same text", () => {
  const v = { fgrn: "FGRN-26-27/9519", product: "P", batch_alloc: "Batch 1", batch_no: "L", mfg: "", exp: "", mfg_iso: "", exp_iso: "", net_weight: "", qty: "1.000", uom: "Kg", date_time: "01/01/2027 10:00:00", qr: "" };
  const L = slipLines(v), b = Buffer.from(slipEscPos(L));
  assert.deepEqual(L[0], { text: "Allsure Services Pvt. Ltd.", bold: true, center: true, big: true });
  // the name: centred, bold, Font B (ESC M 1) double size = 18 dots a letter -> 26 letters = 468 of the 576 dots
  const name = Buffer.from([0x1b, 0x61, 1, 0x1b, 0x45, 1, 0x1b, 0x4d, 1, 0x1d, 0x21, 0x11, ...Buffer.from("Allsure Services Pvt. Ltd."), 10]);
  assert.equal(b.indexOf(name), 2);
  assert.ok(26 * 18 <= 576 && 26 * 24 > 576);
  // every other line: Font A, normal size, as before
  assert.equal(b.subarray(2 + name.length, 2 + name.length + 12).toString("hex"), Buffer.from([0x1b, 0x61, 1, 0x1b, 0x45, 0, 0x1b, 0x4d, 0, 0x1d, 0x21, 0]).toString("hex"));
  assert.equal(b.toString("latin1").split("\x1bM\x01").length, 2);                    // Font B once only
  assert.ok(/qrRaster\(rows: string\[\], dot = QR_DOT/.test(readFileSync(new URL("../src/lib/fg-print.ts", import.meta.url), "utf8")));
  assert.ok(/level: "L" \| "M" = "M"/.test(readFileSync(new URL("../src/lib/slip-id-server.ts", import.meta.url), "utf8")));
  assert.ok(/Round\(5 \* \$k\)/.test(readFileSync(new URL("../pact-worker/wip-print/slip-picture.ps1", import.meta.url), "utf8")));
});

// Owner 2 Jan 2027: "Use the same WIP slip template across" all screens (standard = the text slip of a receipt entered
// in PACT), QR code "approximately another 15%" smaller on the WIP slip.
test("WIP: one slip template for every screen, made by the dashboard; QR about 15 % smaller than before", () => {
  const route = readFileSync(new URL("../src/app/api/wip-print/route.ts", import.meta.url), "utf8");
  const agent = readFileSync(new URL("../pact-worker/wip-print/wip_print_agent.js", import.meta.url), "utf8");
  // the challan slip's bytes come from the same two functions as the receipt slip's
  assert.ok(/const escpos = d\.ready && screen \? Buffer\.from\(slipEscPos\(wipSlipLines\(values\)\)\)\.toString\("base64"\)/.test(route));
  assert.ok(/const bytes = slipEscPos\(lines\);/.test(route));
  // the print program passes them on as they are (picture only with no bytes, or with the slip-picture.txt file)
  assert.ok(/const ready = !pictureOn\(\) && typeof job\.escpos === 'string'/.test(agent));
  // a challan slip and a receipt slip: the same header, fonts and QR block, byte for byte
  const text = qrText("WIP-WP0080-20270102-000008", qrBody({ code: "WP0080", product: "Created by AI - ORIGINAL VEG MOMOS(32 GMS/500 GMS)", batch: "Batch 1", qty: "1344.000", uom: "Pcs", date: "02/01/2027 12:30:59" }));
  const rows = (() => { const q = QRCode.create(text, { errorCorrectionLevel: "M" }); const n = q.modules.size; return Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => (q.modules.get(y, x) ? "1" : "0")).join("")); })();
  const v = { rfp: "RFP-26-27/12380", product: "Created by AI - ORIGINAL VEG MOMOS(32 GMS/500 GMS)", code: "WP0080", batch_alloc: "Batch 1", lot: "", mfg: "", exp: "", qty: "1344.000", uom: "Pcs", date_time: "02/01/2027 12:30:59", ref: "DASH-WIP-1494", slip_id: "WIP-WP0080-20270102-000008", slip_qr: rows };
  const L = wipSlipLines(v), b = Buffer.from(slipEscPos(L));
  assert.equal(b.indexOf(Buffer.from([0x1b, 0x61, 1, 0x1b, 0x45, 1, 0x1b, 0x4d, 1, 0x1d, 0x21, 0x11, ...Buffer.from("Allsure Services Pvt. Ltd."), 10])), 2);   // one line
  const q = L.find((l) => l.qr);
  assert.deepEqual([q.qrDot, q.sign], [3, true]);
  assert.ok(b.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0, 72, 0])) > 0);
});

// Owner 2 Jan 2027: "make the printed slips more compact": QR code small on the left, MIS and Production signature lines
// one under the other on the right, in the same block; less blank paper; the same on WIP and FG slips.
test("compact slip: QR left, signature lines right, one block; the QR code is whole and white around; less paper", () => {
  const text = qrText("WIP-WP0314-20270102-000022", qrBody({ code: "WP0314", product: "Created by AI - PANEER PARANTHA - APNI MANDI (330 GMS/1000 GMS)", batch: "Batch 1", qty: "24.000", uom: "Gms", date: "02/01/2027 13:58:44" }));
  const rows = rowsFor(text), n = rows.length;
  assert.ok(n >= 49 && n <= 57, String(n));
  const r = qrSignRaster(rows), H = Math.max((n + 8) * 3, 150);
  assert.deepEqual(r.slice(0, 8), [0x1d, 0x76, 0x30, 0, 72, 0, H & 255, H >> 8]);
  assert.equal(r.length, 8 + 72 * H);
  const px = (x, y) => (r[8 + y * 72 + (x >> 3)] >> (7 - (x & 7))) & 1, side = (n + 8) * 3, qy = Math.floor((H - side) / 2);
  // every module where the QR code has it, 3 x 3 dots, from dot 16 + 4 white modules
  for (let my = 0; my < n; my++) for (let mx = 0; mx < n; mx++) for (const [dx, dy] of [[0, 0], [2, 2]])
    assert.equal(px(16 + (mx + 4) * 3 + dx, qy + (my + 4) * 3 + dy), Number(rows[my][mx]), `${mx},${my}`);
  for (let i = 0; i < side; i++) for (const k of [0, 11]) { assert.equal(px(16 + i, qy + k), 0); assert.equal(px(16 + k, qy + i), 0); }   // white border
  for (let y = 0; y < H; y++) for (let x = 0; x < 16; x++) assert.equal(px(x, y), 0);
  // right side: two signature lines (2 dots thick) and dark label dots under each; nothing between the QR code and them
  const r0 = 16 + side + 24;
  const y1 = Math.round(H * 0.3), y2 = Math.round(H * 0.72);
  for (const y of [y1, y1 + 1, y2, y2 + 1]) assert.equal(px(r0 + 20, y), 1);
  const dark = (y0, y1_) => { let c = 0; for (let y = y0; y < y1_; y++) for (let x = r0; x < 560; x++) c += px(x, y); return c; };
  assert.ok(dark(y1 + 8, y1 + 30) > 40 && dark(y2 + 8, y2 + 30) > 100);             // MIS / PRODUCTION
  for (let y = 0; y < H; y++) for (let x = 16 + side; x < r0; x++) assert.equal(px(x, y), 0);
  // both slips use it; a slip without an ID keeps its text signature lines
  const W0 = { rfp: "R", product: "P", code: "WP0314", batch_alloc: "Batch 1", lot: "", mfg: "", exp: "", qty: "24.000", uom: "Gms", date_time: "02/01/2027 13:58:44", ref: "DASH-WIP-1508" };
  for (const L of [wipSlipLines({ ...W0, slip_id: "WIP-WP0314-20270102-000022", slip_qr: rows }), slipLines({ ...FG, slip_id: "FG-FGO501-20270102-000001", slip_qr: rows })]) {
    assert.equal(L.filter((l) => l.sign).length, 1);
    assert.ok(Buffer.from(slipEscPos(L)).includes(Buffer.from(r)));
  }
  assert.ok(wipSlipLines(W0).some((l) => /MIS/.test(l.text)) && slipLines(FG).some((l) => /MIS/.test(l.text)));
  // less paper: one line feed before the cut (GS V B 0 feeds past the cutter itself), was four
  const b = Buffer.from(slipEscPos(wipSlipLines(W0)));
  assert.equal(b.subarray(b.length - 5).toString("hex"), "0a1d564200");
  assert.notEqual(b[b.length - 6], 10);
});
