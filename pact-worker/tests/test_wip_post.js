// node tests/test_wip_post.js — pure helpers of wip_post.js (no PACT, no browser).
const assert = require('assert');
const W = require('../wip_post');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', name); };

t('lot dates: mfg = challan date, exp = +N days, dd/mm/yyyy', () => {
  assert.deepStrictEqual(W.lotDates('2026-12-04', 3), { mfg: '04/12/2026', exp: '07/12/2026' });
  assert.deepStrictEqual(W.lotDates('2026-12-30', 5), { mfg: '30/12/2026', exp: '04/01/2027' });
  assert.deepStrictEqual(W.lotDates('2026-12-04', '0'), { mfg: '04/12/2026', exp: '04/12/2026' });
});

t('lot dates: N not set or bad -> refuse (never guess)', () => {
  for (const d of [undefined, '', 'x', -1, 2.5]) assert.throws(() => W.lotDates('2026-12-04', d));
  assert.throws(() => W.lotDates('04-12-2026', 3));
});

t('pending job: exact name match only, case/space-insensitive', () => {
  const list = [{ Name: 'HAZELNUT COFFEE (300ML) 26-06-2026 Batch - 4', ID: 1 },
    { Name: 'CHILLI LIME VINAIGRETTE (500 GMS) 04-12-2026 Batch - 1', ID: 2 }];
  assert.strictEqual(W.findPendingJob(list, 'chilli lime vinaigrette  (500 GMS) 04-12-2026 Batch - 1').index, 1);
  assert.strictEqual(W.findPendingJob(list, 'CHILLI LIME VINAIGRETTE (500 GMS)'), null);
});

t('row validation', () => {
  const ok = { ref: 'DASH-WIP-18', job_name: 'X', batch: 1, qty: 500, production_date: '2026-12-04' };
  assert.strictEqual(W.validRow(ok).qty, 500);
  for (const bad of [{ ref: 'x' }, { batch: 0 }, { qty: 0 }, { production_date: '04/12/2026' }, { job_name: ' ' }])
    assert.throws(() => W.validRow({ ...ok, ...bad }));
});

t('on-screen row match: whole name, Batch - 1 never matches Batch - 10', () => {
  const n = 'CHILLI LIME VINAIGRETTE (500 GMS) 04-12-2026 Batch - 1';
  assert.ok(W.rowMatches('chilli lime vinaigrette (500 GMS)  04-12-2026 Batch - 1', n));
  assert.ok(W.rowMatches('A003625 CHILLI LIME VINAIGRETTE (500 GMS) 04-12-2026 Batch - 1 04 Dec 2026', n));
  assert.ok(!W.rowMatches('CHILLI LIME VINAIGRETTE (500 GMS) 04-12-2026 Batch - 10', n));
  assert.ok(!W.rowMatches('XCHILLI LIME VINAIGRETTE (500 GMS) 04-12-2026 Batch - 1', n));
});

const G = require('../lib/pact-web-guard');
const HOST = '140.245.255.130:8443';
const API = 'http://' + HOST + '/PACTALLUSUREAPI/api/';
const req = (m, path, body) => ({ method: () => m, url: () => API + path, postData: () => (body === undefined ? null : JSON.stringify(body)) });
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64');
const enc = (o) => Object.entries(o).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');

t('guard wip-rfp: recorded RFP form reads allowed only with the profile', () => {
  const calls = [
    req('GET', 'Document/GetDocumentDefinition?' + enc({ UserID: 10080, CostCenterID: 40999 })),
    req('GET', 'Document/GetDocumentPrefix?' + enc({ param: '[40999,12,"","","10080","519",1]' })),
    req('GET', 'Document/GetCurrentCodeNumber?' + enc({ CostCenterID: 40999, Prefix: '26-27/' })),
    req('GET', 'Document/GetjobDetails?' + enc({ param: '[6183,0," dcCCNID2 = 12 and ","04 Dec 2026 12:00:00 AM",40999,"10080",1]' })),
    req('GET', 'Document/GetjobDetails?' + enc({ param: '[6171,0," dcCCNID2=12 and ","04/Dec/2026 12:00:00 AM",40999,"10080",1]' })),
    req('POST', 'Document/GetData?spName=SpEXT_StageExpense', '["12","10080",1]'),
    req('POST', 'Document/GetData?spName=SpExt_ConsumtionCost', '["12","6171","","10080",1]'),
    req('GET', 'Document/GetTempBatches?' + enc({ param: '[52258,0,0,1,"04 Dec 2026",0,12,40999,20,-1,"","","10080","519","1"]' })),
    req('GET', 'Common/GetDataSet?' + enc({ QueryCode: 'INV001', p1: 40999 })),
    req('POST', 'Document/GetReferenceData', '[23,40999,52258]'),
    req('POST', 'Common/GetCostCenterListViewData', { al: b64([300, 'a.Name,a.Code', '', '', 'Name', 'Batch 1', 8, false, '', '', '', '', '', 0, false, '', '', '10080', '519', 1]) }),
  ];
  for (const c of calls) {
    assert.strictEqual(G.classify(c, HOST, 'wip-rfp'), 'read', c.url());
  }
  // BOM / report readers (no profile) keep their old, narrower list.
  for (const c of calls.slice(0, 9)) assert.strictEqual(G.classify(c, HOST), 'block', c.url());
});

