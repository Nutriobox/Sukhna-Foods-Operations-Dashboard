// Sukhna PACT Poster: background worker.
// Owner 2026-12-16: "open a new Chrome window and post the entry; even with 10 users nothing waits".
// Each bill sent from the dashboard gets its OWN new PACT window in this Chrome. Several bills can
// run at the same time, each in its own window (PACT allows several logins of the same user).
// In the window: log in with PACT's remembered login (Remember me) if needed, run the filler, post,
// report every step and the result back to the dashboard tab, then close the window (a window
// where PACT stopped is left open so the person can see why).

const PACT_URL = 'http://140.245.255.130:8443/PACTALLUSUREWEB/';
const jobs = new Map(); // jobId -> { dashTabId, tabId, windowId }

function tell(dashTabId, status) {
  if (dashTabId == null) return;
  chrome.tabs.sendMessage(dashTabId, { type: 'status', status }).catch(() => {});
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageState(tabId) {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const vis = (e) => !!e && e.getBoundingClientRect().width > 0;
      const user = document.querySelector('#txtUserName');
      const pass = document.querySelector('#txtPassword');
      return {
        login: /#\/login/i.test(location.hash) || vis(user),
        ready: !!document.querySelector('.PACTTabItemTitle'),
        filled: !!(user && user.value.trim() && pass && pass.value),
      };
    },
  });
  return r.result;
}
async function pressLogin(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const b = [...document.querySelectorAll('button')].find((x) => /^\s*log\s*in\s*$/i.test(x.innerText || '') && x.getBoundingClientRect().width > 0);
      if (b) b.click();
    },
  });
}

async function runJob(job, dashTabId) {
  const send = (state, message, extra) => tell(dashTabId, { jobId: job.jobId, state, message, ...(extra || {}) });
  const key = job.dedupeKey || '';
  if (key && !job.dryRun) {
    const { posted = {} } = await chrome.storage.local.get('posted');
    if (posted[key] && !job.force) {
      send('failed', `Already posted from this Chrome on ${new Date(posted[key].at).toLocaleString('en-IN')} as ${posted[key].docNo}. Not sent again.`, { docNo: posted[key].docNo, duplicate: true });
      return;
    }
  }
  // a new PACT window for this bill
  const n = jobs.size;
  const win = await chrome.windows.create({ url: PACT_URL, focused: true, type: 'normal', width: 1400, height: 900, left: 30 + (n % 4) * 40, top: 20 + (n % 4) * 30 });
  const tabId = win.tabs[0].id;
  const rec = jobs.get(job.jobId); if (rec) { rec.tabId = tabId; rec.windowId = win.id; }
  send('running', 'Opening a PACT window…');

  // logged in? PACT keeps each login per window; "Remember me" fills it, we press Log in.
  const t0 = Date.now();
  let pressed = 0, asked = false;
  for (;;) {
    await sleep(1000);
    let tab; try { tab = await chrome.tabs.get(tabId); } catch (e) { send('failed', 'The PACT window was closed before posting. Nothing was posted.'); return; }
    if (tab.status !== 'complete') continue;
    let st = null;
    try { st = await pageState(tabId); } catch (e) { st = null; }
    if (!st) continue;
    if (st.ready && !st.login) break;
    if (st.login && st.filled && pressed < 2 && Date.now() - t0 > 1500 * (pressed + 1)) { pressed++; send('running', 'Logging in to PACT…'); await pressLogin(tabId); await sleep(2500); continue; }
    if (st.login && !asked && Date.now() - t0 > 6000) { asked = true; send('login', 'Please log in to PACT in the window that just opened (tick Remember me). Posting continues by itself after login.'); }
    if (Date.now() - t0 > 180000) { send('failed', 'PACT was not logged in within 3 minutes. Nothing was posted.'); return; }
  }
  await sleep(1200);
  send('running', job.dryRun ? 'Filling Stock Inward (dry run, nothing will be saved)…' : 'Filling Stock Inward…');

  await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['pact-filler.js'] });
  const [res] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN',
    func: (j) => sukhnaFillStockInward(j), // eslint-disable-line no-undef
    args: [job],
  });
  const out = (res && res.result) || { ok: false, error: 'no result from the PACT window' };
  if (out.ok && out.posted && key) {
    const { posted = {} } = await chrome.storage.local.get('posted');
    posted[key] = { docNo: out.docNo, at: Date.now(), jobId: job.jobId };
    await chrome.storage.local.set({ posted });
  }
  if (out.ok) {
    send('done', out.dryRun ? 'Dry run OK: everything filled in PACT, nothing saved.' : (out.docNoConfirmed === false ? `Posted in PACT. PACT did not show the number (form said ${out.docNo}); check PACT's list.` : `Posted in PACT as ${out.docNo}.`), { docNo: out.docNo, docNoConfirmed: out.docNoConfirmed !== false, posted: !!out.posted, dryRun: !!out.dryRun, summary: out.summary, batches: out.batches || [], log: out.log });
    await sleep(2500);
    chrome.windows.remove(win.id).catch(() => {});   // done: close this bill's window
  } else {
    send('failed', (out.error === 'LOGIN_REQUIRED' ? 'PACT is not logged in.' : out.error) + ' (the PACT window is left open so you can see it)', { log: out.log });
  }
  if (dashTabId != null) chrome.tabs.update(dashTabId, { active: true }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'post') {
    const job = msg.job;
    if (jobs.has(job.jobId)) { sendResponse({ state: 'failed', message: 'This bill is already being posted.' }); return; }
    const dashTabId = sender.tab ? sender.tab.id : null;
    jobs.set(job.jobId, { dashTabId });
    sendResponse({ state: 'queued', message: 'Opening PACT…' });
    runJob(job, dashTabId)
      .catch((e) => tell(dashTabId, { jobId: job.jobId, state: 'failed', message: 'Extension error: ' + (e && e.message ? e.message : e) }))
      .finally(() => jobs.delete(job.jobId));
    return;
  }
  if (msg && msg.type === 'step' && msg.step) {
    const rec = jobs.get(msg.step.jobId);
    if (rec) tell(rec.dashTabId, { jobId: msg.step.jobId, state: msg.step.done ? 'stepdone' : 'running', message: msg.step.text, ms: msg.step.ms });
  }
});
