'use strict';
/**
 * Tests with made-up data only: no network, no PACT, no printer, no WhatsApp.
 * Run:  node --test tools/usage-report/test
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../lib/core');
const build = require('../lib/build');
const stateLib = require('../lib/state');
const src = require('../lib/source');
const { tick, DEFAULTS } = require('../run');

const DATE = '2026-12-25';
const ist = (hhmm, date = DATE) => new Date(core.atLocal(date, core.hm(hhmm.slice(0, 5)), 330) + (+(hhmm.slice(6) || 0)) * 1000).toISOString();
const cfgOf = (over = {}) => ({ ...DEFAULTS, messageFormat: 'long', stateDir: fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')), ...over, send: { ...DEFAULTS.send, ...(over.send || {}) } });

// ---- a pretend Supabase: tables in memory, files in memory, and it counts what was asked of it
function fakeReader(db) {
  const calls = [];
  return {
    calls,
    async rest(p) {
      calls.push(p);
      const [table, qs] = p.split('?');
      if (db.fail && db.fail.includes(table)) throw new Error(`${table}: HTTP 503`);
      let rows = (db.tables[table] || []).slice();
      // the pretend clock: a print job that does not exist yet is not there at the 6:00 snapshot
      if (db.clock && table === 'print_requests') rows = rows.filter((r) => Date.parse(r.created_at) <= db.clock);
      for (const part of (qs || '').split('&')) {
        const m = /^([a-z_]+)=(gte|lt)\.(.+)$/.exec(part);
        if (!m) continue;
        const [, col, op, val] = m;
        const cmp = (a) => { if (a == null) return false; const x = /T/.test(val) ? Date.parse(a) : a, y = /T/.test(val) ? Date.parse(val) : val; return op === 'gte' ? x >= y : x < y; };
        rows = rows.filter((r) => cmp(r[col]));
      }
      return rows;
    },
    async file(bucket, p) { const f = db.files[`${bucket}/${p}`]; return f ? { body: Buffer.from(f.body), modified: f.modified } : null; },
  };
}
const HEAD = 'JOB,Production Date,Batch Allocation,Product Code,Product Name,Warehouse,Request No,Request Unit,Request Qty,Issue No,Issue Units,Issue Qty,Receipt No,Receipt Units,Receipt Qty,RMIssueNo,RM Units,RM Qty,WIP No,WIP Unit,WIP Qty,PMIssue No,PM Unit,PM Qty,FG No,FG Units,FG Qty,Excess No,Excess Unit,Excess Qty,Secondary No,Secondary Unit,SecondryQty,Scrap No,Scrap Unit,Scrap Qty';
/** one Process Flow line: only the voucher columns that matter here */
function pfLine(job, batch, v = {}) {
  const c = new Array(36).fill('');
  c[0] = job; c[1] = '25/12/2026'; c[2] = `Batch ${batch}`;
  c[9] = v.issue || ''; c[18] = v.wip || ''; c[21] = v.pm || ''; c[24] = v.fg || ''; c[30] = v.sp || '';
  return c.map((x) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x)).join(',');
}
const csv = (lines) => [HEAD, ...lines].join('\r\n');
const tspl = (n, style = 'each') => 'SIZE 100 mm, 100 mm\r\nGAP 3 mm,0\r\nCLS\r\nTEXT 10,10,"3",0,1,1,"X"\r\n' + (style === 'each' ? 'PRINT 1\r\nCLS\r\nTEXT 10,10,"3",0,1,1,"X"\r\n'.repeat(n - 1) + 'PRINT 1\r\n' : `PRINT ${n}\r\n`);
const q = (ref, status, doc, job, batch, finished, created) => ({ ref, status, pact_doc: doc, job_name: job, batch, production_date: DATE, created_at: created || finished, finished_at: finished, updated_at: finished });

