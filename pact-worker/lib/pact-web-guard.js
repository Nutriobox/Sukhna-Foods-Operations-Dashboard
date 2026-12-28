// Network write-blocker for PACT web (read-only by default).
//
// WHY: the Job + PMR web automation is being built against the LIVE company. Until a test
// company is confirmed and a write is explicitly approved, nothing may change PACT data.
// Not clicking Save is not enough (a stray Enter key, an auto-save, a dialog default), so every
// request the browser makes goes through this guard and is BLOCKED unless it is on an EXACT
// list (method + path, plus parameter checks where the call can carry other inputs).
// No name patterns: a call is allowed only because it was captured on the real screens
// (2026-11-30 10:58-11:03 IST: login, Home, Jobs list, new PMR form; 2026-12-03: BI > List of
// Reports and reports 10207 / 10208) and its request and response were inspected. Anything new
// or unknown is blocked and logged, never guessed.
//
// Other routes out of the browser are closed too: requests to any host other than the PACT
// server are blocked, service workers are blocked when the context is created
// (serviceWorkers: 'block', see job-pmr.js openSession), and every WebSocket is closed
// before it connects. Code in this project must not use context.request / page.request:
// those API clients do not pass through context.route.

const WRITE_SQL = /\b(insert|update|delete|merge|exec|execute|drop|alter|create|truncate|grant|sp_executesql|into)\b/i;