t('guard wip-rfp: saving, posting, other documents and raw SQL stay blocked', () => {
  const bad = [
    req('POST', 'Document/PostInventoryDocument', {}), req('POST', 'Document/SaveInventoryDocument', {}),
    req('POST', 'Document/SetTempInvDocument', {}), req('POST', 'Document/SetDocumentDraft', {}),
    req('GET', 'Document/GetDocumentDefinition?' + enc({ CostCenterID: 40001 })),
    req('GET', 'Document/GetjobDetails?' + enc({ param: '[6183,0," dcCCNID2 = 12; delete from x and ","04 Dec 2026 12:00:00 AM",40999,"10080",1]' })),
    req('POST', 'Document/GetData?spName=SpSomethingElse', '["12"]'),
    req('POST', 'Document/GetData?spName=SpEXT_StageExpense', '["12"]; delete from t'),
    req('POST', 'Document/GetData', { spName: 'SpEXT_StageExpense' }),
    req('POST', 'Document/GetReferenceData', '[1]; delete from t'),
    req('POST', 'Common/GetCostCenterListViewData', { al: b64([2, 'a.Name,a.Code', '', '', 'Name', 'Batch 1', 8, false, '', '', '', '', '', 0, false, '', '', '10080', '519', 1]) }),
    req('POST', 'Common/GetCostCenterListViewData', { al: b64([300, 'a.Name,a.Code', '', '', 'Name', "x'; delete from t--", 8, false, '', '', '', '', '', 0, false, '', '', '10080', '519', 1]) }),
    req('POST', 'Common/GetCostCenterListViewData', { al: b64([300, 'a.Name,a.Code,a.Password', '', '', 'Name', 'B', 8, false, '', '', '', '', '', 0, false, '', '', '10080', '519', 1]) }),
    req('POST', 'Common/GetCostCenterListViewData', { al: b64([300, 'a.Name,a.Code', 'a.x=1 or 1=1', '', 'Name', 'B', 8, false, '', '', '', '', '', 0, false, '', '', '10080', '519', 1]) }),
    req('POST', 'Common/GetDataSet_SP', {}), req('POST', 'ESS/GetQueryData', {}),
    req('GET', 'Common/GetDataSet?' + enc({ QueryCode: 'INV001', p1: 41051 })),
  ];
  for (const c of bad) assert.strictEqual(G.classify(c, HOST, 'wip-rfp'), 'block', c.url());
  assert.strictEqual(G.classify(req('GET', 'Document/GetLinkDetails'), HOST, 'nope'), 'block');
});

t('post window: closed or not armed -> nothing extra allowed', () => {
  const save = req('POST', 'Document/SaveInventoryDocument', { CostCenterID: 40999, x: 1 });
  assert.strictEqual(G.postWindowAllows(save, HOST, null), false);
  assert.strictEqual(G.postWindowAllows(save, HOST, { open: false, max: 3, allowed: [] }), false);
  assert.strictEqual(G.classify(save, HOST, 'wip-rfp'), 'block');
});

