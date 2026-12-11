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

t('guard fg-receipt: the WIP reads for document 41043 (+ 41042 layout), nothing for 40999', () => {
  const ok = [
    req('GET', 'Document/GetDocumentDefinition?' + enc({ UserID: 10080, CostCenterID: 41043 })),
    req('GET', 'Document/GetDocumentDefinition?' + enc({ UserID: 10080, CostCenterID: 41042 })),
    req('GET', 'Document/GetDocumentPrefix?' + enc({ param: '[41043,12,"","","10080","519",1]' })),
    req('GET', 'Document/GetCurrentCodeNumber?' + enc({ CostCenterID: 41043, Prefix: '26-27/' })),
    req('GET', 'Document/GetjobDetails?' + enc({ param: '[6183,0," dcCCNID2 = 12 and ","04 Dec 2026 12:00:00 AM",41043,"10080",1]' })),
    req('POST', 'Document/GetData?spName=SpExt_ConsumtionCost', '["12","6171","","10080",1]'),
    req('GET', 'Common/GetDataSet?' + enc({ QueryCode: 'INV001', p1: 41043 })),
    req('POST', 'Common/GetCostCenterListViewData', { al: b64([300, 'a.Name,a.Code', '', '', 'Name', 'Batch 1', 8, false, '', '', '', '', '', 0, false, '', '', '10080', '519', 1]) }),
  ];
  ok.push(req('GET', 'Common/GetDataSet?' + enc({ UserID: 10080, LangID: 1, QueryCode: 'DOC020', p1: 'FG0069' })));
  for (const c of ok) assert.strictEqual(G.classify(c, HOST, 'fg-receipt'), 'read', c.url());
  for (const p1 of ["FG0069' or 1=1", '', 'FG0069;delete']) assert.strictEqual(G.classify(req('GET', 'Common/GetDataSet?' + enc({ QueryCode: 'DOC020', p1 })), HOST, 'fg-receipt'), 'block', p1);
  assert.strictEqual(G.classify(req('GET', 'Common/GetDataSet?' + enc({ QueryCode: 'DOC020', p1: 'FG0069' })), HOST, 'wip-rfp'), 'block');
  const bad = [
    req('GET', 'Document/GetDocumentDefinition?' + enc({ CostCenterID: 40999 })),
    req('GET', 'Document/GetDocumentPrefix?' + enc({ param: '[40999,12,"","","10080","519",1]' })),
    req('GET', 'Document/GetDocumentPrefix?' + enc({ param: '[41042,12,"","","10080","519",1]' })),
    req('GET', 'Document/GetCurrentCodeNumber?' + enc({ CostCenterID: 41042, Prefix: '26-27/' })),
    req('GET', 'Document/GetjobDetails?' + enc({ param: '[6183,0," dcCCNID2 = 12 and ","04 Dec 2026 12:00:00 AM",40999,"10080",1]' })),
    req('GET', 'Document/GetEditData?' + enc({ CostCenterID: 40999, docnumber: 10121 })),
    req('POST', 'Document/SetTempInvDocument', { al: b64([41043, 0, '26-27/', '8336']) }),
    req('POST', 'Document/PostInventoryDocument', { CostCenterID: 41043 }),
    req('GET', 'Inventory/SetQuickBatch?' + enc({ param: '[0,0,"X","05/Dec/2026","05/Dec/2026"]' })),
    req('POST', 'ESS/GetQueryData', {}), req('POST', 'Common/GetDataSet_SP', {}),
  ];
  for (const c of bad) assert.strictEqual(G.classify(c, HOST, 'fg-receipt'), 'block', c.url());
});