// BI reports the read-only sync may open (owner approvals):
//   10247 Process Flow Report                     (2026-12-02)
//   10207 List of Receipt From Production - WIP   (2026-12-03)
//   10208 List of FG Receipt From Productions     (2026-12-03)
//   10210 List of Material Return to Stores       (2026-12-08, WIP page "Material Return to Store" tab)
//   10212 List of Excess Stock Returns To Central Stores (2026-12-08; approved, not read yet: no
//         vouchers in the last 120 days, so its column order could not be checked)
const REPORT_IDS = ['10247', '10207', '10208', '10210', '10212'];
const isReportId = (v) => REPORT_IDS.includes(String(v));
const REPORT_DEF_RE = new RegExp('^\\[0,(' + REPORT_IDS.join('|') + '),');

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
  // Login with "Remember me" (owner approved 2026-12-04, local Chrome robot): PACT encrypts the
  // remembered login with this GET before keeping it in the browser. Saves nothing in PACT.
  'GET PactRequestToken/EncryptString': () => true,
  // Owner approved 2026-12-04: Remember me fills the saved password in the robot's own tab with this
  // call (PACT keeps each login per tab). GET only; the robot never reads the field.
  'GET PactRequestToken/DecryptString': () => true,
  'GET Admin/CheckLicense': () => true,
  'GET Admin/InitLoginSession': () => true,
  // Owner approved 2026-12-28 ("Yes, add logout"): PACT's own Signout, so a reader gives its licence seat
  // back instead of holding it until PACT times the session out ("Login sessions not available").
  // Captured that day from the Signout link: GET Admin/GetAccessRights?param=[6,"<login GUID>","","","","",9].
  // Only this exact shape is allowed: code 6, a GUID, four empty strings, one whole number.
  'GET Admin/GetAccessRights': (r) => {
    let a; try { a = JSON.parse(q(r.url(), 'param') || ''); } catch { return false; }
    return Array.isArray(a) && a.length === 7 && a[0] === 6
      && typeof a[1] === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(a[1])
      && a.slice(2, 6).every((x) => x === '') && Number.isInteger(a[6]);
  },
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
  // Jobs list (cost centre 50011), BI > List of Reports (cost centre 200), and the report filter
  // panel's lookup lists: document types (300) and locations (50002). Approved 2026-12-03.
  // ...and the Bill Of Materials list (cost centre 76), approved 2026-12-04 for the BOM reader.
  'GET Common/GetCostCenterGridViewList': (r) => ['50011', '200', '300', '50002', '76'].includes(q(r.url(), 'CostCenterID')),
  'POST Common/GetCostCenterSummary': (r) => {                                   // 'al' is base64 WHERE clause
    const b = bodyJson(r); if (!b || typeof b.al !== 'string') return false;
    const sql = decodeB64(b.al);
    // Grid view 67 = "Production Order" view of cost centre 50011 (the Jobs list);
    // grid view 267 = BI "List of Reports" (report names only, seen 2026-12-03).
    // Views 198 (document types) and 60 (locations) = report filter-panel lookups (approved 2026-12-03).
    // Grid view 243 = Bill Of Materials list (BOM code/name/NodeID; seen and approved 2026-12-04).
    // The rest is paging numbers, dates and an optional WHERE filter.
    return /^"(67|267|198|60|243)[^0-9]/.test(sql) && !WRITE_SQL.test(sql);
  },
  // Opening one BOM (Bill Of Materials > double-click), approved 2026-12-04 for the BOM reader:
  // the screen definition of cost centre 76, and the BOM itself (stages + outputs = Ideal WIP/FG).
  // GetBOM param seen: [<BOM NodeID>,"<UserID>",1,"<RoleID>"]. The other lookups the Edit BOM screen
  // loads (GetDataSet, GetCostCenterListViewData) stay blocked; Save / Delete there stay blocked.
  'GET Common/GetScreenInfo': (r) => q(r.url(), 'CostCenterID') === '76',
  'GET Inventory/GetBOM': (r) => /^\[\d{1,9},"\d{1,9}",1,"\d{1,9}"\]$/.test(decodeURIComponent(q(r.url(), 'param') || '')),
  // Details panel of the row clicked in BI > List of Reports (definition only, cost centre 200).
  'GET Common/GetCostCenterQuickViewDefn': (r) => q(r.url(), 'CostCenterID') === '200',
  // New PMR form (document 41051) and its pending-link list
  'GET Document/GetDocumentDefinition': (r) => q(r.url(), 'CostCenterID') === '41051',
  'GET Document/GetDocDueDate': () => true,
  'POST Document/GetListViewDataByIDs': (r) => {                                 // id -> name lookup
    const b = bodyJson(r); const x = b && String(b.p1 || '');
    return !!x && x.startsWith('<XML><Row ') && !WRITE_SQL.test(x);
  },
  'GET Document/GetLinkDetails': () => true,                                     // pending Jobs for the PMR
  // Report definition, approved reports only (see REPORT_IDS).
  'GET Report/GetReport': (r) => REPORT_DEF_RE.test(decodeURIComponent(q(r.url(), 'param') || '')),
  // Report filter fields (exact call seen 2026-12-02; no report id in it).
  'GET Report/GetCategoryandField': (r) => decodeURIComponent(q(r.url(), 'param') || '') === '[-1,0,1,0,"10080",1]',
  // Field definitions of the report's linked documents; ids only (approved by owner 2026-12-02).
  'GET Report/GetReportFields': (r) => /^\[\d+,0,"10080",1\]$/.test(decodeURIComponent(q(r.url(), 'param') || '')),
  // Report data. Narrow on purpose: query code and report id must both match; p1 is an opaque
  // encoded filter that cannot be checked here. Any other ReportDataSet stays blocked.
  'POST Report/ReportDataSet': (r) => {
    const b = bodyJson(r);
    if (!b) return false;
    // Row data of an approved report, or the tiny lookup PACT polls every minute (p2 empty).
    if (b.QueryCode === 'RPT022') return isReportId(b.p2) || b.p2 === '';
    // Report header/layout, approved reports only.
    if (b.QueryCode === 'RPT010') return isReportId(b.p1);
    // Fixed lookup the report screen runs with NO inputs (approved by owner 2026-12-02).
    if (b.QueryCode === 'RPT017_2') return !b.p1 && !b.p2 && !b.p3;
    return false;
  },
};
// Deliberately NOT allowed (seen on these screens but not needed, or not verifiable):
//   Document/GetDocumentPrefix, Document/GetCurrentCodeNumber - PMR numbering; cannot confirm
//     that opening the form does not reserve a number.
//   ESS/GetQueryData, ESS/EmpDimDataPOST, Common/GetDataSet_SP - Home dashboard widgets; not
//     needed. Common/GetDataSet_SP sends raw SQL from the client: never allow it.
//   Common/GetScreenInfo, GetColumnDefination, GetCodeData, GetCostCenterListViewData and
//     GetDataSet QASG001/COM001 - Add Jobs form only; not used by list-pending / find-job.

