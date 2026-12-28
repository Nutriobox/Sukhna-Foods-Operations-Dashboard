'use strict';
/**
 * Sukhna daily usage report: the runner.
 *
 *   node run.js tick             what the scheduled task calls every few minutes. It does whatever is due:
 *                                takes the window-start snapshot, builds and sends the report once after
 *                                the window, tries again when sending failed, cleans up after delivery.
 *                                Safe to call any number of times and after any restart.
 *   node run.js preview [date]   builds the report for a date and prints it. Sends nothing, saves nothing.
 *   node run.js status           shows the ledger (what was sent, what is waiting).
 *
 * This add-on only READS the dashboard's data (see lib/source.js) and writes only inside its own folder.
 */
const fs = require('fs');
const path = require('path');
const core = require('./lib/core');
const src = require('./lib/source');
const build = require('./lib/build');
const stateLib = require('./lib/state');
const sendLib = require('./lib/send');

const DEFAULTS = {
  timezoneOffsetMinutes: 330,           // Asia/Kolkata
  windowStart: '06:00', windowEnd: '12:00', sendAt: '12:10',
  waitForDataMinutes: 45,               // after sendAt: how long to wait for a complete PACT read before sending with "Unavailable"
  maxSendAttempts: 12,                  // then it stops trying for that date and keeps every file
  snapshotGraceMinutes: 15,
  submitPrintMaxSeconds: 300,           // a sticker job made within this time of the post is "Submit & Print"
  screenOnlineSeconds: 300,
  excludeRefPatterns: ['^TEST', '^CALIBRATE', 'SAMPLE', '^SI TEST'],
  pactPrintDir: '',                     // '' = <stateDir>/pact-print
  pactPrintPrinterPattern: 'TSC', pactPrintHeartbeatMinutes: 30, pactPrintPagesAreLabels: false,
  envFile: 'C:/Users/Admin/Documents/GitHub/Sukhna-Foods-Operations-Dashboard/pact-worker/.env.local',
  stateDir: '',                         // '' = %LOCALAPPDATA%/SukhnaUsageReport
  send: { mode: 'off' },
  messageFormat: 'short',               // 'usage' = Dashboard vs Direct PACT from PACT's voucher report; 'short' = per screen table; 'long' = full report
  pactReportId: '10283', pactReportTitle: 'DASH Usage Vouchers Created', pactLocationName: 'Factory',
  // server settings (owner 28 Dec: run on the PACT server pact-windows-ls). Off by default: the office PC runs as before.
  pactHeadless: false,                  // true = PACT is read with no browser window at all
  pactBrowserChannel: 'chrome',         // 'chrome' | 'msedge' | '' (Playwright's own Chromium)
  resourceCheck: false,                 // true = read PACT only when the server has room (below), else wait for the next pass
  minFreeMemoryMB: 1200, maxCpuPercent: 80,
  catchUpDays: 0,                       // also build up to this many older days that were never built (PC or server was off)
  areas: [                              // which devices belong to which area: names as on the Devices window
    { name: 'Cold Section', android: ['Cold Section'], laptop: ['Cold Section Screen'] },
    { name: 'Momo Area', android: ['Momo Area'], laptop: [] },
    { name: 'MIS', android: ['MIS Section', 'MIS Screen'], laptop: [] },
  ],
};

function loadConfig(file) {
  let user = {};
  const f = file || process.env.USAGE_REPORT_CONFIG || path.join(__dirname, 'config.json');
  if (fs.existsSync(f)) user = JSON.parse(fs.readFileSync(f, 'utf8'));
  const cfg = { ...DEFAULTS, ...user, send: { ...DEFAULTS.send, ...(user.send || {}) } };
  if (!cfg.stateDir) cfg.stateDir = path.join(process.env.LOCALAPPDATA || __dirname, 'SukhnaUsageReport');
  core.windowOf('2026-01-01', cfg);     // throws now on a bad time in the config
  return cfg;
}

