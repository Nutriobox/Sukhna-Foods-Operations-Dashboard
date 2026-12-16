// node --test pact-worker/fg-print/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('./fg_print_agent');

const settings = { sticker_w_mm: 101.6, sticker_h_mm: 101.6, sticker_printer: '', sticker_printer_ip: '', slip_printer: '', slip_printer_ip: '' };
const items = [
  { kind: 'text', x: 56, y: 36, pt: 7, bold: false, text: 'Batch no' },
  { kind: 'text', x: 56, y: 40.2, pt: 9, bold: true, text: 'FN0668/11122601' },
  { kind: 'qr', x: 79, y: 44, size: 18, value: 'FN0668/11122601|11-Dec-2026' },
];

test('stickers: one label, printed `count` times, inside 4 x 4 in', () => {
  const t = A.stickerTspl(items, settings, 12).toString('latin1');
  assert.match(t, /^SIZE 101.6 mm,101.6 mm\r\n/);
  assert.match(t, /TEXT 448,298,"3",0,1,1,"FN0668\/11122601"/);        // 56 mm, baseline 40.2 mm - 24 dots
  assert.match(t, /TEXT 449,298,"3"/);                                  // bold = twice, 1 dot apart
  assert.match(t, /QRCODE 632,352,M,4,A,0,"FN0668\/11122601\|11-Dec-2026"/);
  assert.match(t, /PRINT 1,12\r\n$/);
  assert.equal((t.match(/PRINT/g) || []).length, 1);
});

test('slip: ESC/POS lines, bold / centre codes, cut at the end', () => {
  const b = A.slipEscPos([{ text: 'Allsure', bold: true, center: true, big: true }, { text: 'Quantity        : 5.000', bold: true }]);
  assert.deepEqual([...b.subarray(0, 2)], [0x1b, 0x40]);
  assert.ok(b.includes(Buffer.from('Quantity        : 5.000\n', 'latin1')));
  assert.deepEqual([...b.subarray(b.length - 4)], [0x1d, 0x56, 66, 0]);
});

test('printers come from settings; none set = clear reason, nothing printed', async () => {
  assert.deepEqual(A.target({ sticker_printer: 'TSC TE244' }, 'sticker'), { name: 'TSC TE244' });
  assert.deepEqual(A.target({ slip_printer_ip: '192.168.1.17' }, 'slip'), { ip: '192.168.1.17' });
  assert.match(A.target({}, 'slip').error, /Slip printer is not set/);
  const r = await A.printSet({ ready: true, count: 2, sticker: items, slip: [] }, settings);
  assert.equal(r.ok, false);
  assert.match(r.error, /Sticker printer is not set/);
});

test('values that do not match what was posted are never printed', async () => {
  const r = await A.printSet({ ready: false, problems: ['quantity differs: challan 5, PACT 6'] }, { sticker_printer: 'X', slip_printer: 'Y' });
  assert.equal(r.ok, false);
  assert.match(r.error, /quantity differs/);
});

test('no PACT sticker PDF = nothing printed (stickers are never recreated)', async () => {
  delete process.env.FG_PRINT_STICKERS;
  const r = await A.printSet({ ready: true, count: 2, sticker: items, slip: [], pact_label: false, pact_label_error: 'Barcode button not found' },
    { sticker_printer_ip: '127.0.0.1', slip_printer_ip: '127.0.0.1' });
  assert.equal(r.ok, false);
  assert.match(r.error, /PACT sticker not made \(Barcode button not found\); nothing printed/);
});

