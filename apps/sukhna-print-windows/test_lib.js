const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('./lib.js');

const PS = JSON.stringify([
  { Name: 'TSC TE244', PortName: 'USB001', WorkOffline: false, Present: true },
  { Name: 'TSC TE210', PortName: 'USB002', WorkOffline: true, Present: false },
  { Name: 'Microsoft Print to PDF', PortName: 'PORTPROMPT:', WorkOffline: false, Present: true },
  { Name: 'TVS RP3230', PortName: 'USB003', WorkOffline: false, Present: true },
]);

test('printers: connected = present and not offline; PDF / Fax left out', () => {
  const p = L.parsePrinters(PS);
  assert.deepEqual(p.map((x) => [x.name, x.connected, x.maker]), [['TSC TE244', true, 'TSC'], ['TSC TE210', false, 'TSC'], ['TVS RP3230', true, 'TVS']]);
  assert.deepEqual(L.parsePrinters('{"Name":"TSC TE244","Present":true}').map((x) => x.connected), [true]);
  assert.deepEqual(L.parsePrinters('not json'), []);
});

test('printer for a size: setting first, else the only connected TSC', () => {
  const p = L.parsePrinters(PS);
  assert.deepEqual(L.printerFor('big', {}, p), { name: 'TSC TE244' });
  assert.deepEqual(L.printerFor('small', { small: 'tsc te244' }, p), { name: 'TSC TE244' });
  assert.match(L.printerFor('big', { big: 'TSC TE210' }, p).error, /not connected/);
  assert.match(L.printerFor('big', { big: 'Zebra' }, p).error, /not installed/);
  assert.match(L.printerFor('slip', {}, p).error, /no printer for slip/);
  const two = p.map((x) => ({ ...x, connected: x.maker === 'TSC' ? true : x.connected }));
  assert.match(L.printerFor('big', {}, two).error, /more than one TSC/);
});

test('page url and printed-job memory', () => {
  assert.equal(L.pageUrl('https://x.com/', { id: 'abc', name: 'Lenovo laptop' }), 'https://x.com/wip/index.html?device=abc&device_name=Lenovo+laptop#fg');
  let m = [];
  for (let i = 0; i < 600; i++) m = L.remember(m, i);
  assert.equal(m.length, 500);
  assert.equal(m[499], 599);
  assert.deepEqual(L.remember([1, 2, 3], 2), [1, 3, 2]);
});