// PROFILE 'wip-rfp': extra READS for the WIP robot (wip_post.js) on "Receipts From Production -
// WIP" (document 40999). Owner 2026-12-04: "Yes, N = 0, go" (deploy the robot in dry run).
// Every call below was captured on the real form on 2026-12-04 (open form, tick job, Link Info
// Stage 1 + Add Rows + Ok, Qty edit). Saving / posting is NOT here: Post stays blocked until the
// owner watches the first real Post.
const strBody = (r) => { const b = bodyJson(r); return typeof b === 'string' ? b : null; };
const WIP_RFP = {
  'GET Document/GetDocumentDefinition': (r) => ['41051', '40999'].includes(q(r.url(), 'CostCenterID')),
  'GET Document/GetDocumentPrefix': (r) => /^\[40999,\d{1,6},/.test(decodeURIComponent(q(r.url(), 'param') || '')),
  'GET Document/GetCurrentCodeNumber': (r) => q(r.url(), 'CostCenterID') === '40999',
  // Lot check for lot-tracked WIP items (owner 2026-12-04 "this is error, update the code"):
  // GET IsBatchExists?param=["<JOB NAME>","<number>"]. Read only: asks whether a lot exists.
  'GET Document/IsBatchExists': (r) => { let a; try { a = JSON.parse(decodeURIComponent(q(r.url(), 'param') || '')); } catch { return false; }
    return Array.isArray(a) && a.length === 2 && typeof a[0] === 'string' && a[0].length < 200 && !WRITE_SQL.test(a[0]) && /^\d{1,9}$/.test(String(a[1])); },
  // Open a saved RFP by Doc No (owner approved 2026-12-04, to fix RFP 10121's narration). GET only.
  // URL seen: GetEditData?UserID=..&CostCenterID=40999&docnumber=10121&IsPrevNext=0&DocID=0&LockWhere=&IsInv=1
  'GET Document/GetEditData': (r) => q(r.url(), 'CostCenterID') === '40999' && /^\d{1,7}$/.test(q(r.url(), 'docnumber') || ''),
  // tick a job: [jobNode,0," dcCCNID2 = <loc> and ","04 Dec 2026 12:00:00 AM",40999,"<user>",1]
  // (the worker's headless Chrome sends " dcCCNID2=12 and " and "04/Dec/2026 12:00:00 AM")
  'GET Document/GetjobDetails': (r) => /^\[\d{1,9},0," dcCCNID2 ?= ?\d{1,6} and ","\d{2}[ \/][A-Za-z]{3}[ \/]\d{4} \d{1,2}:\d{2}:\d{2} [AP]M",40999,"\d{1,9}",1\]$/
    .test(decodeURIComponent(q(r.url(), 'param') || '')),
  'POST Document/GetProductTypeDetails': (r) => {
    const b = bodyJson(r); if (!b || typeof b.al !== 'string') return false;
    return !WRITE_SQL.test(decodeB64(b.al)) && !WRITE_SQL.test(b.al);
  },
  'POST Document/GetReferenceData': (r) => { const s = strBody(r); return !!s && s.length < 4000 && s.startsWith('[') && !WRITE_SQL.test(s); },
  // spName is in the query; the body is a JSON string of a few numbers, e.g. "[\"12\",\"6171\",\"\",\"10080\",1]"
  'POST Document/GetData': (r) => ['SpEXT_StageExpense', 'SpExt_ConsumtionCost'].includes(q(r.url(), 'spName'))
    && /^\[(?:"\d{0,9}"|\d{1,9})(?:,(?:"\d{0,9}"|\d{1,9})){0,9}\]$/.test(strBody(r) || ''),
  // Batch Allocation type-ahead (dimension 300 = "Batch N"), captured on the worker 2026-12-04:
  // al = base64 [300,"a.Name,a.Code","","","Name","Batch 1",8,false,"","","","","",0,false,"","","10080","519",1]
  'POST Common/GetCostCenterListViewData': (r) => {
    const b = bodyJson(r); if (!b || typeof b.al !== 'string') return false;
    let a; try { a = JSON.parse(decodeB64(b.al)); } catch { return false; }
    if (!Array.isArray(a) || a.length !== 20 || a[0] !== 300 || a[1] !== 'a.Name,a.Code' || a[4] !== 'Name') return false;
    if (typeof a[5] !== 'string' || !/^[A-Za-z0-9 -]{0,20}$/.test(a[5])) return false;
    return a.every((v, i) => i === 1 || i === 4 || i === 5 || typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && /^\d{0,9}$/.test(v)));
  },
  'GET Document/GetTempBatches': (r) => /,40999,/.test(decodeURIComponent(q(r.url(), 'param') || '')),
  'GET Common/GetDataSet': (r) => q(r.url(), 'QueryCode') === 'LSVM001'
    || (q(r.url(), 'QueryCode') === 'INV001' && q(r.url(), 'p1') === '40999') || q(r.url(), 'QueryCode') === 'INV002',
};
const PROFILES = { 'wip-rfp': WIP_RFP };