/** A day at the factory, all made up. `at` decides what the 6:00 snapshot sees and what the noon report sees. */
function world() {
  const before = [                                   // already in PACT at 6:00
    pfLine('JOB OLD', 1, { issue: 'SIP-26-27/5000', wip: 'RFP-26-27/100', fg: 'FGRN-26-27/900', sp: 'SSP-26-27/400' }),
  ];
  const during = [
    pfLine('Created by AI - RAJMA 25-12-2026 3BATCH', 1, { wip: 'RFP-26-27/101' }),                 // posted by the Dashboard robot
    pfLine('Created by AI - RAJMA 25-12-2026 3BATCH', 2, { wip: 'RFP-26-27/102' }),                 // typed in PACT by a person
    pfLine('Created by AI - RAJMA 25-12-2026 3BATCH', 3, { wip: 'RFP-26-27/103' }),                 // Dashboard tried and failed, then a voucher appeared: Unknown
    pfLine('Created by AI - POHA 25-12-2026 6BATCH', 1, { fg: 'FGRN-26-27/901', issue: 'SIP-26-27/5001, SIP-26-27/5002', pm: 'ISP2-26-27/70' }),
    pfLine('Created by AI - POHA 25-12-2026 6BATCH', 2, { fg: 'FGRN-26-27/902', issue: 'SIP-26-27/5001' }),   // same issue voucher on a second line
    pfLine('Created by AI - POHA CARTON SECONDARY', 1, { sp: 'SSP-26-27/401' }),
    pfLine('Created by AI - DAL CARTON SECONDARY', 1, { sp: 'SSP-26-27/402' }),
  ];
  const tables = {
    wip_pact_queue: [
      q('DASH-WIP-1', 'done', 'RFP-26-27/101', 'Created by AI - RAJMA 25-12-2026 3BATCH', 1, ist('07:10')),
      q('DASH-WIP-2', 'failed', null, 'Created by AI - RAJMA 25-12-2026 3BATCH', 3, ist('07:30')),
      q('DASH-WIP-0', 'done', 'RFP-26-27/100', 'JOB OLD', 1, ist('05:59:59')),                        // one second before the window
    ],
    fg_pact_queue: [q('DASH-FG-11', 'done', '26-27/901', 'Created by AI - POHA 25-12-2026 6BATCH', 1, ist('08:00'))],
    sp_pact_queue: [q('DASH-SP-21', 'done', '26-27/401', 'Created by AI - POHA CARTON SECONDARY', 1, ist('09:00'))],
    stock_issue_jobs: [{ id: 9, status: 'posted', result: { voucherNo: 'SIP-26-27/5002' }, job_name: 'Created by AI - POHA 25-12-2026 6BATCH', issue_date: DATE, created_at: ist('06:30'), updated_at: ist('06:40') }],
    pact_wip_receipts: [{ last_doc_date: DATE, entries: [
      { doc: 'RFP-26-27/100', date: DATE, seen: ist('05:59') }, { doc: 'RFP-26-27/101', date: DATE, seen: ist('07:12') },
      { doc: 'RFP-26-27/102', date: DATE, seen: ist('07:20') }, { doc: 'RFP-26-27/103', date: DATE, seen: ist('07:45') }] }],
    pact_fg_receipts: [{ last_doc_date: DATE, entries: [
      { doc: 'FGRN-26-27/900', date: '2026-12-24', seen: ist('06:05') }, { doc: 'FGRN-26-27/901', date: DATE, seen: ist('08:02') }, { doc: 'FGRN-26-27/902', date: DATE, seen: ist('08:30') }] }],
    print_devices: [
      { id: 'dev-mis', name: 'MIS Section', kind: 'android', active: true, last_seen: ist('12:09') },
      { id: 'dev-cold', name: 'Cold Section', kind: 'android', active: true, last_seen: ist('10:00') },     // went offline at 10:00
      { id: 'dev-old', name: 'Old Screen', kind: 'android', active: false, last_seen: ist('08:00', '2026-12-20') },
    ],
    print_requests: [
      // Submit & Print: 24 small stickers in ONE job, made 40 s after the FG post
      { id: 1, device_id: 'dev-mis', kind: 'fg', ref: 'DASH-FG-11', entry_id: 11, size: 'small', file_path: 'j/1.prn', copies: 1, status: 'printed', created_at: ist('08:00:40'), printed_at: ist('08:00:50') },
      { id: 2, device_id: 'dev-mis', kind: 'fg', ref: 'DASH-FG-11-SLIP', size: 'big', file_path: 'j/2.prn', copies: 1, status: 'printed', created_at: ist('08:00:45'), printed_at: ist('08:00:55') },
      // Reprint of a Dashboard-created receipt, by voucher number (5 stickers, one PRINT 5 command)
      { id: 3, device_id: 'dev-mis', kind: 'fg', ref: 'FGRN-901', entry_id: 901, size: 'big', file_path: 'j/3.prn', copies: 1, status: 'printed', created_at: ist('09:00'), printed_at: ist('09:00:10') },
      // Reprint of a PACT-created receipt through Android (3 stickers) + the same button pressed again (3 more)
      { id: 4, device_id: 'dev-cold', kind: 'fg', ref: 'FGRN-902', entry_id: 902, size: 'big', file_path: 'j/4.prn', copies: 1, status: 'printed', created_at: ist('09:30'), printed_at: ist('09:30:10') },
      { id: 5, device_id: 'dev-cold', kind: 'fg', ref: 'FGRN-902', entry_id: 902, size: 'big', file_path: 'j/4.prn', copies: 1, status: 'printed', created_at: ist('09:40'), printed_at: ist('09:40:10') },
      // failed and cancelled: never counted as stickers
      { id: 6, device_id: 'dev-cold', kind: 'fg', ref: 'FGRN-902', entry_id: 902, size: 'big', file_path: 'j/4.prn', copies: 1, status: 'failed', note: 'no TSC label printer is plugged into this screen', created_at: ist('09:50'), printed_at: null },
      { id: 7, device_id: 'dev-cold', kind: 'fg', ref: 'SSP-402', entry_id: 402, size: 'big', file_path: 'j/7.prn', copies: 1, status: 'cancelled', created_at: ist('09:55'), printed_at: null },
      // waiting on an offline screen
      { id: 8, device_id: 'dev-cold', kind: 'fg', ref: 'SSP-402', entry_id: 402, size: 'big', file_path: 'j/7.prn', copies: 1, status: 'queued', created_at: ist('11:00'), printed_at: null },
      // Secondary Submit & Print (2 carton stickers) and a test print that must be left out
      { id: 9, device_id: 'dev-cold', kind: 'sp', ref: 'DASH-SP-21', entry_id: 21, size: 'big', file_path: 'j/9.prn', copies: 1, status: 'printed', created_at: ist('09:00:50'), printed_at: ist('09:01') },
      { id: 10, device_id: 'dev-mis', kind: 'fg', ref: 'CALIBRATE-1@TEAT1', size: 'big', file_path: 'j/9.prn', copies: 1, status: 'printed', created_at: ist('10:00'), printed_at: ist('10:00:05') },
      // boundaries: printed 05:59:59 (out), 11:59:59 (in), 12:00:00 (out)
      { id: 11, device_id: 'dev-mis', kind: 'fg', ref: 'FGRN-900', entry_id: 900, size: 'big', file_path: 'j/b.prn', copies: 1, status: 'printed', created_at: ist('05:59:50'), printed_at: ist('05:59:59') },
      { id: 12, device_id: 'dev-mis', kind: 'fg', ref: 'FGRN-900', entry_id: 900, size: 'big', file_path: 'j/b.prn', copies: 1, status: 'printed', created_at: ist('11:59:50'), printed_at: ist('11:59:59') },
      { id: 13, device_id: 'dev-mis', kind: 'fg', ref: 'FGRN-900', entry_id: 900, size: 'big', file_path: 'j/b.prn', copies: 1, status: 'printed', created_at: ist('11:59:55'), printed_at: ist('12:00:00') },
      // a WIP slip (WIP prints no stickers)
      { id: 14, device_id: 'dev-mis', kind: 'wip', ref: 'DASH-WIP-1-SLIP', size: 'slip', file_path: 'j/2.prn', copies: 1, status: 'printed', created_at: ist('07:11'), printed_at: ist('07:11:05') },
    ],
    fg_print_jobs: [{ ref: 'DASH-FG-11', reprints: 0, updated_at: ist('08:01') }],
  };
  const files = {
    'fg-robot/j/1.prn': { body: tspl(24) }, 'fg-robot/j/2.prn': { body: '\x1b@slip text\n' }, 'fg-robot/j/3.prn': { body: tspl(5, 'one') },
    'fg-robot/j/4.prn': { body: tspl(3) }, 'fg-robot/j/7.prn': { body: tspl(2) }, 'fg-robot/j/9.prn': { body: tspl(2) }, 'fg-robot/j/b.prn': { body: tspl(1) },
  };
  const db = { tables, files, before, during };
  db.at = (when) => {                                  // 'start' = what PACT shows at 6:00, 'noon' = after the window
    db.clock = when === 'start' ? Date.parse(ist('06:00')) : null;
    files[`pact-reports/${DATE}/process-flow.csv`] = when === 'start'
      ? { body: csv(before), modified: new Date(Date.parse(ist('05:58'))).toUTCString() }
      : { body: csv(before.concat(during)), modified: new Date(Date.parse(ist('12:03'))).toUTCString() };
    return db;
  };
  return db.at('start');
}

async function fullReport(db, cfg, over = {}) {
  const snap = over.noSnapshot ? null : await build.takeSnapshot(fakeReader(db.at('start')), DATE, cfg, Date.parse(ist('06:00')));
  if (over.afterSnapshot) over.afterSnapshot(db);
  return build.buildReport({ reader: fakeReader(db.at('noon')), date: DATE, cfg, snapshot: snap, pactPrint: over.pactPrint || null, nowMs: Date.parse(ist('12:10')) });
}

test('transactions: Dashboard, PACT and Unknown are told apart by voucher number, each counted once', async () => {
  const r = await fullReport(world(), cfgOf());
  const t = r.transactions;
  assert.deepStrictEqual([t.wip.dashboard, t.wip.pact, t.wip.unknown], [1, 1, 1]);   // 101 robot, 102 person, 103 after a failed try = Unknown
  assert.deepStrictEqual(t.wip.unknownDocs, ['RFP-26-27/103']);
  assert.deepStrictEqual([t.fg.dashboard, t.fg.pact, t.fg.unknown], [1, 1, 0]);      // 901 robot, 902 person; 900 was there before
  assert.deepStrictEqual([t.sp.dashboard, t.sp.pact], [1, 1]);
  assert.deepStrictEqual([t.issue.dashboard, t.issue.pact], [1, 2]);                 // 5002 dashboard; 5001 (on two lines, once) + ISP2 70
  assert.match(r.text, /Total Dashboard: 4\nTotal PACT: 5\nUnknown: 1\nDashboard Usage: 44\.4%/);
});

test('window boundaries: 05:59:59 is out, 06:00:00 in, 11:59:59 in, 12:00:00 out', () => {
  const w = core.windowOf(DATE, DEFAULTS);
  assert.deepStrictEqual(['05:59:59', '06:00:00', '11:59:59', '12:00:00'].map((t) => core.inWin(ist(t), w)), [false, true, true, false]);
  assert.strictEqual(new Date(w.start).toISOString(), '2026-12-25T00:30:00.000Z');   // 6:00 AM India time
});

test('window and send time come from the config, no code change', async () => {
  const cfg = cfgOf({ windowStart: '07:15', windowEnd: '09:00', sendAt: '09:05' });
  const r = await build.buildReport({ reader: fakeReader(world().at('noon')), date: DATE, cfg, snapshot: null, pactPrint: null, nowMs: Date.parse(ist('12:10')) });
  assert.match(r.text, /Reporting Time: 7:15 AM - 9:00 AM/);
  assert.strictEqual(r.transactions.wip.dashboard, 0);                               // 07:10 is before the new window
  assert.deepStrictEqual([r.transactions.wip.pact, r.transactions.wip.unknown], [1, 1]);   // 102 typed in PACT; 103 follows a failed Dashboard try = Unknown
  // an end before the start means the next day, and a send time before the end means the next day too
  const w24 = core.windowOf(DATE, { ...DEFAULTS, windowStart: '04:00', windowEnd: '04:00', sendAt: '04:00' });
  assert.deepStrictEqual([w24.end - w24.start, w24.sendAt - w24.end, new Date(w24.start).toISOString()], [86400000, 0, '2026-12-24T22:30:00.000Z']);
});