t('FG lot dates: Mfg = challan date, Expiry = + shelf life from the list; missing -> stop', () => {
  const list = { FG0069: 90, FG0001: 0 };
  assert.deepStrictEqual(W.fgLotDates('2026-06-26', 'FG0069', 'Pizza Base', list), { mfg: '26/06/2026', exp: '24/09/2026' });
  assert.deepStrictEqual(W.fgLotDates('2026-12-05', 'FG0001', 'X', list), { mfg: '05/12/2026', exp: '05/12/2026' });
  for (const c of ['FG0070', '', undefined, 'toString', '__proto__']) assert.throws(() => W.fgLotDates('2026-12-05', c, 'X', list), /shelf life missing/);
  assert.throws(() => W.fgLotDates('2026-12-05', 'FG9', 'X', { FG9: '30' }), /shelf life missing/);   // text, not a number
  assert.throws(() => W.fgLotDates('2026-12-05', 'FG9', 'X', { FG9: 2.5 }), /shelf life missing/);
});

t('FG ref: DASH-FG-<id> only in FG mode', () => {
  assert.throws(() => W.validRow({ ref: 'DASH-FG-3', job_name: 'X', batch: 1, qty: 5, production_date: '2026-12-04' }));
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

t('guard: IsBatchExists lot check allowed (GET, name + number only)', () => {
  const u = (v) => 'Document/IsBatchExists?param=' + encodeURIComponent(JSON.stringify(v));
  assert.strictEqual(G.classify(req('GET', u(['VADA PAO (70 GMS/8 PCS PACK) 04-12-2026 6-batch.', '51052'])), HOST, 'wip-rfp'), 'read');
  assert.strictEqual(G.classify(req('POST', u(['X', '1']), '{}'), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('GET', u(['X', '1', '2'])), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('GET', u(['X; delete from t', '1'])), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('GET', u(['X', 'abc'])), HOST, 'wip-rfp'), 'block');
  assert.strictEqual(G.classify(req('GET', u(['X', '1'])), HOST, null), 'block');
});

t('lot window: SetQuickBatch only when open, only this job + date, max times', () => {
  const JOB = 'VADA PAO (70 GMS/8 PCS PACK) 04-12-2026 6-batch.';
  const u = (a) => 'Inventory/SetQuickBatch?param=' + encodeURIComponent(JSON.stringify(a));
  const ok = req('GET', u([0, 0, JOB, '04/Dec/2026', '04/Dec/2026', 0, 0, 0, 51052, null, 0, 0, '']));
  const w = () => ({ open: true, max: 2, allowed: [], jobName: JOB, date: W.pactDate('2026-12-04') });
  assert.strictEqual(W.pactDate('2026-12-04'), '04/Dec/2026');
  assert.strictEqual(G.lotWindowAllows(ok, HOST, null), false);                         // test run: blocked
  assert.strictEqual(G.lotWindowAllows(ok, HOST, { ...w(), open: false }), false);
  assert.ok(G.lotWindowAllows(ok, HOST, w()));
  assert.strictEqual(G.lotWindowAllows(req('GET', u([0, 0, 'OTHER JOB', '04/Dec/2026', '04/Dec/2026'])), HOST, w()), false);
  assert.strictEqual(G.lotWindowAllows(req('GET', u([0, 0, JOB, '05/Dec/2026', '05/Dec/2026'])), HOST, w()), false);
  assert.strictEqual(G.lotWindowAllows(req('GET', u([5, 0, JOB, '04/Dec/2026', '04/Dec/2026'])), HOST, w()), false); // edit of an existing lot
  assert.strictEqual(G.lotWindowAllows(req('POST', u([0, 0, JOB, '04/Dec/2026', '04/Dec/2026']), '{}'), HOST, w()), false);
  const full = w(); full.allowed.push('a', 'b');
  assert.strictEqual(G.lotWindowAllows(ok, HOST, full), false);                         // max reached
  assert.strictEqual(G.classify(ok, HOST, 'wip-rfp'), 'block');                         // never a plain read
});

t('lot window (batch): Save & Add lot only with this lot no. shape, date and expiry', () => {
  const u = (a) => 'Inventory/SetQuickBatch?param=' + encodeURIComponent(JSON.stringify(a));
  // exact shape from the owner's recorded hand entry (RFP 26-27/10129)
  const ok = req('GET', u([0, true, '59', '04/Dec/2026', '10/Dec/2026', 0, 0, 0, 51052, '1/JAN/1900', 0, false, '']));
  const w = () => ({ open: true, kind: 'batch', max: 1, allowed: [], date: W.pactDate('2026-12-04'), exp: W.pactDate('10/12/2026') });
  assert.strictEqual(W.pactDate('10/12/2026'), '10/Dec/2026');
  assert.ok(G.lotWindowAllows(ok, HOST, w()));
  assert.strictEqual(G.lotWindowAllows(ok, HOST, null), false);
  assert.strictEqual(G.lotWindowAllows(ok, HOST, { ...w(), kind: 'job', jobName: 'X' }), false);      // job window never allows the batch shape
  assert.strictEqual(G.lotWindowAllows(req('GET', u([0, true, '59', '04/Dec/2026', '11/Dec/2026'])), HOST, w()), false); // other expiry
  assert.strictEqual(G.lotWindowAllows(req('GET', u([0, true, "59'; drop", '04/Dec/2026', '10/Dec/2026'])), HOST, w()), false);
  assert.strictEqual(G.lotWindowAllows(req('GET', u([7, true, '59', '04/Dec/2026', '10/Dec/2026'])), HOST, w()), false); // edit of a lot
});

t('lot dialog label regex keeps its backslash', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'wip_post.js'), 'utf8');
  assert.ok(src.includes("'^Manufactu\\\\w* Date'"));
  assert.ok(new RegExp('^Manufactu\\w* Date', 'i').test('Manufactury Date *'));
});