function apiPath(url) {
  const m = String(url).split('?')[0].match(/\/api\/(.+)$/i);
  return m ? m[1].replace(/\/+$/, '') : null;
}

// req: a Playwright Request (or a stub with method(), url(), postData()).
// host: the only host allowed (from PACT_URL), e.g. "140.245.255.130:8443".
function classify(req, host, profile) {
  const url = req.url(); const M = req.method().toUpperCase();
  let u; try { u = new URL(url); } catch { return 'block'; }
  if (u.protocol === 'data:' || u.protocol === 'blob:') return M === 'GET' ? 'static' : 'block';
  if (!host || u.host !== host) return 'block';
  const p = apiPath(url);
  if (p === null) return (M === 'GET' || M === 'HEAD') ? 'static' : 'block';   // page, scripts, images
  const key = `${M} ${p}`;
  if (LOGIN[key]) return LOGIN[key](req) ? 'login' : 'block';
  const extra = profile ? PROFILES[profile] : null;
  if (profile && !extra) return 'block';                                       // unknown profile: allow nothing extra
  if (extra && extra[key] && extra[key](req)) return 'read';
  if (READ[key]) return READ[key](req) ? 'read' : 'block';
  return 'block';
}

// POST WINDOW (owner 2026-12-04: "Yes, robot posts"). The RFP save call has never been captured,
// so it cannot be listed exactly yet. wip_post.js opens this window ONLY when armed, ONLY around
// its single click on Post, and closes it right after. While open, at most `max` write calls are
// let through, each must: be POST/PUT to Document/*, name document 40999 in its body (raw or the
// base64 `al`), and not be a delete / cancel / audit / raw-SQL call. Every call let through is
// recorded (path + body) so the next change can replace this window with the exact call.
const POST_DENY = /delete|cancel|setAuditPrint|GetQueryData|GetDataSet_SP|logout|unpost/i;
function postWindowAllows(req, host, win) {
  if (!win || !win.open || (win.allowed || []).length >= (win.max || 0)) return false;
  const M = req.method().toUpperCase();
  if (M !== 'POST' && M !== 'PUT') return false;
  let u; try { u = new URL(req.url()); } catch { return false; }
  if (!host || u.host !== host) return false;
  const p = apiPath(req.url());
  if (!p || !/^Document\/[A-Za-z]+$/.test(p) || POST_DENY.test(p)) return false;
  const raw = req.postData() || '';
  let dec = '';
  const b = bodyJson(req);
  if (b && typeof b.al === 'string') { try { dec = decodeB64(b.al); } catch { dec = ''; } }
  if (POST_DENY.test(raw) || POST_DENY.test(dec)) return false;
  // The save itself must be the one the caller expects (owner 2026-12-04, after the 10121 fix):
  // a new RFP saves as [40999,0,"26-27/","<no>",...], an edit as [40999,<DocID>,"26-27/","10121",...].
  // win.saveHead (RegExp on the decoded body) is REQUIRED for SetTempInvDocument.
  if (/SetTempInvDocument/i.test(p) && !(win.saveHead instanceof RegExp && win.saveHead.test(dec))) return false;
  return /(^|[^0-9])40999([^0-9]|$)/.test(raw + ' ' + dec);
}

// Lot window (owner 2026-12-04 "Only real posts"): for lot-tracked WIP items PACT creates the lot
// record with GET Inventory/SetQuickBatch?param=[0,0,"<JOB NAME>","04/Dec/2026","04/Dec/2026",...]
// as soon as the BOM line is added. Allowed ONLY while the robot is armed (win set by wip_post.js),
// only for this challan's exact PACT job name and date, at most win.max times. Pure, tested.
const PACT_MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
/** '04/Dec/2026' -> UTC ms, or NaN. Pure, tested. */
function pactDay(t) {
  const m = /^(\d{2})\/([A-Z][a-z]{2})\/(\d{4})$/.exec(String(t || ''));
  if (!m || !(m[2] in PACT_MON)) return NaN;
  const d = Date.UTC(+m[3], PACT_MON[m[2]], +m[1]);
  return new Date(d).getUTCDate() === +m[1] ? d : NaN;
}
/** Lot window 'job' shape: 2nd date = the production date, or an expiry 1..400 days after it. Pure, tested. */
function lotExpiryOk(date, second) {
  if (second === date) return true;
  const a = pactDay(date), b = pactDay(second);
  return Number.isFinite(a) && Number.isFinite(b) && b > a && b - a <= 400 * 86400000;
}
/** Lot window 'job' shape: 1st date = the production date, or the entry day 1..LOT_LATE_DAYS after it. Pure, tested.
 *  Owner 2026-12-28 (Vada Pao 27-12-2026 job, DASH-WIP-928): PACT dates a new job lot with the day the
 *  WIP entry is made (28/Dec), so a challan entered a day late was blocked. Never before the job date. */