test('screen printing: Submit & Print, both kinds of Reprint, many stickers in one job, failed / cancelled / waiting', async () => {
  const r = await fullReport(world(), cfgOf());
  const p = r.printing, t = p.totals;
  assert.deepStrictEqual([t.submitPrint, t.submitPrintJobs], [26, 2]);               // 24 (one job) + 2 carton stickers
  assert.deepStrictEqual([t.reprintDash, t.reprintDashJobs], [5, 1]);                // FGRN-901 was made by the Dashboard
  assert.deepStrictEqual([t.reprintPact, t.reprintPactJobs], [7, 3]);                // FGRN-902 twice (3+3) + FGRN-900 at 11:59:59 (1)
  const mis = p.screens.find((s) => s.name === 'MIS Section'), cold = p.screens.find((s) => s.name === 'Cold Section');
  assert.deepStrictEqual([mis.stickers, mis.stickerJobs, mis.slips], [30, 3, 2]);
  assert.deepStrictEqual([cold.stickers, cold.stickerJobs, cold.failedJobs, cold.cancelledJobs, cold.waitingJobs], [8, 3, 1, 1, 1]);
  assert.strictEqual(t.tests, 1);
  assert.match(r.text, /Total Android: 38/);
  // the same rows handed in twice are still the same jobs
  const again = core.classifyPrints({ rows: p.events.concat(p.events).map((e) => ({ id: e.id, ref: e.ref, device_id: 'x', status: 'printed', created_at: e.printed_at, printed_at: e.printed_at, labels: e.labels })), queues: {}, devices: [], w: core.windowOf(DATE, DEFAULTS), cfg: DEFAULTS });
  assert.strictEqual(again.events.length, p.events.length);
});

test('a Reprint that re-used the same print job is found through the dashboard reprint counter', async () => {
  const db = world();
  const r = await fullReport(db, cfgOf(), { afterSnapshot: (d) => { d.tables.fg_print_jobs[0].reprints = 2; } });
  assert.deepStrictEqual([r.printing.totals.reprintDash, r.printing.totals.reprintDashJobs], [5 + 2 * 24, 3]);
  assert.strictEqual(r.printing.totals.submitPrint, 26);                             // the first print stays a Submit & Print
});

test('label counting reads the label file, never "1 job = 1 sticker"', () => {
  assert.strictEqual(core.countLabels(tspl(24)).labels, 24);
  assert.strictEqual(core.countLabels(tspl(110, 'one')).labels, 110);
  assert.strictEqual(core.countLabels('SIZE 50 mm, 50 mm\nPRINT 2,3\n').labels, 6);
  assert.strictEqual(core.countLabels('\x1b@receipt slip PRINT 5 in the text').tspl, false);
});

test('offline screen: shown as Unavailable, what it printed before stays counted, and its late print is counted when it happens', async () => {
  const db = world();
  const r = await fullReport(db, cfgOf());
  assert.match(r.text, /Cold Section: Unavailable \(last seen 25-Dec-2026 10:00\)/);
  assert.match(r.text, /MIS Section: Online/);
  assert.doesNotMatch(r.text, /Old Screen/);                                         // a removed screen is not listed
  assert.match(r.text, /Cold Section: 8 stickers \(3 jobs\).*1 waiting/);
  // the screen comes back at 12:30 and prints the waiting job: outside this window, so not in this report, counted once in the window it printed in
  db.tables.print_requests.find((x) => x.id === 8).status = 'printed';
  db.tables.print_requests.find((x) => x.id === 8).printed_at = ist('12:30');
  const late = await build.buildReport({ reader: fakeReader(db.at('noon')), date: DATE, cfg: cfgOf({ windowStart: '12:00', windowEnd: '18:00', sendAt: '18:05' }), snapshot: null, pactPrint: null, nowMs: Date.parse(ist('18:05')) });
  assert.deepStrictEqual([late.printing.totals.reprintPact, late.printing.totals.reprintPactJobs], [3, 2]);   // the late job (2) + the 12:00:00 job (1)
});

test('missing data is written as Unavailable, never as zero', async () => {
  const db = world();
  // no snapshot: Material Issue and Secondary cannot be told
  const a = await fullReport(db, cfgOf(), { noSnapshot: true });
  assert.match(a.text, /Material Issue: Dashboard 1 \| PACT Unavailable/);
  assert.match(a.text, /Total PACT: Unavailable/);
  assert.match(a.text, /Dashboard Usage: Unavailable/);
  assert.strictEqual(a.transactions.wip.pact, 1);                                    // WIP still known from first-seen times
  // PACT was last read before the window closed: PACT side unavailable, report not complete
  const cfg = cfgOf();
  const snap = await build.takeSnapshot(fakeReader(db.at('start')), DATE, cfg, Date.parse(ist('06:00')));
  db.at('noon'); db.files[`pact-reports/${DATE}/process-flow.csv`].modified = new Date(Date.parse(ist('11:40'))).toUTCString();
  const b = await build.buildReport({ reader: fakeReader(db), date: DATE, cfg, snapshot: snap, pactPrint: null, nowMs: Date.parse(ist('12:10')) });
  assert.strictEqual(b.complete, false);
  assert.match(b.text, /WIP: Dashboard 1 \| PACT Unavailable/);
  assert.match(b.text, /Data sync: Unavailable \(PACT last read at 11:40, before the window closed\)/);
  // print jobs table not readable
  db.fail = ['print_requests'];
  const c = await build.buildReport({ reader: fakeReader(db.at('noon')), date: DATE, cfg, snapshot: snap, pactPrint: null, nowMs: Date.parse(ist('12:10')) });
  assert.match(c.text, /Total Android: Unavailable/);
  assert.match(c.text, /Direct PACT: Unavailable \(PACT print log reader not installed on any PC\)/);
  assert.strictEqual(c.complete, false);
});

test('direct PACT printing from the Windows print log: jobs and pages, de-duplicated, late lines kept apart', async () => {
  const ev = (record, time, pages, printer = 'TSC TE244') => ({ pc: 'OFFICE-PC', record, time, printer, document: 'PACT Label', pages });
  const pactPrint = { heartbeats: { 'OFFICE-PC': ist('12:05') }, events: [
    ev(1, ist('07:00'), 12), ev(1, ist('07:00'), 12),            // the same Windows record uploaded twice
    ev(2, ist('08:00'), 40), ev(3, ist('12:00'), 9),             // 12:00:00 is outside
    ev(4, ist('20:00', '2026-12-24'), 5),                        // yesterday evening, arrived late
    ev(5, ist('09:00'), 3, 'iR C3020'),                          // an office paper printer: not a sticker
  ] };
  const r = await fullReport(world(), cfgOf(), { pactPrint });
  assert.deepStrictEqual([r.pactPrint.available, r.pactPrint.jobs, r.pactPrint.pages, r.pactPrint.late], [true, 2, 52, 1]);
  assert.match(r.text, /Direct PACT: 2 jobs \/ 52 pages \(stickers not verified\)/);
  assert.match(r.text, /Android Printing Usage: Unavailable/);                       // not verified = no percentage
  const v = await fullReport(world(), cfgOf({ pactPrintPagesAreLabels: true }), { pactPrint });
  assert.match(v.text, /Direct PACT: 2 jobs \/ 52 stickers/);
  assert.match(v.text, /Android Printing Usage: 42\.2%/);                            // 38 / (38 + 52)
  // a PC whose reader stopped reporting at 9:00 makes the figure Unavailable
  const stale = await fullReport(world(), cfgOf(), { pactPrint: { ...pactPrint, heartbeats: { 'OFFICE-PC': ist('09:00') } } });
  assert.match(stale.text, /Direct PACT: Unavailable \(no fresh print log from OFFICE-PC\)/);
});