t('job qty reader: PACT GetjobDetails answer and Link Info unit', () => {
  const Q = require('../job_qty_read');
  const ans = { Tables: [[{ BomName: 'CHICKEN GHEE ROAST (300 GMS/25 PACK)', Qty: 40, FPQty: 1 }], [], [{ Name: 'CHICKEN GHEE ROAST (300 GMS/25 PACK) 26-06-2026 40 carton secondary' }]] };
  assert.deepStrictEqual(Q.parseJobDetails(ans), { name: 'CHICKEN GHEE ROAST (300 GMS/25 PACK) 26-06-2026 40 carton secondary', qty: 40, bom_name: 'CHICKEN GHEE ROAST (300 GMS/25 PACK)' });
  assert.strictEqual(Q.parseJobDetails({ Tables: [[{ Qty: 0 }], [], [{ Name: 'X' }]] }).qty, null);
  assert.strictEqual(Q.parseJobDetails({ Tables: [] }), null);
  assert.strictEqual(Q.unitFromRow('1 FG0371 Chicken Ghee Roast (300 Gms/25 Pack) 3680000.0000 40 40 Carton', 40), 'Carton');
  assert.strictEqual(Q.unitFromRow('1 FGO1174 Biryani 99 80 80 Carton.', 80), 'Carton');
  assert.strictEqual(Q.unitFromRow('1 FG1 X 5 6 Carton', 40), null);   // qty does not match: no unit
});