function readPactPrint(st, cfg) {
  const pp = st.readPactPrint(cfg.pactPrintDir || undefined);
  const used = new Set();
  for (const e of Object.values(st.ledger())) for (const id of e.pactPrintIds || []) used.add(id);
  pp.events = pp.events.filter((e) => !used.has(`${e.pc}#${e.record}`));   // a line already reported is never counted again
  return pp;
}

/** Is there room on this machine to open a browser for PACT? Free memory now and CPU over one second. Never throws. */
async function checkResources(cfg, os = require('os')) {
  try {
    const freeMB = Math.round(os.freemem() / 1048576);
    const sample = () => os.cpus().reduce((a, c) => { const t = Object.values(c.times).reduce((x, y) => x + y, 0); return { idle: a.idle + c.times.idle, total: a.total + t }; }, { idle: 0, total: 0 });
    const a = sample(); await new Promise((r) => setTimeout(r, 1000)); const b = sample();
    const cpu = b.total > a.total ? Math.round(100 * (1 - (b.idle - a.idle) / (b.total - a.total))) : 0;
    const why = [freeMB < cfg.minFreeMemoryMB ? `free memory ${freeMB} MB < ${cfg.minFreeMemoryMB} MB` : '', cpu > cfg.maxCpuPercent ? `CPU ${cpu}% > ${cfg.maxCpuPercent}%` : ''].filter(Boolean).join(', ');
    return { ok: !why, why, freeMB, cpu };
  } catch (e) { return { ok: true, why: 'not measured: ' + String(e.message).slice(0, 80) }; }
}

/** Runs pact-fetch.js as its own program (its own Chrome profile and window); never throws. */
function fetchVouchers(date, to) {
  try {
    const out = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pact-fetch.js'), 'fetch', date, to || date], { encoding: 'utf8', timeout: 7 * 60000, windowsHide: true });
    return String(out.stdout || out.error || '').trim().split('\n').pop().slice(0, 300) || 'no answer';
  } catch (e) { return 'failed to start: ' + String(e.message).slice(0, 120); }
}
function cleanup(st, cfg, date, entry) {
  const w = core.windowOf(date, cfg);
  const gone = [];
  for (const f of [st.p('snapshots', `${date}.json`), st.p('reports', `${date}.json`), st.p('reports', `${date}.txt`), st.p('outbox', `${date}.txt`), st.p('pact-vouchers', `${date}.json`)]) if (st.rm(f)) gone.push(path.basename(path.dirname(f)) + '/' + path.basename(f));
  const pr = st.prunePactPrint(cfg.pactPrintDir || undefined, entry.pactPrintIds || [], w.start - 3 * 86400000);
  st.setLedger(date, { cleaned: true, cleanedAt: new Date().toISOString() });
  st.log(`cleanup ${date}: removed ${gone.join(', ') || 'no files'}; print log lines removed ${pr.removed}, kept ${pr.kept}`);
  return { gone, ...pr };
}

