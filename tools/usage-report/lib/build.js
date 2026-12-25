'use strict';
/** Puts the pieces together: snapshot at the window start, and the report after the window. */
const core = require('./core');
const src = require('./source');

/** The window-start picture: which vouchers PACT already lists and which print jobs already printed. */
async function takeSnapshot(reader, date, cfg, nowMs) {
  const errors = {};
  const pact = await src.readPact(reader, date, errors);
  const st = await src.readPrintState(reader, date, errors);
  return {
    date, takenAt: new Date(nowMs).toISOString(), docs: pact.docs, pactLastRead: pact.lastRead ? new Date(pact.lastRead).toISOString() : null,
    rows: st.rows, counters: st.counters, errors,
  };
}

/**
 * The report for one date. `snapshot` may be null (first day, or the PC was off at the window start):
 * what then cannot be known is written as Unavailable.
 */
async function buildReport({ reader, date, cfg, snapshot, pactPrint, nowMs }) {
  const w = core.windowOf(date, cfg);
  const off = cfg.timezoneOffsetMinutes;
  const errors = {}, notes = [];
  const clock = (ms) => core.localClock(ms, off);

  const [pact, queues, seenAll, rows, state, devices] = [
    await src.readPact(reader, date, errors),
    await src.readQueues(reader, errors),
    await src.readSeen(reader, date, errors),
    await src.readPrints(reader, w, errors, true),
    await src.readPrintState(reader, date, errors),
    await src.readDevices(reader, errors),
  ];

  // ---- is the PACT data complete for the window? It must have been read after the window closed.
  const sync = { ok: false, at: null, reason: '' };
  if (!pact.docs) sync.reason = `no PACT report file for ${core.prettyDate(date)}`;
  else if (!pact.lastRead) sync.reason = 'time of the last PACT read not known';
  else if (pact.lastRead < w.end) sync.reason = `PACT last read at ${clock(pact.lastRead)}, before the window closed`;
  else { sync.ok = true; sync.at = clock(pact.lastRead); }

  // ---- the window-start snapshot
  const grace = (cfg.snapshotGraceMinutes == null ? 15 : cfg.snapshotGraceMinutes) * 60000;
  let snap = snapshot && snapshot.date === date ? snapshot : null;
  if (snap && Date.parse(snap.takenAt) > w.start + grace) {
    notes.push(`The start-of-window snapshot was taken late (${clock(Date.parse(snap.takenAt))}); PACT work before that time is not in the PACT counts.`);
  }
  if (snap && !snap.docs) snap = { ...snap, docs: null };
  if (!snap) notes.push('No start-of-window snapshot for this date: Material Issue and Secondary PACT counts are Unavailable; WIP and FG use the time the sync first saw each voucher.');
  else if (snap.pactLastRead && Date.parse(snap.pactLastRead) < w.start - 30 * 60000)
    notes.push(`At the window start PACT had last been read at ${clock(Date.parse(snap.pactLastRead))}; a voucher typed in PACT between then and ${cfg.windowStart} counts inside the window (WIP and FG are checked by voucher date).`);

  // ---- transactions
  const transactions = {};
  for (const m of core.MODULES) {
    const k = m.key;
    if (!queues[k]) { transactions[k] = { dashboard: null, pact: null, unknown: 0, notes: ['Dashboard queue not readable'] }; continue; }
    let now = sync.ok ? pact.docs[k] : null;
    let before = snap && snap.docs ? snap.docs[k] : null;
    const sd = seenAll[k];
    if (now && sd) {
      // WIP / FG: a voucher dated before the report date is never "new in the window", whenever the sync saw it
      before = before ? { ...before } : null;
      const keep = {};
      for (const [doc, e] of Object.entries(now)) {
        const dd = sd.docDate[doc];
        if (dd && dd < date) { if (before) before[doc] = e; continue; }
        keep[doc] = e;
      }
      if (!before) now = keep;
    }
    transactions[k] = core.classifyModule({ queue: queues[k], now, before, seen: sd ? sd.seen : null, w, date });
    if (transactions[k].pactBasis === 'first-seen') transactions[k].approx = true;
  }
  if (!sync.ok) notes.push(`PACT counts are Unavailable: ${sync.reason}.`);

  // ---- printing
  let printing;
  if (!rows) printing = { available: false, reason: errors['print jobs'] || 'print jobs not readable', screens: [], totals: {} };
  else {
    const p = core.classifyPrints({
      rows, baseRows: snap ? snap.rows : null, queues: { fg: queues.fg || [], sp: queues.sp || [] },
      reprintCounters: state.counters, baseCounters: snap ? snap.counters : null, devices: devices || [], w, cfg,
    });
    printing = { available: true, ...p };
    if (p.totals.tests) notes.push(`${p.totals.tests} test / calibration print jobs are left out.`);
    const other = p.screens.reduce((a, s) => a + s.otherLabels, 0);
    if (other) notes.push(`${other} of the screen stickers are other labels (for example Stock Inward), not FG / Secondary.`);
  }

  // ---- direct PACT printing (Windows print log of the PCs, when a reader is installed)
  const pp = core.classifyPactPrints({ events: pactPrint ? pactPrint.events : [], heartbeats: pactPrint ? pactPrint.heartbeats : {}, w, cfg, nowMs });
  if (pp.available && pp.fromCounters) notes.push('Direct PACT printing comes from the Windows print counters of the office PC (the job log is off): a job is placed in the 5 minutes it was seen, and any program printing to the TSC queues is counted, not only PACT.');
  if (pp.available && !pp.verified) notes.push('Direct PACT printing is shown as Windows print jobs and pages; pages = stickers is not verified yet.');
  if (pp.late) notes.push(`${pp.late} direct PACT print jobs from before this window arrived late; they are not in today's figures.`);

  // ---- status
  const onlineMs = (cfg.screenOnlineSeconds || 300) * 1000;
  const status = {
    sync,
    screens: devices && devices.filter((d) => d.active).map((d) => {
      const t = Date.parse(d.last_seen || '');
      return { name: d.name, online: Number.isFinite(t) && nowMs - t <= onlineMs, lastSeen: Number.isFinite(t) ? `${core.prettyDate(core.localDate(t, off))} ${clock(t)}` : 'never' };
    }).sort((a, b) => a.name.localeCompare(b.name)),
  };
  for (const [k, v] of Object.entries(errors)) if (!/^process-flow /.test(k) || k === `process-flow ${date}`) notes.push(`Could not read ${k}: ${v}`);
  const approx = core.MODULES.filter((m) => transactions[m.key].approx).map((m) => m.label);
  if (approx.length && sync.ok && snap == null) notes.push(`${approx.join(' and ')} PACT counts use the sync's first-seen time (can be some minutes late).`);

  const result = { date, cfg: { windowStart: cfg.windowStart, windowEnd: cfg.windowEnd }, transactions, printing, pactPrint: pp, status, notes, builtAt: new Date(nowMs).toISOString() };
  result.screenTable = rows ? core.screenTable({ rows, devices: devices || [], w, cfg, nowMs }) : [];
  result.long = core.renderReport(result);
  result.text = cfg.messageFormat === 'long' ? result.long : core.renderShort(result);
  /** complete = nothing that could still arrive is missing (used to decide "send now" or "wait and try again") */
  result.complete = sync.ok && printing.available && Object.keys(errors).filter((k) => !/^process-flow /.test(k)).length === 0;
  return result;
}