const LOT_LATE_DAYS = 7;
function lotEntryDayOk(date, first) {
  if (first === date) return true;
  const a = pactDay(date), b = pactDay(first);
  return Number.isFinite(a) && Number.isFinite(b) && b > a && b - a <= LOT_LATE_DAYS * 86400000;
}

function lotWindowAllows(req, host, win) {
  if (!win || !win.open || (win.allowed || []).length >= (win.max || 0)) return false;
  if (req.method().toUpperCase() !== 'GET') return false;
  let u; try { u = new URL(req.url()); } catch { return false; }
  if (!host || u.host !== host || apiPath(req.url()) !== 'Inventory/SetQuickBatch') return false;
  let a; try { a = JSON.parse(u.searchParams.get('param') || ''); } catch { return false; }
  if (!Array.isArray(a) || a[0] !== 0) return false;
  // Two shapes, both from the owner's hand entry recorded 2026-12-04 (RFP 26-27/10129):
  //  'job'   at Link Info Ok:  [0,0,"<job name>","04/Dec/2026","04/Dec/2026",...]
  //  'batch' at Save & Add:    [0,true,"59","04/Dec/2026","10/Dec/2026",...]  (lot no. + mfg + expiry)
  // Owner 2026-12-17 (Chilli Paneer Momos WP0085, DASH-WIP-412/414/418): an item with a shelf life in
  // PACT sends its expiry as the 2nd date (17/Dec/2026, 16/Dec/2027). Allowed: the same day, or a later
  // day within 400 days. Job name stays exact.
  // Owner 2026-12-28: the 1st date may be the entry day, 1..7 days after the production date (lotEntryDayOk);
  // the 2nd date is then checked against that 1st date. The 'batch' shape keeps the exact production date.
  if ((win.kind || 'job') === 'job') return a[1] === 0 && a[2] === win.jobName && lotEntryDayOk(win.date, a[3]) && lotExpiryOk(a[3], a[4]) && !WRITE_SQL.test(String(a[2]));
  if (win.kind === 'batch') return a[3] === win.date && a[1] === true && typeof a[2] === 'string' && /^\d{1,7}$/.test(a[2]) && a[4] === win.exp;
  return false;
}

// Install on a BrowserContext, or on one Page (shared-window mode: only the robot's own tab). Returns state so a run can report what happened.
// `allowWrites` is reserved for a future, separately approved live test; it is never true by
// default and this file never turns it on by itself.
async function installGuard(context, { log = console.log, host, allowWrites = false, profile = null } = {}) {
  if (!host) throw new Error('installGuard: host is required');
  const state = { blocked: [], login: [], websockets: [], serviceWorkers: [], allowWrites: !!allowWrites, profile, postWindow: null, lotWindow: null };
  await context.route('**/*', async (route) => {
    const req = route.request();
    const c = state.allowWrites ? 'read' : classify(req, host, profile);
    if (c === 'login') state.login.push(`${req.method()} ${apiPath(req.url())}`);
    if (c !== 'block') return route.continue();
    if (lotWindowAllows(req, host, state.lotWindow)) {
      state.lotWindow.allowed.push(req.url());
      log(`  [guard] LOT WINDOW allowed GET Inventory/SetQuickBatch (${state.lotWindow.kind || "job"}) for "${state.lotWindow.jobName || state.lotWindow.exp}"`);
      return route.continue();
    }
    if (postWindowAllows(req, host, state.postWindow)) {
      const w = { at: new Date().toISOString(), method: req.method(), path: apiPath(req.url()), body: (req.postData() || '').slice(0, 20000) };
      state.postWindow.allowed.push(w);
      log(`  [guard] POST WINDOW allowed ${w.method} ${w.path}`);
      return route.continue();
    }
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
  if (typeof context.serviceWorkers === 'function') context.on('serviceworker', (w) => { state.serviceWorkers.push(w.url()); log(`  [guard] service worker appeared: ${w.url()}`); });
  return state;
}

module.exports = { installGuard, classify, apiPath, postWindowAllows, lotWindowAllows, lotExpiryOk, lotEntryDayOk, LOGIN, READ, REPORT_IDS, PROFILES };
