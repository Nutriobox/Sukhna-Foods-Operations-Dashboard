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
  // Dry-store balance (owner 2026-12-08, Material Return to Store tab):
  code: ['productcode', 'itemcode'],
  name: ['productname', 'itemname'],
  warehouse: ['warehouse'],
  issueqty: ['issueqty'],
  issueunit: ['issueunits', 'issueunit'],
  rmqty: ['rmqty'],
  rmunit: ['rmunits', 'rmunit'],
  pmissue: ['pmissueno'],
  pmqty: ['pmqty'],
  pmunit: ['pmunit', 'pmunits'],
  excessno: ['excessno'],
  excessqty: ['excessqty'],
  excessunit: ['excessunit', 'excessunits'],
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
// The live report grew to 36 columns (seen 2026-12-08); the first 16 are unchanged.
const PFR_COLS = ['JOB', 'Production Date', 'Batch Allocation', 'Product Code', 'Product Name', 'Warehouse',
  'Request No', 'Request Unit', 'Request Qty', 'Issue No', 'Issue Units', 'Issue Qty',
  'Receipt No', 'Receipt Units', 'Receipt Qty', 'RMIssueNo',
  'RM Units', 'RM Qty', 'WIP No', 'WIP Unit', 'WIP Qty', 'PMIssue No', 'PM Unit', 'PM Qty',
  'FG No', 'FG Units', 'FG Qty', 'Excess No', 'Excess Unit', 'Excess Qty',
  'Secondary No', 'Secondary Unit', 'SecondryQty', 'Scrap No', 'Scrap Unit', 'Scrap Qty'];
const PFR_MIN_COLS = 16;
function fromTables(payload) {
  const cols = payload && Array.isArray(payload.Columns) && Array.isArray(payload.Columns[0]) ? payload.Columns[0] : null;
  const rows = payload && Array.isArray(payload.Tables) && Array.isArray(payload.Tables[0]) ? payload.Tables[0] : null;
  if (!cols || !rows) return null;
  const real = cols.filter((c) => !/Ver$/.test(c));
  if (real.length < PFR_MIN_COLS) return null;
  const names = PFR_COLS.slice(0, real.length);
  const out = rows.map((r) => {
    const o = {};
    names.forEach((name, i) => { o[name] = r[real[i]]; });
    return o;
  });
  // Sanity check: Issue No values must look like store issues (SIP-...) or be empty.
  const bad = out.slice(0, 200).filter((o) => o['Issue No'] && !/^SIP-/i.test(String(o['Issue No']))).length;
  if (bad) throw new Error('Process Flow column order changed: "Issue No" column holds non-SIP values');
  // Same for RMIssueNo (raw column 16, seen 2026-12-05): Stock Production numbers ITP-... or empty.
  const badRm = out.slice(0, 400).filter((o) => o.RMIssueNo && !/^ITP-/i.test(String(o.RMIssueNo))).length;
  if (badRm) throw new Error('Process Flow column order changed: "RMIssueNo" column holds non-ITP values');
  // PM Issue (column 22, seen 2026-12-08): packing issues ISP... or empty. Mark the columns
  // past 16 unusable rather than failing the jobs list if PACT moves them again.
  if (names.length >= 24) {
    const badPm = out.slice(0, 2000).filter((o) => o['PMIssue No'] && !/^ISP/i.test(String(o['PMIssue No']))).length;
    if (badPm) out.forEach((o) => Object.defineProperty(o, '__extra_bad', { value: true }));   // not a CSV column
  }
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

// ---- Dry Store balance to return (owner 2026-12-08, Material Return to Store tab) --------------
// Per (Job, Product) for items issued from the Dry Store, over ALL batches of the job: PACT often
// books one store issue for several batches against a single batch (seen live 2026-12-08: Batch 8
// issued 7 batches' worth, Batches 9 and 10 used with no issue), so a per-batch balance is wrong.
//   issued  = sum Issue Qty (store issues SIP-...)
//   used    = sum RM Qty (Stock Production ITP-..., one line per lot)
//   excess  = sum Excess Qty (already returned as excess)
//   balance = issued - used - excess
// status: not_produced (some batch of the job has no Stock Production posted yet: owner "After
//   Stock Production"), to_return (balance > 0), over_used (balance < 0), settled, unit_mismatch,
//   no_issue (used but never issued on this job: seen live on "Created by AI - ..." jobs whose
//   store issue sits on the twin job; not counted as over-used).
// Packing items (labels, containers, roll film: PACT books their use across batches) are left
// out entirely (owner: "Hide packing items"): any item with PM usage in the report, a PM code,
// or a packing word in its name.
const PACKING_NAME = /packag|packing|label|sticker|carton|container|\bbox(es)?\b|\bfilm\b|pouch|\btape\b|\blids?\b|wrapper|\btrays?\b|\bfoil\b|sleeve|\bjars?\b|bottle|corrugat|shrink/i;
const EPS = 0.0005;
const r3 = (n) => Math.round(n * 1000) / 1000;
function num(v) {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}
const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());
// "Gms" / "gm" / "GRAMS" -> same unit; "Pkt" / "Pkts" / "Packet" -> same unit.
const UNIT_ALIAS = { g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g', gr: 'g', grm: 'g', grms: 'g',
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilogram: 'kg', kilograms: 'kg',
  ml: 'ml', mls: 'ml', l: 'l', lt: 'l', ltr: 'l', ltrs: 'l', litre: 'l', liter: 'l', litres: 'l',
  no: 'nos', nos: 'nos', pc: 'nos', pcs: 'nos', piece: 'nos', pieces: 'nos', unit: 'nos', units: 'nos',
  pkt: 'pkt', pkts: 'pkt', packet: 'pkt', packets: 'pkt', pack: 'pkt', packs: 'pkt' };
