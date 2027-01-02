// PACT to Tally connector for the Windows PC that runs TallyPrime.   node connector.js   (Node 18+, no packages)
// * calls the dashboard over HTTPS (outbound only)
// * listens only on 127.0.0.1 for the PACT menu inside Tally on this same PC; browsers and other PCs are refused
// * talks to TallyPrime only on this PC (127.0.0.1:<tallyPort>)
// * does only the operations listed in OPS; no XML, file name or command ever comes from outside
// * writes only when config.json AND the dashboard both allow it; "test" allows only a company whose name contains TEST
'use strict';
const fs = require('fs'), path = require('path'), http = require('http'), net = require('net');
const C = require('./core.js');
const VERSION = '1.10.3', DIR = process.env.PACT_TALLY_DIR || __dirname;
const CFG = path.join(DIR, 'config.json'), JOURNAL = path.join(DIR, 'journal.json'), LOG = path.join(DIR, 'connector.log');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return d; } };
const cfg = readJson(CFG, null);
if (!cfg) { console.error('config.json is missing or not valid. Copy config.example.json to config.json and fill it in.'); process.exit(1); }
const token = process.env.PACT_TALLY_CONNECTOR_TOKEN || cfg.token || '';
const port = Number(cfg.tallyPort) || 9000;
let backend;
try { backend = new URL(cfg.dashboardUrl); } catch (e) { console.error('dashboardUrl in config.json is not valid.'); process.exit(1); }
if (backend.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(backend.hostname)) { console.error('dashboardUrl must start with https://'); process.exit(1); }
const SELFTEST = process.argv.includes('--selftest');
if (!SELFTEST && token.length < 32) { console.error('token in config.json is missing (32 characters or more).'); process.exit(1); }

function log(s) { const l = new Date().toISOString() + '  ' + (token ? String(s).split(token).join('***') : String(s)).replace(/[\r\n]+/g, ' '); console.log(l); try { fs.appendFileSync(LOG, l + '\r\n'); } catch (e) { /* the log never stops the work */ } }
function saveJson(f, o) { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(o, null, 1)); fs.renameSync(t, f); }
// journal: commandId -> { doc, at, result? }.  Written BEFORE a voucher is sent; a command already in it is never sent again.
let journal = readJson(JOURNAL, {});
const keep = () => { const k = Object.keys(journal); for (const x of k.slice(0, Math.max(0, k.length - 500))) if (journal[x].delivered) delete journal[x]; saveJson(JOURNAL, journal); };

function send(xml, ms) {
  return new Promise((ok, no) => {
    const data = Buffer.from(xml, 'utf8');
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/', headers: { 'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': data.length }, timeout: ms || 60000 }, res => {
      const b = []; res.on('data', c => b.push(c)); res.on('error', no);
      res.on('end', () => { const x = Buffer.concat(b); ok(x[0] === 0xFF && x[1] === 0xFE ? x.slice(2).toString('utf16le') : x.toString('utf8')); });
    });
    req.on('timeout', () => req.destroy(new Error('no answer within ' + (ms || 60000) / 1000 + ' s'))); req.on('error', no); req.end(data);
  });
}
const otherImporter = () => new Promise(ok => { const s = net.connect({ host: '127.0.0.1', port: 5070 }); s.setTimeout(1500); s.on('connect', () => { s.destroy(); ok(true); }); s.on('timeout', () => { s.destroy(); ok(false); }); s.on('error', () => ok(false)); });

