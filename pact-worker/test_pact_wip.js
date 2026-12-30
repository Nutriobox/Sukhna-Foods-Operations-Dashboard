// Tests for public/extension/pact-wip.js (the WIP robot that runs inside PACT's page on a screen).
// Run: node pact-worker/test_pact_wip.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'extension', 'pact-wip.js'), 'utf8');
const win = { postMessage() {} };
win.window = win;
vm.createContext(Object.assign(win, { location: { href: 'https://opsdashboard.sukhnafoods.com/wip/', origin: 'https://opsdashboard.sukhnafoods.com' }, URL, atob: (s) => Buffer.from(s, 'base64').toString('binary'), setInterval() {}, setTimeout }));
vm.runInContext(code, win);
const T = win.sukhnaWipPost.__test;
const robot = require('./wip_post.js');   // the office robot: same matching rules

let n = 0;
const t = (name, f) => { f(); n++; };

t('row matching equals the office robot', () => {
  const cases = [
    ['ALOO SAMOSA - APNI MANDI (125 GMS/500 GMS) 14-12-2026 Batch - 1', 'Aloo Samosa - Apni Mandi (125 GMS/500 GMS) 14-12-2026 Batch - 1'],
    ['X 14-12-2026 Batch - 10', 'X 14-12-2026 Batch - 1'],
    ['A003900 | X 14-12-2026 Batch - 2 | 192', 'X 14-12-2026 Batch - 2'],
    ['1X Batch - 2', 'X Batch - 2'],
    ['nothing here', 'X'],
  ];
  for (const [text, job] of cases) assert.strictEqual(T.rowMatches(text, job), robot.rowMatches(text, job), text + ' / ' + job);
  assert.strictEqual(T.rowMatches('X 14-12-2026 Batch - 10', 'X 14-12-2026 Batch - 1'), false);
});

t('pending job found by exact name, like the robot', () => {
  const list = [{ a: 'Y Batch - 1' }, { Name: 'X Batch - 2', c: 5 }];
  assert.deepStrictEqual(JSON.parse(JSON.stringify(T.findPendingJob(list, ' x  batch - 2 '))), JSON.parse(JSON.stringify(robot.findPendingJob(list, ' x  batch - 2 '))));
  assert.strictEqual(T.findPendingJob(list, 'X Batch - 3'), null);
});

t('lot dates: expiry = production date + 6 days', () => {
  assert.deepStrictEqual({ ...T.lotDates('2026-12-30', 6) }, { mfg: '30/12/2026', exp: '05/01/2027' });
  assert.deepStrictEqual({ ...T.lotDates('2026-12-30', 6) }, robot.lotDates('2026-12-30', 6));
  assert.throws(() => T.lotDates('30-12-2026', 6));
});

t('narration and challan check match the robot', () => {
  assert.strictEqual(T.narrationText('DASH-WIP-9', ''), robot.narrationText('DASH-WIP-9', ''));
  assert.throws(() => T.validRow({ ref: 'DASH-FG-1', job_name: 'x', batch: 1, qty: 1, production_date: '2026-12-30' }));
  assert.throws(() => T.validRow({ ref: 'DASH-WIP-1', job_name: 'x', batch: 0, qty: 1, production_date: '2026-12-30' }));
  assert.strictEqual(T.validRow({ ref: 'DASH-WIP-1', job_name: ' x ', batch: '2', qty: '192', production_date: '2026-12-30' }).batch, 2);
});

t('guard: only PACT calls are watched, not the dashboard', () => {
  assert.strictEqual(T.apiPath('/api/client-log'), null);
  assert.strictEqual(T.apiPath('https://opsdashboard.sukhnafoods.com/api/wip-inbox?x=1'), null);
  assert.strictEqual(T.apiPath('/PACTALLUSUREAPI/api/Document/GetLinkDetails?a=1'), 'Document/GetLinkDetails');
  assert.strictEqual(T.apiPath('http://140.245.255.130:8443/PACTALLUSUREAPI/api/Inventory/SetQuickBatch'), 'Inventory/SetQuickBatch');
  assert.strictEqual(T.apiPath('/PACTALLUSUREWEB/main.js'), null);
});

t('guard: reads pass, every write is blocked', () => {
  for (const p of ['Document/GetLinkDetails', 'Document/GetData', 'Inventory/GetTempBatches', 'Inventory/IsBatchExists', 'Document/GetEditData'])
    assert.strictEqual(T.allowed(p, '[1,2]'), true, p);
  for (const p of ['Inventory/SetQuickBatch', 'Document/SaveDocument', 'Document/PostDocument', 'Document/DeleteDocument', 'Document/Save', 'Admin/Logout', 'Common/ExecSql'])
    assert.strictEqual(T.allowed(p, '[1]'), false, p);
  // a "Get" call that carries SQL writing words is blocked too (plain or in base64 al)
  assert.strictEqual(T.allowed('Common/GetDataSet_SP', 'update x set y=1'), false);
  assert.strictEqual(T.allowed('Common/GetDataSet_SP', JSON.stringify({ al: Buffer.from('delete from t').toString('base64') })), false);
  assert.strictEqual(T.allowed('Common/GetDataSet_SP', JSON.stringify({ al: Buffer.from('select a from t').toString('base64') })), true);
});

t('a run must say dry:true, or dry:false AND real:true', async () => {
  const base = { ref: 'DASH-WIP-1', job_name: 'x', batch: 1, qty: 1, production_date: '2026-12-30' };
  for (const extra of [{}, { dry: false }, { real: true }, { dry: 'no', real: true }]) {
    const r = await win.sukhnaWipPost({ ...base, ...extra });
    assert.strictEqual(r.ok, false, JSON.stringify(extra));
    assert.match(r.error, /dry:true/);
  }
});

setTimeout(() => console.log('pact-wip.js: ' + n + ' tests passed'), 50);
