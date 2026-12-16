// si_agent.js - Stock Inward robot (owner 2026-12-16: "put data in the web app and the web app
// posts the entry", the same way WIP challans are posted: no Chrome extension).
//
// The Stock Inward page ("Confirm & Post in PACT") queues each bill in Supabase si_pact_queue
// (/api/si-inbox, sql/si_pact_queue.sql). This robot, on the PC that has the PACT Chrome window
// (start-pact-chrome.bat), posts it in PACT web as a Stock Inward and marks the bill uploaded on the
// dashboard. Owner 2026-12-16: "it needs to open a new Chrome window and post the entry; even if
// there are 10 users nothing can wait in a queue". So in --watch mode (run-si-local.bat) the robot
// looks every 2 s and starts EVERY new bill at once, each in its OWN new Chrome window, side by
// side (up to SI_MAX_PARALLEL, default 10). PACT allows several windows logged in as the same
// user at the same time (checked live 16 Dec 2026).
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
// Run:  node --env-file=.env.local si_agent.js --watch       (normal: runs all day, run-si-local.bat)
//       node --env-file=.env.local si_agent.js --once        (one pending bill, then exit)
//       node --env-file=.env.local si_agent.js --status      (queue counts)
// Env:  SUPABASE_URL, SUPABASE_SERVICE_KEY, PACT_URL, WIP_CHROME_CDP (default http://127.0.0.1:9222)

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const HERE = __dirname;
// Settings file next to the robot (si-robot-settings.json: SUPABASE_URL, SUPABASE_ANON_KEY,
// SI_ROBOT_TOKEN, PACT_URL). Values already in the environment win. Never commit this file.
try {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'si-robot-settings.json'), 'utf8'));
  for (const [k, v] of Object.entries(cfg)) if (process.env[k] == null && typeof v === 'string') process.env[k] = v;
} catch (e) { /* no settings file: use the environment */ }
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
// Robot-token mode (normal on the robot PC): public anon key + SI_ROBOT_TOKEN, talking only to the
// si_robot_* functions (sql/si_robot_rpc.sql). The Supabase service key is never on the robot PC.
const ROBOT_TOKEN = process.env.SI_ROBOT_TOKEN || '';
const SB_KEY = ROBOT_TOKEN ? (process.env.SUPABASE_ANON_KEY || '') : (process.env.SUPABASE_SERVICE_KEY || '');
const rpc = (fn, args) => sb('POST', `rpc/${fn}`, { p_token: ROBOT_TOKEN, ...args });
const PACT_URL = (process.env.PACT_URL || 'http://140.245.255.130:8443/PACTALLUSUREWEB/').replace(/#.*$/, '').replace(/\/?$/, '/');
// Its OWN Chrome window (owner 2026-12-16: "configure a separate Chrome window for Stock Inward"):
// start-si-chrome.bat, debugging port 9223, profile pact-worker/si-chrome. The WIP robot keeps 9222.
const CDP = process.env.SI_CHROME_CDP || 'http://127.0.0.1:9223';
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
  if (ROBOT_TOKEN) {
    await rpc('si_robot_finish', { p_id: row.id, p_status: status, p_note: String(note || '').slice(0, 400), p_doc: extra.pact_doc || '', p_log: extra.log || '', p_batches: extra.batches || null });
    return;
  }
  await sb('PATCH', `${QUEUE}?id=eq.${row.id}&status=eq.processing`,
    { status, note: String(note || '').slice(0, 400), finished_at: iso(), updated_at: iso(), ...extra }, 'return=minimal');
}
// The bill on the dashboard: every line uploaded, PACT voucher kept, entry frozen (same as the page's
// own "uploaded" step).
async function markBillUploaded(billId, doc) {
  if (ROBOT_TOKEN) return;   // si_robot_finish marks the bill itself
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
  log('opening the Stock Inward Chrome window (start-si-chrome.bat)');
  const ch = spawn('cmd', ['/c', path.join(HERE, 'start-si-chrome.bat')], { cwd: HERE, detached: true, stdio: 'ignore' });
  ch.on('error', (e) => log('  could not run start-si-chrome.bat: ' + e.message));
  ch.unref();
  const wait = Number(process.env.SI_CHROME_WAIT_S || 30);
  for (let i = 0; i < wait; i++) { await sleep(1000); if (await chromeUp()) { await sleep(4000); return; } }
  throw new Error('Stock Inward Chrome window did not open (start-si-chrome.bat)');
}

