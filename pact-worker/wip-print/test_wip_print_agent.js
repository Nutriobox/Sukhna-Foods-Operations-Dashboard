// node --test pact-worker/wip-print/test_wip_print_agent.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('./wip_print_agent.js');

const lines = [{ text: 'Allsure Services Pvt. Ltd.', bold: true, center: true, big: true }, { text: '-'.repeat(48) },
  { text: 'Voucher No      : RFP-26-27/10728' }, { text: 'Product Name    : Chilli "Paneer" Momos', bold: true }, { text: '' }, { text: 'Quantity        : 100.000', bold: true }];

test('target: name wins, then address, else a clear error', () => {
  assert.deepEqual(A.target({ printer: 'TSC TE244', printer_ip: '192.168.1.119' }), { name: 'TSC TE244' });
  assert.deepEqual(A.target({ printer: '', printer_ip: '192.168.1.119' }), { ip: '192.168.1.119' });
  assert.match(A.target({}).error, /not set/);
});

test('label (TSPL): one label, every line inside it, quotes made safe', () => {
  const t = A.slipTspl(lines, { label_w_mm: 101.6, label_h_mm: 101.6 }).toString('latin1');
  assert.ok(t.startsWith('SIZE 101.6 mm,101.6 mm\r\n'));
  assert.ok(t.endsWith('PRINT 1,1\r\n'));
  assert.equal((t.match(/PRINT /g) || []).length, 1);
  assert.ok(t.includes('"3",0,1,1,"Voucher No      : RFP-26-27/10728"'));
  assert.ok(t.includes("Chilli 'Paneer' Momos"));
  for (const m of t.matchAll(/TEXT (\d+),(\d+),/g)) { assert.ok(+m[1] < 813); assert.ok(+m[2] + 24 <= 813); }
  const small = A.slipTspl(lines, { label_w_mm: 76, label_h_mm: 50 }).toString('latin1');
  assert.ok(small.includes('"2",0,1,1,'));                                   // narrower label: smaller letters
  const many = A.slipTspl(Array.from({ length: 80 }, (_, i) => ({ text: 'line ' + i })), { label_w_mm: 101.6, label_h_mm: 50 }).toString('latin1');
  for (const m of many.matchAll(/TEXT \d+,(\d+),/g)) assert.ok(+m[1] + 24 <= 400);   // never runs off the label
});

test('receipt (ESC/POS): init, text, cut', () => {
  const b = A.slipEscPos(lines);
  assert.deepEqual([...b.subarray(0, 2)], [0x1b, 0x40]);
  assert.ok(b.includes(Buffer.from('RFP-26-27/10728')));
  assert.deepEqual([...b.subarray(b.length - 4)], [0x1d, 0x56, 66, 0]);
  assert.ok(A.bytesFor(lines, { format: 'receipt' }).equals(b));
  assert.ok(A.bytesFor(lines, { format: 'label' }).toString('latin1').startsWith('SIZE'));
});

test('printJob: prints once when ready; never when values differ or no printer; failure gives the reason', async () => {
  const sent = [];
  const ok = async (t, bytes) => { sent.push([t, bytes.length]); return { ok: true }; };
  const s = { printer: '', printer_ip: '192.168.1.119', format: 'label', label_w_mm: 101.6, label_h_mm: 101.6 };
  assert.deepEqual(await A.printJob({ ready: true, slip: lines }, s, ok), { ok: true });
  assert.equal(sent.length, 1);
  const bad = await A.printJob({ ready: false, problems: ['quantity differs: PACT 7472, challan 100'], slip: lines }, s, ok);
  assert.equal(bad.ok, false); assert.match(bad.error, /quantity differs/); assert.equal(sent.length, 1);
  assert.match((await A.printJob({ ready: true, slip: lines }, {}, ok)).error, /not set/);
  const off = await A.printJob({ ready: true, slip: lines }, s, async () => ({ ok: false, error: 'printer 192.168.1.119 not reachable (ECONNREFUSED)' }));
  assert.match(off.error, /NOT printed: printer 192.168.1.119 not reachable/);
});

// ---- picture slip (owner 2026-12-14: "i want take same font and style WIP and FG slip") ----
const receipt = { printer: '', printer_ip: '192.168.1.179', format: 'receipt' };
const values = { rfp: 'RFP-26-27/10728', product: 'Chilli Paneer Momos', qty: '100.000', uom: 'Pcs' };
const PICTURE = Buffer.from([0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 1, 0, 1, 0, 0xff, 0x1d, 0x56, 66, 0]);

