// si_agent.js - Stock Inward robot (owner 2026-12-16: "put data in the web app and the web app
// posts the entry", the same way WIP challans are posted: no Chrome extension).
//
// The Stock Inward page ("Confirm & Post in PACT") queues each bill in Supabase si_pact_queue
// (/api/si-inbox, sql/si_pact_queue.sql). This robot, on the PC that has the PACT Chrome window
// (start-pact-chrome.bat), takes ONE pending row, posts it in PACT web as a Stock Inward and marks
// the bill uploaded on the dashboard. Loop: run-si-local.bat (every 15 s).
//
// How it fills PACT: chrome-extension/pact-filler.js (the same code that posted STI-26-27/2851,
// 2853, 2854 and 2855 on 16 Dec 2026) is run inside a new tab of the PACT Chrome window. That tab
// uses the PACT login remembered in that window; no password is kept in any file.
//
// NEVER TWICE
//   * One queue row per bill (bill_id unique); a row is claimed with a conditional PATCH
//     (status=eq.pending -> processing), so two robots can never take the same row.
//   * A row left in processing for 15 min (robot or PC died mid-way) goes to FAILED with
//     "check PACT before Retry", never back to pending by itself.
//   * Post is pressed once per run; pact-filler.js never retries it.
//
// SAFE BY DEFAULT
//   * Test run unless the file ARM_SI exists next to this script: the form is filled in PACT,
//     nothing is saved, Post is not pressed, and the row goes to failed "test run only".
//   * Requests from the robot's tab to any host other than PACT are blocked.
//
// Run:  node --env-file=.env.local si_agent.js --once        (one pending bill, then exit)
//       node --env-file=.env.local si_agent.js --status      (queue counts)
// Env:  SUPABASE_URL, SUPABASE_SERVICE_KEY, PACT_URL, WIP_CHROME_CDP (default http://127.0.0.1:9222)

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const HERE = __dirname;
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SB_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const PACT_URL = (process.env.PACT_URL || 'http://140.245.255.130:8443/PACTALLUSUREWEB/').replace(/#.*$/, '').replace(/\/?$/, '/');
const CDP = process.env.WIP_CHROME_CDP || 'http://127.0.0.1:9222';
const ARM_FILE = process.env.SI_ARM_FILE || path.join(HERE, 'ARM_SI');
const FILLER = [path.join(HERE, 'si-filler.js'), path.join(HERE, '..', 'chrome-extension', 'pact-filler.js')].find((p) => fs.existsSync(p));
const QUEUE = 'si_pact_queue';
const STALE_MIN = 15;
const LOG_DIR = path.join(HERE, 'logs');

function log(...a) {
  const line = new Date().toISOString().replace('T', ' ').slice(0, 19) + '  ' + a.join(' ');
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(path.join(LOG_DIR, 'si_agent.log'), line + '\n'); } catch (e) { /* ignore */ }
  console.log(line);
}
const iso = (d = new Date()) => d.toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sb(method, p, body, prefer) {
  const r = await fetch(`${SB_URL}/rest/v1/${p}`, {
    method,
    headers: { apikey: SB_KEY, authorization: `Bearer ${SB_KEY}`, 'content-type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Supabase ${method} ${p.split('?')[0]}: HTTP ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

// ---------------------------------------------------------------- queue
async function resetStale() {
  const cut = encodeURIComponent(iso(new Date(Date.now() - STALE_MIN * 60000)));
  const rows = await sb('PATCH', `${QUEUE}?status=eq.processing&started_at=lt.${cut}`,
    { status: 'failed', finished_at: iso(), updated_at: iso(), note: 'robot stopped mid-way: check PACT for this bill before pressing Retry' },
    'return=representation');
  if (rows && rows.length) log('stale -> failed:', rows.map((r) => r.bill_id).join(','));
}
async function nextPending() {
  const rows = await sb('GET', `${QUEUE}?select=*&status=eq.pending&order=id.asc&limit=1`);
  return rows && rows[0];
}
async function claim(row) {
  const rows = await sb('PATCH', `${QUEUE}?id=eq.${row.id}&status=eq.pending`,
    { status: 'processing', started_at: iso(), updated_at: iso(), attempts: (row.attempts || 0) + 1 }, 'return=representation');
  return rows && rows[0];
}
async function finish(row, status, note, extra = {}) {
  await sb('PATCH', `${QUEUE}?id=eq.${row.id}&status=eq.processing`,
    { status, note: String(note || '').slice(0, 400), finished_at: iso(), updated_at: iso(), ...extra }, 'return=minimal');
}
// The bill on the dashboard: every line uploaded, PACT voucher kept, entry frozen (same as the page's
// own "uploaded" step).
async function markBillUploaded(billId, doc) {
  const rows = await sb('GET', `bills?select=id,items&id=eq.${billId}`);
  if (!rows || !rows[0]) { log(`bill ${billId} not found in bills (queue row still done)`); return; }
  const items = (rows[0].items || []).map((it) => ({ ...it, uploaded: true, ...(doc ? { pactDocNo: doc } : {}) }));
  await sb('PATCH', `bills?id=eq.${billId}`, { items, voided: true }, 'return=minimal');
}

// ---------------------------------------------------------------- PACT Chrome
async function chromeUp() {
  try { const r = await fetch(CDP.replace(/\/$/, '') + '/json/version', { signal: AbortSignal.timeout(3000) }); return r.ok; } catch { return false; }
}
async function openChrome() {
  if (await chromeUp()) return;
  log('opening the PACT Chrome window (start-pact-chrome.bat)');
  const ch = spawn('cmd', ['/c', path.join(HERE, 'start-pact-chrome.bat')], { cwd: HERE, detached: true, stdio: 'ignore' });
  ch.on('error', (e) => log('  could not run start-pact-chrome.bat: ' + e.message));
  ch.unref();
  const wait = Number(process.env.SI_CHROME_WAIT_S || 30);
  for (let i = 0; i < wait; i++) { await sleep(1000); if (await chromeUp()) { await sleep(4000); return; } }
  throw new Error('PACT Chrome window did not open (start-pact-chrome.bat)');
}

async function openPactTab() {
  const { chromium } = require('playwright');
  const browser = await chromium.connectOverCDP(CDP, { timeout: 60000 });
  const context = browser.contexts()[0];
  if (!context) throw new Error('the PACT Chrome window has no profile open: run start-pact-chrome.bat');
  const page = await context.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  // The window may be behind other windows: make the robot's tab act focused (PACT's grid editor
  // drops typed values in an unfocused page). Changes nothing for other tabs.
  try { const f = await context.newCDPSession(page); await f.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (e) { /* older Chrome */ }
  const pactHost = new URL(PACT_URL).host;
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('data:') || u.startsWith('blob:') || u === 'about:blank') return route.continue();
    let host = ''; try { host = new URL(u).host; } catch { /* bad url */ }
    return host === pactHost ? route.continue() : route.abort();
  });
  page.on('dialog', (d) => { log('  PACT browser box: ' + d.message().slice(0, 120)); d.dismiss().catch(() => {}); });
  return { browser, page };
}

// Uses the PACT login remembered in the PACT Chrome window. Never types a password.
async function loginRemembered(page) {
  await page.goto(PACT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const ready = page.locator('.PACTTabItemTitle').first();
  const user = page.locator('#txtUserName');
  const first = await Promise.race([
    ready.waitFor({ state: 'visible', timeout: 45000 }).then(() => 'home'),
    user.waitFor({ state: 'visible', timeout: 45000 }).then(() => 'form'),
  ]).catch(() => 'none');
  if (first === 'home') return;
  if (first !== 'form') throw new Error('PACT did not open (no login page, no home page)');
  await page.waitForTimeout(1500);   // Chrome / PACT fill the remembered login
  if (!(await user.inputValue().catch(() => '')).trim()) throw new Error('PACT is not logged in in the PACT Chrome window: log in there once with Remember me');
  const btn = page.getByRole('button', { name: /^(Log in|Select)$/ }).first();
  await btn.click();
  await ready.waitFor({ state: 'visible', timeout: 45000 }).catch(() => { throw new Error('PACT login with the remembered password did not reach the home page'); });
  await page.waitForTimeout(1500);
}

// ---------------------------------------------------------------- one bill
async function post(row) {
  const job = { ...row.job, jobId: `si-q${row.id}`, dryRun: !fs.existsSync(ARM_FILE) };
  if (!FILLER) throw new Error('pact-filler.js not found next to the robot');
  await openChrome();
  const { page } = await openPactTab();
  try {
    await loginRemembered(page);
    await page.addScriptTag({ content: fs.readFileSync(FILLER, 'utf8') });
    const res = await Promise.race([
      page.evaluate((j) => sukhnaFillStockInward(j), job),   // eslint-disable-line no-undef
      sleep(4 * 60000).then(() => ({ ok: false, error: 'PACT took more than 4 minutes; check PACT for this bill before Retry', timeout: true })),
    ]);
    return { res, dry: job.dryRun };
  } finally {
    await page.close().catch(() => {});   // only the robot's tab; the PACT window stays open
  }
}

async function once() {
  if (!SB_URL || !SB_KEY) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_KEY are not set (.env.local)');
  await resetStale();
  const row = await nextPending();
  if (!row) return 'idle';
  const mine = await claim(row);
  if (!mine) return 'idle';   // another robot took it
  const b = (mine.job && mine.job.bill) || {};
  log(`bill ${mine.bill_id}: ${b.supplier} / ${b.billNo}, ${(b.items || []).length} line(s)${fs.existsSync(ARM_FILE) ? '' : ' [TEST RUN: no ARM_SI file]'}`);
  let out;
  try {
    out = await post(mine);
  } catch (e) {
    const msg = String(e.message || e).split('\n')[0];
    log('  failed before PACT was filled: ' + msg);
    await finish(mine, 'failed', msg + ' (nothing posted)');
    return 'failed';
  }
  const { res, dry } = out;
  const tail = (res.log || []).join('\n').slice(-3500);
  (res.log || []).slice(-12).forEach((l) => log('  pact: ' + l));
  if (res.ok && res.posted) {
    const doc = res.docNo || '';
    const note = res.docNoConfirmed === false ? `posted; PACT did not show the number (form said ${res.expectedNo || doc}): check PACT` : 'posted';
    await finish(mine, 'done', note, { pact_doc: res.docNoConfirmed === false ? null : doc, log: tail });
    await markBillUploaded(mine.bill_id, res.docNoConfirmed === false ? '' : doc).catch((e) => log('  bill not marked uploaded: ' + e.message));
    log(`  DONE ${doc}`);
    return 'done';
  }
  if (res.ok && dry) {
    await finish(mine, 'failed', 'test run only (no ARM_SI file on the robot PC): PACT was filled, nothing saved', { log: tail });
    log('  test run finished, nothing saved');
    return 'failed';
  }
  await finish(mine, 'failed', res.error || 'PACT stopped', { log: tail });
  log('  FAILED ' + (res.error || ''));
  return 'failed';
}

async function status() {
  const rows = await sb('GET', `${QUEUE}?select=status`);
  const c = {}; (rows || []).forEach((r) => { c[r.status] = (c[r.status] || 0) + 1; });
  console.log(JSON.stringify(c));
}

if (require.main === module) {
  const arg = process.argv[2] || '--once';
  (arg === '--status' ? status() : once())
    .then((r) => { if (r && r !== 'idle') log('result: ' + r); process.exit(0); })
    .catch((e) => { log('error: ' + String(e.message || e).split('\n')[0]); process.exit(1); });
}

module.exports = { once };
