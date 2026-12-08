// Offline tests for lib/pact-reports.js and the report rules in lib/pact-web-guard.js.
// No PACT, no network. Run:  node --test tests/   (from pact-worker/)
const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/pact-reports');
const { classify } = require('../lib/pact-web-guard');

// Build a live-shaped RPT022 response: GUID keys, a "<guid>Ver" column after Doc No.
function payload(names, rows) {
  const guids = names.map((_, i) => 'C' + String(i).padStart(32, 'a'));
  const cols = [guids[0], guids[0] + 'Ver', ...guids.slice(1)];
  return {
    Columns: [cols],
    Tables: [rows.map((vals) => {
      const o = { [guids[0] + 'Ver']: 0 };
      vals.forEach((v, i) => { o[guids[i]] = v; });
      return o;
    })],
  };
}

const FG = R.REPORTS.fg.cols;
const fgLine = (doc, date, batch, code, qty, job) => [doc, date, batch, code, 'Item ' + code, 'Bottle', qty, 99, 0, 1, 1, 'Stage 2', job];

test('fg: sums per job+batch+product, keeps vouchers oldest first, filters the window', () => {
  const p = payload(FG, [
    fgLine('FGRN-26-27/8133', '2026-11-29T00:00:00', 'Batch 2', 'FG0003', 83, 'TBG 29-11-2026 2-batch'),
    fgLine('FGRN-26-27/8132', '2026-11-29T00:00:00', 'Batch 1', 'FG0003', 80, 'TBG 29-11-2026 2-batch'),
    fgLine('FGRN-26-27/8140', '2026-11-30T00:00:00', 'Batch 1', 'FG0003', 3, 'TBG 29-11-2026 2-batch'),
    fgLine('FGRN-26-27/7000', '2026-11-01T00:00:00', 'Batch 1', 'FG0003', 999, 'OLD JOB'),
  ]);
  const { rows, lines } = R.parseReport('fg', p, { fromIso: '2026-11-25', toIso: '2026-12-03' });
  assert.strictEqual(lines, 4);
  assert.strictEqual(rows.length, 2);
  const b1 = rows.find((r) => r.batch_no === 1);
  assert.strictEqual(b1.qty, 83);
  assert.strictEqual(b1.docs, 2);
  assert.strictEqual(b1.last_doc_date, '2026-11-30');
  assert.deepStrictEqual(b1.entries.map((e) => e.doc), ['FGRN-26-27/8132', 'FGRN-26-27/8140']);
  assert.strictEqual(b1.stage, undefined);
});

test('fg: wrong column order is an error, not silent bad data', () => {
  const p = payload(FG, [['2026-11-29T00:00:00', 'FGRN-26-27/1', 'Batch 1', 'FG1', 1, 'x', 'x', 0, 0, 0, 0, 'S', 'J']]);
  assert.throws(() => R.parseReport('fg', p, {}), /column order changed/);
});

test('wip: groups by stage too', () => {
  const W = R.REPORTS.wip.cols;
  const p = payload(W, [
    ['RFP-26-27/1', '2026-12-01T00:00:00', 'Loc', 'Batch 1', 'Stage 1', 'JOB A', 'WP0047', 'Base WIP', 'Pcs', 100],
    ['RFP-26-27/2', '2026-12-01T00:00:00', 'Loc', 'Batch 1', 'Stage 1', 'JOB A', 'WP0047', 'Base WIP', 'Pcs', 50],
    ['RFP-26-27/3', '2026-12-02T00:00:00', 'Loc', 'Batch 1', 'Stage 2', 'JOB A', 'WP0048', 'Other', 'Pcs', 7],
  ]);
  const { rows } = R.parseReport('wip', p, {});
  assert.strictEqual(rows.length, 2);
  const s1 = rows.find((r) => r.stage === 'Stage 1');
  assert.strictEqual(s1.qty, 150);
  assert.strictEqual(s1.docs, 2);
});

test('empty report is allowed by the parser (sync decides what 0 rows means)', () => {
  const p = { Columns: [['Ca', 'CaVer']], Tables: [[]] };
  assert.deepStrictEqual(R.parseReport('fg', p, {}).rows, []);
});

test('batchNo', () => {
  assert.strictEqual(R.batchNo('Batch 12'), 12);
  assert.strictEqual(R.batchNo('Batch - 3'), 3);
  assert.strictEqual(R.batchNo(''), null);
});

// ---- guard: approved reports only ----
const HOST = '140.245.255.130:8443';
const API = `http://${HOST}/PACTALLUSUREAPI/api/`;
const req = (method, path, bodyObj) => ({ method: () => method, url: () => API + path, postData: () => (bodyObj ? JSON.stringify(bodyObj) : null) });
const rds = (o) => req('POST', 'Report/ReportDataSet', { UserID: '10080', LangID: '1', isReportDB: 0, p1: '', p2: '', p3: '', ...o });
const b64 = (s) => Buffer.from(s).toString('base64');

