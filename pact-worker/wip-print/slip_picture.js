'use strict';
// Picture slip (owner 2026-12-14, photo of PACT's own slip: "i want take same font and style WIP and FG slip").
// The FG and WIP print programs printed the slip in the receipt printer's built-in typewriter font. This
// draws the same slip, from the same checked values, as a picture in a normal font (slip-picture.ps1) and
// turns it into ESC/POS picture bytes for 80 mm receipt printers. Printing never posts in PACT.
// A copy of this file and of slip-picture.ps1 sits next to each print program (fg-print, wip-print).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const COMPANY = ['Allsure Services Pvt. Ltd.', 'Plot A-181, Sector 63, Gautam Buddha', 'Nagar, Noida, Uttar Pradesh - 201301'];
const NOTE = '*** verify before sign-off ***';
const WIDTH = 576;       // dots: 72 mm at 203 dpi (80 mm roll)
const FONT = 'Calibri';

const txt = (v) => String(v == null ? '' : v).trim();
const head = () => [{ t: 'title', text: COMPANY[0] }, { t: 'center', text: COMPANY[1] }, { t: 'center', text: COMPANY[2] }, { t: 'rule' }];
const foot = () => [{ t: 'dash' }, { t: 'sign', left: 'MIS', right: 'Production' }, { t: 'dash' }, { t: 'note', text: NOTE }];
const field = (label, value) => ({ t: 'field', label, value: txt(value) });
// Unique Slip ID (owner 1 Jan 2027): the dashboard sends the ID (values.slip_id, "WIP-20270101-000001") and its QR code
// as rows of 0 / 1 (values.slip_qr). Both there and well formed -> a "Slip ID" line at the top and the QR code with the
// ID under it above the signatures. Anything else -> the slip exactly as before.
const SLIP_ID_RE = /^(?:(WIP|FG)-(?:[A-Z0-9]{2,16}-)?\d{8}-\d{6}|\d{8}-\d{5})$/;   // with the PACT product code (newer slips) or without
const qrOk = (rows) => Array.isArray(rows) && rows.length >= 21 && rows.length <= 77
  && rows.every((r) => typeof r === 'string' && r.length === rows.length && /^[01]+$/.test(r));
const slipIdOf = (v) => (v && SLIP_ID_RE.test(txt(v.slip_id)) && qrOk(v.slip_qr) ? txt(v.slip_id) : '');
const idField = (v) => (slipIdOf(v) ? [field('Slip ID', slipIdOf(v))] : []);
const idQr = (v) => (slipIdOf(v) ? [{ t: 'qr', rows: v.slip_qr, text: slipIdOf(v) }] : []);

/** Pure, tested. The WIP slip: the same information as the text slip (src/lib/wip-print.ts wipSlipLines). */
function wipItems(v) {
  v = v || {};
  const it = head().concat(idField(v), [field('Voucher No', v.rfp), field('Voucher Type', 'Receipts From Production - WIP'),
    field('Date & Time', v.date_time), field('Challan', v.ref), { t: 'rule' }, field('Product Name', v.product)]);
  if (txt(v.code)) it.push(field('Product Code', v.code));
  it.push(field('Batch Allocation', v.batch_alloc), field('Lot No', txt(v.lot) || '-'));
  if (txt(v.lot) && (txt(v.mfg) || txt(v.exp))) it.push(field('Mfg Date', txt(v.mfg) || '-'), field('Expiry Date', txt(v.exp) || '-'));
  it.push(field('Quantity', v.qty), field('UOM', v.uom));
  return it.concat(idQr(v), foot());
}

/** Pure, tested. The FG slip: the same information as the text slip (src/lib/fg-print.ts slipLines). */
function fgItems(v) {
  v = v || {};
  return head().concat(idField(v), [field('Voucher No', v.fgrn), field('Voucher Type', 'FG Receipt from Production'), field('Date & Time', v.date_time),
    { t: 'rule' }, field('Product Name', v.product), field('Batch Allocation', v.batch_alloc), field('Batch No', v.batch_no),
    field('Quantity', v.qty), field('UOM', v.uom)], idQr(v), foot());
}

/** Pure, tested. Why a set of values must not be drawn (the text slip is printed instead), else null. */
function itemsProblem(items) {
  if (!Array.isArray(items) || items.length < 8) return 'no slip items';
  for (const it of items) {
    for (const k of ['text', 'label', 'value', 'left', 'right']) {
      if (it[k] != null && /[\x00-\x1f\x7f]/.test(String(it[k]))) return 'a control character in ' + JSON.stringify(String(it[k]).slice(0, 40));
    }
  }
  const must = ['Voucher No', 'Product Name', 'Quantity', 'UOM'];
  for (const m of must) {
    const f = items.find((it) => it.t === 'field' && it.label === m);
    if (!f || !txt(f.value)) return m + ' is empty';
  }
  return null;
}

/** Pure, tested. Packed picture rows (bit 1 = black, `stride` bytes a row) -> ESC/POS bytes: start, the
 *  picture in bands (GS v 0), feed, cut. Same start and end as the text slip, so the print bridge still
 *  sends it to the slip printer. */