async function openPactTab(slot = 0) {
  const { chromium } = require('playwright');
  const browser = await chromium.connectOverCDP(CDP, { timeout: 60000 });
  const context = browser.contexts()[0];
  if (!context) throw new Error('the Stock Inward Chrome window has no profile open: run start-si-chrome.bat');
  // Its own new Chrome window per bill (several bills run side by side, each in its own window).
  let page;
  try {
    const bcdp = await browser.newBrowserCDPSession();
    const opened = context.waitForEvent('page', { timeout: 20000 });
    const { targetId } = await bcdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    page = await opened;
    try {
      const { windowId } = await bcdp.send('Browser.getWindowForTarget', { targetId });
      const n = (slot % 4);
      await bcdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      await bcdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 20 + n * 40, top: 10 + n * 30, width: 1480, height: 1000 } });
    } catch (e) { /* window placement is cosmetic */ }
  } catch (e) {
    page = await context.newPage();   // older Chrome: a tab instead of a window
  }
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

// Logs in to PACT in this window. PACT keeps each login per window: its "Remember me" fills the
// user + password, then we press Log in. If nothing is remembered, PACT_USER / PACT_PASSWORD from
// this PC's .env are typed. The page is read directly every 0.5 s (no Playwright locators: PACT's
// login page has more than one user box, which made a strict locator fail at once on 16 Dec).
async function loginRemembered(page) {
  await page.goto(PACT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const state = () => page.evaluate(() => {
    const vis = (e) => !!e && e.getBoundingClientRect().width > 0;
    const u = [...document.querySelectorAll('#txtUserName')].find(vis);
    const p = [...document.querySelectorAll('#txtPassword')].find(vis);
    return {
      ready: [...document.querySelectorAll('.PACTTabItemTitle')].some(vis),
      login: !!u || /#\/login/i.test(location.hash),
      user: !!(u && u.value.trim()), pass: !!(p && p.value),
    };
  }).catch(() => null);
  const t0 = Date.now();
  let pressed = 0, typed = false;
  for (;;) {
    await page.waitForTimeout(500);
    const st = await state();
    if (st && st.ready && !st.login) { await page.waitForTimeout(1200); return; }
    const since = Date.now() - t0;
    if (st && st.login && since > 1500) {
      if (!(st.user && st.pass) && !typed && since > 4000) {
        const u = process.env.PACT_USER, pw = process.env.PACT_PASSWORD || process.env.PACT_PASS;
        if (!u || !pw) throw new Error('PACT is not logged in in the Stock Inward Chrome window: open it (start-si-chrome.bat), log in once with Remember me ticked, then press Retry');
        await page.locator('#txtUserName:visible').first().fill(u);
        await page.locator('#txtPassword:visible').first().fill(pw);
        typed = true;
        continue;
      }
      if ((st.user && st.pass) && pressed < 3 && since > 1500 + pressed * 6000) {
        pressed++;
        await page.evaluate(() => {
          const b = [...document.querySelectorAll('button')].find((x) => /^\s*log\s*in\s*$/i.test(x.innerText || '') && x.getBoundingClientRect().width > 0);
          if (b) b.click();
        }).catch(() => {});
      }
    }
    if (since > 60000) throw new Error(st && st.login ? 'PACT login did not go through within 60 s (check the user / password, or log in once in the Stock Inward Chrome window)' : 'PACT did not load within 60 s');
  }
}

// ---------------------------------------------------------------- one bill
async function post(row, slot = 0, onStep = null, armed = null) {
  const isArmed = armed == null ? fs.existsSync(ARM_FILE) : armed;
  const job = { ...row.job, jobId: `si-q${row.id}`, dryRun: row.job && row.job.mode === 'labels' ? false : !isArmed };
  if (!FILLER) throw new Error('pact-filler.js not found next to the robot');
  await openChrome();
  const { page } = await openPactTab(slot);
  try {
    await loginRemembered(page);
    await page.addScriptTag({ content: fs.readFileSync(FILLER, 'utf8') });
    let ticker = null;
    if (onStep) {
      // the filler announces each step with window.postMessage({sukhnaPactStep}); keep the latest
      await page.evaluate(() => { window.__siStep = ''; window.addEventListener('message', (e) => { if (e.data && e.data.sukhnaPactStep) window.__siStep = e.data.sukhnaPactStep.text; }); }).catch(() => {});
      ticker = setInterval(() => { page.evaluate(() => window.__siStep).then((t) => { if (t) onStep(t); }).catch(() => {}); }, 1000);
    }
    const res = await Promise.race([
      page.evaluate((j) => sukhnaFillStockInward(j), job),   // eslint-disable-line no-undef
      sleep(4 * 60000).then(() => ({ ok: false, error: 'PACT took more than 4 minutes; check PACT for this bill before Retry', timeout: true })),
    ]);
    if (ticker) clearInterval(ticker);
    return { res, dry: job.dryRun };
  } finally {
    await page.close().catch(() => {});   // only the robot's tab; the PACT window stays open
  }
}

async function runRow(mine, slot = 0) {
  const b = (mine.job && mine.job.bill) || {};
  const tag = `bill ${mine.bill_id} (${b.supplier} / ${b.billNo})`;
  log(`${tag}: ${(b.items || []).length} line(s), window ${slot + 1}${fs.existsSync(ARM_FILE) ? '' : ' [TEST RUN: no ARM_SI file]'}`);
  let out;
  try {
    out = await post(mine, slot);
  } catch (e) {
    const msg = String(e.message || e).split('\n')[0];
    log(`  ${tag} failed before PACT was filled: ${msg}`);
    await finish(mine, 'failed', msg + ' (nothing posted)');
    return 'failed';
  }
  const { res, dry } = out;
  const tail = (res.log || []).join('\n').slice(-3500);
  (res.log || []).slice(-6).forEach((l) => log(`  ${tag}: ${l}`));
  if (res.ok && res.posted) {
    const doc = res.docNo || '';
    const sure = res.docNoConfirmed !== false;
    const lab = res.labels ? `; labels ${res.labels}` : '';
    await finish(mine, 'done', (sure ? 'posted' : `posted; PACT did not show the number (form said ${res.expectedNo || doc}): check PACT`) + lab, { pact_doc: sure ? doc : null, log: tail, batches: res.batches || null });
    await markBillUploaded(mine.bill_id, sure ? doc : '').catch((e) => log('  bill not marked uploaded: ' + e.message));
    log(`  ${tag} DONE ${doc}`);
    return 'done';
  }
  if (res.ok && dry) {
    await finish(mine, 'failed', 'test run only (no ARM_SI file on the robot PC): PACT was filled, nothing saved', { log: tail });
    return 'failed';
  }
  await finish(mine, 'failed', res.error || 'PACT stopped', { log: tail });
  log(`  ${tag} FAILED ${res.error || ''}`);
  return 'failed';
}

// "Print labels" request (si_label_queue): load the saved voucher in PACT web and press Save & Barcode;
// PACT prints the labels on its label printer.
async function runLabels(row, slot = 0) {
  const tag = `labels for bill ${row.bill_id} (${(row.job && row.job.docNo) || ''})`;
  log(`${tag}: window ${slot + 1}`);
  let out;
  try {
    out = await post({ ...row, job: { ...row.job, mode: 'labels' } }, slot);
  } catch (e) {
    const msg = String(e.message || e).split('\n')[0];
    log(`  ${tag} failed: ${msg}`);
    await rpc('si_robot_finish_labels', { p_id: row.id, p_status: 'failed', p_note: msg }).catch(() => {});
    return 'failed';
  }
  const res = out.res || {};
  (res.log || []).slice(-4).forEach((l) => log(`  ${tag}: ${l}`));
  const ok = res.ok && res.labels === 'printed';
  await rpc('si_robot_finish_labels', { p_id: row.id, p_status: ok ? 'done' : 'failed', p_note: ok ? 'printed by PACT' : (res.error || res.labels || 'not printed') }).catch((e) => log('  labels finish: ' + e.message));
  log(`  ${tag} ${ok ? 'DONE' : 'FAILED ' + (res.error || '')}`);
  return ok ? 'done' : 'failed';
}

async function once() {
  if (!SB_URL || !SB_KEY) throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY + SI_ROBOT_TOKEN (or SUPABASE_SERVICE_KEY) are not set (.env.local)');
  if (ROBOT_TOKEN) { const got = (await rpc('si_robot_claim', { p_max: 1 })) || []; return got[0] ? runRow(got[0], 0) : 'idle'; }
  await resetStale();
  const row = await nextPending();
  if (!row) return 'idle';
  const mine = await claim(row);
  if (!mine) return 'idle';   // another robot took it
  return runRow(mine, 0);
}

// Heartbeat (si_robot_status, id 1): the Stock Inward page shows "robot offline" when it is old.
const os = require('os');
let lastBeat = 0;
async function heartbeat(running) {
  if (Date.now() - lastBeat < 10000) return;
  lastBeat = Date.now();
  if (ROBOT_TOKEN) { try { await rpc('si_robot_beat', { p_host: os.hostname(), p_running: running, p_armed: fs.existsSync(ARM_FILE) }); } catch (e) { log('heartbeat: ' + e.message); } return; }
  try {
    await sb('POST', 'si_robot_status?on_conflict=id', { id: 1, seen_at: iso(), host: os.hostname(), running, armed: fs.existsSync(ARM_FILE) }, 'resolution=merge-duplicates,return=minimal');
  } catch (e) { /* the table may not exist yet; posting still works */ }
}

// --watch: every 2 s, start every new bill at once, each in its own window (no waiting in line).
const MAX_PAR = Number(process.env.SI_MAX_PARALLEL || 10);
async function watch() {
  if (!SB_URL || !SB_KEY) throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY + SI_ROBOT_TOKEN (or SUPABASE_SERVICE_KEY) are not set (.env.local)');
  const running = new Map();   // queue row id -> slot
  let lastStale = 0;
  log(`Stock Inward robot watching (every 2 s, up to ${MAX_PAR} bills at once)${fs.existsSync(ARM_FILE) ? '' : ' [TEST RUN: no ARM_SI file]'}`);
  // Self-update: when si_agent.js, si-filler.js or the settings file changes, finish the bills in hand
  // and exit; run-si-local.bat starts the new version 5 s later. Same after repeated "bad robot token".
  const watched = ['si_agent.js', 'si-filler.js', 'si-robot-settings.json'].map((f) => path.join(HERE, f));
  const stamp = () => watched.map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }).join('|');
  const startStamp = stamp();
  let authFails = 0, restarting = false;
  for (;;) {
    if (!restarting && stamp() !== startStamp) { restarting = true; log('robot files changed: restarting after the bills in hand'); }
    if (restarting && running.size === 0) { log('restarting now'); process.exit(0); }
    try {
      if (restarting) { await sleep(1000); continue; }
      await heartbeat(running.size);
      if (!ROBOT_TOKEN && Date.now() - lastStale > 60000) { await resetStale(); lastStale = Date.now(); }
      const free = MAX_PAR - running.size;
      if (free > 0) {
        // Open the Chrome window BEFORE taking bills, so a bill is never claimed while Chrome cannot start.
        const any = ROBOT_TOKEN ? true : ((await sb('GET', `${QUEUE}?select=id&status=eq.pending&limit=1`)) || []).length > 0;
        let rows = [];
        if (ROBOT_TOKEN) {
          rows = (await rpc('si_robot_claim', { p_max: free })) || [];
          if (rows.length) await openChrome().catch(async (e) => {
            for (const r of rows) await finish(r, 'failed', String(e.message || e) + ' (nothing posted; press Retry)').catch(() => {});
            rows = [];
          });
        } else if (any) {
          await openChrome();
          rows = (await sb('GET', `${QUEUE}?select=*&status=eq.pending&order=id.asc&limit=${free}`)) || [];
        }
        if (ROBOT_TOKEN && MAX_PAR - running.size - rows.length > 0) {
          let lrows = [];
          try { lrows = (await rpc('si_robot_claim_labels', { p_max: MAX_PAR - running.size - rows.length })) || []; } catch (e) { /* label table not there yet */ }
          if (lrows.length) await openChrome().catch(() => {});
          for (const lr of lrows) {
            const key = 'L' + lr.id;
            const used = new Set(running.values()); let slot = 0; while (used.has(slot)) slot++;
            running.set(key, slot);
            runLabels(lr, slot).catch((e) => log('labels: ' + e.message)).finally(() => running.delete(key));
          }
        }
        for (const row of rows) {
          if (running.has(row.id)) continue;
          const mine = ROBOT_TOKEN ? row : await claim(row);
          if (!mine) continue;
          const used = new Set(running.values());
          let slot = 0; while (used.has(slot)) slot++;
          running.set(mine.id, slot);
          runRow(mine, slot)
            .catch((e) => log(`bill ${mine.bill_id}: ${String(e.message || e).split('\n')[0]}`))
            .finally(() => running.delete(mine.id));
        }
      }
      authFails = 0;
    } catch (e) {
      const m = String(e.message || e).split('\n')[0];
      log('watch: ' + m);
      if (/bad robot token/.test(m) && ++authFails >= 15 && running.size === 0) { log('robot token refused 15 times: exiting so the new settings are loaded'); process.exit(0); }
    }
    await sleep(2000);
  }
}