t('FG post window: 41043 saves only when win.doc is 41043; WIP default stays 40999', () => {
  const save = (head) => req('POST', 'Document/SetTempInvDocument', { al: Buffer.from(head + '"07/Dec/2026","x"]').toString('base64') });
  const cp = require('child_process');
  const fgHead = new RegExp(JSON.parse(cp.execFileSync(process.execPath, ['-e', "process.stdout.write(JSON.stringify(require('./wip_post.js').saveHeadNew().source))"],
    { cwd: require('path').join(__dirname, '..'), env: { ...process.env, WIP_KIND: 'fg' } }).toString()));
  const FGNEW = '[41043,0,"26-27/","1234",', FGOLD = '[41043,77788,"26-27/","1234",', WIPNEW = '[40999,0,"26-27/","10122",';
  const w = (saveHead, doc) => ({ open: true, max: 3, allowed: [], saveHead, doc });
  assert.ok(G.postWindowAllows(save(FGNEW), HOST, w(fgHead, '41043')));
  assert.strictEqual(G.postWindowAllows(save(FGOLD), HOST, w(fgHead, '41043')), false);        // never an existing FG voucher
  assert.strictEqual(G.postWindowAllows(save(FGNEW), HOST, w(fgHead)), false);                 // no doc -> 40999 only
  assert.strictEqual(G.postWindowAllows(save(WIPNEW), HOST, w(fgHead, '41043')), false);       // FG robot never saves a WIP RFP
  assert.strictEqual(G.postWindowAllows(save(FGNEW), HOST, w(W.saveHeadNew(), '41043')), false); // WIP lock never fits FG
  assert.ok(G.postWindowAllows(save(WIPNEW), HOST, w(W.saveHeadNew())));                        // WIP unchanged
  assert.strictEqual(G.postWindowAllows(save(FGNEW), HOST, w(fgHead, '4104')), false);          // junk doc -> 40999
});

t('FG lot window (batch): FN0024/07122601 lot only when win.fg', () => {
  const u = (a) => 'Inventory/SetQuickBatch?param=' + encodeURIComponent(JSON.stringify(a));
  // exact shape PACT sent on the FG form (2026-12-07): second value false
  const ok = req('GET', u([0, false, 'FN0024/07122601', '05/Dec/2026', '03/Jun/2027', 0, 0, 0, 48873, '1/JAN/1900', 0, false, '', '', "CCNID9='21',CCNID2='12',", '', '', 0, 'admin', '', 'CARahul', '10080', '519', 1]));
  const w = (fg) => ({ open: true, kind: 'batch', fg, max: 1, allowed: [], date: W.pactDate('2026-12-05'), exp: W.pactDate('03/06/2027') });
  assert.ok(G.lotWindowAllows(ok, HOST, w(true)));
  assert.strictEqual(G.lotWindowAllows(ok, HOST, w(false)), false);                             // WIP shape only without fg
  assert.strictEqual(G.lotWindowAllows(req('GET', u([0, true, 'FN0024/07122601', '05/Dec/2026', '03/Jun/2027'])), HOST, w(true)), false); // WIP flag on FG
  assert.strictEqual(G.lotWindowAllows(req('GET', u([0, false, 'FN0024/07122601;x', '05/Dec/2026', '03/Jun/2027'])), HOST, w(true)), false);
  assert.strictEqual(G.lotWindowAllows(req('GET', u([0, false, '59', '05/Dec/2026', '03/Jun/2027'])), HOST, w(true)), false);
  assert.strictEqual(G.lotWindowAllows(req('GET', u([0, false, 'FN0024/07122601', '05/Dec/2026', '04/Jun/2027'])), HOST, w(true)), false); // other expiry
});

t('FG lot list: same lot no. or same challan -> stop (by hand); otherwise go on', () => {
  const lots = { 'FN0056/08122601': { ref: 'DASH-FG-90', job: 'CHILLI LIME', at: '2026-12-08T05:25:41Z' } };
  assert.strictEqual(W.fgLotConflict(lots, 'DASH-FG-90', null).why, 'same-challan');
  assert.strictEqual(W.fgLotConflict(lots, 'DASH-FG-91', 'FN0056/08122601').why, 'same-lot');
  assert.strictEqual(W.fgLotConflict(lots, 'DASH-FG-91', 'FN0056/09122601'), null);
  assert.strictEqual(W.fgLotConflict({}, 'DASH-FG-90', 'FN0056/08122601'), null);
  assert.strictEqual(W.fgLotConflict(lots, '', null), null);
  assert.match(W.fgLotStopText(W.fgLotConflict(lots, 'DASH-FG-91', 'FN0056/08122601')), /by hand.*FN0056\/08122601.*nothing saved/);
});

console.log(n + ' passed');
