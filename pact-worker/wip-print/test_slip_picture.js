// node --test pact-worker/wip-print/test_slip_picture.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./slip_picture.js');

const wip = { rfp: 'RFP-26-27/10847', product: 'ALOO SAMOSA - APNI MANDI (125 GMS/500 GMS)', code: 'WP0301', batch_alloc: 'Batch 1', lot: '', mfg: '', exp: '',
  qty: '192.000', uom: 'Pcs', date_time: '14/12/2026 15:08:24', ref: 'DASH-WIP-231' };
const fg = { fgrn: 'FGRN-26-27/8649', product: 'Spinach Corn Kebab (40 Gms/480 Gms)', batch_alloc: 'Batch 2', batch_no: 'FN0061/12122601', qty: '5.000', uom: 'Container',
  date_time: '12/12/2026 18:47:23' };
const fields = (items) => items.filter((i) => i.t === 'field').map((i) => i.label + '=' + i.value);

test('WIP slip: the same information as the text slip, in the same order', () => {
  const it = S.wipItems(wip);
  assert.deepEqual(it.slice(0, 4), [{ t: 'title', text: 'Allsure Services Pvt. Ltd.' }, { t: 'center', text: 'Plot A-181, Sector 63, Gautam Buddha' },
    { t: 'center', text: 'Nagar, Noida, Uttar Pradesh - 201301' }, { t: 'rule' }]);
  assert.deepEqual(fields(it), ['Voucher No=RFP-26-27/10847', 'Voucher Type=Receipts From Production - WIP', 'Date & Time=14/12/2026 15:08:24', 'Challan=DASH-WIP-231',
    'Product Name=ALOO SAMOSA - APNI MANDI (125 GMS/500 GMS)', 'Product Code=WP0301', 'Batch Allocation=Batch 1', 'Lot No=-', 'Quantity=192.000', 'UOM=Pcs']);
  assert.deepEqual(it.slice(-4), [{ t: 'dash' }, { t: 'sign', left: 'MIS', right: 'Production' }, { t: 'dash' }, { t: 'note', text: '*** verify before sign-off ***' }]);
  assert.equal(S.itemsProblem(it), null);
});

test('WIP slip: lot items show the lot with its dates; no product code = no such line', () => {
  const it = fields(S.wipItems({ ...wip, code: '', lot: 'WP027104', mfg: '14/12/2026', exp: '20/12/2026' }));
  assert.ok(!it.some((f) => f.startsWith('Product Code=')));
  assert.deepEqual(it.slice(6, 9), ['Lot No=WP027104', 'Mfg Date=14/12/2026', 'Expiry Date=20/12/2026']);
});

test('FG slip: the same information as the text slip, in the same order', () => {
  const it = S.fgItems(fg);
  assert.deepEqual(fields(it), ['Voucher No=FGRN-26-27/8649', 'Voucher Type=FG Receipt from Production', 'Date & Time=12/12/2026 18:47:23',
    'Product Name=Spinach Corn Kebab (40 Gms/480 Gms)', 'Batch Allocation=Batch 2', 'Batch No=FN0061/12122601', 'Quantity=5.000', 'UOM=Container']);
  assert.equal(it[it.length - 1].text, '*** verify before sign-off ***');
  assert.equal(S.itemsProblem(it), null);
});

test('a slip with no voucher number, product, quantity or unit is never drawn', () => {
  assert.match(S.itemsProblem(S.wipItems({ ...wip, rfp: '' })), /Voucher No is empty/);
  assert.match(S.itemsProblem(S.wipItems({ ...wip, qty: ' ' })), /Quantity is empty/);
  assert.match(S.itemsProblem(S.fgItems({ ...fg, product: null })), /Product Name is empty/);
  assert.match(S.itemsProblem(S.fgItems({ ...fg, uom: undefined })), /UOM is empty/);
  assert.match(S.itemsProblem(S.wipItems({ ...wip, product: 'A\u0007B' })), /control character/);
  assert.equal(S.itemsProblem(S.wipItems({ ...wip, product: 'Jalapeño Poppers – 250 g' })), null);   // other letters are fine in a picture
  assert.match(S.itemsProblem([]), /no slip items/);
  assert.match(S.itemsProblem(null), /no slip items/);
});

