// PACT to Tally connector for the Windows PC that runs TallyPrime.   node connector.js   (Node 18+, no packages)
// * calls the dashboard over HTTPS (outbound only); opens no port, accepts no connection
// * talks to TallyPrime only on this PC (127.0.0.1:<tallyPort>)
// * does only the operations listed in OPS; no XML, file name or command ever comes from outside
// * writes only when config.json says writeMode "test" and the company name contains TEST
'use strict';
const fs = require('fs'), path = require('path'), http = require('http'), net = require('net');
const C = require('./core.js');
const VERSION = '1.0.0', DIR = process.env.PACT_TALLY_DIR || __dirname;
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

async function call(body) {
  const r = await fetch(new URL('/api/pact-tally/connector', backend), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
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
  vouchers: async p => { const c = await company(); return { companyGuid: c.guid, vouchers: await C.vouchers(send, cfg.companyName, String(p.from), String(p.to)), from: p.from, to: p.to }; },
  reference: async p => { const c = await company(); return { companyGuid: c.guid, reference: await C.reference(send, cfg.companyName, String(p.voucherType || 'Sales')) }; },
  reconcile: async p => { const c = await company(); if (c.guid !== p.companyGuid) return { outcome: 'unknown', message: 'Another company is open.' }; return C.reconcile(send, cfg.companyName, p.voucher); },
  import_test: async (p, id) => {
    if (journal[id]) { const c = await company(); if (c.guid !== p.companyGuid) return { outcome: 'unknown', message: 'Another company is open.' }; const r = await C.reconcile(send, cfg.companyName, p.voucher); return r.absent ? { outcome: 'unknown', message: 'It was sent earlier and is not in Tally. Check before trying again.' } : r; }
    return C.importTest(send, cfg, p, { otherImporter, before: () => { journal[id] = { doc: p.voucher.docNo, at: new Date().toISOString() }; keep(); } });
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
async function deliver(id, result) { await call({ action: 'result', command: id, result }); journal[id].delivered = true; delete journal[id].result; keep(); }

async function turn() {
  const state = await C.check(send, want());
  state.writeMode = cfg.writeMode === 'test' && !C.writeBlock(cfg, cfg.companyGuid) ? 'test' : 'off';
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
        say(v.docNo + ' first try', await C.importTest(slow, cfg, p, { otherImporter })); say(v.docNo + ' second try', await C.importTest(send, cfg, p, { otherImporter }));
        const f = await C.findDoc(send, cfg.companyName, 'sales', v.docNo); say(v.docNo + ' vouchers in Tally', { count: f.marked.length, amount: f.marked[0] && f.marked[0].amount, expected: v.total });
      }
      say('wrong company blocked', (await C.importTest(send, Object.assign({}, cfg, { companyName: 'Some Other TEST Company' }), { companyGuid: cfg.companyGuid, voucher: readJson(path.join(DIR, 'test-vouchers.json'), [])[0] })).message);
    }
  } catch (e) { say('problem', String((e && e.stack) || e)); }
  fs.writeFileSync(path.join(DIR, 'selftest-report.txt'), out.join('\r\n'));
}
if (SELFTEST) selftest(); else (async () => {
  log('PACT to Tally connector ' + VERSION + ' -> ' + backend.host + ', Tally 127.0.0.1:' + port + ', company "' + (cfg.companyName || 'not set') + '", writing: ' + (cfg.writeMode === 'test' ? 'TEST company only' : 'off'));
  const once = process.argv.includes('--once'); let bad = 0;
  for (;;) {
    let more = false;
    try { more = await turn(); if (bad) log('Connected again.'); bad = 0; }
    catch (e) { if (!bad++ || bad % 20 === 0) log('Problem: ' + ((e && e.message) || e) + ' - trying again.'); }
    if (once && !more) break;
    if (!more) await new Promise(r => setTimeout(r, Math.min(60000, 5000 * Math.max(1, bad))));
  }
})();