/**
 * Dashboard vs Direct PACT for the window, from the vouchers pact-fetch.js read out of PACT (exact creation
 * times). `fetched` = that file's content or null. The PACT read must be newer than the window end,
 * otherwise a voucher made late in the window could be missing: then every module is Unavailable, never 0.
 */
async function buildUsage({ reader, date, cfg, fetched, nowMs }) {
  const w = core.windowOf(date, cfg);
  const errors = {}, notes = [];
  const queues = await src.readQueues(reader, errors);
  const lastDay = core.localDate(w.end - 1, cfg.timezoneOffsetMinutes);
  const fresh = !!(fetched && fetched.date === date && (fetched.to || fetched.date) >= lastDay && Date.parse(fetched.fetchedAt) >= w.end);
  const docs = fresh ? core.vouchersFromFetch(fetched, cfg.timezoneOffsetMinutes) : null;
  const usage = core.classifyUsage({ docs, queues, date, w });
  if (!fresh) notes.push(fetched ? 'PACT was last read before the reporting period ended: counts Unavailable.' : 'PACT voucher data could not be read: counts Unavailable.');
  for (const [k, v] of Object.entries(errors)) notes.push(`Could not read ${k}: ${v}`);
  const unknown = core.USAGE_MODULES.flatMap((m) => (usage[m.key].unknownDocs || []));
  if (unknown.length) notes.push(`Unknown: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ' ...' : ''} (PACT narration and Dashboard records do not agree).`);
  const dm = (iso) => core.prettyDate(iso).slice(0, 6);
  const period = lastDay === date ? `${core.clock12(core.hm(cfg.windowStart))} - ${core.clock12(core.hm(cfg.windowEnd))}`
    : `${dm(date)} ${core.clock12(core.hm(cfg.windowStart))} - ${dm(core.localDate(w.end, cfg.timezoneOffsetMinutes))} ${core.clock12(core.hm(cfg.windowEnd))}`;
  return { usage, text: core.renderUsage({ date, period, usage, notes }), complete: fresh && !Object.keys(errors).length, builtAt: new Date(nowMs).toISOString() };
}

module.exports = { takeSnapshot, buildReport, buildUsage };
