/* WIP receipt robot for PACT web, run in PACT's own page (owner 2026-12-30: "if I submit a WIP command from the Momo
 * Screen, Chrome should open on the Momo Screen, not on my personal laptop"). It does the steps of the office robot
 * (pact-worker/wip_post.js, unchanged) inside the PACT that the screen keeps in its page (/pact-panel.js), the way
 * /extension/pact-pmr.js posts PMRs from the dashboard.
 *
 *   window.sukhnaWipPost({ ref:"DASH-WIP-<id>", job_name, batch, qty, production_date:"YYYY-MM-DD", note, dry:true })
 *     -> { ok:true, status:"dry", stop, note, blocked, log }        test run reached its planned end (nothing saved)
 *     -> { ok:true, status:"not_pending", note, log }               job is not in PACT's Pending List
 *     -> { ok:false, error, posted:"no", blocked, log }             stopped; nothing saved
 *   window.sukhnaWipPost({ ..., dry:false, real:true })            real post (stage 2, only for a challan the server gave
 *     -> { ok:true, status:"posted", doc:"RFP-..", readback }        this screen, see src/lib/wip-screen-post.ts)
 *     -> { ok:false, posted:"no"|"unknown", error }                 "unknown" = Post was pressed: never handed back by itself
 *
 * A guard in this page lets PACT only READ (calls named Get... / Is... without SQL write words). A real post additionally
 * lets through exactly what the office robot's guard (pact-worker/lib/pact-web-guard.js) lets through, each in its own
 * short window: the job's lot record at Link Info (SetQuickBatch, this job name + date), the new lot at Save & Add
 * (this lot no. + dates) and the save of a NEW receipt 40999 at the one Post click. Everything else is stopped before
 * it leaves the page and listed in `blocked`.
 * Steps are sent with postMessage({ sukhnaPactStep:{ text } }) for the screen's timer card.
 */
