// Pure helpers for the PACT BI reports the read-only sync reads (no I/O here).
//
//   process_flow  10247 Process Flow Report                    -> jobs list (lib/process-flow.js)
//   wip           10207 List of Receipt From Production - WIP  -> Punched WIP per job + batch
//   fg            10208 List of FG Receipt From Productions     -> Punched FG per job + batch
//
// A report's row data arrives as POST Report/ReportDataSet (QueryCode RPT022, p2 = report id)
// shaped { Tables:[[row...]], Columns:[[guid...]] }. Row keys are GUIDs, with "<guid>Ver" helper
// columns next to link columns. Column ORDER matches the report screen, so columns are named by
// position (Ver columns skipped). Order captured from the live reports on 2026-12-03.

const PF = require('./process-flow');

const REPORTS = {
  process_flow: { id: '10247', title: 'Process Flow Report' },
  wip: {
    id: '10207', title: 'List of Receipt From Production - WIP', docPrefix: /^RFP-/i,
    cols: ['Doc No', 'Doc Date', 'Location', 'Batch Allocation', 'Stages', 'Production Order',
      'Product Code', 'Product Name', 'Units', 'Qty'],
  },
  fg: {
    id: '10208', title: 'List of FG Receipt From Productions', docPrefix: /^FGRN-/i,
    cols: ['Doc No', 'Doc Date', 'Batch Allocation', 'Product Code', 'Product Name', 'Units', 'Qty',
      'BOM Yield', 'Yield Diff', 'UnitPrice', 'Value', 'Stages', 'Production Order'],
  },
};

// { Tables, Columns } -> [{ <col name>: value }] using the column order of `names`.
function byOrder(payload, names) {
  const cols = payload && Array.isArray(payload.Columns) && Array.isArray(payload.Columns[0]) ? payload.Columns[0] : null;
  const rows = payload && Array.isArray(payload.Tables) && Array.isArray(payload.Tables[0]) ? payload.Tables[0] : null;
  if (!cols || !rows) throw new Error('report response has no Tables/Columns');
  const real = cols.filter((c) => !/Ver$/.test(c));
  if (rows.length && real.length < names.length) throw new Error(`report has ${real.length} columns, expected at least ${names.length}`);
  return rows.map((r) => {
    const o = {};
    names.forEach((n, i) => { o[n] = r[real[i]]; });
    return o;
  });
}

// "Batch 2" -> 2, "Batch - 3" -> 3; anything without a number -> null.
function batchNo(v) {
  const m = String(v == null ? '' : v).match(/(\d+)/);
  const n = m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 500 ? n : null;
}