// ---------------------------------------------------------------- PACT Stock Inward list (owner 2026-12-16)
// "Fetch all Stock Inward from PACT and see all bills entered in PACT, with a reprint sticker option."
// Opens PACT's own report "List Of Stock Inward Reports Detailed" (Flows > Purchase; default dates =
// financial year start .. today), presses OK and reads PACT's answer (Report/ReportDataSet). Read only.
const LIST_COLS = ['docNo', 'docDate', 'supplier', 'billNo', 'billDate', 'deliveryDate', 'code', 'name', 'warehouse', 'hsn',
  'level', 'unit', 'qty', 'rejectedQty', 'baseQty', 'baseUnit', 'rate', 'batch', 'mfg', 'exp', 'printLevel', 'packUnit', 'packSize',
  'labels', 'labelQty', 'netWeight', 'value'];
async function listStockInward(slot, onStep, fromDate) {
  await openChrome();
  const { page } = await openPactTab(slot);
  try {
    onStep('Logging in to PACT\u2026');
    await loginRemembered(page);
    onStep('Opening PACT\u2019s List Of Stock Inward\u2026');
    const bodies = [];
    page.on('response', (r) => { if (/\/Report\/ReportDataSet/i.test(r.url())) bodies.push(r.text().catch(() => '')); });
    const opened = await page.evaluate(async () => {
      const a = [...document.querySelectorAll('.dashfavbtn a')].find((e) => /List Of Stock\s*Inward\s*Reports/i.test(e.textContent || ''));
      if (!a) return false; a.click(); return true;
    });
    if (!opened) throw new Error('PACT Flows has no "List Of Stock Inward Reports" for this user');
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.getBoundingClientRect().width > 0 && b.innerText.trim() === 'OK') && !!document.querySelector('#dbcol_dt3'), null, { timeout: 30000 });
    if (fromDate) await page.evaluate((d) => { const i = document.querySelector('#dbcol_dt3'); if (i) { i.value = d; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); } }, fromDate);
    const range = await page.evaluate(() => `${(document.querySelector('#dbcol_dt3') || {}).value} to ${(document.querySelector('#dbcol_dt4') || {}).value}`);
    bodies.length = 0;
    await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.getBoundingClientRect().width > 0 && x.innerText.trim() === 'OK'); b.click(); });
    onStep(`Reading Stock Inward ${range} from PACT\u2026`);
    const t0 = Date.now();
    let rows = null;
    while (!rows && Date.now() - t0 < 180000) {
      await sleep(1000);
      for (const p of bodies) {
        const txt = await p;
        if (txt.length < 1000) continue;
        try { const j = JSON.parse(txt); const T = j.Tables && j.Tables[0]; if (Array.isArray(T) && T.length && Array.isArray(j.Columns)) { rows = { T, C: j.Columns[0] || Object.keys(T[0]) }; break; } } catch { /* not this one */ }
      }
    }
    if (!rows) throw new Error('PACT did not return the Stock Inward list within 3 minutes');
    try { await page.evaluate(() => { const t = [...document.querySelectorAll('.PACTTabItemTitle')].find((x) => /Stock Inward Reports/.test(x.innerText)); const x = t && t.closest('li').querySelector('.tabclose'); if (x) x.click(); }); } catch { /* leave it */ }
    const keys = rows.C.filter((k) => !/Ver$/.test(k));
    const day = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v || ''); };
    const docs = new Map();
    for (const r of rows.T) {
      const o = {}; LIST_COLS.forEach((c, i) => { o[c] = r[keys[i]]; });
      if (!o.docNo) continue;
      let d = docs.get(o.docNo);
      if (!d) { d = { docNo: o.docNo, docDate: day(o.docDate), supplier: o.supplier, billNo: o.billNo, billDate: day(o.billDate), deliveryDate: day(o.deliveryDate), value: 0, labels: 0, lines: [] }; docs.set(o.docNo, d); }
      d.value += Number(o.value) || 0;
      d.labels += Number(o.labels) || 0;
      d.lines.push({ code: o.code, name: o.name, level: o.level, unit: o.unit, qty: Number(o.qty) || 0, baseQty: Number(o.baseQty) || 0, baseUnit: o.baseUnit, batch: o.batch, mfg: day(o.mfg), exp: day(o.exp), packUnit: o.packUnit, labels: Number(o.labels) || 0, value: Number(o.value) || 0 });
    }
    const num = (x) => Number(String(x).replace(/^.*\//, '')) || 0;
    return { ok: true, range, rows: rows.T.length, vouchers: [...docs.values()].sort((a, b) => num(b.docNo) - num(a.docNo)) };
  } finally {
    await page.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- --local (owner 2026-12-16)
// "When I click Post to PACT it must open Chrome on the SAME PC and post there: no server, no other
// system, no extension." The web app (opsdashboard, in this PC's Chrome) talks to this helper on
// http://127.0.0.1:8791 only. The helper opens the Stock Inward Chrome window on this PC, posts the
// bill in PACT web, presses Save & Barcode on the saved voucher (PACT prints the labels here) and
// hands the result back to the page, which saves it on the bill. No Supabase key or token needed.
const LOCAL_PORT = Number(process.env.SI_LOCAL_PORT || 8791);
const LOCAL_ORIGINS = /^https:\/\/([a-z0-9-]+\.)*sukhnafoods\.com$|^https:\/\/[a-z0-9-]+\.vercel\.app$|^http:\/\/localhost(:\d+)?$/i;
function local() {
  const http = require('http');
  const jobs = new Map();
  let seq = 0;
  const slots = new Set();
  const send = (req, res, code, obj) => {
    const o = req.headers.origin || '';
    const h = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    if (LOCAL_ORIGINS.test(o)) Object.assign(h, { 'access-control-allow-origin': o, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-private-network': 'true', vary: 'origin' });
    res.writeHead(code, h); res.end(obj == null ? '' : JSON.stringify(obj));
  };
  const server = http.createServer((req, res) => {
    const o = req.headers.origin || '';
    if (o && !LOCAL_ORIGINS.test(o)) return send(req, res, 403, { ok: false, error: 'origin' });
    if (req.method === 'OPTIONS') return send(req, res, 204, null);
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/ping') return send(req, res, 200, { ok: true, host: os.hostname(), version: 2, running: slots.size });
    const m = /^\/job\/(\d+)$/.exec(url.pathname);
    if (req.method === 'GET' && m) { const j = jobs.get(Number(m[1])); return send(req, res, j ? 200 : 404, j ? { ok: true, ...j } : { ok: false, error: 'unknown job' }); }
    if (req.method === 'POST' && url.pathname === '/list') {
      const id = ++seq;
      const st = { state: 'running', step: 'Opening the PACT window on this PC\u2026', started: Date.now() };
      jobs.set(id, st);
      let slot = 0; while (slots.has(slot)) slot++;
      slots.add(slot);
      log(`PACT Stock Inward list: window ${slot + 1}`);
      const from = /^\d{2}\/\d{2}\/\d{4}$/.test(url.searchParams.get('from') || '') ? url.searchParams.get('from') : '';
      listStockInward(slot, (t) => { st.step = t; }, from)
        .then((r) => { Object.assign(st, { state: 'done', result: r }); log(`  list: ${r.vouchers.length} vouchers (${r.rows} lines, ${r.range})`); })
        .catch((e) => { Object.assign(st, { state: 'failed', result: { ok: false, error: String(e.message || e).split('\n')[0] } }); log('  list failed: ' + st.result.error); })
        .finally(() => { slots.delete(slot); st.finished = Date.now(); setTimeout(() => jobs.delete(id), 10 * 60000); });
      return send(req, res, 200, { ok: true, id });
    }
    if (req.method === 'POST' && url.pathname === '/run') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 2e6) req.destroy(); });
      req.on('end', () => {
        let job; try { job = JSON.parse(body).job; } catch { return send(req, res, 400, { ok: false, error: 'bad json' }); }
        if (!job || !job.bill || !job.bill.billNo) return send(req, res, 400, { ok: false, error: 'no bill' });
        const id = ++seq;
        const st = { state: 'running', step: 'Opening the PACT window on this PC\u2026', started: Date.now() };
        jobs.set(id, st);
        let slot = 0; while (slots.has(slot)) slot++;
        slots.add(slot);
        const tag = job.mode === 'labels' ? `labels ${job.docNo}` : `bill ${job.bill.supplier} / ${job.bill.billNo}`;
        log(`${tag}: window ${slot + 1}`);
        post({ id: `L${id}`, job }, slot, (t) => { st.step = t; }, !process.env.SI_LOCAL_TEST)
          .then(({ res: r }) => {
            (r.log || []).slice(-5).forEach((l) => log(`  ${tag}: ${l}`));
            Object.assign(st, { state: r.ok && (r.posted || r.labelsOnly) ? 'done' : 'failed', result: { ...r, log: (r.log || []).slice(-40) } });
            log(`  ${tag} ${st.state.toUpperCase()} ${r.docNo || ''} ${r.error || ''}`);
          })
          .catch((e) => { Object.assign(st, { state: 'failed', result: { ok: false, error: String(e.message || e).split('\n')[0] + ' (nothing posted)' } }); log(`  ${tag} failed: ${st.result.error}`); })
          .finally(() => { slots.delete(slot); st.finished = Date.now(); setTimeout(() => jobs.delete(id), 30 * 60000); });
        send(req, res, 200, { ok: true, id });
      });
      return;
    }
    send(req, res, 404, { ok: false, error: 'not found' });
  });
  server.on('error', (e) => { log('helper could not start: ' + e.message + (e.code === 'EADDRINUSE' ? ' (it is already running on this PC)' : '')); process.exit(e.code === 'EADDRINUSE' ? 3 : 1); });
  server.listen(LOCAL_PORT, '127.0.0.1', () => log(`PACT Stock Inward helper ready on this PC (port ${LOCAL_PORT}). Keep this window open.`));
  // self-update: exit when the helper files change (run-si-helper.bat starts it again)
  const watched = ['si_agent.js', 'si-filler.js'].map((f) => path.join(HERE, f));
  const stamp = () => watched.map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }).join('|');
  const s0 = stamp();
  setInterval(() => { if (stamp() !== s0 && slots.size === 0) { log('helper files changed: restarting'); process.exit(0); } }, 3000);
  return new Promise(() => {});
}

async function status() {
  const rows = await sb('GET', `${QUEUE}?select=status`);
  const c = {}; (rows || []).forEach((r) => { c[r.status] = (c[r.status] || 0) + 1; });
  console.log(JSON.stringify(c));
}

if (require.main === module) {
  const arg = process.argv[2] || '--once';
  (arg === '--status' ? status() : arg === '--watch' ? watch() : arg === '--local' ? local() : once())
    .then((r) => { if (r && r !== 'idle') log('result: ' + r); process.exit(0); })
    .catch((e) => { log('error: ' + String(e.message || e).split('\n')[0]); process.exit(1); });
}

module.exports = { once };
