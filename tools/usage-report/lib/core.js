'use strict';
/**
 * Sukhna daily usage report: pure logic only (no network, no files).
 * Everything here works on plain data handed in by lib/source.js, so it can be tested with
 * made-up data and can never touch the live system.
 */

// ---------- time (Asia/Kolkata is a fixed +05:30, no daylight saving) ----------
const pad = (n) => String(n).padStart(2, '0');

/** "06:00" -> minutes after midnight; throws on a bad value so a typo in the config is seen at once. */
function hm(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m || +m[1] > 24 || +m[2] > 59) throw new Error(`bad time "${s}" (use HH:MM)`);
  return +m[1] * 60 + +m[2];
}
/** Local calendar date (YYYY-MM-DD) of an instant, in the configured zone. */
function localDate(ms, offsetMin) {
  const d = new Date(ms + offsetMin * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function localClock(ms, offsetMin) {
  const d = new Date(ms + offsetMin * 60000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
/** Instant (ms) of a local date + minutes after midnight. */
function atLocal(date, minutes, offsetMin) {
  const [y, mo, d] = date.split('-').map(Number);
  return Date.UTC(y, mo - 1, d) + (minutes - offsetMin) * 60000;
}
/** The reporting window of one local date: start inclusive, end exclusive. */
function windowOf(date, cfg) {
  const off = cfg.timezoneOffsetMinutes;
  const start = atLocal(date, hm(cfg.windowStart), off);
  // an end at or before the start means "the next day" (04:00 - 04:00 = 24 hours); the same for a send time before the end
  let end = atLocal(date, hm(cfg.windowEnd), off);
  if (end <= start) end += 86400000;
  let sendAt = atLocal(date, hm(cfg.sendAt), off);
  if (sendAt < end) sendAt += 86400000;
  if (sendAt < end) throw new Error('sendAt must not be before windowEnd');
  return { date, start, end, sendAt };
}
const inWin = (iso, w) => { const t = Date.parse(iso || ''); return Number.isFinite(t) && t >= w.start && t < w.end; };
function addDays(date, n) {
  const [y, mo, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
function prettyDate(date) {
  const [y, mo, d] = date.split('-').map(Number);
  return `${pad(d)}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][mo - 1]}-${y}`;
}
function clock12(minutes) {
  const h = Math.floor(minutes / 60) % 24, m = minutes % 60;
  return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
}

// ---------- CSV (RFC 4180: quoted cells may hold commas, quotes and new lines) ----------
function parseCsv(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ---------- vouchers ----------
/** The four modules of the report and where PACT's Process Flow report lists their vouchers. */
const MODULES = [
  { key: 'issue', label: 'Material Issue', columns: ['Issue No', 'PMIssue No'], prefixes: ['SIP', 'ISP2'] },
  { key: 'wip', label: 'WIP', columns: ['WIP No'], prefixes: ['RFP'] },
  { key: 'fg', label: 'Primary (FG)', columns: ['FG No'], prefixes: ['FGRN'] },
  { key: 'sp', label: 'Secondary', columns: ['Secondary No'], prefixes: ['SSP'] },
];
const DOC_RE = /([A-Z][A-Z0-9]{1,5})-(\d{2}-\d{2})\/(\d+)/g;
/** Voucher number without its prefix: "RFP-26-27/11780" and "26-27/11780" -> "26-27/11780". */
function docKey(v) {
  const m = /(\d{2}-\d{2})\/(\d+)/.exec(String(v || ''));
  return m ? `${m[1]}/${+m[2]}` : null;
}
const normJob = (s) => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase();
const batchNo = (s) => { const m = /(\d+)/.exec(String(s == null ? '' : s)); return m ? +m[1] : 0; };

/**
 * Process Flow CSV -> { issue: { "SIP-26-27/5458": { doc, where: ["JOB|1", ...] } }, wip: {...}, fg: {...}, sp: {...} }.
 * A cell can hold several numbers ("SIP-26-27/5458, SIP-26-27/5460") and one voucher can sit on many lines:
 * every voucher is kept once.
 */
function docsFromProcessFlow(text) {
  const rows = parseCsv(text);
  const head = (rows.shift() || []).map((h) => h.trim());
  const out = { issue: {}, wip: {}, fg: {}, sp: {} };
  const jobI = head.indexOf('JOB'), batchI = head.indexOf('Batch Allocation');
  if (jobI < 0) return { docs: out, ok: false };
  for (const mod of MODULES) {
    const cols = mod.columns.map((c) => head.indexOf(c)).filter((i) => i >= 0);
    for (const r of rows) for (const ci of cols) {
      const cell = r[ci] || '';
      if (!cell) continue;
      DOC_RE.lastIndex = 0; let m;
      while ((m = DOC_RE.exec(cell))) {
        if (!mod.prefixes.includes(m[1])) continue;
        const doc = `${m[1]}-${m[2]}/${+m[3]}`;
        const e = out[mod.key][doc] || (out[mod.key][doc] = { doc, where: [] });
        const w = `${normJob(r[jobI])}|${batchNo(r[batchI])}`;
        if (!e.where.includes(w)) e.where.push(w);
      }
    }
  }
  return { docs: out, ok: true };
}
/** Several days' vouchers into one list (a voucher can show on two production dates). */
function mergeDocs(list) {
  const out = { issue: {}, wip: {}, fg: {}, sp: {} };
  for (const d of list) for (const k of Object.keys(out)) for (const [doc, e] of Object.entries(d[k] || {})) {
    const t = out[k][doc] || (out[k][doc] = { doc, where: [] });
    for (const w of e.where) if (!t.where.includes(w)) t.where.push(w);
  }
  return out;
}

// ---------- transactions: Dashboard / PACT / Unknown ----------
/**
 * One module's count for the window.
 *   queue      rows of the Dashboard's own posting queue for this module (every row it ever made):
 *              { ref, status, pact_doc, job_name, batch, created_at, finished_at }
 *   now        vouchers PACT lists now            { doc: { doc, where } }   | null when PACT data is not usable
 *   before     vouchers PACT listed at window start (the snapshot)           | null when there is no snapshot
 *   seen       optional { doc: firstSeenIso } (the sync's own "first seen" time), used when `before` is missing
 * Rules (owner: unverified = Unknown, never PACT; nothing counted twice):
 *   Dashboard = a queue row marked done inside the window (counted once per voucher number).
 *   PACT      = a voucher that appeared in PACT inside the window and that no queue row ever claimed,
 *               on a job + batch where the Dashboard has no failed / number-less attempt.
 *   Unknown   = such a voucher where the Dashboard DID try that job + batch without recording a number
 *               (the robot may have saved it, or a person typed it: it cannot be told apart).
 */
function classifyModule({ queue, now, before, seen, w, date }) {
  const res = { dashboard: 0, pact: null, unknown: 0, notes: [], dashDocs: [], pactDocs: [], unknownDocs: [], pactBasis: null };
  const claimed = new Set();       // every voucher any queue row ever recorded
  for (const q of queue) { const k = docKey(q.pact_doc); if (k) claimed.add(k); }

  const dashSeen = new Set();
  const numberless = [];           // Dashboard attempts up to the window end that did not record a number
  const oldest = addDays(date, -3);
  for (const q of queue) {
    const k = docKey(q.pact_doc);
    const done = q.status === 'done' || q.status === 'posted';
    const when = q.finished_at || q.updated_at;
    if (done && inWin(when, w)) {
      const id = k || `ref:${q.ref}`;
      if (!dashSeen.has(id)) { dashSeen.add(id); res.dashDocs.push(q.pact_doc || q.ref); }
    }
    if (!k && q.status !== 'cancelled' && Date.parse(q.created_at || '') < w.end && (!q.production_date || q.production_date >= oldest))
      numberless.push({ where: `${normJob(q.job_name)}|${batchNo(q.batch)}`, inWindow: done && inWin(when, w), used: false, ref: q.ref });
  }
  res.dashboard = dashSeen.size;

  if (!now) { res.notes.push('PACT data not available'); return res; }

  let fresh;
  if (before) { fresh = Object.values(now).filter((d) => !before[d.doc]); res.pactBasis = 'snapshot'; }
  else if (seen) { fresh = Object.values(now).filter((d) => inWin(seen[d.doc], w)); res.pactBasis = 'first-seen'; }
  else { res.notes.push('no window-start snapshot'); return res; }

  res.pact = 0;
  for (const d of fresh) {
    if (claimed.has(docKey(d.doc))) continue;                    // the Dashboard's own voucher: never PACT
    const hit = numberless.find((n) => !n.used && d.where.includes(n.where));
    if (hit && hit.inWindow) { hit.used = true; continue; }       // it IS that Dashboard post (already counted above)
    if (hit) { hit.used = true; res.unknown++; res.unknownDocs.push(d.doc); continue; }
    res.pact++; res.pactDocs.push(d.doc);
  }
  return res;
}

// ---------- printing ----------
/** How many labels one TSPL label file prints: the sum of its PRINT commands ("PRINT 3" / "PRINT 1,2"). */
function countLabels(buf) {
  const s = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf || '');
  let labels = 0, cmds = 0, m;
  const re = /(?:^|[\r\n])[ \t]*PRINT[ \t]+(-?\d+)[ \t]*(?:,[ \t]*(\d+))?/g;
  while ((m = re.exec(s))) { cmds++; labels += (Math.abs(+m[1]) || 1) * (m[2] ? +m[2] || 1 : 1); }
  return { tspl: cmds > 0, cmds, labels };
}

/** What a print job is, from its ref. */
function refKind(ref, cfg) {
  const r = String(ref || '');
  for (const p of (cfg && cfg.excludeRefPatterns) || []) if (new RegExp(p, 'i').test(r)) return { type: 'test' };
  let m;
  if (/-SLIP$/i.test(r)) return { type: 'slip' };
  if ((m = /^DASH-(FG|SP)-(\d+)$/.exec(r))) return { type: 'sticker', by: 'entry', module: m[1].toLowerCase(), entry: +m[2] };
  if ((m = /^(FGRN|SSP)-(\d+)$/.exec(r))) return { type: 'sticker', by: 'voucher', module: m[1] === 'FGRN' ? 'fg' : 'sp', no: +m[2] };
  return { type: 'other' };
}

/**
 * Screen printing for the window. Creation source and printing source stay separate:
 * `origin` says who made the transaction, the screen says who printed it.
 *   rows        print_requests rows created or printed in the window, each with `labels` read from its file
 *               (null = the file could not be read, so the job is shown as "not countable", never as 0)
 *   baseRows    { id: { printed_at, status } } from the window-start snapshot | null
 *   queues      { fg: [...], sp: [...] } the Dashboard posting queues (who created it, Submit & Print timing)
 *   reprintCounters / baseCounters   { "DASH-FG-12": n } the dashboard's own reprint counter now / at window start
 */
function classifyPrints({ rows, baseRows, queues, reprintCounters, baseCounters, devices, w, cfg }) {
  const dev = {};
  const slot = (id) => dev[id] || (dev[id] = {
    id, name: ((devices || []).find((d) => d.id === id) || {}).name || `screen ${String(id).slice(0, 8)}`,
    stickers: 0, stickerJobs: 0, requested: 0, failedJobs: 0, cancelledJobs: 0, waitingJobs: 0, slips: 0, otherLabels: 0, unreadable: 0,
  });
  const tot = { submitPrint: 0, reprintDash: 0, reprintPact: 0, submitPrintJobs: 0, reprintDashJobs: 0, reprintPactJobs: 0, tests: 0, extraReprints: 0 };
  const byRef = {};
  const events = [];
  const qByRef = {}, qDocs = { fg: new Set(), sp: new Set() };
  for (const k of ['fg', 'sp']) for (const q of (queues && queues[k]) || []) {
    qByRef[q.ref] = q;
    const dk = docKey(q.pact_doc); if (dk) qDocs[k].add(+dk.split('/')[1]);
  }
  const maxLag = (cfg.submitPrintMaxSeconds || 300) * 1000;
  const seenIds = new Set();

  for (const r of rows) {
    if (seenIds.has(r.id)) continue; seenIds.add(r.id);          // a row handed in twice is still one job
    const kind = refKind(r.ref, cfg);
    if (kind.type === 'test') { tot.tests++; continue; }
    const createdIn = inWin(r.created_at, w), printedIn = r.status === 'printed' && inWin(r.printed_at, w);
    if (!createdIn && !printedIn) continue;
    const s = slot(r.device_id);
    if (r.status === 'failed') s.failedJobs++;
    else if (r.status === 'cancelled') s.cancelledJobs++;
    else if (r.status === 'queued' || r.status === 'sending') s.waitingJobs++;
    if (kind.type === 'slip') { if (printedIn) s.slips++; continue; }
    const labels = r.labels;
    if (labels == null) s.unreadable++; else s.requested += labels;
    if (!printedIn) continue;
    if (kind.type === 'other') { s.otherLabels += labels || 0; s.stickers += labels || 0; s.stickerJobs++; continue; }

    // a sticker job that the screen confirmed inside the window
    let origin, action;
    if (kind.by === 'entry') {
      origin = 'dashboard';
      const q = qByRef[r.ref];
      const printedBefore = !!(baseRows && baseRows[r.id] && baseRows[r.id].status === 'printed');
      const lag = q && q.finished_at ? Date.parse(r.created_at) - Date.parse(q.finished_at) : null;
      action = createdIn && !printedBefore && (lag == null || lag <= maxLag) ? 'submit' : 'reprint';
    } else {
      origin = qDocs[kind.module].has(kind.no) ? 'dashboard' : 'pact';
      action = 'reprint';            // printing by voucher number is only offered as "Reprint"
    }
    s.stickers += labels || 0; s.stickerJobs++;
    const bucket = action === 'submit' ? 'submitPrint' : origin === 'dashboard' ? 'reprintDash' : 'reprintPact';
    tot[bucket] += labels || 0; tot[bucket + 'Jobs']++;
    const b = byRef[r.ref] || (byRef[r.ref] = { reprints: 0, labels: 0, device: r.device_id });
    if (action === 'reprint') b.reprints++;
    b.labels = Math.max(b.labels, labels || 0);
    events.push({ id: r.id, ref: r.ref, screen: s.name, origin, action, labels, printed_at: r.printed_at });
  }

  // A Reprint that re-used the same queue row leaves only its last print behind. The dashboard's own reprint
  // counter says how many there really were; the difference is added as reprints (never as new prints).
  if (reprintCounters) for (const [ref, nowN] of Object.entries(reprintCounters)) {
    const q = qByRef[ref], b = byRef[ref];
    const base = baseCounters ? (baseCounters[ref] || 0) : (q && inWin(q.finished_at, w) ? 0 : null);
    if (base == null || !b) continue;                            // no baseline, or nothing of it printed in the window
    const more = nowN - base - b.reprints;
    if (more > 0) {
      tot.extraReprints += more; tot.reprintDashJobs += more; tot.reprintDash += more * b.labels;
      const s = slot(b.device); s.stickers += more * b.labels; s.stickerJobs += more;
    }
  }
  return { screens: Object.values(dev).sort((a, b) => a.name.localeCompare(b.name)), totals: tot, events };
}

/**
 * Direct PACT printing, from the Windows print log lines a collector saved (pact-print-collector.ps1).
 * Jobs are de-duplicated by PC + Windows record number, so a line uploaded twice or read late counts once.
 */
function classifyPactPrints({ events, heartbeats, w, cfg, nowMs }) {
  const maxAge = (cfg.pactPrintHeartbeatMinutes || 30) * 60000;
  const pcs = Object.entries(heartbeats || {});
  if (!pcs.length) return { available: false, reason: 'PACT print log reader not installed on any PC', jobs: 0, pages: 0, late: 0, ids: [] };
  // each PC must have reported after the window closed (or within maxAge of now), otherwise its jobs may be missing
  const stale = pcs.filter(([, at]) => { const t = Date.parse(at); return !(t >= w.end || nowMs - t <= maxAge); }).map(([pc]) => pc);
  const seen = new Set(); let jobs = 0, pages = 0, late = 0; const ids = []; const bySource = {};
  const match = new RegExp(cfg.pactPrintPrinterPattern || 'TSC', 'i');
  for (const e of events || []) {
    const id = `${e.pc}#${e.record}`;
    if (seen.has(id)) continue; seen.add(id);
    if (!match.test(e.printer || '')) continue;
    const t = Date.parse(e.time || '');
    if (t >= w.start && t < w.end) { jobs += Math.max(1, +e.jobs || 1); pages += Math.max(0, +e.pages || 0); ids.push(id); if (e.source === 'counter') bySource.counter = true; }
    else if (t < w.start) late++;
  }
  if (stale.length) return { available: false, reason: `no fresh print log from ${stale.join(', ')}`, jobs, pages, late, ids: [] };
  return { available: true, verified: !!cfg.pactPrintPagesAreLabels, jobs, pages, late, ids, pcs: pcs.map(([pc]) => pc), fromCounters: !!bySource.counter };
}

// ---------- report text ----------
const pct = (a, b) => (b > 0 ? `${(Math.round((a / b) * 1000) / 10).toFixed(1)}%` : 'n/a');
const NA = 'Unavailable';

/**
 * The WhatsApp message. `r` is the full result object built by run.js; nothing is invented here:
 * a figure that could not be read is written as "Unavailable", never as 0.
 */
function renderReport(r) {
  const L = [];
  const num = (v) => (v == null ? NA : String(v));
  L.push('*SUKHNA DAILY DASHBOARD USAGE REPORT*');
  L.push(`Date: ${prettyDate(r.date)}`);
  L.push(`Reporting Time: ${clock12(hm(r.cfg.windowStart))} - ${clock12(hm(r.cfg.windowEnd))}`);
  L.push('');
  L.push('*TRANSACTION SUMMARY*');
  let dash = 0, pact = 0, unknown = 0, pactKnown = true;
  for (const m of MODULES) {
    const x = r.transactions[m.key];
    L.push(`${m.label}: Dashboard ${num(x.dashboard)} | PACT ${num(x.pact)}`);
    dash += x.dashboard || 0; unknown += x.unknown || 0;
    if (x.pact == null) pactKnown = false; else pact += x.pact;
  }
  L.push(`Total Dashboard: ${dash}`);
  L.push(`Total PACT: ${pactKnown ? pact : NA}`);
  L.push(`Unknown: ${unknown}`);
  L.push(`Dashboard Usage: ${pactKnown ? pct(dash, dash + pact) : NA}`);
  L.push('');
  L.push('*STICKER PRINTING SUMMARY*');
  let android = 0, uncountable = 0;
  for (const s of r.printing.screens) {
    android += s.stickers; uncountable += s.unreadable;
    const extra = [];
    if (s.slips) extra.push(`${s.slips} slips`);
    if (s.failedJobs) extra.push(`${s.failedJobs} failed jobs`);
    if (s.cancelledJobs) extra.push(`${s.cancelledJobs} cancelled`);
    if (s.waitingJobs) extra.push(`${s.waitingJobs} waiting`);
    if (s.unreadable) extra.push(`${s.unreadable} jobs not countable`);
    L.push(`${s.name}: ${s.stickers} stickers (${s.stickerJobs} jobs)${extra.length ? ' | ' + extra.join(', ') : ''}`);
  }
  if (!r.printing.available) L.push(`Screens: ${NA} (${r.printing.reason})`);
  else if (!r.printing.screens.length) L.push('No screen printed in this window.');
  const dp = r.pactPrint;
  L.push(`Direct PACT: ${dp.available ? `${dp.jobs} jobs / ${dp.pages} ${dp.verified ? 'stickers' : 'pages (stickers not verified)'}` : `${NA} (${dp.reason})`}`);
  L.push(`Total Android: ${r.printing.available ? android : NA}`);
  L.push(`Android Printing Usage: ${r.printing.available && dp.available && dp.verified && !uncountable ? pct(android, android + dp.pages) : NA}`);
  L.push('');
  L.push('*ANDROID PRINT BREAKDOWN*');
  if (r.printing.available) {
    const t = r.printing.totals;
    L.push(`Submit & Print: ${t.submitPrint} stickers (${t.submitPrintJobs} jobs)`);
    L.push(`Reprints, Dashboard-created: ${t.reprintDash} stickers (${t.reprintDashJobs} jobs)`);
    L.push(`Reprints, PACT-created: ${t.reprintPact} stickers (${t.reprintPactJobs} jobs)`);
  } else L.push(NA);
  L.push('');
  L.push('*SYSTEM STATUS*');
  if (!r.status.screens) L.push(`Screens: ${NA}`);
  else for (const s of r.status.screens) L.push(`${s.name}: ${s.online ? 'Online' : `${NA} (last seen ${s.lastSeen})`}`);
  L.push(`PACT monitoring: ${dp.available ? 'Active' : NA}`);
  L.push(`Data sync: ${r.status.sync.ok ? `OK (PACT read at ${r.status.sync.at})` : `${NA} (${r.status.sync.reason})`}`);
  if (r.notes.length) { L.push(''); L.push('*NOTES*'); for (const n of r.notes) L.push(`- ${n}`); }
  return L.join('\n');
}

// ---------- short message (owner 25 Dec: per screen, FG / WIP / Secondary, Android and Laptop) ----------
/** "DASH-FG-12-SLIP" / "FGRN-26-27/9259-SLIP" / "SSP-4577" -> { module, key } (one transaction = one key). */
function printTxn(ref) {
  const r = String(ref || '').replace(/-SLIP$/i, '');
  let m;
  if ((m = /^DASH-(FG|SP|WIP)-(\d+)$/.exec(r))) return { module: m[1].toLowerCase(), key: `D${m[1]}${m[2]}` };
  if ((m = /^FGRN-(?:\d{2}-\d{2}\/)?(\d+)$/.exec(r))) return { module: 'fg', key: `FGRN${+m[1]}` };
  if ((m = /^SSP-(?:\d{2}-\d{2}\/)?(\d+)$/.exec(r))) return { module: 'sp', key: `SSP${+m[1]}` };
  return null;
}
/**
 * Per area: how many transactions were printed through its Android screen and through its laptop (Windows app),
 * by module. A transaction printed twice (sticker + slip, or a reprint) counts once per device.
 * areas: [{ name, android: [device names], laptop: [device names] }]
 */
function screenTable({ rows, devices, w, cfg, nowMs }) {
  const byId = Object.fromEntries((devices || []).map((d) => [d.id, d]));
  const seen = {};
  for (const r of rows || []) {
    if (r.status !== 'printed' || !inWin(r.printed_at, w)) continue;
    if (refKind(r.ref, cfg).type === 'test') continue;
    const t = printTxn(r.ref); const d = byId[r.device_id];
    if (!t || !d) continue;
    const k = `${d.name}|${t.module}`;
    (seen[k] = seen[k] || new Set()).add(t.key);
  }
  const onlineMs = (cfg.screenOnlineSeconds || 300) * 1000;
  const state = (names) => {
    const ds = (devices || []).filter((d) => names.includes(d.name) && d.active);
    if (!ds.length) return { exists: false };
    // a device counts as reachable for the window if it reported at any time after the window ended or is online now
    const ok = ds.some((d) => { const t = Date.parse(d.last_seen || ''); return t >= w.end || nowMs - t <= onlineMs; });
    return { exists: true, ok };
  };
  const count = (names, mod) => names.reduce((a, n) => a + ((seen[`${n}|${mod}`] || new Set()).size), 0);
  const used = new Set();
  const out = (cfg.areas || []).map((a) => {
    const and = a.android || [], lap = a.laptop || [];
    and.concat(lap).forEach((n) => used.add(n));
    const sa = state(and), sl = state(lap);
    const cell = (s, names, mod) => (!s.exists ? '-' : String(count(names, mod)) + (s.ok ? '' : '*'));
    return { name: a.name, rows: ['fg', 'wip', 'sp'].map((m) => ({ mod: m, android: cell(sa, and, m), laptop: cell(sl, lap, m) })), offline: (!sa.exists || sa.ok) && (!sl.exists || sl.ok) ? null : true };
  });
  // a device that printed but is in no area is still shown, never dropped
  for (const d of devices || []) {
    if (used.has(d.name)) continue;
    const any = ['fg', 'wip', 'sp'].some((m) => (seen[`${d.name}|${m}`] || new Set()).size);
    if (!any) continue;
    const lapt = d.kind === 'windows';
    out.push({ name: d.name, rows: ['fg', 'wip', 'sp'].map((m) => ({ mod: m, android: lapt ? '-' : String(count([d.name], m)), laptop: lapt ? String(count([d.name], m)) : '-' })) });
  }
  return out;
}
function renderShort(r) {
  const L = [];
  const lbl = { fg: 'FG', wip: 'WIP', sp: 'Secondary' };
  L.push('*SUKHNA DAILY REPORT*');
  L.push(`${prettyDate(r.date)} | ${clock12(hm(r.cfg.windowStart))} - ${clock12(hm(r.cfg.windowEnd))}`);
  if (!r.printing.available) { L.push(''); L.push('Screen data: Unavailable'); return L.join('\n'); }
  let star = false;
  for (const a of r.screenTable) {
    L.push('');
    L.push(`*${a.name}*   Android | Laptop`);
    for (const x of a.rows) { L.push(`${lbl[x.mod]}: ${x.android} | ${x.laptop}`); if (/\*/.test(x.android + x.laptop)) star = true; }
  }
  L.push('');
  L.push('(transactions printed; "-" = no such device)');
  if (star) L.push('* = device was not reachable, count may be incomplete');
  return L.join('\n');
}

// ---------- Dashboard vs Direct PACT from PACT's own report (owner 25 Dec) ----------
/**
 * PACT report "DASH Usage Vouchers Created" exported as text (comma separated, one line per voucher LINE):
 *   Doc No,Document Type,CreatedDate,Narration,Doc Prefix,User Name,Doc Date
 * -> Map doc -> { doc, created: 'YYYY-MM-DD', narr }. A voucher with many lines is kept once.
 * The narration may itself hold commas: the first 3 and the last 3 cells are fixed, the rest is narration.
 */
function parseVoucherExport(text) {
  const docs = new Map();
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const head = (lines.shift() || '').split(',').map((s) => s.trim());
  if (head[0] !== 'Doc No' || head[2] !== 'CreatedDate' || head[3] !== 'Narration') return { ok: false, docs };
  for (const l of lines) {
    if (!l) continue;
    const cells = l.split(',');
    if (cells.length < 7) continue;
    const doc = cells[0].trim();
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[2].trim());
    if (!/\/\d+$/.test(doc) || !m) continue;
    const narr = cells.slice(3, cells.length - 3).join(',').trim();
    const e = docs.get(doc);
    if (!e) docs.set(doc, { doc, created: `${m[3]}-${m[2]}-${m[1]}`, narr });
    else if (narr && !e.narr) e.narr = narr;
  }
  return { ok: true, docs };
}
// Material Issue (SIP) was in this list until 26 Dec: the owner took it out, the Dashboard is not used for material issue.
const USAGE_MODULES = [
  { key: 'wip', label: 'WIP', prefix: 'RFP' },
  { key: 'fg', label: 'Primary FG', prefix: 'FGRN' },
  { key: 'sp', label: 'Secondary', prefix: 'SSP' },
  // Stock Inward (owner 25 Dec): the Dashboard's bill upload writes "Sukhna Ops Dashboard bill #<id>" in the narration
  { key: 'si', label: 'Stock Inward', prefix: 'STI', billMark: /sukhna ops dashboard bill #(\d+)/i },
];
const AI_MARK = /entered by ai|created by ai|sukhna ops dashboard/i;
/**
 * Dashboard = PACT narration carries the AI marker AND the Dashboard's own queue recorded that voucher.
 * Direct PACT = no marker and no queue row claims it (the robot always writes the marker, so this was typed in PACT).
 * Unknown = the two disagree. `skip` = vouchers to leave out (already there at the window start).
 * queues[key] = rows { pact_doc } | null (queue not readable -> that module is Unavailable, never 0).
 */
/** What pact-fetch.js saved (exact creation time, PACT server local time) -> Map doc -> { doc, created, at, narr }. */
function vouchersFromFetch(json, offsetMin) {
  const docs = new Map();
  for (const v of (json && json.vouchers) || []) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(String(v.created || ''));
    if (!v.doc || !m) continue;
    docs.set(v.doc, { doc: v.doc, created: m[1], at: atLocal(m[1], +m[2] * 60 + +m[3], offsetMin) + +m[4] * 1000, narr: v.narr || '' });
  }
  return docs;
}
function classifyUsage({ docs, queues, date, skip, w }) {
  const out = {};
  for (const m of USAGE_MODULES) {
    const q = queues[m.key];
    if (!q || !docs || (m.billMark && !queues.billIds)) { out[m.key] = { dashboard: null, direct: null, unknown: null, unknownDocs: [] }; continue; }
    const claimed = new Set(q.map((r) => docKey(r.pact_doc)).filter(Boolean));
    const r = { dashboard: 0, direct: 0, unknown: 0, unknownDocs: [], dashDocs: [], directDocs: [] };
    for (const v of docs.values()) {
      if (!v.doc.startsWith(m.prefix + '-') || (skip && skip.has(v.doc))) continue;
      if (w ? !(v.at >= w.start && v.at < w.end) : v.created !== date) continue;   // exact creation time when PACT gave one
      const marker = AI_MARK.test(v.narr);
      let inQ = claimed.has(docKey(v.doc));
      // Stock Inward has no voucher number on the Dashboard side: the bill number written in PACT must be a real Dashboard bill
      const bm = m.billMark ? m.billMark.exec(v.narr) : null;
      if (bm && queues.billIds && queues.billIds.has(+bm[1])) inQ = true;
      if (marker && inQ) { r.dashboard++; r.dashDocs.push(v.doc); }
      else if (!marker && !inQ) { r.direct++; r.directDocs.push(v.doc); }
      else { r.unknown++; r.unknownDocs.push(v.doc); }
    }
    out[m.key] = r;
  }
  return out;
}
// ---------- slips and stickers printed through the Dashboard (the screens' own print queue) ----------
const PRINT_MODULES = [{ key: 'wip', label: 'WIP' }, { key: 'fg', label: 'Primary FG' }, { key: 'sp', label: 'Secondary' }];
const PRINT_TAG = { WIP: 'wip', RFP: 'wip', FG: 'fg', FGRN: 'fg', SP: 'sp', SSP: 'sp' };
/**
 * What one screen print job is, from its ref:
 *   DASH-WIP-12-SLIP / DASH-FG-12-SLIP   slip of a Dashboard entry        RFP-26-27/5-SLIP / FGRN-26-27/5-SLIP   slip of a voucher (Reprint slip)
 *   DASH-FG-12 / DASH-SP-12              stickers of a Dashboard entry    FGRN-5 / SSP-5                          stickers of a voucher (Reprint stickers)
 */
function printKind(ref, cfg) {
  const r = String(ref || '').trim();
  for (const p of (cfg && cfg.excludeRefPatterns) || []) if (new RegExp(p, 'i').test(r)) return { type: 'test' };
  let m;
  if ((m = /^(?:DASH-(WIP|FG|SP)-\d+|(RFP|FGRN|SSP)-.+)-SLIP$/i.exec(r))) return { type: 'slip', module: PRINT_TAG[(m[1] || m[2]).toUpperCase()], by: m[1] ? 'entry' : 'voucher' };
  if ((m = /^DASH-(FG|SP)-\d+$/i.exec(r))) return { type: 'sticker', module: PRINT_TAG[m[1].toUpperCase()], by: 'entry' };
  if ((m = /^(FGRN|SSP)-\d+$/i.exec(r))) return { type: 'sticker', module: PRINT_TAG[m[1].toUpperCase()], by: 'voucher' };
  return { type: 'other' };
}
/** A job that was printed as "sample" then "rest" (sticker check, 25-26 Dec) is ONE print: both files share this name. */
const printBase = (r) => `${r.ref}|${String(r.file_path || r.id).replace(/-(sample|rest)(\.[a-z0-9]+)?$/i, '$2')}`;
/**
 * Slips and stickers that came out of a printer inside the window, per module, as "first" and "reprint".
 *   rows   print_requests rows with history before the window; `labels` = label rows read from the file (stickers only)
 *   first   = the first time a Dashboard entry's slip / stickers printed
 *   reprint = it had already printed before, or it was printed by voucher number (only the Reprint buttons do that)
 * Stickers = label rows in the print file; a "small" job has 2 stickers in each row (cfg.smallStickersPerRow).
 * A sticker file that could not be read is `unread` (shown as not countable), never 0. Failed / cancelled jobs are not prints.
 */
function classifyPrintUsage({ rows, w, cfg }) {
  if (!rows) return null;
  const zero = () => Object.fromEntries(PRINT_MODULES.map((m) => [m.key, { first: 0, reprint: 0, unread: 0 }]));
  const out = { slips: zero(), stickers: zero(), other: 0 };
  const perRow = (cfg && cfg.smallStickersPerRow) || 2;
  const printed = rows.filter((r) => r.status === 'printed' && Number.isFinite(Date.parse(r.printed_at || '')))
    .sort((a, b) => Date.parse(a.printed_at) - Date.parse(b.printed_at) || a.id - b.id);
  const firstOf = {};                                            // ref -> the print (base name) that printed first, ever
  const seen = new Set();
  for (const r of printed) {
    if (seen.has(r.id)) continue; seen.add(r.id);
    const k = printKind(r.ref, cfg);
    if (k.type === 'test') continue;
    const base = printBase(r);
    if (!(r.ref in firstOf)) firstOf[r.ref] = base;
    if (!inWin(r.printed_at, w)) continue;
    if (k.type === 'other') { out.other++; continue; }
    const kind = k.by === 'entry' && firstOf[r.ref] === base ? 'first' : 'reprint';
    if (k.type === 'slip') { out.slips[k.module][kind]++; continue; }
    if (r.labels == null) { out.stickers[k.module].unread++; continue; }
    out.stickers[k.module][kind] += r.labels * (r.size === 'small' ? perRow : 1);
  }
  return out;
}

function renderUsage({ date, period, usage, notes, prints }) {
  const L = ['*SUKHNA DASHBOARD USAGE REPORT*', `Date: ${prettyDate(date)}`, `Reporting Period: ${period}`];
  let d = 0, p = 0, missing = false;
  for (const m of USAGE_MODULES) {
    const x = usage[m.key];
    L.push('', `*${m.label}*`);
    if (x.dashboard == null) { L.push('Unavailable'); missing = true; continue; }
    L.push(`Dashboard: ${x.dashboard}`, `Direct PACT: ${x.direct}`);
    L.push(`Dashboard Usage: ${x.dashboard + x.direct ? pct(x.dashboard, x.dashboard + x.direct) : 'no entries'}`);
    if (x.unknown) L.push(`Unknown: ${x.unknown}`);
    d += x.dashboard; p += x.direct;
  }
  L.push('', '*Overall Summary*');
  L.push(`Total Dashboard Entries: ${missing ? 'Unavailable' : d}`, `Total Direct PACT Entries: ${missing ? 'Unavailable' : p}`);
  L.push(`Overall Dashboard Usage: ${!missing && d + p ? pct(d, d + p) : 'Unavailable'}`, `Direct PACT Usage: ${!missing && d + p ? pct(p, d + p) : 'Unavailable'}`);
  // slips and stickers printed through the Dashboard (owner 26 Dec). `prints` undefined = an old caller: section left out.
  if (prints !== undefined) {
    const block = (title, part, mods) => {
      L.push('', `*${title}*`);
      if (!prints) { L.push('Unavailable'); return; }
      for (const m of mods) {
        const x = prints[part][m.key];
        L.push(`${m.label}: ${x.first}`, `${m.label} Reprint: ${x.reprint}`);
        if (x.unread) L.push(`${m.label} not countable: ${x.unread} print jobs`);
      }
    };
    block('Slips Printed (Dashboard)', 'slips', PRINT_MODULES.filter((m) => m.key !== 'sp' || (prints && (prints.slips.sp.first || prints.slips.sp.reprint))));
    block('Stickers Printed (Dashboard)', 'stickers', PRINT_MODULES.filter((m) => m.key !== 'wip'));
  }
  for (const n of notes || []) L.push(`- ${n}`);
  return L.join('\n');
}

module.exports = {
  MODULES, hm, localDate, localClock, atLocal, windowOf, inWin, addDays, prettyDate, clock12, parseCsv, docKey, normJob, batchNo,
  docsFromProcessFlow, mergeDocs, parseVoucherExport, vouchersFromFetch, classifyUsage, renderUsage, USAGE_MODULES, PRINT_MODULES, printKind, classifyPrintUsage, printTxn, screenTable, renderShort, classifyModule, countLabels, refKind, classifyPrints, classifyPactPrints, renderReport, pct,
};
