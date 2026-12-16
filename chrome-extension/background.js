// Sukhna PACT Poster: background worker.
// Receives a Stock Inward job from the dashboard, opens (or reuses) a PACT web
// tab, waits for the person to be logged in, runs the filler in that tab and
// sends every step and the final result back to the dashboard tab.

const PACT_HOME = 'http://140.245.255.130:8443/PACTALLUSUREWEB/#/home';
const PACT_MATCH = 'http://140.245.255.130:8443/PACTALLUSUREWEB/*';
let busy = null; // { jobId, dashTabId }

function tell(dashTabId, status) {
  if (dashTabId == null) return;
  chrome.tabs.sendMessage(dashTabId, { type: 'status', status }).catch(() => {});
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findOrOpenPact() {
  const tabs = await chrome.tabs.query({ url: PACT_MATCH });
  if (tabs.length) return tabs[0];
  return chrome.tabs.create({ url: PACT_HOME, active: true });
}
async function pageState(tabId) {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      hash: location.hash,
      login: /#\/login/i.test(location.hash),
      ready: !!document.querySelector('.PACTTabItemTitle'),
    }),
  });
  return r.result;
}

async function runJob(job, dashTabId) {
  const send = (state, message, extra) => tell(dashTabId, { jobId: job.jobId, state, message, ...(extra || {}) });
  const key = job.dedupeKey || '';
  if (key && !job.dryRun) {
    const { posted = {} } = await chrome.storage.local.get('posted');
    if (posted[key] && !job.force) {
      send('failed', `Already posted from this PC on ${new Date(posted[key].at).toLocaleString('en-IN')} as ${posted[key].docNo}. Not sent again.`, { docNo: posted[key].docNo, duplicate: true });
      return;
    }
  }
  let tab = await findOrOpenPact();
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  send('running', 'Opening PACT…');

  // wait for the page to load and for a logged-in session (up to 3 minutes)
  const t0 = Date.now();
  let asked = false;
  for (;;) {
    tab = await chrome.tabs.get(tab.id);
    if (tab.status === 'complete') {
      let st = null;
      try { st = await pageState(tab.id); } catch (e) { st = null; }
      if (st && st.ready && !st.login) break;
      if (st && st.login && !asked) { asked = true; send('login', 'Please log in to PACT in the tab that just opened. Posting continues by itself after login.'); }
    }
    if (Date.now() - t0 > 180000) { send('failed', 'PACT was not logged in within 3 minutes. Log in, then press Push again.'); return; }
    await sleep(1500);
  }
  await sleep(1500);
  send('running', job.dryRun ? 'Filling Stock Inward (dry run, nothing will be saved)…' : 'Filling Stock Inward…');

  await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', files: ['pact-filler.js'] });
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: 'MAIN',
    func: (j) => sukhnaFillStockInward(j), // eslint-disable-line no-undef
    args: [job],
  });
  const out = (res && res.result) || { ok: false, error: 'no result from the PACT tab' };
  if (out.ok && out.posted && key) {
    const { posted = {} } = await chrome.storage.local.get('posted');
    posted[key] = { docNo: out.docNo, at: Date.now(), jobId: job.jobId };
    await chrome.storage.local.set({ posted });
  }
  if (out.ok) send('done', out.dryRun ? 'Dry run OK: everything filled in PACT, nothing saved.' : (out.docNoConfirmed === false ? `Posted in PACT. PACT did not show the number (form said ${out.docNo}); check PACT's list.` : `Posted in PACT as ${out.docNo}.`), { docNo: out.docNo, docNoConfirmed: out.docNoConfirmed !== false, posted: !!out.posted, dryRun: !!out.dryRun, summary: out.summary, log: out.log });
  else send('failed', out.error === 'LOGIN_REQUIRED' ? 'PACT is not logged in. Log in and press Push again.' : out.error, { log: out.log });
  // bring the dashboard back to the front
  if (dashTabId != null) chrome.tabs.update(dashTabId, { active: true }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'post') {
    if (busy) { sendResponse({ state: 'failed', message: 'Another entry is being posted right now. Wait for it to finish.' }); return; }
    const job = msg.job;
    busy = { jobId: job.jobId, dashTabId: sender.tab ? sender.tab.id : null };
    sendResponse({ state: 'queued', message: 'Sent to PACT…' });
    runJob(job, busy.dashTabId)
      .catch((e) => tell(busy && busy.dashTabId, { jobId: job.jobId, state: 'failed', message: 'Extension error: ' + (e && e.message ? e.message : e) }))
      .finally(() => { busy = null; });
    return;
  }
  if (msg && msg.type === 'step' && busy) {
    tell(busy.dashTabId, { jobId: msg.step.jobId, state: msg.step.done ? 'stepdone' : 'running', message: msg.step.text, ms: msg.step.ms });
  }
});