test('slip on the label printer (TSPL): one label, inside the label; receipt stays ESC/POS', () => {
  const lines = [{ text: 'Allsure Services Pvt. Ltd.', bold: true, center: true, big: true }, { text: 'Voucher No      : FGRN-26-27/8575' }, { text: '' }, { text: 'Quantity        : 5.000', bold: true }];
  const t = A.slipTspl(lines, settings).toString('latin1');
  assert.ok(t.startsWith('SIZE 101.6 mm,101.6 mm\r\n'));
  assert.ok(t.endsWith('PRINT 1,1\r\n'));
  assert.equal((t.match(/PRINT /g) || []).length, 1);
  assert.ok(t.includes('"3",0,1,1,"Voucher No      : FGRN-26-27/8575"'));
  for (const m of t.matchAll(/TEXT (\d+),(\d+),/g)) { assert.ok(+m[1] < 813); assert.ok(+m[2] + 24 <= 813); }
  assert.ok(A.slipBytes(lines, { ...settings, slip_format: 'label' }).equals(A.slipTspl(lines, settings)));
  assert.ok(A.slipBytes(lines, settings).equals(A.slipEscPos(lines)));          // default: receipt printer, as before
  assert.ok(A.slipBytes(lines, { slip_format: 'receipt' }).equals(A.slipEscPos(lines)));
});

// ---- two printers on the print bridge (owner 2026-12-12): stickers = label printer, ONE slip = receipt printer ----
const two = { sticker_printer_ip: '192.168.1.119', slip_printer_ip: '192.168.1.119', slip_format: 'receipt', sticker_w_mm: 101.6, sticker_h_mm: 101.6 };
const fgJob = { ready: true, entry_id: 301, ref: 'DASH-FG-301', count: 3, pact_label: true, slip: [{ text: 'Quantity        : 3.000', bold: true }] };
function rig({ labelMs = 30, labelError = null, fail = {} } = {}) {
  const sent = [], m = {};
  return {
    sent, m,
    io: {
      ledger: { get: (id) => m[id] || {}, set: (id, v) => { m[id] = v; } },
      label: () => new Promise((res) => setTimeout(() => { sent.push('label-ready'); res(labelError ? { error: labelError } : { bytes: Buffer.from('SIZE 101.6 mm,101.6 mm\r\nBITMAP...\r\nPRINT 1,3\r\n') }); }, labelMs)),
      send: async (t, bytes) => {
        const kind = bytes[0] === 0x1b ? 'slip' : 'stickers';
        sent.push(kind);
        return fail[kind] ? { ok: false, error: fail[kind] } : { ok: true };
      },
    },
  };
}

test('two printers: the slip is its own job, sent at once (not after the stickers), and both are sent once', async () => {
  delete process.env.FG_PRINT_STICKERS;
  const r = rig();
  const out = await A.printSet(fgJob, two, r.io);
  assert.equal(out.ok, true);
  assert.deepEqual(r.sent, ['slip', 'label-ready', 'stickers']);      // slip left before the sticker data was even ready
  assert.equal(A.slipIsSeparate(two, { ip: '192.168.1.119' }, { ip: '192.168.1.119' }), true);
});

test('two printers: Reprint prints the stickers again, never a second slip', async () => {
  const r = rig();
  await A.printSet(fgJob, two, r.io);
  r.sent.length = 0;
  const again = await A.printSet(fgJob, two, r.io);
  assert.equal(again.ok, true);
  assert.equal(again.slipAlready, true);
  assert.deepEqual(r.sent, ['label-ready', 'stickers']);
});

test('two printers: stickers fail -> the one slip is printed, Reprint prints the stickers only', async () => {
  const r = rig({ labelError: 'PACT sticker PDF not converted: x' });
  const out = await A.printSet(fgJob, two, r.io);
  assert.equal(out.ok, false);
  assert.match(out.error, /^slip printed, stickers NOT printed: PACT sticker PDF not converted/);
  assert.deepEqual(r.sent, ['slip', 'label-ready']);
  const ok = rig(); ok.m[301] = r.m[301];
  const again = await A.printSet(fgJob, two, ok.io);
  assert.equal(again.ok, true);
  assert.deepEqual(ok.sent, ['label-ready', 'stickers']);
});