// ---------- the scheduler: once a day, retries, no duplicates, restart-safe, cleanup ----------
function tokenCfg(over = {}) {
  const cfg = cfgOf(over);
  const tf = path.join(cfg.stateDir, 'token.txt'); fs.writeFileSync(tf, 'test-token');
  cfg.send = { mode: 'whatsapp-cloud', tokenFile: tf, phoneNumberId: '111', apiBase: 'http://whatsapp.invalid/v0', to: [{ group: 'GROUP-1' }], ...(over.send || {}) };
  return cfg;
}
/** a pretend WhatsApp API: fails as many times as told, then accepts */
function fakeWhatsApp(failures) {
  const sent = [];
  const f = async (url, o) => {
    if (failures-- > 0) return { ok: false, status: 503, json: async () => ({ error: { message: 'service unavailable' } }) };
    sent.push({ url, body: JSON.parse(o.body), auth: o.headers.Authorization });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.${sent.length}` }] }) };
  };
  f.sent = sent; return f;
}
const run = (cfg, db, st, when, wa) => tick({ cfg, state: st, reader: fakeReader(db), nowMs: Date.parse(ist(when)), fetchImpl: wa });

test('daily run: snapshot at 6, one send after 12, failure then retry, never twice, cleanup only after delivery', async () => {
  const cfg = tokenCfg(), st = stateLib.open(cfg.stateDir), db = world(), wa = fakeWhatsApp(2);
  fs.writeFileSync(st.p('pact-print', 'events-OFFICE-PC.jsonl'), [
    { pc: 'OFFICE-PC', record: 1, time: ist('07:00'), printer: 'TSC TE244', pages: 12 },
    { pc: 'OFFICE-PC', record: 2, time: ist('13:00'), printer: 'TSC TE244', pages: 4 },       // after the window: must be kept
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(st.p('pact-print', 'heartbeat-OFFICE-PC.json'), JSON.stringify({ pc: 'OFFICE-PC', at: ist('12:06') }));

  assert.deepStrictEqual(await run(cfg, db, st, '05:50', wa), []);                    // before the window: nothing
  assert.deepStrictEqual(await run(cfg, db, st, '06:00', wa), [`snapshot ${DATE}`]);
  assert.deepStrictEqual(await run(cfg, db, st, '06:05', wa), []);                    // snapshot is taken once
  db.at('noon');
  assert.deepStrictEqual(await run(cfg, db, st, '12:05', wa), []);                    // before the send time
  assert.deepStrictEqual(await run(cfg, db, st, '12:10', wa), [`failed ${DATE}`]);    // WhatsApp down
  assert.ok(fs.existsSync(st.p('snapshots', `${DATE}.json`)) && fs.existsSync(st.p('reports', `${DATE}.txt`)));   // kept on failure
  const frozen = fs.readFileSync(st.p('reports', `${DATE}.txt`), 'utf8');
  assert.deepStrictEqual(await run(cfg, db, st, '12:15', wa), [`failed ${DATE}`]);
  assert.deepStrictEqual(await run(cfg, db, st, '12:20', wa), [`sent ${DATE}`, `cleanup ${DATE}`]);
  assert.strictEqual(wa.sent.length, 1);
  assert.strictEqual(wa.sent[0].body.text.body, frozen);                              // the retry sent exactly the report built first
  assert.deepStrictEqual([wa.sent[0].body.recipient_type, wa.sent[0].body.to], ['group', 'GROUP-1']);
  assert.match(frozen, /Direct PACT: 1 jobs \/ 12 pages/);
  // nothing more, however often it runs (also after a restart: the state is on disk)
  assert.deepStrictEqual(await run(cfg, db, stateLib.open(cfg.stateDir), '12:25', wa), []);
  assert.deepStrictEqual(await run(cfg, db, stateLib.open(cfg.stateDir), '18:00', wa), []);
  assert.strictEqual(wa.sent.length, 1);
  // cleanup: temporary files of that report gone, the later print line kept, the ledger keeps the proof
  assert.ok(!fs.existsSync(st.p('snapshots', `${DATE}.json`)) && !fs.existsSync(st.p('reports', `${DATE}.txt`)) && !fs.existsSync(st.p('reports', `${DATE}.json`)));
  const left = fs.readFileSync(st.p('pact-print', 'events-OFFICE-PC.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepStrictEqual(left.map((e) => e.record), [2]);
  const led = st.ledger()[DATE];
  assert.deepStrictEqual([led.status, led.attempts, led.cleaned, led.sentTo['group:GROUP-1']], ['sent', 3, true, 'wamid.1']);
  assert.doesNotMatch(fs.readFileSync(st.p('run.log'), 'utf8') + JSON.stringify(led), /test-token/);   // the token is never written anywhere
});

test('delayed PACT data: waits, then sends with Unavailable instead of guessing', async () => {
  const cfg = tokenCfg({ waitForDataMinutes: 30 }), st = stateLib.open(cfg.stateDir), db = world(), wa = fakeWhatsApp(0);
  await run(cfg, db, st, '06:00', wa);
  db.at('noon'); db.files[`pact-reports/${DATE}/process-flow.csv`].modified = new Date(Date.parse(ist('11:30'))).toUTCString();
  assert.deepStrictEqual(await run(cfg, db, st, '12:10', wa), [`waiting ${DATE}`]);
  assert.deepStrictEqual(await run(cfg, db, st, '12:30', wa), [`waiting ${DATE}`]);
  assert.strictEqual(wa.sent.length, 0);
  assert.deepStrictEqual(await run(cfg, db, st, '12:41', wa), [`sent ${DATE}`, `cleanup ${DATE}`]);
  assert.match(wa.sent[0].body.text.body, /Total PACT: Unavailable/);
  // and when the data does arrive in time, it is used
  const cfg2 = tokenCfg({ waitForDataMinutes: 30 }), st2 = stateLib.open(cfg2.stateDir), db2 = world(), wa2 = fakeWhatsApp(0);
  await run(cfg2, db2, st2, '06:00', wa2);
  db2.at('noon'); db2.files[`pact-reports/${DATE}/process-flow.csv`].modified = new Date(Date.parse(ist('11:30'))).toUTCString();
  await run(cfg2, db2, st2, '12:10', wa2);
  db2.at('noon');
  assert.deepStrictEqual(await run(cfg2, db2, st2, '12:15', wa2), [`sent ${DATE}`, `cleanup ${DATE}`]);
  assert.match(wa2.sent[0].body.text.body, /Total PACT: 5/);
});

test('restart safety: PC off at noon sends late once; a stop in the middle of a send is held for a check, not sent again', async () => {
  // PC was off from 11:00 to 15:00
  const cfg = tokenCfg(), st = stateLib.open(cfg.stateDir), db = world(), wa = fakeWhatsApp(0);
  await run(cfg, db, st, '06:00', wa);
  db.at('noon');
  assert.deepStrictEqual(await run(cfg, db, st, '15:00', wa), [`sent ${DATE}`, `cleanup ${DATE}`]);
  assert.strictEqual(wa.sent.length, 1);
  // a run that died while the message was on its way
  const cfg2 = tokenCfg(), st2 = stateLib.open(cfg2.stateDir), db2 = world(), wa2 = fakeWhatsApp(0);
  await run(cfg2, db2, st2, '06:00', wa2);
  db2.at('noon');
  st2.setLedger(DATE, { status: 'sending', attempts: 1, inflight: 'GROUP-1' });
  fs.writeFileSync(st2.p('lock'), '999'); const old = new Date(Date.now() - 20 * 60000); fs.utimesSync(st2.p('lock'), old, old);   // the dead run's lock
  assert.deepStrictEqual(await run(cfg2, db2, st2, '12:20', wa2), [`check ${DATE}`]);
  assert.deepStrictEqual(await run(cfg2, db2, st2, '12:25', wa2), []);
  assert.strictEqual(wa2.sent.length, 0);
  assert.ok(fs.existsSync(st2.p('snapshots', `${DATE}.json`)));                         // nothing cleaned while delivery is not confirmed
  // two runs at the same moment: the second one steps aside
  const cfg3 = tokenCfg(), st3 = stateLib.open(cfg3.stateDir);
  assert.strictEqual(st3.lock(), true); assert.deepStrictEqual(await run(cfg3, world(), st3, '06:00', wa), ['locked']); st3.unlock();
});

test('sending switched off (the default): report is built and held, nothing is sent, nothing is deleted', async () => {
  const cfg = cfgOf(), st = stateLib.open(cfg.stateDir), db = world(), wa = fakeWhatsApp(0);
  await run(cfg, db, st, '06:00', wa);
  db.at('noon');
  assert.deepStrictEqual(await run(cfg, db, st, '12:10', wa), [`held ${DATE}`]);
  assert.deepStrictEqual(await run(cfg, db, st, '12:15', wa), []);
  assert.strictEqual(wa.sent.length, 0);
  assert.ok(fs.existsSync(st.p('outbox', `${DATE}.txt`)) && fs.existsSync(st.p('snapshots', `${DATE}.json`)));
});

test('the reader can only read: every request it makes is a GET, and the key is not in any URL', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-env-'));
  fs.writeFileSync(path.join(dir, 'env'), 'SUPABASE_URL=https://example.invalid\nSUPABASE_SERVICE_KEY=secret-key-123\n');
  const seen = [];
  const f = async (url, o) => { seen.push({ url, method: o.method, body: o.body }); return { ok: true, status: 200, json: async () => [], arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => null } }; };
  const reader = src.makeReader({ envFile: path.join(dir, 'env') }, f);
  await build.takeSnapshot(reader, DATE, DEFAULTS, Date.parse(ist('06:00')));
  await build.buildReport({ reader, date: DATE, cfg: DEFAULTS, snapshot: null, pactPrint: null, nowMs: Date.parse(ist('12:10')) });
  assert.ok(seen.length > 10);
  assert.ok(seen.every((c) => c.method === 'GET' && c.body === undefined));
  assert.ok(seen.every((c) => !c.url.includes('secret-key-123')));
});

test('direct PACT printing from the Windows print counters (no administrator): one line may hold several jobs', async () => {
  const c = (rec, time, jobs, pages) => ({ pc: 'OFFICE-PC', record: rec, time, printer: 'TSC TE244', jobs, pages, source: 'counter' });
  const pactPrint = { heartbeats: { 'OFFICE-PC': ist('12:05') }, events: [c('c1', ist('07:05'), 3, 0), c('c1', ist('07:05'), 3, 0), c('c2', ist('11:55'), 2, 4), c('c3', ist('12:05'), 1, 1)] };
  const r = await fullReport(world(), cfgOf(), { pactPrint });
  assert.deepStrictEqual([r.pactPrint.jobs, r.pactPrint.pages, r.pactPrint.fromCounters], [5, 4, true]);
  assert.ok(r.notes.some((n) => /print counters/.test(n)));
});

test('short message: per area, FG / WIP / Secondary, Android and Laptop; a transaction printed twice counts once', async () => {
  const db = world();
  db.tables.print_devices.push({ id: 'dev-lap', name: 'Cold Section Screen', kind: 'windows', active: true, last_seen: ist('12:09') });
  db.tables.print_requests.push({ id: 50, device_id: 'dev-lap', kind: 'wip', ref: 'DASH-WIP-1-SLIP', size: 'slip', file_path: 'j/2.prn', copies: 1, status: 'printed', created_at: ist('07:20'), printed_at: ist('07:20:05') });
  const cfg = cfgOf({ messageFormat: 'short', areas: [
    { name: 'Cold Section', android: ['Cold Section'], laptop: ['Cold Section Screen'] },
    { name: 'Momo Area', android: ['Momo Area'], laptop: [] },
    { name: 'MIS', android: ['MIS Section'], laptop: [] }] });
  const r = await fullReport(db, cfg);
  // MIS: FG = DASH-FG-11 (sticker + slip = 1) + FGRN-901 + FGRN-900 (printed 11:59:59) = 3; WIP slip DASH-WIP-1 = 1
  // Cold Section (offline since 10:00): FG = FGRN-902 (twice = 1), Secondary DASH-SP-21; its laptop printed one WIP slip
  assert.match(r.text, /\*Cold Section\*   Android \| Laptop\nFG: 1\* \| 0\nWIP: 0\* \| 1\nSecondary: 1\* \| 0/);
  assert.match(r.text, /\*Momo Area\*   Android \| Laptop\nFG: - \| -/);
  assert.match(r.text, /\*MIS\*   Android \| Laptop\nFG: 3 \| -\nWIP: 1 \| -\nSecondary: 0 \| -/);
  assert.match(r.text, /\* = device was not reachable/);
});

test('Dashboard vs Direct PACT from the PACT voucher report: marker + queue agree, disagreement is Unknown, lines counted once', () => {
  const head = 'Doc No,Document Type,CreatedDate,Narration,Doc Prefix,User Name,Doc Date';
  const text = [head,
    'RFP-26-27/101,34.000,25/12/2026,Entered by AI - DASH-WIP-1,26-27/,CARahul,25/12/2026',
    'RFP-26-27/101,34.000,25/12/2026,Entered by AI - DASH-WIP-1,26-27/,CARahul,25/12/2026',   // second line of the same voucher
    'RFP-26-27/102,34.000,25/12/2026,,26-27/,CARahul,25/12/2026',                             // typed in PACT
    'RFP-26-27/99,34.000,24/12/2026,,26-27/,CARahul,24/12/2026',                              // created yesterday
    'FGRN-26-27/901,34.000,25/12/2026,Created by AI,26-27/,CARahul,25/12/2026',
    'FGRN-26-27/902,34.000,25/12/2026,"note, with comma",26-27/,CARahul,25/12/2026',
    'FGRN-26-27/903,34.000,25/12/2026,,26-27/,CARahul,25/12/2026',                            // queue claims it, no marker
    'SSP-26-27/401,34.000,25/12/2026,,26-27/,CARahul,25/12/2026',
    'I-NB05/77,11.000,25/12/2026,,NB05/,API,25/12/2026',                                      // outlet POS invoice: not one of the four modules
  ].join('\r\n');
  const p = core.parseVoucherExport(text);
  assert.strictEqual(p.ok, true); assert.strictEqual(p.docs.size, 8);
  const queues = { issue: [], wip: [{ pact_doc: 'RFP-26-27/101' }], fg: [{ pact_doc: '26-27/901' }, { pact_doc: '26-27/903' }], sp: [], si: [], billIds: new Set() };
  const u = core.classifyUsage({ docs: p.docs, queues, date: DATE });
  assert.deepStrictEqual([u.wip.dashboard, u.wip.direct, u.wip.unknown], [1, 1, 0]);
  assert.deepStrictEqual([u.fg.dashboard, u.fg.direct, u.fg.unknown, u.fg.unknownDocs[0]], [1, 1, 1, 'FGRN-26-27/903']);
  assert.deepStrictEqual([u.sp.dashboard, u.sp.direct], [0, 1]);
  const t = core.renderUsage({ date: DATE, period: '6:00 AM - 12:00 PM', usage: u, notes: [] });
  assert.match(t, /\*WIP\*\nDashboard: 1\nDirect PACT: 1\nDashboard Usage: 50\.0%/);
  assert.doesNotMatch(t, /Material Issue/);                                              // owner 26 Dec: not in the daily message
  assert.match(t, /Total Dashboard Entries: 2\nTotal Direct PACT Entries: 3\nOverall Dashboard Usage: 40\.0%\nDirect PACT Usage: 60\.0%$/);
  assert.doesNotMatch(t, /Unknown Entries|do not agree/);                          // owner 26 Dec: no Unknown lines at the end
  // a 6:00 export as baseline: only what was created after it counts
  const u2 = core.classifyUsage({ docs: p.docs, queues, date: DATE, skip: new Set(['RFP-26-27/102']) });
  assert.strictEqual(u2.wip.direct, 0);
  // an unreadable queue makes that module Unavailable, not 0
  const u3 = core.classifyUsage({ docs: p.docs, queues: { ...queues, fg: null }, date: DATE });
  assert.match(core.renderUsage({ date: DATE, period: 'x', usage: u3, notes: [] }), /\*Primary FG\*\nUnavailable[\s\S]*Total Direct PACT Entries: Unavailable/);
  assert.strictEqual(core.parseVoucherExport('something else').ok, false);
});

test('daily usage message: exact creation times decide the 6-12 window; PACT read too early or missing = Unavailable, then retried', async () => {
  const v = (doc, hhmmss, narr = '') => ({ doc, created: `${DATE}T${hhmmss}.123`, narr });
  const vouchers = [
    v('RFP-26-27/101', '07:10:00', 'Entered by AI - DASH-WIP-1'), v('RFP-26-27/102', '07:20:00'),
    v('RFP-26-27/90', '05:59:59'), v('RFP-26-27/103', '11:59:59'), v('RFP-26-27/104', '12:00:00'),
    v('FGRN-26-27/901', '08:00:00', 'Created by AI'), v('FGRN-26-27/902', '08:30:00'),
    v('SSP-26-27/402', '09:30:00'), v('SIP-26-27/5001', '06:00:00'), v('ITP-26-27/1', '09:00:00'),
  ];
  const mk = () => { const cfg = tokenCfg({ messageFormat: 'usage', waitForDataMinutes: 30 }); return { cfg, st: stateLib.open(cfg.stateDir), db: world(), wa: fakeWhatsApp(0) }; };
  const go = (x, when, fetchVouchers) => tick({ cfg: x.cfg, state: x.st, reader: fakeReader(x.db), nowMs: Date.parse(ist(when)), fetchImpl: x.wa, fetchVouchers });
  const writer = (x, at, calls) => async (date) => { calls.n++; fs.writeFileSync(x.st.p('pact-vouchers', `${date}.json`), JSON.stringify({ date, fetchedAt: ist(at), vouchers })); return 'ok'; };

  const a = mk(), calls = { n: 0 };
  a.db.at('noon');
  assert.deepStrictEqual(await go(a, '12:10', writer(a, '12:10', calls)), [`sent ${DATE}`, `cleanup ${DATE}`]);
  const t = a.wa.sent[0].body.text.body;
  assert.match(t, /^\*SUKHNA DASHBOARD USAGE REPORT\*\nDate: 25-Dec-2026\nReporting Period: 6:00 AM - 12:00 PM/);
  assert.doesNotMatch(t, /Material Issue/);                                              // the SIP at 06:00:00 is not counted any more
  assert.match(t, /\*WIP\*\nDashboard: 1\nDirect PACT: 2\nDashboard Usage: 33\.3%/);      // 102 and 103; 90 (05:59:59) and 104 (12:00:00) are outside
  assert.match(t, /\*Primary FG\*\nDashboard: 1\nDirect PACT: 1\n/);
  assert.match(t, /\*Secondary\*\nDashboard: 0\nDirect PACT: 1\n/);
  assert.match(t, /Total Dashboard Entries: 2\nTotal Direct PACT Entries: 4\nOverall Dashboard Usage: 33\.3%\nDirect PACT Usage: 66\.7%\n\n\*Slips Printed \(Dashboard\)\*/);
  assert.ok(!fs.existsSync(a.st.p('pact-vouchers', `${DATE}.json`)));                      // temporary file removed after delivery
  assert.strictEqual(calls.n, 1);

  // PACT cannot be read: waits, tries again each run, then sends "Unavailable" (never zeros)
  const b = mk(), cb = { n: 0 };
  b.db.at('noon');
  const fail = async () => { cb.n++; return 'not logged in'; };
  assert.deepStrictEqual(await go(b, '12:10', fail), [`waiting ${DATE}`]);
  assert.deepStrictEqual(await go(b, '12:20', fail), [`waiting ${DATE}`]);
  assert.deepStrictEqual(await go(b, '12:41', fail), [`sent ${DATE}`, `cleanup ${DATE}`]);
  assert.strictEqual(cb.n, 3);
  assert.match(b.wa.sent[0].body.text.body, /\*WIP\*\nUnavailable[\s\S]*Total Dashboard Entries: Unavailable[\s\S]*PACT voucher data could not be read/);

  // a read taken before the window closed is not accepted; the next run reads again
  const c = mk(), cc = { n: 0 };
  c.db.at('noon');
  fs.writeFileSync(c.st.p('pact-vouchers', `${DATE}.json`), JSON.stringify({ date: DATE, fetchedAt: ist('11:50'), vouchers }));
  assert.deepStrictEqual(await go(c, '12:10', writer(c, '12:11', cc)), [`sent ${DATE}`, `cleanup ${DATE}`]);
  assert.strictEqual(cc.n, 1);
});

test('PACT fetch: only this report and the location list are added to the existing guard; rows are reduced to unique vouchers', () => {
  const pf = require('../pact-fetch');
  const guard = { apiPath: (u) => (u.split('/api/')[1] || '').split('?')[0] };
  const s = { guard, reportId: '10283' };
  const req = (method, url, body) => ({ method: () => method, url: () => url, postData: () => (body ? JSON.stringify(body) : null) });
  const base = 'http://h:1/PACTAPI/api/';
  assert.strictEqual(pf.extraAllowed(req('GET', base + 'Report/GetReport?param=[0,10283,%2210080%22,%22519%22,1]'), s), true);
  assert.strictEqual(pf.extraAllowed(req('GET', base + 'Report/GetReport?param=[0,10999,%2210080%22,%22519%22,1]'), s), false);
  assert.strictEqual(pf.extraAllowed(req('POST', base + 'Report/ReportDataSet', { QueryCode: 'RPT022', p2: '10283' }), s), true);
  assert.strictEqual(pf.extraAllowed(req('POST', base + 'Report/ReportDataSet', { QueryCode: 'RPT022', p2: '10247' }), s), false);
  assert.strictEqual(pf.extraAllowed(req('POST', base + 'Report/SaveReport', { id: 10283 }), s), false);
  assert.strictEqual(pf.extraAllowed(req('POST', base + 'Inventory/SaveDocument', { x: 1 }), s), false);
  assert.strictEqual(pf.extraAllowed(req('GET', base + 'Common/setAuditPrint?param=[4,50,10283]'), s), false);
  const text = JSON.stringify({ Columns: [['a', 'aVer', 'b', 'c', 'd', 'e', 'f', 'g']], Tables: [[
    { a: 'RFP-26-27/1', b: 34, c: '2026-12-25T08:00:01.5', d: null, e: '26-27/', f: 'U', g: 'x' },
    { a: 'RFP-26-27/1', b: 34, c: '2026-12-25T08:00:01.5', d: 'Entered by AI - DASH-WIP-9', e: '26-27/', f: 'U', g: 'x' },
    { a: 'REPORT TOTAL', b: null, c: null, d: null, e: null, f: null, g: null }]] });
  const r = pf.reduce(text);
  assert.deepStrictEqual([r.lines, r.vouchers.length, r.vouchers[0].narr, r.vouchers[0].created], [3, 1, 'Entered by AI - DASH-WIP-9', '2026-12-25T08:00:01.5']);
});

test('4:00 AM report for the last 24 hours: sent the next morning for the day before, Stock Inward included', async () => {
  const cfg = tokenCfg({ messageFormat: 'usage', windowStart: '04:00', windowEnd: '04:00', sendAt: '04:00', waitForDataMinutes: 30 });
  const st = stateLib.open(cfg.stateDir), db = world().at('noon'), wa = fakeWhatsApp(0);
  db.tables.bills = [{ id: 137 }];
  db.tables.si_pact_queue = [{ ref: 'DASH-SI-9', status: 'done', pact_doc: 'STI-26-27/50' }];
  const NEXT = '2026-12-26';
  const v = (doc, day, hhmmss, narr = '') => ({ doc, created: `${day}T${hhmmss}.000`, narr });
  const vouchers = [
    v('RFP-26-27/101', DATE, '07:10:00', 'Entered by AI - DASH-WIP-1'), v('RFP-26-27/102', DATE, '03:59:59'),   // 03:59:59 is before the window
    v('RFP-26-27/103', NEXT, '03:59:59'), v('RFP-26-27/104', NEXT, '04:00:00'),                                  // 04:00:00 next day is outside
    v('STI-26-27/60', DATE, '10:20:00', 'Sukhna Ops Dashboard bill #137'), v('STI-26-27/61', DATE, '09:00:00'),
    v('STI-26-27/62', DATE, '11:00:00', 'Sukhna Ops Dashboard bill #999'),                                       // no such Dashboard bill: Unknown
    v('STI-26-27/50', DATE, '12:00:00', 'Entered by AI - DASH-SI-9'),
  ];
  const asked = [];
  const fetchVouchers = async (date, to) => { asked.push([date, to]); fs.writeFileSync(st.p('pact-vouchers', `${date}.json`), JSON.stringify({ date, to, fetchedAt: ist('04:01', NEXT), vouchers })); return 'ok'; };
  const go = (when, day) => tick({ cfg, state: st, reader: fakeReader(db), nowMs: Date.parse(ist(when, day)), fetchImpl: wa, fetchVouchers });
  assert.deepStrictEqual(await go('03:55', NEXT), []);                              // not yet
  assert.deepStrictEqual(await go('04:01', NEXT), [`sent ${DATE}`, `cleanup ${DATE}`]);
  assert.deepStrictEqual(asked, [[DATE, NEXT]]);                                    // PACT is asked for both calendar days
  const t = wa.sent[0].body.text.body;
  assert.match(t, /Date: 25-Dec-2026\nReporting Period: 25-Dec 4:00 AM - 26-Dec 4:00 AM/);
  assert.match(t, /\*WIP\*\nDashboard: 1\nDirect PACT: 1\n/);
  assert.match(t, /\*Stock Inward\*\nDashboard: 2\nDirect PACT: 1\nDashboard Usage: 66\.7%\nUnknown: 1/);
  assert.deepStrictEqual(await go('04:06', NEXT), []);                              // once only
  assert.deepStrictEqual(await go('12:10', NEXT), []);                              // and nothing at the old noon time
  assert.strictEqual(wa.sent.length, 1);
});

test('slips and stickers printed through the Dashboard: first print and reprint apart, stickers read from the file', async () => {
  const cfg = { ...DEFAULTS, windowStart: '04:00', windowEnd: '04:00' };
  const w = core.windowOf(DATE, cfg);
  let id = 0;
  const job = (ref, size, when, over = {}) => ({ id: ++id, ref, size, file_path: `j/${ref}-${id}.prn`, copies: 1, status: 'printed', created_at: ist(when), printed_at: ist(when), labels: null, ...over });
  const rows = [
    job('DASH-WIP-1-SLIP', 'slip', '07:00'), job('DASH-WIP-1-SLIP', 'slip', '07:30'),                   // first, then a reprint
    job('DASH-WIP-2-SLIP', 'slip', '03:00'), job('DASH-WIP-2-SLIP', 'slip', '08:00'),                   // first print was before the window: only the reprint counts
    job('DASH-WIP-3-SLIP', 'slip', '09:00', { status: 'failed', printed_at: null }), job('DASH-WIP-3-SLIP', 'slip', '09:05'),   // a failed try is not a print
    job('RFP-26-27/11831-SLIP', 'slip', '10:00'),                                                        // voucher slip = Reprint slip button
    job('DASH-FG-5-SLIP', 'slip', '10:10'), job('FGRN-26-27/9302-SLIP', 'slip', '10:20'),
    job('DASH-FG-5', 'big', '10:11', { labels: 20 }),                                                    // big: 1 sticker a row
    job('DASH-FG-6', 'small', '11:00', { labels: 50, status: 'cancelled', printed_at: null, file_path: 'j/DASH-FG-6-small-1.prn' }),
    job('DASH-FG-6', 'small', '11:01', { labels: 1, file_path: 'j/DASH-FG-6-small-1-sample.prn' }),      // sample + rest = one first print
    job('DASH-FG-6', 'small', '11:02', { labels: 49, file_path: 'j/DASH-FG-6-small-1-rest.prn' }),       // small: 2 stickers a row
    job('DASH-FG-6', 'small', '13:00', { labels: 3 }),                                                   // printed again = reprint
    job('FGRN-9299', 'small', '12:00', { labels: 25 }), job('SSP-4631', 'big', '12:30', { labels: 18 }), // by voucher = Reprint stickers button
    job('DASH-SP-862', 'big', '12:40', { labels: 2 }),
    job('FGRN-9303', 'big', '12:50'),                                                                    // file not readable: not countable, never 0
    job('CALIBRATE-1@TEAT1', 'big', '12:55', { labels: 1 }), job('SI STI-26-27/2985', 'small', '12:56', { labels: 2 }),
    job('DASH-FG-7', 'big', '04:10', { labels: 9, printed_at: ist('04:10', '2026-12-26') }),             // printed after the window closed
  ];
  const p = core.classifyPrintUsage({ rows, w, cfg });
  assert.deepStrictEqual(p.slips, { wip: { first: 2, reprint: 3, unread: 0 }, fg: { first: 1, reprint: 1, unread: 0 }, sp: { first: 0, reprint: 0, unread: 0 } });
  assert.deepStrictEqual(p.stickers, { wip: { first: 0, reprint: 0, unread: 0 }, fg: { first: 20 + 100, reprint: 6 + 50, unread: 1 }, sp: { first: 2, reprint: 18, unread: 0 } });
  assert.strictEqual(p.other, 1);                                                                        // the Stock Inward label job: not in these counts
  const usage = Object.fromEntries(core.USAGE_MODULES.map((m) => [m.key, { dashboard: 1, direct: 1, unknown: m.key === 'fg' ? 1 : 0, unknownDocs: [] }]));
  const t = core.renderUsage({ date: DATE, period: 'x', usage, notes: [], prints: p });
  assert.match(t, /Direct PACT Usage: 50\.0%\n\n\*Slips Printed \(Dashboard\)\*\nWIP: 2\nWIP Reprint: 3\nPrimary FG: 1\nPrimary FG Reprint: 1\n\n\*Stickers Printed \(Dashboard\)\*\nPrimary FG: 120\nPrimary FG Reprint: 56\nPrimary FG not countable: 1 print jobs\nSecondary: 2\nSecondary Reprint: 18$/);
  assert.match(t, /\*Primary FG\*\nDashboard: 1\nDirect PACT: 1\nDashboard Usage: 50\.0%\nUnknown: 1\n/);   // the per-module Unknown line stays
  assert.doesNotMatch(t, /Unknown Entries/);
  // print jobs not readable: the section says Unavailable, the report is not complete (so the run waits and tries again)
  const db = world().at('noon'); db.fail = ['print_requests'];
  const b = await build.buildUsage({ reader: fakeReader(db), date: DATE, cfg, fetched: null, nowMs: Date.parse(ist('12:10')) });
  assert.match(b.text, /\*Slips Printed \(Dashboard\)\*\nUnavailable\n\n\*Stickers Printed \(Dashboard\)\*\nUnavailable/);
  assert.strictEqual(b.complete, false);
  // and through the reader: the label rows come from each sticker file that printed in the window
  const db2 = world().at('noon');
  db2.tables.print_requests = [
    { id: 1, ref: 'DASH-FG-5', size: 'big', file_path: 'a.prn', copies: 1, status: 'printed', created_at: ist('10:11'), printed_at: ist('10:11') },
    { id: 2, ref: 'FGRN-9299', size: 'small', file_path: 'b.prn', copies: 1, status: 'printed', created_at: ist('12:00'), printed_at: ist('12:00') },
    { id: 3, ref: 'DASH-WIP-1-SLIP', size: 'slip', file_path: 'c.prn', copies: 1, status: 'printed', created_at: ist('07:00'), printed_at: ist('07:00') },
  ];
  db2.files['fg-robot/a.prn'] = { body: 'SIZE 100 mm,100 mm\r\nPRINT 1,1\r\nPRINT 1,1\r\nPRINT 3\r\n' };
  db2.files['fg-robot/b.prn'] = { body: 'SIZE 103 mm,50 mm\r\nPRINT 1,1\r\nPRINT 1,1\r\n' };
  const c = await build.buildUsage({ reader: fakeReader(db2), date: DATE, cfg, fetched: null, nowMs: Date.parse(ist('12:10')) });
  assert.deepStrictEqual([c.prints.stickers.fg, c.prints.slips.wip.first], [{ first: 5, reprint: 4, unread: 0 }, 1]);
});

// ---------- server copy (owner 28 Dec: PACT server, 3 AM to 3 AM, no Claude) ----------
const SERVER = { messageFormat: 'usage', windowStart: '03:00', windowEnd: '03:00', sendAt: '03:00', waitForDataMinutes: 180 };
function serverRun(over = {}) {
  const cfg = tokenCfg({ ...SERVER, ...over });
  const st = stateLib.open(cfg.stateDir), db = world().at('noon'), wa = fakeWhatsApp(0);
  const v = (doc, day, hhmmss, narr = '') => ({ doc, created: `${day}T${hhmmss}.000`, narr });
  const asked = [];
  const fetchVouchers = async (date, to) => {
    asked.push(date);
    const next = core.addDays(date, 1);
    fs.writeFileSync(st.p('pact-vouchers', `${date}.json`), JSON.stringify({ date, to, fetchedAt: ist('03:05', next), vouchers: [
      v('RFP-26-27/101', date, '07:10:00', 'Entered by AI - DASH-WIP-1'), v('RFP-26-27/102', date, '02:59:59'),   // before the window
      v('RFP-26-27/103', next, '02:59:59'), v('RFP-26-27/104', next, '03:00:00'),                                // next day: in / out
    ] }));
    return 'ok';
  };
  return { cfg, st, db, wa, asked, fetchVouchers };
}

test('server: 3 AM to 3 AM, sent once after 3:00 next morning, no Unknown lines at the end', async () => {
  const s = serverRun(), NEXT = '2026-12-26';
  const go = (when) => tick({ cfg: s.cfg, state: s.st, reader: fakeReader(s.db), nowMs: Date.parse(ist(when, NEXT)), fetchImpl: s.wa, fetchVouchers: s.fetchVouchers });
  assert.deepStrictEqual(await go('02:55'), []);
  assert.deepStrictEqual(await go('03:06'), [`sent ${DATE}`, `cleanup ${DATE}`]);
  const t = s.wa.sent[0].body.text.body;
  assert.match(t, /Reporting Period: 25-Dec 3:00 AM - 26-Dec 3:00 AM/);
  assert.match(t, /\*WIP\*\nDashboard: 1\nDirect PACT: 1\n/);                     // 101 robot + 103 (02:59:59 next day); 102 and 104 outside
  assert.doesNotMatch(t, /Unknown Entries/);
  assert.deepStrictEqual(await go('03:11'), []);
  assert.strictEqual(s.wa.sent.length, 1);
});

test('server: no room on the machine = PACT is not opened, the report waits and goes out once there is room', async () => {
  const s = serverRun(), NEXT = '2026-12-26';
  let room = { ok: false, why: 'free memory 700 MB < 1200 MB' };
  const go = (when) => tick({ cfg: s.cfg, state: s.st, reader: fakeReader(s.db), nowMs: Date.parse(ist(when, NEXT)), fetchImpl: s.wa, fetchVouchers: s.fetchVouchers, checkResources: async () => room });
  assert.deepStrictEqual(await go('03:05'), [`waiting ${DATE}`]);
  assert.deepStrictEqual(s.asked, []);                                              // PACT was not touched
  assert.match(fs.readFileSync(s.st.p('run.log'), 'utf8'), /put off: free memory 700 MB/);
  room = { ok: true };
  assert.deepStrictEqual(await go('03:10'), [`sent ${DATE}`, `cleanup ${DATE}`]);
  assert.deepStrictEqual(s.asked, [DATE]);
});

test('server: a day missed while the machine was off is built later, once; never frozen as Unavailable', async () => {
  const s = serverRun({ catchUpDays: 2 });
  const later = '2026-12-28';                                                       // 25 Dec (due 26 Dec 3 AM) and 26 Dec were missed
  let fail = true;
  const fv = async (d, to) => (fail ? 'PACT did not open' : s.fetchVouchers(d, to));
  const go = (when) => tick({ cfg: s.cfg, state: s.st, reader: fakeReader(s.db), nowMs: Date.parse(ist(when, later)), fetchImpl: s.wa, fetchVouchers: fv });
  const first = await go('10:00');
  assert.ok(first.includes(`waiting ${DATE}`) && first.includes('waiting 2026-12-26') && first.includes('waiting 2026-12-27'), first.join('; '));   // PACT failed: wait, no Unavailable report
  assert.strictEqual(s.wa.sent.length, 0);
  fail = false;
  const second = await go('10:05');
  assert.ok(second.includes(`sent ${DATE}`) && second.includes('sent 2026-12-26') && second.includes('sent 2026-12-27'), second.join('; '));
  assert.deepStrictEqual(s.wa.sent.map((m) => /Date: (\S+)/.exec(m.body.text.body)[1]), ['25-Dec-2026', '26-Dec-2026', '27-Dec-2026']);
  assert.deepStrictEqual(await go('10:10'), []);                                    // each once
  // the office PC default (catchUpDays 0) never goes back further than yesterday
  const o = serverRun();
  const done = await tick({ cfg: o.cfg, state: o.st, reader: fakeReader(o.db), nowMs: Date.parse(ist('10:00', later)), fetchImpl: o.wa, fetchVouchers: o.fetchVouchers });
  assert.deepStrictEqual(done, ['sent 2026-12-27', 'cleanup 2026-12-27']);
});

test('server: the room check reads free memory and CPU, and says why it holds', async () => {
  const { checkResources } = require('../run');
  let n = 0;
  const fakeOs = (freeMB, busy) => ({ freemem: () => freeMB * 1048576, cpus: () => [{ times: { user: (n += busy), idle: (n += 100 - busy) - 0, sys: 0, nice: 0, irq: 0 } }] });
  const cfg = { minFreeMemoryMB: 1200, maxCpuPercent: 80 };
  const a = await checkResources(cfg, fakeOs(4000, 10));
  assert.strictEqual(a.ok, true);
  const b = await checkResources(cfg, fakeOs(700, 10));
  assert.deepStrictEqual([b.ok, /free memory 700 MB/.test(b.why)], [false, true]);
  const c = await checkResources(cfg, { freemem: () => { throw new Error('no'); }, cpus: () => [] });
  assert.strictEqual(c.ok, true);                                                   // never blocks the report on a measuring error
});

test('server bundle: program, unchanged PACT guard copy, package and install script; no secrets', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-'));
  require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'server', 'make-bundle.js'), out]);
  for (const f of ['run.js', 'pact-fetch.js', 'package.json', 'install-server.ps1', 'config.example.json', 'lib/core.js', 'lib/pact-web-guard.js']) assert.ok(fs.existsSync(path.join(out, f)), f);
  const orig = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'pact-worker', 'lib', 'pact-web-guard.js'));
  assert.ok(orig.equals(fs.readFileSync(path.join(out, 'lib', 'pact-web-guard.js'))));
  const all = fs.readdirSync(out, { recursive: true }).map((f) => path.join(out, f)).filter((f) => fs.statSync(f).isFile());
  for (const f of all) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /SUPABASE_SERVICE_KEY\s*=\s*\S{20,}|eyJhbGci/, f);
  const c = JSON.parse(fs.readFileSync(path.join(out, 'config.example.json'), 'utf8'));
  assert.deepStrictEqual([c.windowStart, c.sendAt, c.pactHeadless, c.resourceCheck, c.send.mode], ['03:00', '03:00', true, true, 'off']);
});