async function call(body, ms) {
  const r = await fetch(new URL('/api/pact-tally/connector', backend), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(ms || 30000),
    headers: { 'content-type': 'application/json', 'x-connector-token': token }, body: JSON.stringify(Object.assign({ id: cfg.connectorId || 'main', version: VERSION }, body)) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('dashboard answered ' + r.status + (j.error ? ' ' + j.error : ''));
  return j;
}
const want = () => ({ name: cfg.companyName || '', guid: cfg.companyGuid || '', port });
async function company() { const c = await C.check(send, want()); if (!c.ok) throw new Error(c.message); return c.company; }
const OPS = {
  check: async () => ({ state: await C.check(send, want()) }),
  masters: async () => { const c = await company(); return { companyGuid: c.guid, masters: await C.masters(send, cfg.companyName) }; },
  // party ledgers for the mapping: read only, and only from the configured company, which must still be the open one afterwards
  ledgers: async () => { const c = await company(), l = await C.ledgers(send, cfg.companyName), d = await company(); if (d.guid !== c.guid) throw new Error('Another company was opened during the reading.'); if (!l.length) throw new Error('Tally sent no ledgers.'); return { companyGuid: c.guid, ledgers: l }; },
  vouchers: async p => { const c = await company(); return { companyGuid: c.guid, vouchers: await C.vouchers(send, cfg.companyName, String(p.from), String(p.to)), from: p.from, to: p.to }; },
  // month by month; the rows go to the dashboard in small parts, and the heartbeat goes on meanwhile
  books: async (p, id) => {
    const c = await company(), months = (p.months || []).filter(m => /^\d{4}-\d\d$/.test(m)).slice(0, 13), out = {};
    const beat = setInterval(() => call({ action: 'beat' }).catch(() => undefined), 30000);
    try { for (const m of months) { const rows = await C.books(send, cfg.companyName, m); out[m] = rows.length; for (let i = 0, k = 0; i === 0 || i < rows.length; i += 400, k++) await call({ action: 'books', command: id, companyGuid: c.guid, month: m, part: k, last: i + 400 >= rows.length, rows: rows.slice(i, i + 400) }, 60000); log('books ' + m + ': ' + rows.length + ' voucher(s)'); } }
    finally { clearInterval(beat); }
    return { companyGuid: c.guid, books: out };
  },
  imports: async p => { const c = await company(); return { companyGuid: c.guid, imports: await C.imports(send, cfg.companyName, String(p.from), String(p.to)), from: p.from, to: p.to }; },
  reference: async p => { const c = await company(); return { companyGuid: c.guid, reference: await C.reference(send, cfg.companyName, String(p.voucherType || 'Sales')) }; },
  reconcile: async p => { const c = await company(); if (c.guid !== p.companyGuid) return { outcome: 'unknown', message: 'Another company is open.' }; return C.reconcile(send, cfg.companyName, p.voucher); },
  import: async (p, id) => {
    if (journal[id]) { const c = await company(); if (c.guid !== p.companyGuid) return { outcome: 'unknown', message: 'Another company is open.' }; const r = await C.reconcile(send, cfg.companyName, p.voucher); return r.absent ? { outcome: 'unknown', message: 'It was sent earlier and is not in Tally. Check before trying again.' } : r; }
    return C.importOne(send, cfg, p, { otherImporter, before: () => { journal[id] = { doc: p.voucher.docNo, at: new Date().toISOString() }; keep(); } });
  }
};
async function run(cmd) {
  const op = Object.prototype.hasOwnProperty.call(OPS, cmd.op) ? OPS[cmd.op] : null;
  let result;
  if (!op) result = { outcome: 'failed', message: 'This connector does not know the operation.' };
  else { try { result = await op(cmd.params || {}, cmd.id); } catch (e) { result = { outcome: journal[cmd.id] ? 'unknown' : 'failed', error: true, message: String((e && e.message) || e).slice(0, 500) }; } }
  if (cmd.op === 'reconcile' && result.error) result.outcome = 'unknown';     // could not look = still unclear
  log(cmd.op + ' ' + ((cmd.params && cmd.params.voucher && cmd.params.voucher.docNo) || '') + ' -> ' + (result.outcome || (result.error ? 'error' : 'ok')) + (result.message ? ': ' + result.message : ''));
  journal[cmd.id] = Object.assign(journal[cmd.id] || { at: new Date().toISOString() }, { result: result.outcome || result.error ? result : null }); keep();
  await deliver(cmd.id, result);
}
async function deliver(id, result) { await call({ action: 'result', command: id, result }, result && (result.ledgers || result.masters) ? 70000 : 30000); journal[id].delivered = true; delete journal[id].result; keep(); }

// ---- the menu inside Tally (AllsurePACTImport.tdl). Answers at once from memory: Tally cannot wait, it is also the one being read.
const menu = { rows: [], history: [], approved: [], stop: '', at: '', from: '', to: '', busy: false, message: 'Not fetched yet. Choose Fetch from PACT first.' };
const ist = d => new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
const clock = d => new Date(new Date(d).getTime() + 5.5 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const WORDS = { ready: 'Ready to approve', review: 'Needs review', in_tally: 'Posted / in Tally', approved: 'Approved', sending: 'Sending', unclear: 'Check in Tally', failed: 'Failed' };
const REGS = { all: 'All Invoices', sales: 'Sales Invoices', purchase: 'Purchase Invoices', sales_return: 'Sales Returns', purchase_return: 'Purchase Returns', credit_note: 'Credit Notes', debit_note: 'Debit Notes', inward: 'Stock Inward', outward: 'Stock Outward' };
const SOURCES = ['all', 'inward', 'outward'];          // "all" already holds sales and returns
menu.docs = {}; menu.about = {};
async function readRegs(from, to, regs) {
  const bad = [];
  for (const r of regs) { try { const j = await call({ action: 'docs', register: r, from, to }, 70000); menu.docs[r] = j.rows; menu.about[r] = j.about; } catch (e) { bad.push(REGS[r] + ': ' + ((e && e.message) || e)); } }
  return bad;
}
/** Reads what PACT sent at once, asks PACT's reader for fresh lists, then reads those registers again. */
async function menuFetch(from, to) {
  if (menu.busy) return; menu.busy = true; menu.message = 'Fetching from PACT ...';
  try {
    const jobs = {}; for (const r of ['sales', 'outward']) jobs[r] = await call({ action: 'pull', register: r }).then(j => j.job, () => null);
    const short = from > ist(new Date(Date.now() - 30 * 86400000)) ? from : ist(new Date(Date.now() - 30 * 86400000));
    const j = await call({ action: 'list', from: short, to }, 70000); Object.assign(menu, { rows: j.rows, history: j.history, approved: j.approved, stop: j.stop });
    let bad = await readRegs(from, to, SOURCES);
    const count = () => (menu.docs.all || []).length + ' invoices, ' + (menu.docs.inward || []).length + ' stock inward, ' + (menu.docs.outward || []).length + ' stock outward, from ' + from + ' to ' + to;
    Object.assign(menu, { from, to, at: clock(new Date()), message: count() + '.  PACT\'s lists are being read again ...' }); log('Tally menu: ' + menu.message);
    let fresh = 0; const end = Date.now() + 150000;
    for (const r of Object.keys(jobs)) { let k = jobs[r]; while (k && !k.done && Date.now() < end) { await new Promise(x => setTimeout(x, 5000)); k = await call({ action: 'pulled', register: r }).then(j => j.job, () => k); } if (k && k.status === 'done') fresh++; }
    bad = bad.concat(await readRegs(from, to, ['all', 'outward']));
    Object.assign(menu, { at: clock(new Date()), message: count() + (fresh < 2 ? '.  PACT\'s own lists could not all be read again' : '') + (bad.length ? '.  Problem: ' + bad[0] : '') }); log('Tally menu: ' + menu.message);
  } catch (e) { menu.message = 'Could not fetch: ' + ((e && e.message) || e); log('Tally menu: ' + menu.message); }
  menu.busy = false;
}
const VIEW = { view: 'View only', past: 'Older, view only', gone: 'Not in PACT now' };
const docsOf = reg => reg === 'sales' ? (menu.docs.all || []).filter(r => r.type === 'Sales Invoice') : reg === 'purchase_return' ? (menu.docs.all || []).filter(r => r.type === 'Purchase Return') : reg === 'sales_return' ? (menu.docs.all || []).filter(r => r.type === 'Sales Return') : menu.docs[reg] || [];
const docRow = r => ({ DocNO: r.id, DocDate: r.date, Kind: r.type, PartyName: r.party, Bill: r.bill, Items: r.items, Total: r.total == null ? '' : Number(r.total).toFixed(2), Status: VIEW[r.status] || WORDS[r.status] || r.status, Mapping: r.mapping ? (r.mapping.party ? 'Party ok' : 'Party ?') + ', items ' + r.mapping.items + '/' + r.mapping.of : '-', Reason: r.voucher ? 'Voucher ' + r.voucher : r.why });
const num2 = n => n == null ? '' : Number(n).toFixed(2);
async function oneDoc(id) {
  const j = await call({ action: 'doc', id }, 25000), h = j.head;
  menu.doc = [h.type + ' ' + h.id + '   ' + h.date + '   ' + h.party + (h.gstin ? '   GSTIN ' + h.gstin : '') + (h.bill ? '   Bill ' + h.bill : ''), 'Tally party: ' + (h.ledger || 'not matched') + (h.total == null ? '   Price and GST not sent by PACT' : '   Taxable ' + num2(h.taxable) + '   CGST ' + num2(h.cgst) + '   SGST ' + num2(h.sgst) + '   IGST ' + num2(h.igst) + '   Total ' + num2(h.total))];
  return j.lines.map((x, i) => ({ Message: menu.doc[0], What: menu.doc[1], PartyName: x.name, PartyCode: x.code || '', Hsn: x.hsn || '', Batch: x.batch || '', Items: x.qty + ' ' + (x.unit || ''), Rate: num2(x.rate), Total: num2(x.amount), Tax: num2(x.gst), Mapping: x.tally || '' }));
}
const flat = r => ({ DocNO: r.id, DocDate: r.date, PartyName: r.party.name || '', PartyCode: r.party.code || '', Items: r.units.slice(0, 4).map(u => u.name + ' ' + u.qty + ' ' + u.unit).join('; ') + (r.units.length > 4 ? '; and ' + (r.units.length - 4) + ' more' : ''), Total: r.total, Status: WORDS[r.status] || r.status, Mapping: (r.mapping.party ? 'Party linked' : 'Party not linked') + ', items ' + r.mapping.items + '/' + r.mapping.of, Reason: r.note || r.issues.slice(0, 2).join('  ') + (r.issues.length > 2 ? '  (+' + (r.issues.length - 2) + ' more)' : ''), Voucher: (r.tally && r.tally.number) || (r.job && r.job.voucherNo) || '' });
const MENU = {
  '/tally/fetch': q => { const to = ist(new Date()), days = Math.min(184, Math.max(1, parseInt(q.get('days'), 10) || 184)); menuFetch(ist(new Date(Date.now() - (days - 1) * 86400000)), to); return [{ Message: 'Fetching started. The documents are here in about half a minute. PACT\'s own lists are read again after that (about 1 more minute).' }]; },
  '/tally/docs': q => { const g = String(q.get('reg')); if (!REGS[g]) return []; const l = docsOf(g).map(docRow); return l.length ? l : [{ DocNO: '-', PartyName: menu.at ? (['purchase', 'sales_return', 'credit_note', 'debit_note'].includes(g) ? 'PACT does not send ' + REGS[g].toLowerCase() : 'Nothing in this period') : 'Choose Fetch from PACT first' }]; },
  '/tally/doc': q => oneDoc(String(q.get('id') || '').slice(0, 60)),
  '/tally/status': () => [{ Message: menu.message + (menu.at ? '   (fetched ' + menu.at + ')' : '') + (menu.stop ? '   ' + menu.stop : '') }],
  '/tally/pending': () => menu.rows.filter(r => r.status !== 'in_tally').map(flat),
  '/tally/all': () => menu.rows.map(flat),
  '/tally/history': () => menu.history.map(h => ({ At: clock(h.at), Who: h.actor, What: h.event, DocNO: h.document_id, Status: h.status || '', Voucher: h.voucher_ref || '', Problem: h.error || '' })),
  '/tally/approved': () => menu.approved.map(a => ({ DocNO: a.document_id, DocDate: a.invoice_date, PartyName: a.party, Total: a.total, By: a.approved_by })),
  '/tally/post': q => { const user = String(q.get('user') || '').slice(0, 60);
    call({ action: 'post_approved', user }).then(j => { log('Tally menu: post approved -> ' + (j.sent.map(x => x.doc + ' ' + x.message).join('; ') || 'nothing approved')); menu.message = j.sent.length ? j.sent.length + ' approved invoice(s) sent. See Import History.' : 'Nothing is approved and waiting.'; setTimeout(() => menuFetch(menu.from || ist(new Date(Date.now() - 183 * 86400000)), ist(new Date())), 25000); }).catch(e => { menu.message = 'Not posted: ' + ((e && e.message) || e); log('Tally menu: ' + menu.message); });
    return [{ Message: 'Posting started for the invoices approved on the dashboard. See Import History in about half a minute.' }]; }
};
function serveMenu() {
  const mp = Number(cfg.menuPort) || 5071;
  http.createServer(async (q, s) => {
    const h = q.headers, host = String(h.host || '').toLowerCase();
    // Tally sends none of these. A web page always does, so no page open on this PC can press these buttons.
    const refuse = !['127.0.0.1:' + mp, 'localhost:' + mp].includes(host) || h.origin || h.referer || h['sec-fetch-site'] || h['sec-fetch-mode'] || h['x-forwarded-for'] || /mozilla/i.test(h['user-agent'] || '');
    const u = new URL(q.url, 'http://127.0.0.1'), f = Object.prototype.hasOwnProperty.call(MENU, u.pathname) ? MENU[u.pathname] : null;
    if (refuse || !f) { s.writeHead(refuse ? 403 : 404); return s.end(); }
    q.resume(); let rows; try { rows = await f(u.searchParams); } catch (e) { rows = [{ Message: 'Problem: ' + e.message, PartyName: e.message }]; }
    s.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); s.end(JSON.stringify({ ok: true, rows }));
  }).on('error', e => { log('Tally menu link not started: ' + e.message); if (e.code === 'EADDRINUSE') { log('Another connector is already running on this PC. This one stops.'); process.exit(3); } }).listen(mp, '127.0.0.1');
}

// New program files on this PC: start again with them, only between two commands. start-connector.bat starts it again after 15 seconds.
const FILES = ['connector.js', 'core.js'].map(f => path.join(__dirname, f)), stamp = () => FILES.map(f => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } }), born = stamp();
const renewed = () => { const s = stamp(); return s.some((t, i) => t && t !== born[i]) && s.every(t => Date.now() - t > 10000); };
async function turn() {
  const state = await C.check(send, want());
  state.writeMode = C.writeBlock(cfg, cfg.companyGuid) ? 'off' : cfg.writeMode;
  state.otherImporter = await otherImporter();
  for (const id of Object.keys(journal)) if (!journal[id].delivered && journal[id].result) await deliver(id, journal[id].result);   // results that could not be sent before
  const j = await call({ action: 'poll', state });
  if (j.command) { await run(j.command); return true; }
  return false;
}
/** node connector.js --selftest [--post] : works without the dashboard. Reads Tally; with --post also posts the made-up invoices of test-vouchers.json into the TEST company. */
async function selftest() {
  const out = [], say = (n, v) => { out.push(n + ': ' + (typeof v === 'string' ? v : JSON.stringify(v))); console.log(out[out.length - 1]); };
  say('time', new Date().toISOString()); say('connector', VERSION + ', Node ' + process.version);
  try {
    const c = await C.check(send, want()); say('company', c); say('old import app running', await otherImporter());
    if (c.ok) {
      const m = await C.masters(send, cfg.companyName); say('ledgers', m.ledgers.map(x => x.name)); say('items', m.items); say('voucher types', m.voucherTypes.filter(x => x.parent === 'Sales' || x.name === 'Sales')); say('pattern', (await C.reference(send, cfg.companyName, 'Sales')).slice(-2));
      if (process.argv.includes('--post')) for (const v of readJson(path.join(DIR, 'test-vouchers.json'), [])) {
        const p = { companyGuid: cfg.companyGuid, voucher: v }, slow = v.loseReply ? async x => { const r = await send(x); if (x.includes('<TALLYREQUEST>Import Data')) throw new Error('reply thrown away on purpose'); return r; } : send;
        say(v.docNo + ' first try', await C.importOne(slow, cfg, p, { otherImporter })); say(v.docNo + ' second try', await C.importOne(send, cfg, p, { otherImporter }));
        const f = await C.findDoc(send, cfg.companyName, 'sales', v.docNo); say(v.docNo + ' vouchers in Tally', { count: f.marked.length, amount: f.marked[0] && f.marked[0].amount, expected: v.total });
      }
      say('wrong company blocked', (await C.importOne(send, Object.assign({}, cfg, { companyName: 'Some Other TEST Company' }), { companyGuid: cfg.companyGuid, voucher: readJson(path.join(DIR, 'test-vouchers.json'), [])[0] })).message);
    }
  } catch (e) { say('problem', String((e && e.stack) || e)); }
  fs.writeFileSync(path.join(DIR, 'selftest-report.txt'), out.join('\r\n'));
}
if (SELFTEST) selftest(); else (async () => {
  log('PACT to Tally connector ' + VERSION + ' -> ' + backend.host + ', Tally 127.0.0.1:' + port + ', company "' + (cfg.companyName || 'not set') + '", writing: ' + (C.writeBlock(cfg, cfg.companyGuid) ? 'off' : cfg.writeMode));
  const once = process.argv.includes('--once'); let bad = 0; if (!once) serveMenu();
  // Automatic posting: the dashboard is asked once a minute, also when no browser is open. It decides; this PC only carries out its commands.
  if (!once) { let on = false, said = ''; setInterval(async () => { if (on) return; on = true; try { const j = await call({ action: 'auto' }, 65000); if (j.say && j.say !== said) log('Automatic: ' + j.say); said = j.say || ''; } catch (e) { if (said !== 'x') log('Automatic: ' + ((e && e.message) || e) + ' - trying again.'); said = 'x'; } on = false; }, 60000); }
  for (;;) {
    let more = false;
    try { more = await turn(); if (bad) log('Connected again.'); bad = 0; }
    catch (e) { if (!bad++ || bad % 20 === 0) log('Problem: ' + ((e && e.message) || e) + ' - trying again.'); }
    if (once && !more) break;
    if (!more && !once && renewed()) { log('New program files were found. Starting again.'); process.exit(0); }
    if (!more) await new Promise(r => setTimeout(r, Math.min(60000, 5000 * Math.max(1, bad))));
  }
})();