test('two printers: slip fails -> stickers are not printed twice, Reprint prints the slip only, then never again', async () => {
  const r = rig({ fail: { slip: 'printer 192.168.1.119 did not answer' } });
  const out = await A.printSet(fgJob, two, r.io);
  assert.equal(out.ok, false);
  assert.match(out.error, /^3 stickers printed, slip NOT printed: printer 192.168.1.119 did not answer/);
  const ok = rig(); ok.m[301] = r.m[301];
  const again = await A.printSet(fgJob, two, ok.io);
  assert.equal(again.ok, true);
  assert.equal(again.stickersAlready, true);
  assert.deepEqual(ok.sent, ['slip']);
  ok.sent.length = 0;
  const third = await A.printSet(fgJob, two, ok.io);
  assert.equal(third.ok, true);
  assert.deepEqual(ok.sent, ['label-ready', 'stickers']);
});

test('one label printer for both (slip as a label): unchanged - stickers first, then the slip; no slip when the stickers fail', async () => {
  const one = { ...two, slip_format: 'label' };
  assert.equal(A.slipIsSeparate(one, { ip: '192.168.1.119' }, { ip: '192.168.1.119' }), false);
  const r = rig();
  r.io.send = async (t, bytes) => { r.sent.push(/BITMAP/.test(bytes.toString('latin1')) ? 'stickers' : 'slip'); return { ok: true }; };
  assert.equal((await A.printSet(fgJob, one, r.io)).ok, true);
  assert.deepEqual(r.sent, ['label-ready', 'stickers', 'slip']);
  assert.deepEqual(r.m, {});                                            // no slip ledger in this mode
  const bad = rig({ labelError: 'no PDF' });
  const out = await A.printSet(fgJob, one, bad.io);
  assert.match(out.error, /^stickers: no PDF; nothing printed$/);
  assert.deepEqual(bad.sent, ['label-ready']);
});

test('slip ledger file: remembers per challan across restarts', () => {
  const f = require('path').join(require('os').tmpdir(), 'fg-slip-ledger-test-' + process.pid + '.json');
  try { require('fs').unlinkSync(f); } catch (e) { /* none */ }
  A.fileLedger(f).set(301, { slip: true });
  assert.equal(A.fileLedger(f).get(301).slip, true);
  assert.deepEqual(A.fileLedger(f).get(302), {});
  require('fs').unlinkSync(f);
});

// ---- picture slip (owner 2026-12-14: "i want take same font and style WIP and FG slip") ----
const PICTURE = Buffer.from([0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 1, 0, 1, 0, 0xff, 0x1d, 0x56, 66, 0]);
const fgValues = { fgrn: 'FGRN-26-27/8649', product: 'Spinach Corn Kebab (40 Gms/480 Gms)', batch_alloc: 'Batch 2', batch_no: 'FN0061/12122601', qty: '3.000', uom: 'Container' };
const picJob = { ...fgJob, entry_id: 401, ref: 'DASH-FG-401', values: fgValues };
function picRig(picture, fail = {}) {
  const sent = [], m = {}, drawn = [];
  return { sent, m, drawn, io: {
    ledger: { get: (id) => m[id] || {}, set: (id, v) => { m[id] = v; } },
    label: async () => ({ bytes: Buffer.from('SIZE 101.6 mm,101.6 mm\r\nBITMAP...\r\nPRINT 1,3\r\n') }),
    picture: async (job) => { drawn.push(job.values); return picture(job); },
    send: async (t, bytes) => { const kind = bytes[0] === 0x1b ? 'slip' : 'stickers'; sent.push([kind, bytes]); return fail[kind] ? { ok: false, error: fail[kind] } : { ok: true }; },
  } };
}
const slipsOf = (r) => r.sent.filter((s) => s[0] === 'slip').map((s) => s[1]);

