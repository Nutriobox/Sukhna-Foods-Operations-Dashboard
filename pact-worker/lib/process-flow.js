// Pure helpers for the PACT "Process Flow Report" (report id 10247).
// No I/O here: turns the report's row data into one row per (Job, Batch, Production Date).
//
// Rules per (Job, Batch, Production Date):
//   issued   (owner 2026-12-02): "Issue To Production" = Yes when ANY line carries an Issue No
//            (SIP-... store issue). Opens the batch for WIP challans on the WIP page.
//   produced (owner 2026-12-05): ANY line carries an RMIssueNo (ITP-... Stock Production).
//            Only the green / red colour of the jobs list follows this ("Only the green colour").

const MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
const pad = (n) => String(n).padStart(2, '0');

// PACT dates come as "28/11/2026", "02/Dec/2026", "2026-11-28[T..]" or "/Date(ms)/".
function parseDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return isNaN(v) ? null : `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  const s = String(v).trim();
  let m = s.match(/^\/Date\((-?\d+)/);
  if (m) { const d = new Date(Number(m[1]) + 5.5 * 3600e3); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[\/\-. ]([A-Za-z]{3})[A-Za-z]*[\/\-. ](\d{4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(m[1])}`;
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);            // dd/mm/yyyy (India)
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return null;
}

// Column lookup that tolerates PACT's display names vs. field names ("Batch Allocation",
// "BatchAllocation", "batch_allocation" ...).
const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
const COLS = {
  job: ['job', 'jobname', 'jobno'],
  date: ['productiondate', 'proddate'],
  batch: ['batchallocation', 'batch'],
  issue: ['issueno', 'issuenumber'],
  rmissue: ['rmissueno', 'rmissuenumber'],
};
function picker(sample) {
  const keys = Object.keys(sample || {});
  const byNorm = new Map(keys.map((k) => [norm(k), k]));
  const out = {};
  for (const [f, names] of Object.entries(COLS)) out[f] = names.map((n) => byNorm.get(n)).find(Boolean) || null;
  return out;
}

// Live RPT022 shape (seen 2026-12-03): { Tables:[[row...]], Columns:[[guid...]] } where every row
// key is a GUID ("C2d5a5a8...") and "<guid>Ver" helper columns sit next to link columns. Column
// ORDER matches the report / Excel export, so name them by position (Ver columns skipped).
const PFR_COLS = ['JOB', 'Production Date', 'Batch Allocation', 'Product Code', 'Product Name', 'Warehouse',
  'Request No', 'Request Unit', 'Request Qty', 'Issue No', 'Issue Units', 'Issue Qty',
  'Receipt No', 'Receipt Units', 'Receipt Qty', 'RMIssueNo'];
function fromTables(payload) {
  const cols = payload && Array.isArray(payload.Columns) && Array.isArray(payload.Columns[0]) ? payload.Columns[0] : null;
  const rows = payload && Array.isArray(payload.Tables) && Array.isArray(payload.Tables[0]) ? payload.Tables[0] : null;
  if (!cols || !rows) return null;
  const real = cols.filter((c) => !/Ver$/.test(c));
  if (real.length < PFR_COLS.length) return null;
  const out = rows.map((r) => {
    const o = {};
    PFR_COLS.forEach((name, i) => { o[name] = r[real[i]]; });
    return o;
  });
  // Sanity check: Issue No values must look like store issues (SIP-...) or be empty.
  const bad = out.slice(0, 200).filter((o) => o['Issue No'] && !/^SIP-/i.test(String(o['Issue No']))).length;
  if (bad) throw new Error('Process Flow column order changed: "Issue No" column holds non-SIP values');
  // Same for RMIssueNo (raw column 16, seen 2026-12-05): Stock Production numbers ITP-... or empty.
  const badRm = out.slice(0, 400).filter((o) => o.RMIssueNo && !/^ITP-/i.test(String(o.RMIssueNo))).length;
  if (badRm) throw new Error('Process Flow column order changed: "RMIssueNo" column holds non-ITP values');
  return out;
}

// Find the row array inside a ReportDataSet response (shape not fixed: Table / Data / nested).
function findRows(payload) {
  const t = fromTables(payload);
  if (t) return t;
  let best = null;
  const visit = (x, depth) => {
    if (depth > 5 || x === null || typeof x !== 'object') return;
    if (Array.isArray(x)) {
      if (x.length && typeof x[0] === 'object' && !Array.isArray(x[0])) {
        const p = picker(x[0]);
        if (p.job && p.batch && (!best || x.length > best.length)) best = x;
      }
      x.slice(0, 3).forEach((y) => visit(y, depth + 1));
      return;
    }
    for (const v of Object.values(x)) {
      if (typeof v === 'string' && /^[\[{]/.test(v.trim())) { try { visit(JSON.parse(v), depth + 1); } catch {} }
      else visit(v, depth + 1);
    }
  };
  visit(payload, 0);
  return best || [];
}

// rows -> [{ job_name, batch, production_date, issued, lines }], filtered to [fromIso, toIso].
function aggregate(rows, { fromIso = null, toIso = null } = {}) {
  if (!rows.length) return [];
  const p = picker(rows[0]);
  if (!p.job || !p.batch || !p.date) throw new Error('Process Flow rows missing JOB / Batch Allocation / Production Date columns: ' + Object.keys(rows[0]).join(','));
  const groups = new Map();
  for (const r of rows) {
    const job = String(r[p.job] || '').trim();
    if (!job || /^(sub\s*total|report\s*total)/i.test(job)) continue;
    const date = parseDate(r[p.date]);
    if (!date) continue;
    if (fromIso && date < fromIso) continue;
    if (toIso && date > toIso) continue;
    const batch = String(r[p.batch] || '').trim() || 'Batch 1';
    const key = `${job}\u0001${batch}\u0001${date}`;
    let g = groups.get(key);
    if (!g) { g = { job_name: job, batch, production_date: date, issued: false, produced: false, lines: 0 }; groups.set(key, g); }
    g.lines++;
    if (p.issue && String(r[p.issue] || '').trim()) g.issued = true;              // store issue (SIP-...)
    if (p.rmissue && String(r[p.rmissue] || '').trim()) g.produced = true;        // Stock Production (ITP-...)
  }
  return [...groups.values()].sort((a, b) =>
    a.production_date < b.production_date ? 1 : a.production_date > b.production_date ? -1
      : a.job_name.localeCompare(b.job_name) || a.batch.localeCompare(b.batch, undefined, { numeric: true }));
}

// IST calendar day (the plant's day), offset by `days`.
function istDay(days = 0, now = Date.now()) {
  const d = new Date(now + 5.5 * 3600e3 + days * 86400e3);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

module.exports = { parseDate, findRows, aggregate, istDay, picker };