const unitKey = (u) => { const k = txt(u).toLowerCase().replace(/[^a-z]/g, ''); return UNIT_ALIAS[k] || k; };

function dryStoreBalances(rows, { fromIso = null, toIso = null } = {}) {
  if (!rows || !rows.length) return [];
  if (rows[0].__extra_bad) throw new Error('Process Flow columns after RMIssueNo moved ("PMIssue No" holds non-ISP values)');
  const p = picker(rows[0]);
  const need = ['job', 'batch', 'date', 'code', 'warehouse', 'issueqty', 'rmqty', 'pmqty'];
  const miss = need.filter((k) => !p[k]);
  if (miss.length) throw new Error('Process Flow rows have no ' + miss.join(' / ') + ' column (needs the 36-column report)');

  // Packing items: decided over the whole report (their PM use is booked against other batches).
  const packing = new Set();
  for (const r of rows) {
    const code = txt(r[p.code]);
    if (!code) continue;
    if ((p.pmissue && txt(r[p.pmissue])) || num(r[p.pmqty]) || /^PM/i.test(code) || PACKING_NAME.test(txt(r[p.name]))) packing.add(code);
  }

  const jobs = new Map();     // job -> { first, last, batches: Map(batch|date -> produced) }
  const groups = new Map();
  for (const r of rows) {
    const job = txt(r[p.job]);
    if (!job || /^(sub\s*total|report\s*total)/i.test(job)) continue;
    const date = parseDate(r[p.date]);
    if (!date) continue;
    if (fromIso && date < fromIso) continue;
    if (toIso && date > toIso) continue;
    const batch = txt(r[p.batch]) || 'Batch 1';
    let J = jobs.get(job);
    if (!J) { J = { first: date, last: date, batches: new Map() }; jobs.set(job, J); }
    if (date < J.first) J.first = date;
    if (date > J.last) J.last = date;
    const bk = `${batch}\u0001${date}`;
    if (!J.batches.has(bk)) J.batches.set(bk, false);
    if (p.rmissue && txt(r[p.rmissue])) J.batches.set(bk, true);
    const code = txt(r[p.code]);
    if (!code || packing.has(code)) continue;
    const key = `${job}\u0001${code}`;
    let g = groups.get(key);
    if (!g) {
      g = { job_name: job, product_code: code, product_name: txt(r[p.name]) || null, units: null,
        issued: 0, used: 0, excess: 0, dry: false, issue_nos: [], production_nos: [], excess_nos: [], units_seen: new Set() };
      groups.set(key, g);
    }
    if (!g.product_name && txt(r[p.name])) g.product_name = txt(r[p.name]);
    if (/dry\s*store/i.test(txt(r[p.warehouse]))) g.dry = true;
    const iq = num(r[p.issueqty]);
    if (iq) {
      g.issued += iq;
      const u = p.issueunit && txt(r[p.issueunit]);
      if (u) { g.units = g.units || u; g.units_seen.add(unitKey(u)); }
    }
    const issueNo = p.issue && txt(r[p.issue]);
    if (issueNo && !g.issue_nos.includes(issueNo)) g.issue_nos.push(issueNo);
    const rq = num(r[p.rmqty]);
    if (rq) {
      g.used += rq;
      const u = p.rmunit && txt(r[p.rmunit]);
      if (u) { g.units = g.units || u; g.units_seen.add(unitKey(u)); }
    }
    const itp = p.rmissue && txt(r[p.rmissue]);
    if (itp && rq && !g.production_nos.includes(itp)) g.production_nos.push(itp);
    const eq = num(r[p.excessqty]);
    if (eq) {
      g.excess += eq;
      const u = p.excessunit && txt(r[p.excessunit]);
      if (u) g.units_seen.add(unitKey(u));
    }
    const exNo = p.excessno && txt(r[p.excessno]);
    if (exNo && !g.excess_nos.includes(exNo)) g.excess_nos.push(exNo);
  }

  const out = [];
  for (const g of groups.values()) {
    if (!g.dry) continue;                         // only items that came from the Dry Store
    const J = jobs.get(g.job_name);
    const batches = J.batches.size;
    const done = [...J.batches.values()].filter(Boolean).length;
    const produced = batches > 0 && done === batches;
    const balance = r3(g.issued - g.used - g.excess);
    let status;
    if (!produced) status = 'not_produced';
    else if (g.units_seen.size > 1) status = 'unit_mismatch';
    else if (!g.issued && g.used) status = 'no_issue';
    else if (balance > EPS) status = 'to_return';
    else if (balance < -EPS) status = 'over_used';
    else status = 'settled';
    out.push({
      job_name: g.job_name, production_date: J.first, last_production_date: J.last,
      batches, batches_produced: done, produced,
      product_code: g.product_code, product_name: g.product_name, units: g.units,
      issued: r3(g.issued), used: r3(g.used), excess: r3(g.excess), balance, status,
      issue_nos: g.issue_nos, production_nos: g.production_nos, excess_nos: g.excess_nos,
    });
  }
  return out.sort((a, b) =>
    a.production_date < b.production_date ? 1 : a.production_date > b.production_date ? -1
      : a.job_name.localeCompare(b.job_name) || a.product_code.localeCompare(b.product_code));
}

// IST calendar day (the plant's day), offset by `days`.
function istDay(days = 0, now = Date.now()) {
  const d = new Date(now + 5.5 * 3600e3 + days * 86400e3);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

module.exports = { parseDate, findRows, aggregate, dryStoreBalances, istDay, picker, PFR_COLS };