test('guard allows the captured report calls for 10247 / 10207 / 10208', () => {
  for (const id of ['10247', '10207', '10208']) {
    assert.strictEqual(classify(rds({ QueryCode: 'RPT022', p1: 'opaque', p2: id }), HOST), 'read', 'RPT022 ' + id);
    assert.strictEqual(classify(rds({ QueryCode: 'RPT010', p1: id }), HOST), 'read', 'RPT010 ' + id);
    assert.strictEqual(classify(req('GET', `Report/GetReport?param=${encodeURIComponent(`[0,${id},"10080","519",1]`)}`), HOST), 'read', 'GetReport ' + id);
  }
  assert.strictEqual(classify(rds({ QueryCode: 'RPT017_2' }), HOST), 'read');
  assert.strictEqual(classify(req('GET', 'Report/GetReportFields?param=' + encodeURIComponent('[41043,0,"10080",1]')), HOST), 'read');
});

test('guard blocks other reports and other query codes', () => {
  assert.strictEqual(classify(rds({ QueryCode: 'RPT022', p2: '10999' }), HOST), 'block');
  assert.strictEqual(classify(rds({ QueryCode: 'RPT010', p1: '10999' }), HOST), 'block');
  assert.strictEqual(classify(rds({ QueryCode: 'RPT017_2', p1: 'x' }), HOST), 'block');
  assert.strictEqual(classify(rds({ QueryCode: 'RPT099', p2: '10208' }), HOST), 'block');
  assert.strictEqual(classify(req('GET', `Report/GetReport?param=${encodeURIComponent('[0,10999,"10080","519",1]')}`), HOST), 'block');
  assert.strictEqual(classify(req('POST', 'Common/GetDataSet_SP', { q: 'select 1' }), HOST), 'block');
});

test('guard: List of Reports (cost centre 200, view 267) yes; other views and writes no', () => {
  assert.strictEqual(classify(req('GET', 'Common/GetCostCenterGridViewList?UserID=10080&RoleID=519&LanguageID=1&CostCenterID=200&IsReportDB=0'), HOST), 'read');
  assert.strictEqual(classify(req('GET', 'Common/GetCostCenterQuickViewDefn?UserID=10080&RoleID=519&LanguageID=1&CostCenterID=200&NodeID=1&ShowInCCID=0'), HOST), 'read');
  const list = '"267ᶷ9u-1ᶷ9u1000ᶷ9ufalse"';
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { p1: -1, al: b64(list) }), HOST), 'read');
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { p1: -1, al: b64('"2670 x"') }), HOST), 'block');
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { p1: -1, al: b64('"267 x; delete from t"') }), HOST), 'block');
  assert.strictEqual(classify(req('GET', 'Common/GetCostCenterGridViewList?CostCenterID=41043'), HOST), 'block');
  assert.strictEqual(classify(req('GET', 'Common/GetCostCenterQuickViewDefn?CostCenterID=50011'), HOST), 'block');
});

test('guard: report filter lookups (document types 300, locations 50002, views 198/60) yes', () => {
  for (const cc of ['300', '50002']) assert.strictEqual(classify(req('GET', `Common/GetCostCenterGridViewList?UserID=10080&RoleID=519&LanguageID=1&CostCenterID=${cc}&IsReportDB=false`), HOST), 'read', cc);
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { p1: -1, al: b64('"198ᶷ9u-1ᶷ9u1000"') }), HOST), 'read');
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { p1: -1, al: b64('"60ᶷ9u A.IsGroup=1 OR A.NodeID IN (12,16,21)"') }), HOST), 'read');
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { p1: -1, al: b64('"60 x; update t set a=1"') }), HOST), 'block');
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { p1: -1, al: b64('"601 x"') }), HOST), 'block');
  assert.strictEqual(classify(req('GET', 'Common/GetCostCenterGridViewList?CostCenterID=3000'), HOST), 'block');
  assert.strictEqual(classify(req('GET', 'Common/setAuditPrint?param=[4,50,10208]'), HOST), 'block');
});

test('process flow: one CSV per production date, in the window, Excel-safe', () => {
  const lines = [
    { JOB: 'A, "x"', 'Production Date': '2026-12-03T00:00:00', 'Batch Allocation': 'Batch 1', 'Issue No': 'SIP-1' },
    { JOB: 'B', 'Production Date': '2026-12-02T00:00:00', 'Batch Allocation': 'Batch 2', 'Issue No': '' },
    { JOB: 'C', 'Production Date': '2026-11-01T00:00:00', 'Batch Allocation': 'Batch 1', 'Issue No': '' },
  ];
  const out = R.dateCsvs(lines, '2026-11-28', '2026-12-03');
  assert.deepStrictEqual(Object.keys(out).sort(), ['2026-12-02', '2026-12-03']);
  const rows = out['2026-12-03'].replace(/^\ufeff/, '').trim().split('\r\n');
  assert.strictEqual(rows[0], 'JOB,Production Date,Batch Allocation,Issue No');
  assert.strictEqual(rows[1], '"A, ""x""",03/12/2026,Batch 1,SIP-1');
});