t('post window open: only Document/* writes for doc 40999, at most max, never delete/audit/SQL', () => {
  const win = { open: true, max: 2, allowed: [], saveHead: /^\[40999,/ };
  const ok1 = req('POST', 'Document/SaveInventoryDocument', { CostCenterID: 40999, Qty: 800 });
  const ok2 = req('POST', 'Document/SetTempInvDocument', { al: b64([40999, 'x', 800]) });
  assert.ok(G.postWindowAllows(ok1, HOST, win));
  assert.ok(G.postWindowAllows(ok2, HOST, win));
  const bad = [
    req('POST', 'Document/SaveInventoryDocument', { CostCenterID: 41043 }),            // other document
    req('POST', 'Document/SaveInventoryDocument', { CostCenterID: 409990 }),
    req('POST', 'Document/DeleteDocument', { CostCenterID: 40999 }),
    req('POST', 'Document/setAuditPrint', { CostCenterID: 40999 }),
    req('POST', 'Common/GetDataSet_SP', { CostCenterID: 40999 }),
    req('POST', 'Common/SaveSomething', { CostCenterID: 40999 }),
    req('GET', 'Document/SaveInventoryDocument?CostCenterID=40999'),
    req('POST', 'Document/SaveInventoryDocument', { al: b64([40999, 'delete from x']) }),
    { method: () => 'POST', url: () => 'http://evil.example/PACTALLUSUREAPI/api/Document/Save', postData: () => '{"CostCenterID":40999}' },
  ];
  for (const c of bad) assert.strictEqual(G.postWindowAllows(c, HOST, win), false, c.url());
  win.allowed.push({}, {});
  assert.strictEqual(G.postWindowAllows(ok1, HOST, win), false);   // max reached
});

t('RFP number read from PACT text', () => {
  assert.strictEqual(W.findRfpNo('Document RFP-26-27/10115 saved'), '26-27/10115');
  assert.strictEqual(W.findRfpNo('{"DocNo":"26-27/10115"}'), '26-27/10115');
  assert.strictEqual(W.findRfpNo('saved'), null);
  assert.strictEqual(W.findRfpNo(''), null);
});

t('guard: Remember-me login calls Encrypt/DecryptString allowed (GET only), nothing else new', () => {
  assert.strictEqual(G.classify(req('GET', 'PactRequestToken/EncryptString?str=abc'), HOST, 'wip-rfp'), 'login');
  assert.strictEqual(G.classify(req('POST', 'PactRequestToken/EncryptString', '{}'), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('GET', 'PactRequestToken/DecryptString?str=abc'), HOST, 'wip-rfp'), 'login');
  assert.strictEqual(G.classify(req('POST', 'PactRequestToken/DecryptString', '{}'), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('GET', 'PactRequestToken/SomethingElse'), HOST, 'wip-rfp'), 'block');
});

t('narration: "Entered by AI - <ref>" plus optional note, note cleaned', () => {
  assert.strictEqual(W.narrationText('DASH-WIP-12', ''), 'Entered by AI - DASH-WIP-12');
  const r = W.validRow({ ref: 'DASH-WIP-12', job_name: 'X', batch: 1, qty: 5, production_date: '2026-12-04', note: 'only for testing <script>' });
  assert.strictEqual(r.note, 'only for testing script');
  assert.strictEqual(W.narrationText(r.ref, r.note), 'Entered by AI - DASH-WIP-12 - only for testing script');
});

t('guard: GetEditData (open a saved RFP) allowed for 40999 only, GET only', () => {
  const u = (cc, no) => 'Document/GetEditData?UserID=10080&RoleID=519&CostCenterID=' + cc + '&docnumber=' + no + '&IsPrevNext=0&DocID=0&LockWhere=&IsInv=1';
  assert.strictEqual(G.classify(req('GET', u('40999', '10121')), HOST, 'wip-rfp'), 'read');
  assert.strictEqual(G.classify(req('GET', u('41051', '10121')), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('GET', u('40999', '1;drop')), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('POST', u('40999', '10121'), '{}'), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('GET', u('40999', '10121')), HOST, null), 'block');
});

t('save lock: SetTempInvDocument only when it is the expected new/edit voucher', () => {
  const save = (head) => req('POST', 'Document/SetTempInvDocument', { al: Buffer.from(head + '"04/Dec/2026","x"]').toString('base64') });
  const NEW = '[40999,0,"26-27/","10122",', EDIT = '[40999,555648,"26-27/","10121",', OTHER = '[40999,555600,"26-27/","10100",';
  const w = (saveHead) => ({ open: true, max: 3, allowed: [], saveHead });
  assert.strictEqual(G.postWindowAllows(save(NEW), HOST, w(undefined)), false);          // no lock -> no save
  assert.ok(G.postWindowAllows(save(NEW), HOST, w(W.saveHeadNew())));
  assert.strictEqual(G.postWindowAllows(save(EDIT), HOST, w(W.saveHeadNew())), false);   // new flow may not touch a saved one
  const e = W.saveHeadEdit('26-27/', '10121');
  assert.ok(G.postWindowAllows(save(EDIT), HOST, w(e)));
  assert.strictEqual(G.postWindowAllows(save(NEW), HOST, w(e)), false);                  // edit flow may not create
  assert.strictEqual(G.postWindowAllows(save(OTHER), HOST, w(e)), false);                // nor touch another voucher
  assert.strictEqual(G.postWindowAllows(save('[40999,555648,"26-27/","101210",'), HOST, w(e)), false);
});

t('edit row: edit_doc parsed, junk refused', () => {
  const base = { ref: 'DASH-WIP-12', job_name: 'X', batch: 2, qty: 90, production_date: '2026-12-04' };
  assert.deepStrictEqual(W.validRow({ ...base, edit_doc: 'RFP-26-27/10121' }).edit, { prefix: '26-27/', no: '10121' });
  assert.deepStrictEqual(W.validRow({ ...base, edit_doc: '26-27/10121' }).edit, { prefix: '26-27/', no: '10121' });
  assert.strictEqual(W.validRow(base).edit, null);
  assert.throws(() => W.validRow({ ...base, edit_doc: '10121' }), /bad edit_doc/);
  assert.throws(() => W.validRow({ ...base, edit_doc: 'RFP-26-27/10121"x' }), /bad edit_doc/);
});

console.log(n + ' passed');