(function () {
  if (window.sukhnaWipPost) return;
  var TILE = 'Receipt From Production - WIP';
  var LOT_DAYS = 6;   // owner 2026-12-04: WIP lot expiry = production date + 6 days (memory wip-lot-expiry-rule)

  // ---------- small helpers (same as /extension/pact-pmr.js; kept here so that file is not touched) ----------
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var vis = function (e) { return !!e && e.getBoundingClientRect().width > 0; };
  var norm = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase(); };
  var step = function (t) { try { window.postMessage({ sukhnaPactStep: { text: t } }, '*'); } catch (e) { /* */ } };
  var fail = function (m) { throw new Error(m); };
  var finishAnims = function () {
    if (!document.hidden || !document.getAnimations) return;
    try { document.getAnimations().forEach(function (x) { try { x.finish(); } catch (e) { /* endless */ } }); } catch (e) { /* */ }
  };
  var until = async function (f, ms, what) {
    var spent = 0, last = Date.now();
    for (;;) {
      finishAnims(); var v = f(); if (v) return v;
      var now = Date.now(); spent += document.hidden ? Math.min(now - last, 80) / 4 : Math.min(now - last, 500); last = now;
      if (spent > ms) fail('PACT: timed out waiting for ' + what);
      await sleep(40);
    }
  };
  var setVal = function (el, v) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  var KC = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, f: 70 };
  var keyEv = function (el, type, k, extra) {
    var o = { key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, bubbles: true, cancelable: true };
    for (var x in (extra || {})) o[x] = extra[x];
    var ev = new KeyboardEvent(type, o);
    var kc = KC[k] || (k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0);
    Object.defineProperty(ev, 'keyCode', { get: function () { return kc; } });
    Object.defineProperty(ev, 'which', { get: function () { return kc; } });
    el.dispatchEvent(ev);
  };
  var key = function (el, k, extra) { ['keydown', 'keypress', 'keyup'].forEach(function (t) { keyEv(el, t, k, extra); }); };
  // typed key by key like a person (wip_post.js: a pasted Qty did not open PACT's lot window)
  var typeKeys = async function (el, text) {
    el.focus(); setVal(el, '');
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      keyEv(el, 'keydown', ch); keyEv(el, 'keypress', ch);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, el.value + ch);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }));
      keyEv(el, 'keyup', ch);
      await sleep(60);
    }
  };
  var q = function (sel, root) { return Array.prototype.find.call((root || document).querySelectorAll(sel), vis) || null; };
  var qa = function (sel, root) { return Array.prototype.filter.call((root || document).querySelectorAll(sel), vis); };
  var byText = function (sel, re, root) { return qa(sel, root).find(function (e) { return re.test((e.innerText || '').trim()); }) || null; };
  var realClick = function (el) {
    var b = el.getBoundingClientRect(), o = { bubbles: true, cancelable: true, view: window, clientX: b.x + Math.min(20, b.width / 2), clientY: b.y + b.height / 2, button: 0 };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (t) { el.dispatchEvent(new (t.indexOf('pointer') === 0 ? PointerEvent : MouseEvent)(t, o)); });
  };
  var modals = function () { return qa('modal-container'); };
  var modal = function (re) { return modals().find(function (m) { return re.test(m.innerText || ''); }) || null; };
  var errBox = function () { return modals().find(function (m) { return /^\s*(Error!|Warning)/i.test(m.innerText || ''); }) || null; };
  var tabTitle = function (name) { return qa('.PACTTabItemTitle').find(function (e) { return e.innerText.trim() === name; }) || null; };
  var num = function (v) { return Number(String(v == null ? '' : v).replace(/,/g, '')); };

  // ---------- pure, tested (copies of wip_post.js) ----------
  function rowMatches(text, jobName) {
    var t = norm(text), n = norm(jobName), i = t.indexOf(n);
    while (i >= 0) {
      var after = t.charAt(i + n.length), before = i ? t.charAt(i - 1) : '';
      if (!/\d/.test(after) && !/[0-9]/.test(before)) return true;   // = wip_post.js (it lowercases, so only a digit counts)
      i = t.indexOf(n, i + 1);
    }
    return false;
  }
  function findPendingJob(list, jobName) {
    var want = norm(jobName);
    for (var i = 0; i < (list || []).length; i++) {
      var r = list[i] || {};
      for (var k in r) if (typeof r[k] === 'string' && norm(r[k]) === want) return { index: i, row: r, name: r[k] };
    }
    return null;
  }
  function lotDates(isoDate, days) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
    if (!m) fail('bad production date ' + isoDate);
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    var f = function (x) { return [x.getUTCDate(), x.getUTCMonth() + 1].map(function (v) { return String(v).padStart(2, '0'); }).join('/') + '/' + x.getUTCFullYear(); };
    return { mfg: f(d), exp: f(new Date(d.getTime() + days * 86400000)) };
  }
  function narrationText(ref, note) { return 'Entered by AI - ' + ref + (note ? ' - ' + note : ''); }
  function validRow(p) {
    if (!p || typeof p !== 'object') fail('no challan given');
    if (!/^DASH-WIP-\d+$/.test(String(p.ref || ''))) fail('bad ref');
    if (!String(p.job_name || '').trim()) fail('job name missing');
    var b = Number(p.batch); if (!(b >= 1 && b <= 99 && Math.floor(b) === b)) fail('bad batch');
    var qy = Number(p.qty); if (!(qy > 0 && qy < 1e8)) fail('bad qty');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.production_date || ''))) fail('bad production date');
    var note = String(p.note || '').replace(/[^A-Za-z0-9 .,()\/-]/g, '').trim().slice(0, 60);
    return { ref: p.ref, job_name: String(p.job_name).trim(), batch: b, qty: qy, production_date: p.production_date, note: note };
  }

  // ---------- the read-only guard (test runs) ----------
  var WRITE_SQL = /\b(insert|update|delete|merge|exec|execute|drop|alter|create|truncate|grant|sp_executesql|into)\b/i;
  var G = window.__sukhnaWipGuard = window.__sukhnaWipGuard || { on: false, blocked: [], linkRows: null, cost: '', lotWin: null, postWin: null, saves: [] };
  function apiPath(u) {
    var s = String(u || '');
    var i = s.search(/\/api\//i);
    if (i < 0) return null;
    // the dashboard's own /api/... (same site) is not PACT
    try { var url = new URL(s, location.href); if (url.origin === location.origin && /^\/api\//i.test(url.pathname)) return null; } catch (e) { /* relative */ }
    return s.slice(i + 5).split('?')[0];
  }
  function bodyText(b) {
    if (b == null) return '';
    var s = typeof b === 'string' ? b : '';
    try { var j = JSON.parse(s); if (j && typeof j.al === 'string') s += ' ' + atob(j.al); } catch (e) { /* plain */ }
    return s;
  }
  // allowed in a test run: reads only
  function allowed(path, body) {
    var action = path.split('/').pop() || '';
    if (!/^(Get|Is)/i.test(action)) return false;
    return !WRITE_SQL.test(bodyText(body));
  }
  // ---------- write windows of a real post (same rules as pact-worker/lib/pact-web-guard.js) ----------
  var PACT_MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  function pactDay(t) {
    var m = /^(\d{2})\/([A-Z][a-z]{2})\/(\d{4})$/.exec(String(t || ''));
    if (!m || !(m[2] in PACT_MON)) return NaN;
    var d = Date.UTC(+m[3], PACT_MON[m[2]], +m[1]);
    return new Date(d).getUTCDate() === +m[1] ? d : NaN;
  }
  function pactDate(iso) {   // 'YYYY-MM-DD' or 'dd/mm/yyyy' -> '04/Dec/2026'
    var dm = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(iso || '')); if (dm) iso = dm[3] + '-' + dm[2] + '-' + dm[1];
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '')); if (!m) fail('bad date ' + iso);
    return m[3] + '/' + Object.keys(PACT_MON)[+m[2] - 1] + '/' + m[1];
  }
  function lotExpiryOk(date, second) { if (second === date) return true; var a = pactDay(date), b = pactDay(second); return isFinite(a) && isFinite(b) && b > a && b - a <= 400 * 86400000; }
  function lotEntryDayOk(date, first) { if (first === date) return true; var a = pactDay(date), b = pactDay(first); return isFinite(a) && isFinite(b) && b > a && b - a <= 7 * 86400000; }
  // GET Inventory/SetQuickBatch?param=[0,0,"<job>",d1,d2,...] (Link Info) or [0,true,"<lot no>",mfg,exp,...] (Save & Add)
  function lotWindowAllows(method, url, win) {
    if (!win || !win.open || win.used >= (win.max || 0) || method !== 'GET') return false;
    if (apiPath(url) !== 'Inventory/SetQuickBatch') return false;
    var a; try { a = JSON.parse(new URL(url, location.href).searchParams.get('param') || ''); } catch (e) { return false; }
    if (!Array.isArray(a) || a[0] !== 0) return false;
    if (win.kind === 'job') return a[1] === 0 && a[2] === win.jobName && lotEntryDayOk(win.date, a[3]) && lotExpiryOk(a[3], a[4]) && !WRITE_SQL.test(String(a[2]));
    if (win.kind === 'batch') return a[3] === win.date && a[1] === true && typeof a[2] === 'string' && /^\d{1,7}$/.test(a[2]) && a[4] === win.exp;
    return false;
  }
  var POST_DENY = /delete|cancel|setAuditPrint|GetQueryData|GetDataSet_SP|logout|unpost/i;
  var SAVE_HEAD = /^\[40999,0,"\d{2}-\d{2}\/","\d{1,7}",/;   // a NEW receipt 40999, never an edit of another voucher
  function postWindowAllows(method, url, body, win) {
    if (!win || !win.open || win.used >= (win.max || 0)) return false;
    if (method !== 'POST' && method !== 'PUT') return false;
    var p = apiPath(url);
    if (!p || !/^Document\/[A-Za-z]+$/.test(p) || POST_DENY.test(p)) return false;
    var raw = typeof body === 'string' ? body : '', dec = '';
    try { var j = JSON.parse(raw); if (j && typeof j.al === 'string') dec = atob(j.al); } catch (e) { /* plain */ }
    if (POST_DENY.test(raw) || POST_DENY.test(dec)) return false;
    if (/SetTempInvDocument/i.test(p) && !SAVE_HEAD.test(dec)) return false;
    return /(^|[^0-9])40999([^0-9]|$)/.test(raw + ' ' + dec);
  }
  function findRfpNo(text) { var m = /\b(?:RFP-)?(\d{2}-\d{2}\/\d{3,7})\b/.exec(String(text || '')); return m ? m[1] : null; }
  function install() {
    if (window.__sukhnaWipGuardOn) return;
    window.__sukhnaWipGuardOn = true;
    var XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__skM = String(m || 'GET').toUpperCase(); this.__skU = String(u || ''); return XO.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      var path = apiPath(this.__skU);
      if (path && G.on) {
        var xhr = this;
        if (!allowed(path, body)) {
          if (lotWindowAllows(this.__skM, this.__skU, G.lotWin)) { G.lotWin.used++; G.writes.push('lot window ' + G.lotWin.kind); }
          else if (postWindowAllows(this.__skM, this.__skU, body, G.postWin)) {
            G.postWin.used++;
            xhr.addEventListener('loadend', function () { G.saves.push({ path: path, status: xhr.status, body: String(xhr.responseText || '').slice(0, 20000) }); });
          } else {
            G.blocked.push(this.__skM + ' ' + path);
            throw new DOMException("Failed to execute 'send' on 'XMLHttpRequest': Sukhna guard blocked /api/" + path, 'NetworkError');
          }
        }
        if (/^Document\/GetLinkDetails$/i.test(path)) xhr.addEventListener('load', function () { try { var j = JSON.parse(xhr.responseText); G.linkRows = (j.Tables && j.Tables[0]) || []; } catch (e) { G.linkRows = []; } });
        if (/SpExt_ConsumtionCost/i.test(this.__skU)) xhr.addEventListener('load', function () { G.cost = String(xhr.responseText || '').slice(0, 400); });
      }
      return XS.apply(this, arguments);
    };
    var F = window.fetch;
    if (F) window.fetch = function (input, init) {
      var u = typeof input === 'string' ? input : (input && input.url) || '';
      var path = apiPath(u), m = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (path && G.on && !allowed(path, init && init.body)) {   // PACT saves with XHR; a write by fetch is never let through
        G.blocked.push(m + ' ' + path);
        return Promise.reject(new TypeError('Failed to fetch: Sukhna test run blocked /api/' + path));
      }
      return F.apply(this, arguments);
    };
    // never answer Yes to a question about deleting (same rule as pact-pmr.js)
    window.confirm = function (m) { return !/delet|remov|eras|purg|\bvoid\b/i.test(String(m || '')); };
  }

  // ---------- PACT steps (wip_post.js, in the page) ----------
  async function closeForms() {
    for (var t = 0; t < 4 && modals().length; t++) {
      var m = modals().pop(), x = byText('button', /^(Close|Cancel)$/i, m) || qa('button', m).find(function (b) { return !(b.innerText || '').trim(); });
      if (!x) break; x.click(); await sleep(400);
    }
  }
  // Close the RFP tab without saving it. A question about saving is answered No; nothing else is guessed.
  async function closeRfpTab() {
    await closeForms();
    var t = tabTitle(TILE); if (!t) return true;
    var x = t.closest('li,div').querySelector('svg, i, .close, [class*=close], img') || t.nextElementSibling;
    if (!x) return false;
    (x.closest('a,span,button') || x).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    for (var i = 0; i < 40; i++) {
      await sleep(150);
      if (!tabTitle(TILE)) return true;
      var m = modals().find(function (mm) { return /save|discard|close|lose|changes/i.test(mm.innerText || ''); });
      if (m) {
        var no = byText('button, span.primary-btn-wicon, [role=button]', /^(No|Don'?t save|Discard)$/i, m);
        if (no) { no.click(); continue; }
        return false;
      }
    }
    return !tabTitle(TILE);
  }

  async function openRfp(say) {
    if (tabTitle(TILE)) { say('An earlier receipt tab is open in PACT: closing it unsaved'); if (!(await closeRfpTab())) fail('an earlier "' + TILE + '" tab in PACT could not be closed'); }
    G.linkRows = null;
    var fl = tabTitle('Flows'); if (fl) { fl.click(); await sleep(300); }
    var a = await until(function () { return qa('a').find(function (e) { return (e.innerText || '').trim() === TILE; }); }, 15000, 'the ' + TILE + ' tile');
    a.click();
    await until(function () { return tabTitle(TILE); }, 20000, TILE + ' to open');
    await until(function () { return G.linkRows; }, 60000, 'PACT\'s Pending List of jobs');
    return G.linkRows;
  }

  async function pickPendingJob(name, say) {
    var link = await until(function () { return qa('a.quicklink').find(function (e) { return /^\s*Pending List\s*$/.test(e.innerText || ''); }); }, 15000, 'the Pending List link');
    link.click();
    var dlg = await until(function () { return modal(/Detailed Search/); }, 30000, 'the Pending List search');
    var box = await until(function () { return qa('input', dlg).find(function (i) { return /^Search/i.test(i.placeholder || ''); }); }, 10000, 'the search box');
    await typeKeys(box, name);
    key(box, 'f', { ctrlKey: true });   // PACT runs the search on Ctrl+F (owner 2026-12-04)
    var hits = [], rows = [];
    for (var i = 0; i < 24; i++) {
      await sleep(500);
      if (i === 12 && !hits.length) key(box, 'Enter');   // second way, only if Ctrl+F gave nothing
      rows = qa('.slick-row', dlg);
      hits = rows.filter(function (r) { return rowMatches(r.innerText, name); });
      if (hits.length && rows.length <= 50) break;
    }
    if (hits.length !== 1) fail('Pending List search shows ' + hits.length + ' rows for "' + name + '" (expected 1; nothing saved)');
    var row = hits[0];
    var cells = Array.prototype.filter.call(row.querySelectorAll('.slick-cell'), function (c) { return /\S/.test(c.innerText || ''); });
    var nameCell = cells[2] || cells[cells.length - 1];
    var inner = nameCell && Array.prototype.filter.call(nameCell.querySelectorAll('div, span'), function (e) { return /\S/.test(e.innerText || ''); }).pop();
    var targets = [inner, nameCell, cells[1]].filter(Boolean), picked = false;
    for (var k = 0; k < targets.length && !picked; k++) {
      realClick(targets[k]);
      for (var w = 0; w < 15 && !picked; w++) { await sleep(200); picked = !!row.querySelector('.slick-cell.selected'); }
    }
    if (!picked) fail('Pending List: the job row did not get selected (nothing saved)');
    say('Pending List: job selected');
    var ok = await until(function () { return byText('button, span.primary-btn-wicon, [role=button]', /^\s*OK\s*$/, dlg); }, 5000, 'OK in the Pending List');
    ok.click();
    await until(function () { return !modal(/Detailed Search/); }, 30000, 'the Pending List to close').catch(function () { /* Link Info may cover it */ });
  }

  var sentErr = function () { return /Failed to execute 'send' on 'XMLHttpRequest'/.test(document.body.innerText || ''); };
  var lotBlocked = function () { return G.blocked.some(function (b) { return /Inventory\/SetQuickBatch/i.test(b); }); };

  // Real post: PACT may create the job's lot record at Link Info (SetQuickBatch 'job'): allowed once, this job + date only.
  async function linkInfo(dry, jobName, prodDate) {
    if (!dry) G.lotWin = { open: true, kind: 'job', max: 1, used: 0, jobName: jobName, date: pactDate(prodDate) };
    try { return await linkInfo0(dry); } finally { if (G.lotWin) G.lotWin.open = false; }
  }
  async function linkInfo0(dry) {
    var dlg = await until(function () { return modal(/Link Info/); }, 30000, 'Link Info');
    var sel = Array.prototype.find.call(dlg.querySelectorAll('select'), function (s) { return Array.prototype.some.call(s.options, function (o) { return /^\s*Stage 1\s*$/.test(o.text); }); });
    if (!sel) fail('Link Info: no Stages list with Stage 1');
    var opt = Array.prototype.find.call(sel.options, function (o) { return /^\s*Stage 1\s*$/.test(o.text); });
    sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true }));
    await until(function () { return qa('input[type=checkbox]', dlg).length >= 2; }, 20000, 'the Stage 1 items');
    await sleep(500);
    var items = qa('input[type=checkbox]', dlg);
    if (items.length !== 2) fail('Link Info shows ' + (items.length - 1) + ' items for Stage 1 (expected exactly 1 WIP item)');
    if (!items[1].checked) items[1].click();
    (await until(function () { return byText('button', /^\s*Add Rows\s*$/, dlg); }, 5000, 'Add Rows')).click();
    await sleep(3000);
    if (dry && lotBlocked()) return { dryStop: 'lot', note: 'test run stops at Link Info: this item is lot-tracked and PACT creates the lot record here (SetQuickBatch); that write was blocked, so nothing was saved' };
    await until(function () { return qa('*', dlg).filter(function (e) { return e.children.length === 0 && (e.innerText || '').trim() === 'Stage 1'; }).length >= 1 && qa('.slick-row', dlg).length >= 1; }, 15000, 'the Link Info row');
    (await until(function () { return byText('button', /^Ok$/, dlg); }, 5000, 'Ok in Link Info')).click();
    var end = Date.now() + 30000;
    while (Date.now() < end) {
      if (!modal(/Link Info/)) return null;
      if (sentErr() || errBox()) {
        if (dry && lotBlocked()) return { dryStop: 'lot', note: 'test run stops at Link Info Ok: this item is lot-tracked and PACT creates the lot record here (SetQuickBatch); that write was blocked, so nothing was saved' };
        var eb = errBox(); fail('PACT error after Link Info Ok: ' + ((eb && eb.innerText) || 'request failed').replace(/\s+/g, ' ').slice(0, 200));
      }
      await sleep(250);
    }
    fail('Link Info did not close within 30 s after Ok');
  }

  async function setBatch(batch) {
    var name = 'Batch ' + batch, box = await until(function () { return q('#dcCCNID34'); }, 10000, 'the Batch Allocation box');
    for (var t = 0; t < 4; t++) {
      box.focus(); box.click(); setVal(box, name); box.dispatchEvent(new KeyboardEvent('keyup', { key: String(batch).slice(-1), bubbles: true }));
      var opt = await until(function () {
        return qa('.suggestions__list-name, li, a, span, div').find(function (e) { return e !== box && e.children.length === 0 && norm(e.innerText) === norm(name) && !e.closest('.slick-row'); });
      }, 6000, 'x').catch(function () { return null; });
      if (opt) { await sleep(300); realClick(opt); opt.click && opt.click(); await sleep(500); }
      if (norm(box.value) === norm(name)) return;
      keyEv(box, 'keydown', 'Escape'); await sleep(400);
    }
    fail('Batch Allocation shows "' + box.value + '", expected "' + name + '" (is ' + name + ' in PACT\'s list?)');
  }

  function mainRows() {
    return qa('.slick-row').filter(function (r) { return !r.closest('modal-container'); }).sort(function (x, y) { return parseFloat(x.style.top) - parseFloat(y.style.top); });
  }
  function gridLine() {
    var hdrs = qa('.slick-header-column').filter(function (h) { return !h.closest('modal-container'); });
    var row = mainRows()[0];
    if (!row || !hdrs.length) return {};
    var names = Array.prototype.map.call(hdrs[0].parentElement.children, function (h) { return (h.innerText || '').trim(); }), out = {};
    names.forEach(function (n, i) { var c = row.querySelector('.slick-cell.l' + i); if (n && c) out[n] = (c.innerText || '').trim(); });
    return out;
  }
  async function setQty(qty) {
    var hdr = await until(function () { return qa('.slick-header-column').find(function (h) { return !h.closest('modal-container') && /^\s*Qty\s*$/.test(h.innerText || ''); }); }, 10000, 'the Qty column');
    var idx = Array.prototype.indexOf.call(hdr.parentElement.children, hdr);
    var cell = function () { var r = mainRows()[0]; return r && r.querySelector('.slick-cell.l' + idx); };
    if (!cell()) {
      var vp = qa('.slick-viewport').find(function (v) { return !v.closest('modal-container'); });
      if (vp) { vp.scrollLeft = Math.max(0, hdr.offsetLeft - 200); vp.dispatchEvent(new Event('scroll')); await sleep(600); }
    }
    var c = await until(cell, 5000, 'the Qty cell of line 1');
    c.scrollIntoView({ block: 'nearest', inline: 'center' });
    var typed = '';
    for (var tries = 1; tries <= 3; tries++) {
      realClick(cell());
      var ed = await until(function () { return q('input.PactTextBoxEditor'); }, 10000, 'the Qty editor');
      await sleep(300 * tries);
      try { ed.select(); } catch (e) { /* */ }
      await typeKeys(ed, String(qty));
      typed = ed.value;
      if (num(typed) === Number(qty)) { key(ed, 'Tab'); break; }
      keyEv(ed, 'keydown', 'Escape');
      if (tries === 3) fail('Qty editor shows "' + typed + '" after typing ' + qty);
    }
    await sleep(1500);
    var line = gridLine();
    if (num(line.Qty) !== Number(qty)) fail('Qty cell shows "' + line.Qty + '" after typing ' + qty + ' (editor had "' + typed + '")');
    return line;
  }

  var COST = { MaterialCost: 'dcAlpha31', TotalCost: 'dcAlpha33', UnitCost: 'dcAlpha35', TotalRecQty: 'dcAlpha36' };
  function costFields() {
    var out = {};
    Object.keys(COST).forEach(function (n) {
      var box = Array.prototype.find.call(document.querySelectorAll('app-pacttextbox'), function (b) { return b.querySelector('label[for="' + COST[n] + '"]'); });
      var v = box && box.querySelector('label.lblData'); out[n] = v ? (v.textContent || '').trim() : null;
    });
    var oh = document.querySelector('input#dcAlpha32'); out.OverHeadCost = oh ? oh.value : null;
    return out;
  }

  // "Generate Batch Numbers" (the WIP item's lot). In a test run this stops at the window: dates are filled and checked,
  // and Save & Add (which would create the lot record) is never pressed.
  async function lotWindow(prodDate, dry) {
    var dlg = null;
    for (var i = 0; i < 40 && !dlg; i++) { await sleep(250); dlg = modal(/Generate Batch Numbers/); }
    if (!dlg) return null;
    var d = lotDates(prodDate, LOT_DAYS);
    var lotRows = Array.prototype.filter.call(dlg.querySelectorAll('.slick-row'), vis)
      .map(function (r) { return Array.prototype.map.call(r.querySelectorAll('.slick-cell'), function (c) { return (c.innerText || '').trim(); }); })
      .filter(function (cells) { return cells.slice(1).some(function (t) { return t !== ''; }); });
    var boxOf = function (re) {
      var lab = Array.prototype.find.call(dlg.querySelectorAll('label, span, div'), function (e) { return e.children.length === 0 && re.test((e.textContent || '').trim()); });
      var b = lab; while (b && b !== dlg && b.querySelectorAll('input').length !== 1) b = b.parentElement;
      return b && b !== dlg ? b.querySelector('input') : null;
    };
    var filled = [];
    [[/^Manufactu\w* Date/i, 'Manufacturing', d.mfg], [/^Expiry Date/i, 'Expiry', d.exp]].forEach(function (x) {
      var inp = boxOf(x[0]); if (!inp) fail('lot window: no ' + x[1] + ' Date box (nothing saved)');
      inp.focus(); inp.click(); setVal(inp, x[2]); inp.dispatchEvent(new Event('change', { bubbles: true })); key(inp, 'Tab');
      filled.push([x[1], inp]);
    });
    await sleep(600);
    var got = filled.map(function (f) { return f[0] + ' ' + f[1].value; }).join(', ');
    filled.forEach(function (f) { if (f[1].value !== (f[0] === 'Manufacturing' ? d.mfg : d.exp)) fail('lot window: ' + f[0] + ' Date shows "' + f[1].value + '", expected "' + (f[0] === 'Manufacturing' ? d.mfg : d.exp) + '" (nothing posted)'); });
    var batchNo = ((dlg.innerText || '').match(/Batch Number\s*\*?\s*\n\s*(\S+)/) || [])[1] || '';
    if (dry) {
      var used = lotRows.length ? 'PACT already lists ' + lotRows.length + ' lot(s); the latest (' + (lotRows[lotRows.length - 1][1] || '?') + ') would be used' : 'lot ' + (batchNo || '?') + ' would be created by Save & Add';
      return { dryStop: lotRows.length ? 'lot-existing' : 'lot-add', note: 'test run stops at the lot window: ' + used + '; dates ' + d.mfg + ' to ' + d.exp + ' (boxes show: ' + got + '); Save & Add was not pressed, nothing was saved' };
    }
    // ---- real post (wip_post.js lotDialog): lots listed -> the latest; none -> Save & Add creates ours ----
    var note = function () { return ((dlg.innerText || '').match(/Added:[^\n]*/) || [''])[0].trim(); };
    var nums = function (s) { var m = /Batch Numbers\s+([\d.,]+)\s+of\s+([\d.,]+)/i.exec(s); return m ? [num(m[1]), num(m[2])] : null; };
    var rowsNow = function () {
      return Array.prototype.filter.call(dlg.querySelectorAll('.slick-row'), vis)
        .map(function (r) { return Array.prototype.map.call(r.querySelectorAll('.slick-cell'), function (c) { return (c.innerText || '').trim(); }); })
        .filter(function (cells) { return cells.slice(1).some(function (t) { return t !== ''; }); });
    };
    var target, logs = [];
    if (lotRows.length) {
      target = lotRows[lotRows.length - 1][1];
      logs.push('lot dialog already lists ' + lotRows.length + ' lot(s); using the latest: ' + target);
      logs.push('PACT pop-up after Qty: ' + lotRows[lotRows.length - 1].join(' '));
    } else {
      if (!/^\d{1,7}$/.test(batchNo)) fail('lot window: Batch Number box shows "' + batchNo + '" (nothing posted)');
      G.lotWin = { open: true, kind: 'batch', max: 1, used: 0, date: pactDate(prodDate), exp: pactDate(d.exp.split('/').reverse().join('-')) };
      try {
        (await until(function () { return byText('button, span.primary-btn-wicon, [role=button]', /^\s*Save\s*&\s*Add\s*$/, dlg); }, 5000, 'Save & Add')).click();
        await until(function () { return /Saved Succes/i.test(dlg.innerText || ''); }, 15000, '"Saved Succesfully" after Save & Add');
      } finally { G.lotWin.open = false; }
      await sleep(1000);
      var rs = rowsNow();
      if (rs.length !== 1 || rs[0][1] !== batchNo) fail('lot window: expected exactly our lot ' + batchNo + ' after Save & Add, got ' + JSON.stringify(rs).slice(0, 200));
      target = batchNo;
      logs.push('lot dates: Mfg ' + d.mfg + ', Expiry ' + d.exp);
    }
    var before = nums(note());
    if (!before) fail('lot window: cannot read "Added: Batch Numbers X of Y" (' + note() + ')');
    var need = before[1];
    var qh = Array.prototype.find.call(dlg.querySelectorAll('.slick-header-column'), function (h) { return /^\s*Quantity\s*$/.test(h.innerText || ''); });
    if (!qh) fail('lot window: no Quantity column');
    var qIdx = Array.prototype.indexOf.call(qh.parentElement.children, qh);
    var qCell = function () {
      var r = Array.prototype.filter.call(dlg.querySelectorAll('.slick-row'), function (x) { var c = x.querySelector('.slick-cell.l1'); return vis(x) && c && (c.innerText || '').trim() === String(target); }).pop();
      return r && r.querySelector('.slick-cell.l' + qIdx);
    };
    if (!qCell()) fail('lot window: lot row ' + target + ' not found (nothing posted)');
    for (var tries = 1; tries <= 3; tries++) {
      realClick(qCell());
      var ed = await until(function () { return q('input.PactTextBoxEditor, .slick-cell.active input, .slick-cell.editable input', dlg); }, 10000, 'the lot Quantity editor');
      await sleep(300 * tries);
      await typeKeys(ed, String(need));
      key(ed, 'Tab');
      await sleep(800);
      var nowN = nums(note());
      if (nowN && nowN[0] === need && nowN[1] === need) break;
      if (tries === 3) fail('lot window: lot not set to the full qty ("' + note() + '"; nothing posted)');
    }
    (await until(function () { return qa('button, span.primary-btn-wicon, [role=button]', dlg).filter(function (b) { return /^\s*Save\s*$/.test(b.innerText || ''); }).pop(); }, 5000, 'Save in the lot window')).click();
    await until(function () { return !modal(/Generate Batch Numbers/); }, 20000, 'the lot window to close');
    G.writes.push('lot ' + target + ' qty ' + need);
    return { lot: String(target), mfg: lotRows.length ? '' : d.mfg, exp: lotRows.length ? '' : d.exp, logs: logs };
  }

  function docState() {
    var lab = qa('label, span, div').find(function (e) { return /^\s*Doc No\s*\*?\s*$/.test(e.textContent || ''); });
    var box = lab; for (var i = 0; i < 4 && box && !box.querySelector('input'); i++) box = box.parentElement;
    var sel = box && box.querySelector('select'), inp = box && qa('input', box).pop();
    var badge = qa('span, div, label').find(function (e) { return e.children.length === 0 && /^\s*(Draft|Posted|Approved|Saved)\s*$/i.test(e.textContent || ''); });
    var toasts = qa('.toast, .toast-message, .toast-title, [role=alert], .swal2-html-container, .swal2-title, .alert').map(function (e) { return (e.innerText || '').trim(); }).filter(Boolean);
    return { prefix: sel ? (sel.options[sel.selectedIndex] || {}).text || '' : '', no: inp ? inp.value : '', badge: badge ? badge.textContent.trim() : '', toasts: toasts };
  }
  // One click on Post with the save window open only for that click (wip_post.js post()). Never clicks twice.
  // A failure from here on is "unknown": Post was pressed, so the challan is never handed back by itself.
  async function postIt() {
    var before = docState();
    if (!/^draft$/i.test(before.badge)) fail('form is not a Draft before Post (badge "' + before.badge + '")');
    var pb = postButtons();
    if (pb.length !== 1) fail('Post button found ' + pb.length + ' times on screen (expected 1; nothing saved)');
    G.saves = []; G.postWin = { open: true, max: 3, used: 0 };
    var pressed = false;
    try {
      pb[0].scrollIntoView({ block: 'center' }); realClick(pb[0]); pressed = true;
      var t0 = Date.now(), ok = false;
      while (Date.now() - t0 < 60000) {
        await sleep(250);
        ok = G.saves.some(function (r) { return r.status < 400 && /Saved\s+as/i.test(r.body) && findRfpNo(r.body); });
        if (ok) break;
        if (Date.now() - t0 > 1500 && G.postWin.used && G.saves.length >= G.postWin.used) break;
        var eb = errBox(); if (eb && !G.postWin.used) fail('PACT refused the Post: ' + (eb.innerText || '').replace(/\s+/g, ' ').slice(0, 200));
      }
      await sleep(ok ? 500 : 2500);
    } catch (e) { e.pressed = pressed && G.postWin.used > 0; throw e; }
    finally { G.postWin.open = false; }
    var after = docState();
    var doc = findRfpNo(G.saves.map(function (r) { return r.body; }).join(' ')) || findRfpNo(after.toasts.join(' '))
      || (!/^draft$/i.test(after.badge) && after.prefix && /^\d+$/.test(after.no) ? after.prefix + after.no : null);
    var unsure = function (m) { var e = new Error('POSTED? check PACT: ' + m); e.pressed = true; return e; };
    if (!G.postWin.used) { var e0 = new Error('Post sent nothing to PACT (nothing saved); last blocked: ' + (G.blocked.slice(-3).join(', ') || 'none')); e0.pressed = false; throw e0; }
    var bad = G.saves.find(function (r) { return r.status >= 400; });
    if (bad && !doc) throw unsure('save call ' + bad.path + ' returned ' + bad.status + ': ' + bad.body.slice(0, 160));
    if (!doc) throw unsure(G.postWin.used + ' save call(s) went through but no RFP number was read (form ' + after.prefix + after.no + ', badge "' + after.badge + '")');
    return 'RFP-' + doc.replace(/^RFP-/, '');
  }

  async function costCalc() {
    var oh = await until(function () { return q('input#dcAlpha32'); }, 8000, 'the OverHeadCost box');
    var now = (oh.value || '').trim();
    oh.scrollIntoView({ block: 'center' }); oh.focus(); setVal(oh, now === '' ? '0' : now); oh.dispatchEvent(new Event('change', { bubbles: true })); key(oh, 'Tab');
    await sleep(1200);
    var cap = document.querySelector('label.input_cntrl_label[for="' + COST.UnitCost + '"]');
    if (cap) { cap.scrollIntoView({ block: 'center' }); realClick(cap); }
    await until(function () { return num(costFields().UnitCost) > 0 && num(gridLine().UnitPrice) > 0; }, 10000, 'PACT to work out the cost').catch(function () { /* checked below */ });
    var c = costFields(), line = gridLine();
    if (!(num(c.MaterialCost) > 0)) fail('PACT shows no MaterialCost for this batch ("' + c.MaterialCost + '"): material issue not posted yet? (nothing saved)');
    if (!(num(line.UnitPrice) > 0)) fail('line rate still 0 after the UnitCost click (UnitCost "' + c.UnitCost + '"); PACT would refuse Post (nothing saved)');
    return { costs: c, line: line };
  }

  function postButtons() {
    return Array.prototype.filter.call(document.querySelectorAll('button[title="Post"]'), function (b) {
      var r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !b.disabled;
    });
  }

  // ---------- one challan ----------
  window.sukhnaWipPost = async function (p) {
    var L = [], t0 = Date.now();
    var say = function (t) { L.push(((Date.now() - t0) / 1000).toFixed(1) + ' s ' + t); step(t); };
    var done = function (o) { o.blocked = G.blocked.slice(); o.log = L; o.secs = Math.round((Date.now() - t0) / 1000); return o; };
    // dry:true = test (nothing can be saved). A real post needs dry:false AND real:true (wip-screen-post.ts took the challan).
    var dry = !(p && p.dry === false && p.real === true);
    if (!p || (p.dry !== true && dry)) return { ok: false, error: 'say dry:true (test) or dry:false + real:true (post)', log: L };
    var row;
    try { row = validRow(p); } catch (e) { return { ok: false, error: String(e.message || e), log: L }; }
    install();
    G.on = true; G.blocked = []; G.cost = ''; G.writes = []; G.saves = []; G.lotWin = null; G.postWin = null;
    var out, pressed = false, rb = { log: [], slip: null };
    try {
      await closeForms();
      say('Opening ' + TILE + ' in PACT');
      var list = await openRfp(say);
      var hit = findPendingJob(list, row.job_name);
      if (!hit) return (out = done({ ok: !dry ? false : true, status: 'not_pending', posted: 'no', error: dry ? undefined : 'job not in PACT\'s Pending List (material not issued yet?)', note: 'job not in PACT\'s Pending List (' + list.length + ' jobs); material not issued yet?' }));
      say('Pending List: searching ' + hit.name);
      await pickPendingJob(hit.name, say);
      say('Link Info: Stage 1');
      var li = await linkInfo(dry, hit.name, row.production_date);
      if (li && li.dryStop) { say(li.note); return (out = done({ ok: true, status: 'dry', stop: li.dryStop, note: li.note })); }
      say('Batch Allocation = Batch ' + row.batch);
      await setBatch(row.batch);
      say('Qty ' + row.qty);
      var gl = await setQty(row.qty);
      say('Waiting for PACT\'s material cost');
      var mc = '';
      for (var i = 0; i < 20 && !(num(mc) > 0); i++) { mc = costFields().MaterialCost; if (!(num(mc) > 0)) await sleep(500); }
      if (!(num(mc) > 0)) fail('PACT shows no MaterialCost for this batch ("' + (mc || '') + '"): material issue not posted yet? (nothing saved)' + (G.cost ? ' PACT said: ' + G.cost.slice(0, 160) : ''));
      say('Lot window');
      var lot = await lotWindow(row.production_date, dry);
      if (lot && lot.dryStop) { say(lot.note); return (out = done({ ok: true, status: 'dry', stop: lot.dryStop, note: lot.note })); }
      say('Narration');
      var nar = document.querySelector('#CommonNarration'); if (!nar) fail('no Narration box');
      var narText = narrationText(row.ref, row.note);
      nar.focus(); (nar.tagName === 'TEXTAREA' ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value') : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')).set.call(nar, narText);
      nar.dispatchEvent(new Event('input', { bubbles: true })); nar.dispatchEvent(new Event('change', { bubbles: true }));
      say('Cost: OverHeadCost and UnitCost');
      var cc = await costCalc();
      var pb = postButtons();
      if (pb.length !== 1) fail('Post button found ' + pb.length + ' times on screen (expected 1; nothing saved)');
      if (dry) {
        var note = 'everything filled (UnitCost ' + cc.costs.UnitCost + ', line rate ' + cc.line.UnitPrice + '); Post found and NOT pressed, nothing was saved';
        say(note);
        return (out = done({ ok: true, status: 'dry', stop: 'post', note: note }));
      }
      // the read-back the slip printer reads (same lines as the office robot writes)
      var code = String(gl['Product Code'] || '').trim(), uom = String(gl['Units'] || '').trim();
      rb.log = ['rows by stage: [["' + code + '", "' + uom + '"]]', 'Qty typed: ' + row.qty, 'Batch Allocation = Batch ' + row.batch]
        .concat(lot ? lot.logs : []).concat(["Narration typed, box shows '" + nar.value + "'"]);
      rb.slip = { product: String(gl['Product Name'] || '').trim(), code: code, uom: uom, qty: String(row.qty), lot: lot ? lot.lot : '', mfg: lot ? lot.mfg : '', exp: lot ? lot.exp : '',
        batch_alloc: 'Batch ' + row.batch, narration: nar.value };
      say('Posting in PACT');
      pressed = true;
      var doc = await postIt();
      say('Saved as ' + doc);
      return (out = done({ ok: true, status: 'posted', posted: 'yes', doc: doc, readback: { writes: G.writes.filter(function (w) { return /^lot \S+ qty /.test(w); }).concat(['post']), log: rb.log, slip: rb.slip } }));
    } catch (e) {
      // posted: 'no' = Post was never pressed, so nothing of the receipt is in PACT (the office robot may take it);
      // 'unknown' = Post was pressed: never handed back by itself
      var unknown = pressed && (!e || e.pressed !== false);
      return (out = done({ ok: false, posted: dry ? 'no' : unknown ? 'unknown' : 'no', error: String((e && e.message) || e).split('\n')[0] }));
    } finally {
      try { if (out && out.status !== 'posted') out.closed = await closeRfpTab(); else if (out) out.closed = await closeRfpTab(); } catch (e) { if (out) out.closed = false; }
      G.on = false;
    }
  };
  window.sukhnaWipPost.__test = { rowMatches: rowMatches, findPendingJob: findPendingJob, lotDates: lotDates, narrationText: narrationText, validRow: validRow, allowed: allowed, apiPath: apiPath, lotWindowAllows: lotWindowAllows, postWindowAllows: postWindowAllows, pactDate: pactDate, findRfpNo: findRfpNo };
})();
