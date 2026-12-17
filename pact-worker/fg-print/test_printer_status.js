// node --test pact-worker/fg-print/test_printer_status.js
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./printer_status.js');
const L = [{ name: 'TSC TE244', port: 'USB001', offline: true }, { name: 'TSC TE210', port: 'USB002', offline: false }, { name: 'Microsoft Print to PDF', port: 'PORTPROMPT:', offline: false }];

test('sticker in use: the set one, or the one other connected TSC', () => {
  assert.deepEqual(S.stickerInUse('TSC TE210', L), { name: 'TSC TE210', swapped: false });
  assert.deepEqual(S.stickerInUse('TSC TE244', L), { name: 'TSC TE210', swapped: true });
  assert.deepEqual(S.stickerInUse('TSC TE244', L.map((p) => ({ ...p, offline: true }))), { name: 'TSC TE244', swapped: false });
  assert.deepEqual(S.stickerInUse('Zebra', L), { name: 'Zebra', swapped: false });
});

test('rows: sticker by name, slip by IP, other TSC listed', () => {
  const rows = S.buildRows({ sticker_printer: 'TSC TE244', slip_printer_ip: '192.168.1.179' }, L, { '192.168.1.179': true });
  assert.equal(rows[0].role, 'sticker'); assert.equal(rows[0].name, 'TSC TE210'); assert.equal(rows[0].connected, true);
  assert.match(rows[0].detail, /used instead of TSC TE244/);
  assert.deepEqual([rows[1].role, rows[1].ip, rows[1].connected], ['slip', '192.168.1.179', true]);
  assert.deepEqual([rows[2].role, rows[2].name, rows[2].connected], ['other', 'TSC TE244', false]);
  assert.equal(rows.length, 3);                                   // Print to PDF is not listed
  const off = S.buildRows({ sticker_printer: 'TSC TE244' }, L.map((p) => ({ ...p, offline: true })), {});
  assert.equal(off[0].connected, false); assert.match(off[0].detail, /Use Printer Offline/);
  assert.equal(S.buildRows({ slip_printer_ip: '10.0.0.9' }, [], { '10.0.0.9': false })[0].connected, false);
});