test('receipt printer: the slip is sent as the picture, once', async () => {
  const sent = [], drawn = [];
  const r = await A.printJob({ ready: true, ref: 'DASH-WIP-1', slip: lines, values }, receipt,
    async (t, bytes) => { sent.push(bytes); return { ok: true }; }, async (job) => { drawn.push(job.values); return { ok: true, bytes: PICTURE }; });
  assert.deepEqual(r, { ok: true });
  assert.equal(sent.length, 1); assert.ok(sent[0].equals(PICTURE));
  assert.deepEqual(drawn, [values]);                                           // drawn from the same checked values
});

test('receipt printer: picture not drawn (any reason) = the text slip as before, still one slip', async () => {
  for (const picture of [async () => ({ ok: false, error: 'Font not found' }), async () => { throw new Error('powershell missing'); },
    async () => ({ ok: true, bytes: Buffer.alloc(0) }), async () => null, async () => ({ ok: false, off: true })]) {
    const sent = [];
    const r = await A.printJob({ ready: true, ref: 'DASH-WIP-1', slip: lines, values }, receipt, async (t, bytes) => { sent.push(bytes); return { ok: true }; }, picture);
    assert.deepEqual(r, { ok: true });
    assert.equal(sent.length, 1); assert.ok(sent[0].equals(A.slipEscPos(lines)));
  }
});

test('label printer, values that differ from PACT, no printer: the picture is never drawn and the rules stay', async () => {
  let drawn = 0;
  const picture = async () => { drawn++; return { ok: true, bytes: PICTURE }; };
  const sent = [];
  const ok = async (t, bytes) => { sent.push(bytes); return { ok: true }; };
  const label = { printer: '', printer_ip: '192.168.1.179', format: 'label', label_w_mm: 101.6, label_h_mm: 101.6 };
  assert.deepEqual(await A.printJob({ ready: true, slip: lines, values }, label, ok, picture), { ok: true });
  assert.ok(sent[0].toString('latin1').startsWith('SIZE'));
  const bad = await A.printJob({ ready: false, problems: ['quantity differs: PACT 7472, challan 100'], slip: lines, values }, receipt, ok, picture);
  assert.equal(bad.ok, false); assert.match(bad.error, /quantity differs/);
  assert.match((await A.printJob({ ready: true, slip: lines, values }, { format: 'receipt' }, ok, picture)).error, /not set/);
  assert.equal(drawn, 0); assert.equal(sent.length, 1);
});

test('receipt printer: the printer not answering is still reported; nothing is sent twice', async () => {
  let n = 0;
  const off = await A.printJob({ ready: true, slip: lines, values }, receipt, async () => { n++; return { ok: false, error: 'printer 192.168.1.179 did not answer' }; },
    async () => ({ ok: true, bytes: PICTURE }));
  assert.equal(off.ok, false); assert.match(off.error, /slip NOT printed: printer 192.168.1.179 did not answer/); assert.equal(n, 1);
});

test('a slip with no values is the text slip (the picture is not guessed)', async () => {
  const b = await A.slipBytesFor({ ready: true, slip: lines }, receipt);
  assert.equal(b.picture, false); assert.ok(b.bytes.equals(A.slipEscPos(lines)));
});

test('a job with its own screen goes to that screen only, never to the common address (owner 2026-12-25)', async () => {
  const lan = [], up = [], job = { ready: true, ref: 'DASH-WIP-9', entry_id: 9, screen: 'Cold Section', slip: lines, values: { rfp: 'RFP-1', qty: '1' } };
  const sender = async (t) => { lan.push(t); return { ok: true }; };
  const r = await A.printJob(job, { printer_ip: '192.168.1.179', format: 'label' }, sender, async () => ({ ok: false, off: true }), async (b) => { up.push(b); return { ok: true }; });
  assert.deepEqual(r, { ok: true, sent: 'Cold Section' });
  assert.equal(up[0].action, 'slip'); assert.equal(up[0].entry_id, 9);
  assert.ok(Buffer.from(up[0].b64, 'base64').equals(A.slipEscPos(lines)));      // the same slip as before
  const bad = await A.printJob(job, { printer_ip: '192.168.1.179' }, sender, async () => ({ ok: false, off: true }), async () => ({ ok: false, error: 'x' }));
  assert.equal(bad.ok, false); assert.equal(lan.length, 0);
});
