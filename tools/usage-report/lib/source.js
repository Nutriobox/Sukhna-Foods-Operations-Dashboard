'use strict';
/**
 * Read-only reader for the report. It can ONLY send GET requests: any other method throws before a
 * byte leaves this PC, so this add-on cannot change a row, a file or a setting of the live system.
 * Keys are read from the env file named in the config and are never printed or written anywhere.
 */
const fs = require('fs');
const core = require('./core');

function loadEnv(file) {
  const env = {};
  for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_0-9]+)=(.*)$/.exec(l);
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_KEY missing in the env file');
  return { base: env.SUPABASE_URL.replace(/\/$/, ''), key: env.SUPABASE_SERVICE_KEY };
}

function makeReader(cfg, fetchImpl) {
  const { base, key } = loadEnv(cfg.envFile);
  const f = fetchImpl || fetch;
  /** The only door to the network. GET only. */
  async function get(url, headers, ms) {
    const opt = { method: 'GET', headers: { apikey: key, Authorization: `Bearer ${key}`, ...(headers || {}) }, signal: AbortSignal.timeout(ms || cfg.readTimeoutMs || 30000) };
    if (opt.method !== 'GET') throw new Error('read-only: only GET is allowed');
    return f(url, opt);
  }
  async function rest(path) {
    let out = [];
    for (let from = 0; ; from += 1000) {
      const r = await get(`${base}/rest/v1/${path}`, { Accept: 'application/json', Range: `${from}-${from + 999}` });
      if (!r.ok) throw new Error(`${path.split('?')[0]}: HTTP ${r.status}`);
      const j = await r.json();
      out = out.concat(j);
      if (j.length < 1000) return out;
    }
  }
  /** A stored file, or null when it does not exist. `ms` = a longer wait for a big file. */
  async function file(bucket, path, ms) {
    const r = await get(`${base}/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`, null, ms);
    if (r.status === 404 || r.status === 400) return null;
    if (!r.ok) throw new Error(`${bucket}/${path}: HTTP ${r.status}`);
    return { body: Buffer.from(await r.arrayBuffer()), modified: r.headers.get('last-modified') };
  }
  return { rest, file };
}

/** Runs one read; a failure is kept as an error text instead of stopping the whole report. */
async function part(errors, name, fn) {
  try { return await fn(); } catch (e) { errors[name] = String((e && e.message) || e).slice(0, 200); return null; }
}

/**
 * Everything PACT lists now, for the production dates around the report date (a voucher for tomorrow's
 * production can be made today), plus when PACT was last read.
 */
async function readPact(reader, date, errors) {
  const dates = [-1, 0, 1, 2].map((n) => core.addDays(date, n));
  const list = [], found = {};
  let lastRead = 0, main = false;
  for (const d of dates) {
    const f = await part(errors, `process-flow ${d}`, () => reader.file('pact-reports', `${d}/process-flow.csv`));
    if (!f) { found[d] = null; continue; }
    const p = core.docsFromProcessFlow(f.body.toString('utf8'));
    if (!p.ok) { errors[`process-flow ${d}`] = 'file has no JOB column'; found[d] = null; continue; }
    list.push(p.docs); found[d] = f.modified || 'yes';
    const t = Date.parse(f.modified || ''); if (t > lastRead) lastRead = t;
    if (d === date) main = true;
  }
  return { docs: main ? core.mergeDocs(list) : null, found, lastRead: lastRead || null };
}

/** The Dashboard's own posting queues (all rows: needed to know every voucher it ever made). */
async function readQueues(reader, errors) {
  const sel = 'select=ref,status,pact_doc,job_name,batch,production_date,created_at,finished_at,updated_at';
  const q = {};
  q.wip = await part(errors, 'wip queue', () => reader.rest(`wip_pact_queue?${sel}`));
  q.fg = await part(errors, 'fg queue', () => reader.rest(`fg_pact_queue?${sel}`));
  q.sp = await part(errors, 'sp queue', () => reader.rest(`sp_pact_queue?${sel}`));
  const si = await part(errors, 'stock issue jobs', () => reader.rest('stock_issue_jobs?select=id,status,result,job_name,issue_date,created_at,updated_at'));
  q.issue = si && si.map((r) => ({
    ref: `PMR-ISSUE-${r.id}`, status: r.status, pact_doc: (r.result && r.result.voucherNo) || null, job_name: r.job_name, batch: 1,
    production_date: r.issue_date, created_at: r.created_at, finished_at: r.updated_at, updated_at: r.updated_at,
  }));
  // Stock Inward: vouchers the SI robot recorded, and the ids of the Dashboard's bills (the bill upload writes the id into PACT)
  q.si = await part(errors, 'stock inward queue', () => reader.rest('si_pact_queue?select=ref,status,pact_doc,created_at,finished_at,updated_at'));
  const bills = await part(errors, 'bills', () => reader.rest('bills?select=id'));
  q.billIds = bills && new Set(bills.map((b) => +b.id));
  return q;
}