function rasterEscPos(bits, stride, height, band = 96) {
  if (!(stride > 0 && stride <= 128) || !(height > 0 && height <= 4000) || !bits || bits.length !== stride * height) {
    throw new Error('bad picture: ' + (bits ? bits.length : 0) + ' bytes for ' + stride + ' x ' + height);
  }
  const ESC = 0x1b, GS = 0x1d, b = [Buffer.from([ESC, 0x40])];
  for (let y = 0; y < height; y += band) {
    const rows = Math.min(band, height - y);
    b.push(Buffer.from([GS, 0x76, 0x30, 0, stride & 255, stride >> 8, rows & 255, rows >> 8]));
    b.push(Buffer.from(bits.subarray(y * stride, (y + rows) * stride)));
  }
  b.push(Buffer.from([ESC, 0x61, 0, ESC, 0x64, 4, GS, 0x56, 66, 0]));
  return Buffer.concat(b);
}

/** Pure, tested. "OK 576 812 72" -> { width, height, stride }, anything else -> { error }. */
function parseDrawn(out) {
  const m = /^OK (\d+) (\d+) (\d+)\s*$/m.exec(String(out || ''));
  if (!m) return { error: (String(out || '').trim().replace(/^ERR\s*/, '').split('\n')[0] || 'the slip was not drawn').slice(0, 200) };
  return { width: Number(m[1]), height: Number(m[2]), stride: Number(m[3]) };
}

/** Draws the items with slip-picture.ps1 (next to this file). -> { ok, bits, stride, height } or { ok:false, error }. */
function draw(items, opts = {}) {
  return new Promise((resolve) => {
    const why = itemsProblem(items);
    if (why) return resolve({ ok: false, error: why });
    const base = path.join(os.tmpdir(), 'slip-picture-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6));
    const jsonFile = base + '.json', bitsFile = base + '.bits';
    const done = (r) => { for (const f of [jsonFile, bitsFile]) { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } } resolve(r); };
    try { fs.writeFileSync(jsonFile, JSON.stringify({ width: opts.width || WIDTH, font: opts.font || FONT, items })); } catch (e) { return done({ ok: false, error: 'spec not written: ' + e.message }); }
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(opts.dir || __dirname, 'slip-picture.ps1'), '-Json', jsonFile, '-Out', bitsFile];
    if (opts.png) args.push('-Png', opts.png);
    execFile('powershell.exe', args, { timeout: opts.timeout || 20000, windowsHide: true }, (err, out, errOut) => {
      const d = parseDrawn(out);
      if (d.error) return done({ ok: false, error: d.error === 'the slip was not drawn' && err ? String((errOut || err.message || '')).trim().split('\n')[0].slice(0, 200) || d.error : d.error });
      let bits;
      try { bits = fs.readFileSync(bitsFile); } catch (e) { return done({ ok: false, error: 'picture not read: ' + e.message }); }
      if (bits.length !== d.stride * d.height) return done({ ok: false, error: 'picture is ' + bits.length + ' bytes, expected ' + d.stride * d.height });
      done({ ok: true, bits, stride: d.stride, height: d.height, width: d.width });
    });
  });
}

/** items -> { ok, bytes } ready for the receipt printer, or { ok:false, error } (the caller prints the text slip). */
async function slipPictureBytes(items, opts = {}) {
  const d = await draw(items, opts);
  if (!d.ok) return d;
  try { return { ok: true, bytes: rasterEscPos(d.bits, d.stride, d.height), height: d.height }; } catch (e) { return { ok: false, error: e.message }; }
}

module.exports = { COMPANY, NOTE, WIDTH, FONT, SLIP_ID_RE, qrOk, slipIdOf, wipItems, fgItems, itemsProblem, rasterEscPos, parseDrawn, draw, slipPictureBytes };

if (require.main === module) {
  // node slip_picture.js --preview wip|fg <out.png> [values.json]   draws a PNG only; nothing is sent to a printer
  const [, , flag, kind, png, valuesFile] = process.argv;
  if (flag !== '--preview' || !/^(wip|fg)$/.test(kind || '') || !png) { console.error('usage: node slip_picture.js --preview wip|fg out.png [values.json]'); process.exit(2); }
  const sample = kind === 'wip'
    ? { rfp: 'RFP-00-00/00000', product: 'SAMPLE PRODUCT - NOT A RECEIPT (40 GMS/240 GMS)', code: 'WP0000', batch_alloc: 'Batch 1', lot: '', qty: '0.000', uom: 'Pcs', date_time: '01/01/2000 00:00:00', ref: 'DASH-WIP-0' }
    : { fgrn: 'FGRN-00-00/0000', product: 'Sample Product - Not A Receipt (40 Gms/480 Gms)', batch_alloc: 'Batch 1', batch_no: 'FN0000/01010001', qty: '0.000', uom: 'Container', date_time: '01/01/2000 00:00:00' };
  const v = valuesFile ? JSON.parse(fs.readFileSync(valuesFile, 'utf8')) : sample;
  draw(kind === 'wip' ? wipItems(v) : fgItems(v), { png: path.resolve(png) }).then((r) => {
    console.log(r.ok ? 'drawn ' + r.width + ' x ' + r.height + ' -> ' + png : 'NOT drawn: ' + r.error);
    process.exit(r.ok ? 0 : 1);
  });
}