/** One pass. Everything it needs can be handed in (tests do that); by default it uses the real clock and network. */
async function tick(opt = {}) {
  const cfg = opt.cfg || loadConfig();
  const st = opt.state || stateLib.open(cfg.stateDir);
  const nowMs = opt.nowMs || Date.now();
  const did = [];
  if (!st.lock()) { st.log('tick skipped: another run is still working'); return ['locked']; }
  try {
    const reader = opt.reader || src.makeReader(cfg);
    const today = core.localDate(nowMs, cfg.timezoneOffsetMinutes);

    // 1. window-start snapshot (kept even when late: the report says so)
    const w = core.windowOf(today, cfg);
    const snapFile = st.p('snapshots', `${today}.json`);
    if (cfg.messageFormat !== 'usage' && nowMs >= w.start && nowMs < w.end) {
      const have = st.readJson(snapFile, null);
      if (!have || (!have.docs && nowMs - Date.parse(have.takenAt) > 4 * 60000)) {
        const snap = await build.takeSnapshot(reader, today, cfg, nowMs);
        if (!have || snap.docs) { st.writeJson(snapFile, snap); did.push(`snapshot ${today}${snap.docs ? '' : ' (PACT report file missing)'}`); }
      }
    }

    // 2. reports that are due: today's, and yesterday's when it was started but never delivered
    const led = st.ledger();
    const y = core.addDays(today, -1);
    const due = [];
    const wy = core.windowOf(y, cfg);
    // a config that sends a date's report on the following day (for example 04:00 for the 24 hours before): yesterday is the normal case
    const nextDay = wy.sendAt >= core.atLocal(today, 0, cfg.timezoneOffsetMinutes);
    if (nextDay ? nowMs >= wy.sendAt : (led[y] && led[y].status !== 'sent' && led[y].status !== 'gave-up' && led[y].status !== 'held')) due.push(y);
    if (nowMs >= w.sendAt) due.push(today);
    // older days that were never finished (the machine was off at the send time): built late, once, never frozen as Unavailable
    const catchUp = new Set();
    for (let k = cfg.catchUpDays || 0; k >= 1; k--) {                     // oldest first
      const d = core.addDays(y, -k), e = led[d];
      if (e && ['sent', 'held', 'gave-up', 'check'].includes(e.status)) continue;
      if (nowMs >= core.windowOf(d, cfg).sendAt) catchUp.add(d);
    }
    due.unshift(...catchUp);
    for (const date of due) {
      let e = st.ledger()[date] || {};
      if (e.status === 'sent') { if (!e.cleaned) { cleanup(st, cfg, date, e); did.push(`cleanup ${date}`); } continue; }
      if (e.status === 'held' && (cfg.send.mode || 'off') === 'off') continue;
      if (e.status === 'gave-up' || e.status === 'check') continue;
      if (e.inflight) {              // the PC stopped in the middle of a send: it is not known whether it went out
        st.setLedger(date, { status: 'check', lastError: `stopped while sending to ${e.inflight}: check WhatsApp by hand, nothing was sent again` });
        st.log(`report ${date}: stopped mid-send earlier; held for a manual check (no second send)`); did.push(`check ${date}`); continue;
      }
      const wd = core.windowOf(date, cfg);
      const snap = st.readJson(st.p('snapshots', `${date}.json`), null);
      const pp = readPactPrint(st, cfg);
      const rep = await build.buildReport({ reader, date, cfg, snapshot: snap, pactPrint: pp, nowMs });
      if (cfg.messageFormat === 'usage') {
        // owner 25 Dec: the daily message is Dashboard vs Direct PACT, counted from PACT's own voucher report
        const vf = st.p('pact-vouchers', `${date}.json`);
        let fetched = st.readJson(vf, null);
        const lastDay = core.localDate(wd.end - 1, cfg.timezoneOffsetMinutes);
        const isFresh = (f) => !!(f && f.date === date && (f.to || f.date) >= lastDay && Date.parse(f.fetchedAt) >= wd.end);
        if (!isFresh(fetched) && (opt.fetchVouchers || !opt.reader)) {
          const room = opt.checkResources ? await opt.checkResources() : cfg.resourceCheck ? await checkResources(cfg) : { ok: true };
          if (!room.ok) st.log(`PACT voucher read for ${date} put off: ${room.why} (tried again next pass)`);
          else {
            const res = opt.fetchVouchers ? await opt.fetchVouchers(date, lastDay) : fetchVouchers(date, lastDay);
            st.log(`PACT voucher read for ${date}: ${res}`);
            fetched = st.readJson(vf, null);
          }
        }
        const u = await build.buildUsage({ reader, date, cfg, fetched, nowMs });
        rep.text = u.text; rep.complete = u.complete; rep.usage = u.usage;
        if (!u.complete) rep.status.sync = { ok: false, reason: 'PACT voucher data not read yet' };
      }
      // the wait for data counts from the first try, so a machine that was off at the send time still waits before "Unavailable"
      const firstTry = Date.parse((st.ledger()[date] || {}).firstTryAt || '') || nowMs;
      if (!rep.complete && (catchUp.has(date) || nowMs < Math.max(wd.sendAt, firstTry) + cfg.waitForDataMinutes * 60000)) {
        st.setLedger(date, { status: 'waiting', firstTryAt: new Date(firstTry).toISOString(), lastError: rep.status.sync.ok ? 'some data not readable yet' : rep.status.sync.reason });
        st.log(`report ${date}: waiting for complete data (${rep.status.sync.reason || 'read errors'})`); did.push(`waiting ${date}`); continue;
      }
      // the text is frozen the first time it is ready, so every retry sends exactly the same report
      const saved = st.readJson(st.p('reports', `${date}.json`), null);
      const final = saved && saved.frozen ? saved : { ...rep, frozen: true };
      if (!saved || !saved.frozen) { st.writeJson(st.p('reports', `${date}.json`), final); st.writeAtomic(st.p('reports', `${date}.txt`), final.text); }
      st.setLedger(date, { builtAt: final.builtAt, pactPrintIds: final.pactPrint.ids || [] });

      if ((cfg.send.mode || 'off') === 'off') {
        st.writeAtomic(st.p('outbox', `${date}.txt`), final.text);
        st.setLedger(date, { status: 'held', lastError: 'sending is switched off (send.mode = off)' });
        st.log(`report ${date}: built, NOT sent (sending is off)`); did.push(`held ${date}`); continue;
      }
      e = st.ledger()[date] || {};
      const attempts = (e.attempts || 0) + 1;
      try {
        const done = { ...(e.sentTo || {}) };
        const hooks = (sent) => st.setLedger(date, { sentTo: { ...sent }, inflight: null });
        const fetchImpl = opt.fetchImpl ? async (u, o) => { st.setLedger(date, { inflight: JSON.parse(o.body).to }); return opt.fetchImpl(u, o); }
          : async (u, o) => { st.setLedger(date, { inflight: JSON.parse(o.body).to }); return fetch(u, o); };
        st.setLedger(date, { status: 'sending', attempts });
        const out = await sendLib.deliver(cfg, final.text, fetchImpl, done, hooks);
        const entry = st.setLedger(date, { status: 'sent', sentAt: new Date(nowMs).toISOString(), sentTo: out.ids, inflight: null, lastError: null });
        st.log(`report ${date}: SENT on attempt ${attempts}, message ids ${Object.values(out.ids).join(', ')}`); did.push(`sent ${date}`);
        cleanup(st, cfg, date, entry); did.push(`cleanup ${date}`);
      } catch (err) {
        const msg = String((err && err.message) || err).slice(0, 200);
        const stop = attempts >= cfg.maxSendAttempts;
        st.setLedger(date, { status: stop ? 'gave-up' : 'failed', attempts, inflight: null, lastError: msg });
        st.log(`report ${date}: send attempt ${attempts} FAILED (${msg})${stop ? '; no more tries, files kept' : '; will try again'}`); did.push(`failed ${date}`);
      }
    }

    // 3. very old leftovers of reports that never went out (kept two weeks for a look, then removed)
    for (const d of ['snapshots', 'reports', 'outbox']) for (const n of fs.readdirSync(st.p(d))) {
      const m = /^(\d{4}-\d{2}-\d{2})\./.exec(n);
      if (m && m[1] < core.addDays(today, -14)) st.rm(st.p(d, n));
    }
  } catch (err) {
    st.log(`tick error: ${String((err && err.stack) || err).slice(0, 400)}`); did.push('error');
  } finally { try { st.writeAtomic(st.p('last-tick.txt'), `${new Date(nowMs).toISOString()} ${did.join('; ') || 'nothing due'}\n`); } catch { /* never stops the run */ } st.unlock(); }
  return did;
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const cfg = loadConfig();
  if (cmd === 'tick') { const did = await tick({ cfg }); console.log(did.length ? did.join('; ') : 'nothing due'); return; }
  if (cmd === 'preview') {
    const st = stateLib.open(cfg.stateDir);
    const nowMs = Date.now();
    const date = arg || core.localDate(nowMs, cfg.timezoneOffsetMinutes);
    const rep = await build.buildReport({ reader: src.makeReader(cfg), date, cfg, snapshot: st.readJson(st.p('snapshots', `${date}.json`), null), pactPrint: readPactPrint(st, cfg), nowMs });
    console.log(rep.text); console.log(`\n[preview only: nothing sent, nothing saved; complete=${rep.complete}]`);
    if (process.argv.includes('--detail')) console.log(JSON.stringify({ transactions: rep.transactions, events: rep.printing.events }, null, 1));
    return;
  }
  // reports that were built and are waiting to be sent by hand / by the WhatsApp Web helper
  if (cmd === 'outbox') {
    const st = stateLib.open(cfg.stateDir);
    const out = Object.entries(st.ledger()).filter(([d, e]) => e.status === 'held' && fs.existsSync(st.p('outbox', `${d}.txt`))).map(([d]) => ({ date: d, file: st.p('outbox', `${d}.txt`) }));
    console.log(JSON.stringify(out)); return;
  }
  // a clearly marked TEST report: today from the window start until now, put in the outbox under its own key
  if (cmd === 'test-build') {
    const st = stateLib.open(cfg.stateDir);
    const nowMs = Date.now(), off = cfg.timezoneOffsetMinutes;
    const date = core.localDate(nowMs, off), hhmm = core.localClock(nowMs, off);
    const tcfg = { ...cfg, windowEnd: hhmm, sendAt: hhmm };
    const rep = await build.buildReport({ reader: src.makeReader(tcfg), date, cfg: tcfg, snapshot: st.readJson(st.p('snapshots', date + '.json'), null), pactPrint: readPactPrint(st, tcfg), nowMs });
    const key = date + '-test-' + hhmm.replace(':', '');
    const lines = rep.text.split('\n');
    lines.splice(1, 0, '*TEST RUN ' + hhmm + '* (test of the daily sending, not the daily report)');
    st.writeAtomic(st.p('outbox', key + '.txt'), lines.join('\n'));
    st.setLedger(key, { status: 'held', test: true, builtAt: new Date(nowMs).toISOString() });
    st.log('test report ' + key + ': built and put in the outbox');
    console.log('test report ' + key + ' is in the outbox'); return;
  }
  // Dashboard vs Direct PACT from an export of PACT's report "DASH Usage Vouchers Created"
  //   node run.js usage-build <export.txt> [YYYY-MM-DD] ["period text"] [baseline-export.txt]
  if (cmd === 'usage-build') {
    const st = stateLib.open(cfg.stateDir);
    const nowMs = Date.now(), off = cfg.timezoneOffsetMinutes;
    const date = process.argv[4] || core.localDate(nowMs, off);
    const hhmm = core.localClock(nowMs, off);
    const parsed = core.parseVoucherExport(fs.readFileSync(arg, 'utf8'));
    if (!parsed.ok) throw new Error('this file is not an export of the PACT report "DASH Usage Vouchers Created"');
    const base = process.argv[6] ? core.parseVoucherExport(fs.readFileSync(process.argv[6], 'utf8')) : null;
    const errors = {};
    const queues = await src.readQueues(src.makeReader(cfg), errors);
    const usage = core.classifyUsage({ docs: parsed.docs, queues, date, skip: base && base.ok ? new Set(base.docs.keys()) : null });
    const notes = ['Source: PACT report of vouchers by creation date and narration, checked against the Dashboard posting queues.'];
    for (const [k, v] of Object.entries(errors)) notes.push(`Could not read ${k}: ${v}`);
    const text = core.renderUsage({ date, period: process.argv[5] || `12:00 AM - ${core.clock12(core.hm(hhmm))}`, usage, notes });
    const key = `${date}-usage-${hhmm.replace(':', '')}`;
    st.writeAtomic(st.p('outbox', key + '.txt'), text);
    st.setLedger(key, { status: 'held', test: true, builtAt: new Date(nowMs).toISOString(), tempFiles: [path.resolve(arg)].concat(process.argv[6] ? [path.resolve(process.argv[6])] : []) });
    st.log('usage report ' + key + ': built from ' + path.basename(arg));
    console.log(text); console.log('\n[in the outbox as ' + key + ']'); return;
  }
  // a TEST of the daily usage message: reads PACT now (if needed) and puts the 6:00-12:00 report of a date in the outbox
  if (cmd === 'usage-test') {
    const st = stateLib.open(cfg.stateDir);
    const nowMs = Date.now(), off = cfg.timezoneOffsetMinutes;
    const date = arg || core.localDate(nowMs, off), hhmm = core.localClock(nowMs, off);
    const wd = core.windowOf(date, cfg);
    const vf = st.p('pact-vouchers', date + '.json');
    let fetched = st.readJson(vf, null);
    const lastDay = core.localDate(wd.end - 1, off);
    if (!(fetched && fetched.date === date && (fetched.to || fetched.date) >= lastDay && Date.parse(fetched.fetchedAt) >= wd.end)) { console.log('reading PACT: ' + fetchVouchers(date, lastDay)); fetched = st.readJson(vf, null); }
    const u = await build.buildUsage({ reader: src.makeReader(cfg), date, cfg, fetched, nowMs });
    const lines = u.text.split('\n');
    lines.splice(1, 0, '*TEST RUN ' + hhmm + '* (test of the daily sending)');
    if (process.argv.includes('--preview')) { console.log(u.text); console.log('\n[preview only: nothing put in the outbox; complete=' + u.complete + ']'); if (process.argv.includes('--detail')) console.log(JSON.stringify(u.usage, null, 1)); return; }
    const key = date + '-test-' + hhmm.replace(':', '');
    st.writeAtomic(st.p('outbox', key + '.txt'), lines.join('\n'));
    st.setLedger(key, { status: 'held', test: true, builtAt: new Date(nowMs).toISOString(), tempFiles: [path.resolve(vf)] });
    st.log('usage test ' + key + ': built (complete=' + u.complete + ')');
    console.log(lines.join('\n')); console.log('\n[in the outbox as ' + key + '; complete=' + u.complete + ']');
    if (process.argv.includes('--detail')) console.log(JSON.stringify(u.usage, null, 1));
    return;
  }
  // called only after the message was SEEN as sent: records it (so it is never sent twice) and cleans up
  if (cmd === 'mark-sent') {
    const st = stateLib.open(cfg.stateDir);
    if (!/^\d{4}-\d{2}-\d{2}(-(test|usage)-\d{4})?$/.test(arg || '')) throw new Error('use: node run.js mark-sent YYYY-MM-DD [note]');
    const e = st.ledger()[arg];
    if (!e) throw new Error(`no report was built for ${arg}`);
    if (e.status === 'sent') { console.log(`${arg} is already marked sent`); return; }
    const entry = st.setLedger(arg, { status: 'sent', sentAt: new Date().toISOString(), sentTo: { 'whatsapp-web': process.argv[4] || 'sent' }, lastError: null });
    st.log(`report ${arg}: marked SENT (${process.argv[4] || 'whatsapp web'})`);
    if (e.test) { st.rm(st.p('outbox', arg + '.txt')); for (const f of e.tempFiles || []) if (path.resolve(f).startsWith(path.resolve(cfg.stateDir))) st.rm(f); st.setLedger(arg, { cleaned: true }); console.log(arg + ' (test) marked sent, its outbox file removed'); return; }
    cleanup(st, cfg, arg, entry); console.log(`${arg} marked sent, temporary files removed`); return;
  }
  if (cmd === 'status') { console.log(JSON.stringify(stateLib.open(cfg.stateDir).ledger(), null, 1)); return; }
  console.log('use: node run.js tick | preview [YYYY-MM-DD] [--detail] | status | outbox | mark-sent YYYY-MM-DD [note]');
}

if (require.main === module) main().catch((e) => { console.error(String((e && e.message) || e)); process.exit(1); });
module.exports = { tick, loadConfig, DEFAULTS, cleanup, checkResources };
