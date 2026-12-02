// Network write-blocker for PACT web (read-only by default).
//
// WHY: the Job + PMR web automation is being built against the LIVE company. Until a test
// company is confirmed and a write is explicitly approved, nothing may change PACT data.
// Not clicking Save is not enough (a stray Enter key, an auto-save, a dialog default), so every
// request the browser makes goes through this guard and is BLOCKED unless it is on an EXACT
// list (method + path, plus parameter checks where the call can carry other inputs).
// No name patterns: a call is allowed only because it was captured on the real screens
// (2026-11-30 10:58-11:03 IST: login, Home, Jobs list, new PMR form) and its request and
// response were inspected. Anything new or unknown is blocked and logged, never guessed.
//
// Other routes out of the browser are closed too: requests to any host other than the PACT
// server are blocked, service workers are blocked when the context is created
// (serviceWorkers: 'block', see job-pmr.js openSession), and every WebSocket is closed
// before it connects. Code in this project must not use context.request / page.request:
// those API clients do not pass through context.route.

const WRITE_SQL = /\b(insert|update|delete|merge|exec|execute|drop|alter|create|truncate|grant|sp_executesql|into)\b/i;

function decodeB64(s) {
  try { return Buffer.from(String(s).replace(/^"|"$/g, ''), 'base64').toString('utf8'); } catch { return ''; }
}
function bodyJson(req) { try { return JSON.parse(req.postData() || '{}'); } catch { return null; } }
const q = (url, k) => { try { return new URL(url).searchParams.get(k); } catch { return null; } };

// LOGIN: required for any session at all. These record a login on the PACT side
// (licence seat, session GUID, login log), so they are NOT read-only. They are listed
// separately so a run can report them; they are allowed only because the owner approved logging in.
const LOGIN = {
  'POST PactRequestToken/GetClientUserDetails': () => true,
  'GET PactRequestToken/LDAPUserCheck': () => true,
  'GET PactRequestToken/UserLoginCheck': () => true,
  'GET Admin/CheckLicense': () => true,
  'GET Admin/InitLoginSession': () => true,
};

// READ: request carries only ids/filters, response is lookup data (inspected).
const READ = {
  // Home after login
  'GET Common/GetRibbonViewWeb': () => true,                                     // menu definition
  'GET Common/GetDataSet': (r) => q(r.url(), 'QueryCode') === 'LSVM001',          // menu layout numbers only
  'GET Report/GetDashBoard': () => true,                                         // "Flows" tile layout
  'GET Admin/GetFavorite': (r) => /^\["VIEW",/.test(decodeURIComponent(q(r.url(), 'objParams') || '')),
  'GET Admin/GetConfig': (r) => /^\[1,"LandingDocs",/.test(decodeURIComponent(q(r.url(), 'al') || '')),
  'GET Admin/GetAllListViewsDef': () => true,                                    // list-view definitions
  // Jobs list (cost centre 50011)
  'GET Common/GetCostCenterGridViewList': (r) => q(r.url(), 'CostCenterID') === '50011',
  'POST Common/GetCostCenterSummary': (r) => {                                   // 'al' is base64 WHERE clause
    const b = bodyJson(r); if (!b || typeof b.al !== 'string') return false;
    const sql = decodeB64(b.al);
    // starts with grid view 67 = "Production Order" view of cost centre 50011 (the Jobs list);
    // the rest is paging numbers, dates and an optional WHERE filter.
    return /^"67[^0-9]/.test(sql) && !WRITE_SQL.test(sql);
  },
  // New PMR form (document 41051) and its pending-link list
  'GET Document/GetDocumentDefinition': (r) => q(r.url(), 'CostCenterID') === '41051',
  'GET Document/GetDocDueDate': () => true,
  'POST Document/GetListViewDataByIDs': (r) => {                                 // id -> name lookup
    const b = bodyJson(r); const x = b && String(b.p1 || '');
    return !!x && x.startsWith('<XML><Row ') && !WRITE_SQL.test(x);
  },
  'GET Document/GetLinkDetails': () => true,                                     // pending Jobs for the PMR
  // Process Flow Report (id 10247): row data query only. Approved by owner 2026-12-02.
  // Narrow on purpose: query code and report id must both match; p1 is an opaque encoded
  // filter that cannot be checked here. Any other ReportDataSet stays blocked.
  'POST Report/ReportDataSet': (r) => {
    const b = bodyJson(r);
    return !!b && b.QueryCode === 'RPT022' && b.p2 === '10247';
  },
};
// Deliberately NOT allowed (seen on these screens but not needed, or not verifiable):
//   Document/GetDocumentPrefix, Document/GetCurrentCodeNumber - PMR numbering; cannot confirm
//     that opening the form does not reserve a number.
//   ESS/GetQueryData, ESS/EmpDimDataPOST, Common/GetDataSet_SP, Report/ReportDataSet - Home
//     dashboard widgets; not needed for this run.
//   Common/GetScreenInfo, GetColumnDefination, GetCodeData, GetCostCenterListViewData and
//     GetDataSet QASG001/COM001 - Add Jobs form only; not used by list-pending / find-job.

function apiPath(url) {
  const m = String(url).split('?')[0].match(/\/api\/(.+)$/i);
  return m ? m[1].replace(/\/+$/, '') : null;
}

// req: a Playwright Request (or a stub with method(), url(), postData()).
// host: the only host allowed (from PACT_URL), e.g. "140.245.255.130:8443".
function classify(req, host) {
  const url = req.url(); const M = req.method().toUpperCase();
  let u; try { u = new URL(url); } catch { return 'block'; }
  if (u.protocol === 'data:' || u.protocol === 'blob:') return M === 'GET' ? 'static' : 'block';
  if (!host || u.host !== host) return 'block';
  const p = apiPath(url);
  if (p === null) return (M === 'GET' || M === 'HEAD') ? 'static' : 'block';   // page, scripts, images
  const key = `${M} ${p}`;
  if (LOGIN[key]) return LOGIN[key](req) ? 'login' : 'block';
  if (READ[key]) return READ[key](req) ? 'read' : 'block';
  return 'block';
}

// Install on a BrowserContext. Returns state so a run can report what happened.
// `allowWrites` is reserved for a future, separately approved live test; it is never true by
// default and this file never turns it on by itself.
async function installGuard(context, { log = console.log, host, allowWrites = false } = {}) {
  if (!host) throw new Error('installGuard: host is required');
  const state = { blocked: [], login: [], websockets: [], serviceWorkers: [], allowWrites: !!allowWrites };
  await context.route('**/*', async (route) => {
    const req = route.request();
    const c = state.allowWrites ? 'read' : classify(req, host);
    if (c === 'login') state.login.push(`${req.method()} ${apiPath(req.url())}`);
    if (c !== 'block') return route.continue();
    const entry = { at: new Date().toISOString(), method: req.method(), path: apiPath(req.url()) || req.url().split('?')[0] };
    state.blocked.push(entry);
    log(`  [guard] BLOCKED ${entry.method} ${entry.path}`);
    return route.abort('blockedbyclient');
  });
  // WebSockets do not go through context.route: close every one before it reaches the server.
  await context.routeWebSocket(/.*/, (ws) => {
    state.websockets.push(ws.url());
    log(`  [guard] BLOCKED WebSocket ${ws.url()}`);
    ws.close();
  });
  // Service workers are blocked at context creation; record any that still appear.
  context.on('serviceworker', (w) => { state.serviceWorkers.push(w.url()); log(`  [guard] service worker appeared: ${w.url()}`); });
  return state;
}

module.exports = { installGuard, classify, apiPath, LOGIN, READ };