// Time of day from a PACT date value, "HH:MM" (IST), or null when PACT gives only a date
// (midnight). Handles "2026-12-04T10:23:00", "/Date(ms)/" and "04/12/2026 10:23".
function docTime(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  let hh = null, mm = null;
  let m = s.match(/^\/Date\((-?\d+)/);
  if (m) { const d = new Date(Number(m[1]) + 5.5 * 3600e3); hh = d.getUTCHours(); mm = d.getUTCMinutes(); }
  else if ((m = s.match(/^\d{4}-\d{2}-\d{2}[T ](\d{2}):(\d{2})/))) { hh = Number(m[1]); mm = Number(m[2]); }
  else if ((m = s.match(/^\d{1,2}[\/\-. ][^ ]+[\/\-. ]\d{4}[ T]+(\d{1,2}):(\d{2})/))) { hh = Number(m[1]); mm = Number(m[2]); }
  if (hh === null || (hh === 0 && mm === 0)) return null;
  return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}

// Receipt lines -> one row per (job, batch[, stage], product) with qty summed and every voucher
// kept in `entries` (oldest first). Lines outside [fromIso, toIso] are dropped.
// kind: 'wip' | 'fg'. Throws if the column order looks wrong (Doc No not RFP-/FGRN-, Qty not a number).
function aggregateReceipts(lines, kind, { fromIso = null, toIso = null } = {}) {
  const spec = REPORTS[kind];
  if (!spec || !spec.cols) throw new Error('unknown receipt report: ' + kind);
  const sample = lines.slice(0, 200);
  const badDoc = sample.filter((l) => l['Doc No'] && !spec.docPrefix.test(String(l['Doc No']))).length;
  if (badDoc) throw new Error(`${kind} report column order changed: "Doc No" holds non-${spec.docPrefix.source.replace(/[\^\\]/g, '')} values`);
  const badQty = sample.filter((l) => l['Doc No'] && !Number.isFinite(Number(l.Qty))).length;
  if (badQty) throw new Error(`${kind} report column order changed: "Qty" is not numeric`);

  const groups = new Map();
  let skipped = 0;
  for (const l of lines) {
    const doc = String(l['Doc No'] || '').trim();
    const job = String(l['Production Order'] || '').trim();
    const code = String(l['Product Code'] || '').trim();
    const batch = batchNo(l['Batch Allocation']);
    const date = PF.parseDate(l['Doc Date']);
    const qty = Number(l.Qty);
    if (!doc || !job || !code || !batch || !date || !Number.isFinite(qty)) { skipped++; continue; }
    if (fromIso && date < fromIso) continue;
    if (toIso && date > toIso) continue;
    const stage = kind === 'wip' ? (String(l.Stages || '').trim() || 'Stage 1') : null;
    const key = [job, batch, stage, code].join('\u0001');
    let g = groups.get(key);
    if (!g) {
      g = { job_name: job, batch_no: batch, product_code: code, product_name: String(l['Product Name'] || '').trim() || null, qty: 0, docs: 0, last_doc_date: null, entries: [] };
      if (kind === 'wip') g.stage = stage;
      groups.set(key, g);
    }
    g.qty += qty;
    const time = docTime(l['Doc Date']);
    g.entries.push(time ? { doc, date, qty, time } : { doc, date, qty });
  }
  const out = [...groups.values()].map((g) => {
    g.entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.doc.localeCompare(b.doc, undefined, { numeric: true })));
    g.docs = g.entries.length;
    g.qty = Math.round(g.qty * 1000) / 1000;
    g.last_doc_date = g.entries[g.entries.length - 1].date;
    return g;
  });
  return { rows: out, lines: lines.length, skipped };
}

// Parse one report response into rows for its cache table.
function parseReport(kind, payload, range) {
  if (kind === 'process_flow') {
    const raw = PF.findRows(payload);
    if (!raw.length) throw new Error('Process Flow response had no JOB / Batch Allocation rows (columns changed?)');
    return { rows: PF.aggregate(raw, range), lines: raw.length, skipped: 0 };
  }
  return aggregateReceipts(byOrder(payload, REPORTS[kind].cols), kind, range);
}

// Full report lines -> one CSV text per production date inside [fromIso, toIso] (opens in Excel).
// Header = the report's columns in order; dates as dd/mm/yyyy; UTF-8 BOM so Excel keeps symbols.
function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) { const d = PF.parseDate(s); if (d) { const [y, m, dd] = d.split('-'); s = `${dd}/${m}/${y}`; } }
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function dateCsvs(lines, fromIso, toIso) {
  if (!lines || !lines.length) return {};
  const cols = Object.keys(lines[0]);
  const p = PF.picker(lines[0]);
  if (!p.date) throw new Error('report lines have no Production Date column');
  const byDate = {};
  for (const l of lines) {
    const d = PF.parseDate(l[p.date]);
    if (!d || (fromIso && d < fromIso) || (toIso && d > toIso)) continue;
    (byDate[d] = byDate[d] || []).push(cols.map((c) => csvCell(l[c])).join(','));
  }
  const out = {};
  for (const [d, rows] of Object.entries(byDate)) out[d] = '\ufeff' + cols.map(csvCell).join(',') + '\r\n' + rows.join('\r\n') + '\r\n';
  return out;
}

module.exports = { REPORTS, byOrder, batchNo, aggregateReceipts, parseReport, dateCsvs, docTime };