test('two printers: the one slip is sent as the picture; stickers are the same as before', async () => {
  delete process.env.FG_PRINT_STICKERS;
  const r = picRig(async () => ({ ok: true, bytes: PICTURE }));
  assert.equal((await A.printSet(picJob, two, r.io)).ok, true);
  assert.equal(slipsOf(r).length, 1); assert.ok(slipsOf(r)[0].equals(PICTURE));
  assert.deepEqual(r.drawn, [fgValues]);
  assert.equal(r.sent.filter((s) => s[0] === 'stickers').length, 1);
  assert.ok(r.sent.find((s) => s[0] === 'stickers')[1].toString('latin1').startsWith('SIZE 101.6 mm'));
});

test('two printers: Reprint never draws or prints a second slip', async () => {
  delete process.env.FG_PRINT_STICKERS;
  const r = picRig(async () => ({ ok: true, bytes: PICTURE }));
  await A.printSet(picJob, two, r.io);
  const again = await A.printSet(picJob, two, r.io);
  assert.equal(again.ok, true); assert.equal(again.slipAlready, true);
  assert.equal(slipsOf(r).length, 1); assert.equal(r.drawn.length, 1);
});

test('two printers: picture not drawn (any reason) = the text slip as before, still one slip', async () => {
  delete process.env.FG_PRINT_STICKERS;
  for (const picture of [async () => ({ ok: false, error: 'Font not found' }), async () => { throw new Error('powershell missing'); }, async () => null, async () => ({ ok: false, off: true })]) {
    const r = picRig(picture);
    assert.equal((await A.printSet(picJob, two, r.io)).ok, true);
    assert.equal(slipsOf(r).length, 1); assert.ok(slipsOf(r)[0].equals(A.slipEscPos(picJob.slip)));
  }
});

test('two printers: a picture slip that fails to print is owed, and Reprint prints the slip only', async () => {
  delete process.env.FG_PRINT_STICKERS;
  const r = picRig(async () => ({ ok: true, bytes: PICTURE }), { slip: 'printer did not answer' });
  const out = await A.printSet(picJob, two, r.io);
  assert.equal(out.ok, false); assert.match(out.error, /3 stickers printed, slip NOT printed/);
  const ok = picRig(async () => ({ ok: true, bytes: PICTURE })); ok.io.ledger = r.io.ledger;
  const again = await A.printSet(picJob, two, ok.io);
  assert.equal(again.ok, true); assert.equal(again.stickersAlready, true);
  assert.deepEqual(ok.sent.map((s) => s[0]), ['slip']);
});

test('one label printer for both (slip as a label): the picture is never drawn', async () => {
  delete process.env.FG_PRINT_STICKERS;
  const r = picRig(async () => ({ ok: true, bytes: PICTURE }));
  assert.equal((await A.printSet(picJob, { ...two, slip_format: 'label' }, r.io)).ok, true);
  assert.equal(r.drawn.length, 0);
  assert.equal(r.sent.length, 2); assert.ok(r.sent.every((s) => s[1].toString('latin1').startsWith('SIZE')));
});

test('stickers off on this PC: the slip alone, as the picture', async () => {
  process.env.FG_PRINT_STICKERS = '0';
  try {
    const r = picRig(async () => ({ ok: true, bytes: PICTURE }));
    const out = await A.printSet(picJob, two, r.io);
    assert.equal(out.ok, true); assert.equal(out.slipOnly, true);
    assert.equal(r.sent.length, 1); assert.ok(r.sent[0][1].equals(PICTURE));
  } finally { delete process.env.FG_PRINT_STICKERS; }
});

test('values that do not match PACT, or no PACT sticker: nothing drawn, nothing printed', async () => {
  delete process.env.FG_PRINT_STICKERS;
  const r = picRig(async () => ({ ok: true, bytes: PICTURE }));
  assert.equal((await A.printSet({ ...picJob, ready: false, problems: ['quantity differs: challan 5, PACT 6'] }, two, r.io)).ok, false);
  assert.equal((await A.printSet({ ...picJob, pact_label: false, pact_label_error: 'Barcode button not found' }, two, r.io)).ok, false);
  assert.equal(r.drawn.length, 0); assert.equal(r.sent.length, 0);
});
