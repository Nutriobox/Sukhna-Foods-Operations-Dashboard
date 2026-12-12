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
