// Offline tests for lib/bom.js and the BOM-reader rules in lib/pact-web-guard.js. No PACT.
// Run:  node tests/test_bom.js   (from pact-worker/)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const B = require('../lib/bom');
const { classify } = require('../lib/pact-web-guard');

const HOST = '140.245.255.130:8443';
const API = `http://${HOST}/PACTALLUSUREAPI/api/`;
const req = (m, p, body) => ({ method: () => m, url: () => API + p, postData: () => (body ? JSON.stringify(body) : null) });
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const KEYS = JSON.parse(fs.readFileSync(path.join(__dirname, 'bom_keys.json'), 'utf8'));

t('productKey fixture', () => { for (const [name, key] of KEYS) assert.strictEqual(B.productKey(name), key, name); });

t('productKey identical to the dashboard route', () => {
  const body = (src) => { const i = src.indexOf('function productKey('); return src.slice(src.indexOf('{', i), src.indexOf('\n}', i)).replace(/\s+/g, '').replace(/"/g, "'"); };
  const route = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'app', 'api', 'wip-jobs', 'route.ts'), 'utf8');
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'bom.js'), 'utf8');
  assert.strictEqual(body(lib).replace(/:string/g, ''), body(route).replace(/:string/g, ''));
});

t('matchWanted: exact, missing, ambiguous, groups/inactive ignored', () => {
  const rows = [
    { BOMCode: 'BOM000295', BOMName: 'ORIGINAL CHICKEN MOMOS (32 GMS/500 GMS)', NodeID: 7498, IsGroup: 0, Status: 'Active' },
    { BOMCode: 'B000161', BOMName: 'ORIGINAL CHICKEN MOMOS (32 GMS/250 GMS)', NodeID: 8080, IsGroup: 0, Status: 'Active' },
    { BOMCode: 'X1', BOMName: 'DUP (1 KG)', NodeID: 1, Status: 'Active' }, { BOMCode: 'X2', BOMName: 'DUP (1 KG)', NodeID: 2, Status: 'Active' },
    { BOMCode: 'X3', BOMName: 'OLD (1 KG)', NodeID: 3, Status: 'In Active' },
    { BOMCode: 'Factory', BOMName: 'FACTORY', NodeID: 4, IsGroup: 1 },
  ];
  const m = B.matchWanted(rows, ['ORIGINAL CHICKEN MOMOS(32 GMS/500 GMS)', 'DUP(1 KG)', 'OLD(1 KG)', 'NOPE']);
  assert.deepStrictEqual(m.found, [{ key: 'ORIGINAL CHICKEN MOMOS(32 GMS/500 GMS)', code: 'BOM000295', id: 7498, name: 'ORIGINAL CHICKEN MOMOS (32 GMS/500 GMS)' }]);
  assert.deepStrictEqual(m.ambiguous, [{ key: 'DUP(1 KG)', codes: ['X1', 'X2'] }]);
  assert.deepStrictEqual(m.missing.sort(), ['NOPE', 'OLD(1 KG)']);
});

const bomJson = (outs, nStages = 2) => ({ Tables: [
  [{ BOMID: 7498, BOMCode: 'BOM000295', BOMName: 'ORIGINAL CHICKEN MOMOS (32 GMS/500 GMS)', FPQty: 223 }], [], [], [], [],
  outs, [], [], [],
  [{ StageID: 12962, lft: 2, Name: 'Stage 2' }, { StageID: 12961, lft: 1, Name: 'Stage 1' }].slice(0, nStages === 1 ? 1 : 2).sort(() => 0),
] });
const out = (sid, code, q, u, extra = {}) => ({ StageID: sid, ProductUse: 2, ProductCode: code, ProductName: code + ' name', Quantity: q, UnitName: u, lft: 1, ...extra });

t('parseGetBom: Stage-1 WIP and last-stage FG (stages out of order)', () => {
  const b = B.parseGetBom(bomJson([out(12961, 'WP0081', 3736, 'Pcs'), out(12962, 'FG0162', 230, 'Container'),
    { StageID: 12961, ProductUse: 1, ProductCode: 'RM1', Quantity: 9, lft: 2 }]));
  assert.deepStrictEqual([b.code, b.id, b.batch_size, b.stages], ['BOM000295', 7498, 223, 2]);
  assert.deepStrictEqual(b.wip, { code: 'WP0081', name: 'WP0081 name', qty: 3736, unit: 'Pcs' });
  assert.deepStrictEqual(b.fg, { code: 'FG0162', name: 'FG0162 name', qty: 230, unit: 'Container' });
  const row = B.toIdealRow(b);
  assert.deepStrictEqual([row.bom_code, row.ideal_qty, row.unit, row.fg_qty, row.fg_unit], ['BOM000295', 3736, 'Pcs', 230, 'Container']);
});

t('parseGetBom: packing BOM (no WP at Stage 1) gives no row', () => {
  const b = B.parseGetBom(bomJson([out(12961, 'FG0162', 20, 'Carton')]));
  assert.strictEqual(b.wip, null);
  assert.strictEqual(B.toIdealRow(b), null);
});

t('parseGetBom: zero qty is not an Ideal; bad response throws', () => {
  assert.strictEqual(B.toIdealRow(B.parseGetBom(bomJson([out(12961, 'WP1', 0, 'Pcs')]))), null);
  assert.throws(() => B.parseGetBom({}), /header/);
});

t('guard: BOM reader calls allowed exactly', () => {
  assert.strictEqual(classify(req('GET', 'Common/GetCostCenterGridViewList?UserID=10080&RoleID=519&LanguageID=1&CostCenterID=76&IsReportDB=false'), HOST), 'read');
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { p1: 1, LangID: 1, p2: 0, al: b64('"243\u00e1\u00b79u-1\u00e1\u00b79u2000"') }), HOST), 'read');
  assert.strictEqual(classify(req('GET', 'Common/GetScreenInfo?UserID=10080&RoleID=519&LanguageID=1&CostCenterID=76'), HOST), 'read');
  assert.strictEqual(classify(req('GET', 'Inventory/GetBOM?param=' + encodeURIComponent('[8080,"10080",1,"519"]')), HOST), 'read');
});

t('guard: anything near them stays blocked', () => {
  assert.strictEqual(classify(req('GET', 'Common/GetScreenInfo?CostCenterID=41051'), HOST), 'block');
  assert.strictEqual(classify(req('GET', 'Inventory/GetBOM?param=' + encodeURIComponent('[8080,"10080",1,"519";drop]')), HOST), 'block');
  assert.strictEqual(classify(req('GET', 'Inventory/GetBOM?param=' + encodeURIComponent('[8080,"10080",2,"519"]')), HOST), 'block');
  assert.strictEqual(classify(req('POST', 'Inventory/GetBOM?param=' + encodeURIComponent('[8080,"10080",1,"519"]')), HOST), 'block');
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { al: b64('"2430 x"') }), HOST), 'block');
  assert.strictEqual(classify(req('POST', 'Common/GetCostCenterSummary', { al: b64('"243 x; update t"') }), HOST), 'block');
  for (const p of ['Inventory/SaveBOM', 'Inventory/DeleteBOM', 'Common/GetCostCenterListViewData', 'Common/GetDataSet_SP'])
    assert.strictEqual(classify(req('POST', p, {}), HOST), 'block', p);
  assert.strictEqual(classify(req('GET', 'Common/GetDataSet?QueryCode=XYZ&p1=51853'), HOST), 'block');
});

console.log(`${n} passed`);