/** First-seen times and voucher dates the sync itself keeps for WIP and FG receipts. */
async function readSeen(reader, date, errors) {
  const out = { wip: null, fg: null };
  for (const [k, t] of [['wip', 'pact_wip_receipts'], ['fg', 'pact_fg_receipts']]) {
    const rows = await part(errors, t, () => reader.rest(`${t}?select=entries&last_doc_date=gte.${core.addDays(date, -1)}`));
    if (!rows) continue;
    const seen = {}, docDate = {};
    for (const r of rows) for (const e of r.entries || []) { if (e.doc) { seen[e.doc] = e.seen || null; docDate[e.doc] = e.date || null; } }
    out[k] = { seen, docDate };
  }
  return out;
}

/** Print jobs of the screens, with the number of labels read from each job's own file. */
async function readPrints(reader, w, errors, withLabels) {
  const sel = 'select=id,device_id,kind,ref,entry_id,size,file_path,copies,status,note,attempts,created_at,printed_at';
  const a = new Date(w.start).toISOString(), b = new Date(w.end).toISOString();
  const rows = await part(errors, 'print jobs', async () => {
    const made = await reader.rest(`print_requests?${sel}&created_at=gte.${a}&created_at=lt.${b}`);
    const printed = await reader.rest(`print_requests?${sel}&printed_at=gte.${a}&printed_at=lt.${b}`);
    const seen = new Set();
    return made.concat(printed).filter((r) => (seen.has(r.id) ? false : seen.add(r.id)));
  });
  if (rows && withLabels) for (const r of rows) {
    r.labels = null;
    if (/-SLIP$/i.test(r.ref || '')) continue;
    const f = await part({}, 'file', () => reader.file('fg-robot', r.file_path));
    if (f) { const c = core.countLabels(f.body); if (c.tspl) r.labels = c.labels * Math.max(1, +r.copies || 1); }
  }
  return rows;
}

/** Small picture of the things that change during the day, taken at the window start. */
async function readPrintState(reader, date, errors) {
  const since = `${core.addDays(date, -7)}T00:00:00Z`;
  const rows = await part(errors, 'print jobs (state)', () => reader.rest(`print_requests?select=id,status,printed_at&created_at=gte.${since}`));
  const counters = await part(errors, 'fg print counters', () => reader.rest(`fg_print_jobs?select=ref,reprints&updated_at=gte.${since}`));
  return {
    rows: rows && Object.fromEntries(rows.map((r) => [r.id, { status: r.status, printed_at: r.printed_at }])),
    counters: counters && Object.fromEntries(counters.map((r) => [r.ref, r.reprints || 0])),
  };
}

/**
 * For the daily usage message: every print job of the screens since `historyDays` before the window (to know
 * if a slip or sticker had already printed once), and the number of label rows inside each sticker file that
 * printed in the window. A file that cannot be read leaves `labels` null: shown as not countable, never as 0.
 */
async function readPrintUsage(reader, w, cfg, errors) {
  const since = new Date(w.start - (cfg.printHistoryDays || 30) * 86400000).toISOString();
  const rows = await part(errors, 'print jobs', () => reader.rest(`print_requests?select=id,device_id,ref,size,file_path,copies,status,created_at,printed_at&created_at=gte.${since}`));
  if (!rows) return null;
  for (const r of rows) {
    r.labels = null;
    if (r.status !== 'printed' || !core.inWin(r.printed_at, w) || core.printKind(r.ref, cfg).type !== 'sticker') continue;
    const f = await part({}, 'file', () => reader.file('fg-robot', r.file_path, cfg.fileTimeoutMs || 120000));
    if (f) { const c = core.countLabels(f.body); if (c.tspl) r.labels = c.labels * Math.max(1, +r.copies || 1); }
  }
  return rows;
}

async function readDevices(reader, errors) {
  return part(errors, 'screens', () => reader.rest('print_devices?select=id,name,kind,app_version,last_seen,active'));
}

module.exports = { loadEnv, makeReader, readPact, readQueues, readSeen, readPrints, readPrintState, readPrintUsage, readDevices };