test('process flow: issued = store issue (SIP-), produced = Stock Production RMIssueNo (ITP-)', () => {
  const PFm = require('../lib/process-flow');
  const L = (job, batch, sip, itp) => ({ JOB: job, 'Production Date': '2026-12-05T00:00:00', 'Batch Allocation': batch, 'Issue No': sip, RMIssueNo: itp });
  const rows = PFm.aggregate([L('J', 'Batch 1', 'SIP-1', ''), L('J', 'Batch 1', '', 'ITP-26-27/7801'),
    L('J', 'Batch 2', 'SIP-2', ''), L('K', 'Batch 1', '', '')]);
  const by = Object.fromEntries(rows.map((r) => [r.job_name + '|' + r.batch, [r.issued, r.produced]]));
  assert.deepStrictEqual(by, { 'J|Batch 1': [true, true], 'J|Batch 2': [true, false], 'K|Batch 1': [false, false] });
});

test('process flow: RMIssueNo column holding non-ITP values is an error', () => {
  const PFm = require('../lib/process-flow');
  const cols = Array.from({ length: 16 }, (_, i) => 'c' + i);
  const row = Object.fromEntries(cols.map((c, i) => [c, i === 9 ? 'SIP-1' : i === 15 ? 'RFP-26-27/1' : 'x']));
  assert.throws(() => PFm.findRows({ Tables: [[row]], Columns: [cols] }), /RMIssueNo/);
  row.c15 = 'ITP-26-27/7801';
  assert.strictEqual(PFm.findRows({ Tables: [[row]], Columns: [cols] })[0].RMIssueNo, 'ITP-26-27/7801');
});

test('receipt voucher time: kept when PACT gives one, none for a plain date', () => {
  assert.strictEqual(R.docTime('2026-12-04T10:23:00'), '10:23');
  assert.strictEqual(R.docTime('2026-12-04T00:00:00'), null);
  assert.strictEqual(R.docTime('04/12/2026 14:05'), '14:05');
  assert.strictEqual(R.docTime('04/Dec/2026'), null);
});

// Lines as the live report gave them on 2026-12-08 (MRT-26-27/288: five lots of the same item).
const MR = R.REPORTS.mat_return.cols;
const mrLine = (doc, date, code, qty, value, lot, stage = 'Stage 1') => [doc, date, '-', 'Batch 2', 'De-Canting Area', code,
  'Item ' + code, 759.6, 'Gms', qty, 0.05, value, null, 'WHOLE WHEAT CHICKEN MOMOS (32G/16 PCS)', stage, lot, '2026-04-15T00:00:00', '2027-11-05T00:00:00'];

test('mat_return: sums per voucher+product+stage, keeps lots, drops lines outside the window', () => {
  const p = payload(MR, [
    mrLine('MRT-26-27/288', '2026-11-19T00:00:00', 'RM0132', 6, 0.3, 'RD0041/15042601'),
    mrLine('MRT-26-27/288', '2026-11-19T00:00:00', 'RM0132', 19, 0.95, 'RD0041/15042601'),
    mrLine('MRT-26-27/288', '2026-11-19T00:00:00', 'RM0132', 1, 0.05, 'RD0099/01012601'),
    mrLine('MRT-26-27/288', '2026-11-19T00:00:00', 'RM0393', 81, 1.863, 'RP0006/15072601', 'Stage 2'),
    mrLine('MRT-26-27/7', '2026-08-19T00:00:00', 'FGO115', 1, 0, 'Batches'),
  ]);
  const { rows, lines } = R.parseReport('mat_return', p, { fromIso: '2026-11-07', toIso: '2026-12-08' });
  assert.strictEqual(lines, 5);
  assert.strictEqual(rows.length, 2);
  const c = rows.find((r) => r.product_code === 'RM0132');
  assert.strictEqual(c.qty, 26);
  assert.strictEqual(c.value, 1.3);
  assert.strictEqual(c.lines, 3);
  assert.strictEqual(c.stage, 'Stage 1');
  assert.strictEqual(c.batch_no, 2);
  assert.strictEqual(c.production_order, null);   // "-" in PACT
  assert.strictEqual(c.doc_date, '2026-11-19');
  assert.deepStrictEqual(c.lots, [{ lot: 'RD0041/15042601', qty: 25 }, { lot: 'RD0099/01012601', qty: 1 }]);
});

test('mat_return: placeholder lot "Batches" and BOM "BOM" become null', () => {
  const l = mrLine('MRT-26-27/7', '2026-08-19T00:00:00', 'FGO115', 1, 0, 'Batches', 'Stages');
  l[13] = 'BOM';
  const { rows } = R.parseReport('mat_return', payload(MR, [l]), {});
  assert.strictEqual(rows[0].bom, null);
  assert.strictEqual(rows[0].stage, '');
  assert.deepStrictEqual(rows[0].lots, [{ lot: null, qty: 1 }]);
});

test('mat_return: refuses a shifted column order', () => {
  const l = mrLine('MRT-26-27/1', '2026-11-19T00:00:00', 'RM1', 1, 0, 'x');
  assert.throws(() => R.parseReport('mat_return', payload(MR, [l.slice(1)]), {}), /column order changed/);
});

test('guard: material return report 10210 is an allowed report', () => {
  const G = require('../lib/pact-web-guard');
  assert.ok(G.REPORT_IDS.includes('10210'));
});