test('picture bytes: start, the whole picture in bands, feed and cut; nothing lost or added', () => {
  const stride = 72, height = 250;
  const bits = Buffer.alloc(stride * height);
  for (let i = 0; i < bits.length; i++) bits[i] = (i * 31 + (i >> 3)) & 255;
  const b = S.rasterEscPos(bits, stride, height);
  assert.deepEqual([...b.subarray(0, 2)], [0x1b, 0x40]);                       // same first bytes as the text slip: the bridge sends it to the slip printer
  let p = 2, rows = 0;
  const back = [];
  while (b[p] === 0x1d && b[p + 1] === 0x76) {
    assert.deepEqual([...b.subarray(p, p + 4)], [0x1d, 0x76, 0x30, 0]);
    assert.equal(b[p + 4] + b[p + 5] * 256, stride);
    const n = b[p + 6] + b[p + 7] * 256;
    assert.ok(n > 0 && n <= 96);
    back.push(b.subarray(p + 8, p + 8 + stride * n));
    rows += n; p += 8 + stride * n;
  }
  assert.equal(rows, height);
  assert.ok(Buffer.concat(back).equals(bits));
  assert.deepEqual([...b.subarray(p)], [0x1b, 0x61, 0, 0x1b, 0x64, 4, 0x1d, 0x56, 66, 0]);   // feed 4 lines, cut: as the text slip
  assert.throws(() => S.rasterEscPos(bits.subarray(1), stride, height), /bad picture/);
  assert.throws(() => S.rasterEscPos(bits, stride, 0), /bad picture/);
  assert.throws(() => S.rasterEscPos(null, stride, height), /bad picture/);
});

test('the answer of the drawing step is read strictly', () => {
  assert.deepEqual(S.parseDrawn('OK 576 995 72\r\n'), { width: 576, height: 995, stride: 72 });
  assert.equal(S.parseDrawn('ERR Font not found').error, 'Font not found');
  assert.equal(S.parseDrawn('').error, 'the slip was not drawn');
  assert.equal(S.parseDrawn(null).error, 'the slip was not drawn');
});

const onWindows = process.platform === 'win32';
test('drawn for real: 72 mm wide, black letters on white, white margins; a longer name makes a longer slip', { skip: !onWindows }, async () => {
  const a = await S.draw(S.wipItems(wip));
  assert.equal(a.ok, true, a.error);
  assert.equal(a.width, 576); assert.equal(a.stride, 72);
  assert.ok(a.height > 700 && a.height < 1500, 'height ' + a.height);
  assert.equal(a.bits.length, a.stride * a.height);
  let black = 0;
  for (const byte of a.bits) { let v = byte; while (v) { black += v & 1; v >>= 1; } }
  const share = black / (a.bits.length * 8);
  assert.ok(share > 0.02 && share < 0.2, 'black share ' + share);             // letters and lines, not a black or an empty sheet
  for (let y = 0; y < a.height; y++) { assert.equal(a.bits[y * 72], 0); assert.equal(a.bits[y * 72 + 71], 0); }   // 8 dots of white at both edges
  const longer = await S.draw(S.wipItems({ ...wip, product: wip.product + ' EXTRA LONG NAME THAT NEEDS TWO MORE LINES ON THE SLIP FOR SURE' }));
  assert.equal(longer.ok, true, longer.error);
  assert.ok(longer.height > a.height);
  const p = await S.slipPictureBytes(S.fgItems(fg));
  assert.equal(p.ok, true, p.error);
  assert.deepEqual([...p.bytes.subarray(0, 4)], [0x1b, 0x40, 0x1d, 0x76]);
  assert.deepEqual([...p.bytes.subarray(p.bytes.length - 4)], [0x1d, 0x56, 66, 0]);
});

test('drawn for real: values that must not be drawn give a reason and no bytes; a missing drawing file too', { skip: !onWindows }, async () => {
  const bad = await S.slipPictureBytes(S.wipItems({ ...wip, rfp: '' }));
  assert.equal(bad.ok, false); assert.match(bad.error, /Voucher No is empty/); assert.equal(bad.bytes, undefined);
  const gone = await S.slipPictureBytes(S.wipItems(wip), { dir: require('os').tmpdir() });   // slip-picture.ps1 is not there
  assert.equal(gone.ok, false); assert.ok(gone.error); assert.equal(gone.bytes, undefined);
});
