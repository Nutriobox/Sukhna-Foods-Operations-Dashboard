/* WIP receipt robot for PACT web, run in PACT's own page (owner 2026-12-30: "if I submit a WIP command from the Momo
 * Screen, Chrome should open on the Momo Screen, not on my personal laptop"). It does the steps of the office robot
 * (pact-worker/wip_post.js, unchanged) inside the PACT that the screen keeps in its page (/pact-panel.js), the way
 * /extension/pact-pmr.js posts PMRs from the dashboard.
 *
 *   window.sukhnaWipPost({ ref:"DASH-WIP-<id>", job_name, batch, qty, production_date:"YYYY-MM-DD", note, dry:true })
 *     -> { ok:true, status:"dry", stop, note, blocked, log }        test run reached its planned end
 *     -> { ok:true, status:"not_pending", note, log }               job is not in PACT's Pending List
 *     -> { ok:false, error, blocked, log }                          stopped; nothing saved
 *
 * TEST ONLY (owner 2026-12-30 "start the no-save test on Momo"): dry must be true; the real Post is not built in.
 * In a test run a guard in this page lets PACT only READ: calls whose name starts with Get or Is (and whose body holds
 * no SQL write word). Every other call (Save, Post, SetQuickBatch = new lot record, ...) is stopped before it leaves the
 * page and listed in `blocked`. So nothing can be saved in PACT, whatever is clicked.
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
  var G = window.__sukhnaWipGuard = window.__sukhnaWipGuard || { on: false, blocked: [], linkRows: null, cost: '' };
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
  function install() {
    if (window.__sukhnaWipGuardOn) return;
    window.__sukhnaWipGuardOn = true;
    var XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__skM = String(m || 'GET').toUpperCase(); this.__skU = String(u || ''); return XO.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      var path = apiPath(this.__skU);
      if (path && G.on) {
        if (!allowed(path, body)) {
          G.blocked.push(this.__skM + ' ' + path);
          throw new DOMException("Failed to execute 'send' on 'XMLHttpRequest': Sukhna test run blocked /api/" + path, 'NetworkError');
        }
        var xhr = this;
        if (/^Document\/GetLinkDetails$/i.test(path)) xhr.addEventListener('load', function () { try { var j = JSON.parse(xhr.responseText); G.linkRows = (j.Tables && j.Tables[0]) || []; } catch (e) { G.linkRows = []; } });
        if (/SpExt_ConsumtionCost/i.test(this.__skU)) xhr.addEventListener('load', function () { G.cost = String(xhr.responseText || '').slice(0, 400); });
      }
      return XS.apply(this, arguments);
    };
    var F = window.fetch;
    if (F) window.fetch = function (input, init) {
      var u = typeof input === 'string' ? input : (input && input.url) || '';
      var path = apiPath(u), m = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (path && G.on && !allowed(path, init && init.body)) {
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

  async function linkInfo(dry) {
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
    var batchNo = ((dlg.innerText || '').match(/Batch Number\s*\*?\s*\n\s*(\S+)/) || [])[1] || '';
    if (!dry) fail('real lot save is not built in yet');
    var used = lotRows.length ? 'PACT already lists ' + lotRows.length + ' lot(s); the latest (' + (lotRows[lotRows.length - 1][1] || '?') + ') would be used' : 'lot ' + (batchNo || '?') + ' would be created by Save & Add';
    return { dryStop: lotRows.length ? 'lot-existing' : 'lot-add', note: 'test run stops at the lot window: ' + used + '; dates ' + d.mfg + ' to ' + d.exp + ' (boxes show: ' + got + '); Save & Add was not pressed, nothing was saved' };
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
    if (!p || p.dry !== true) return { ok: false, error: 'only the test run (no save) is built so far', log: L };
    var row;
    try { row = validRow(p); } catch (e) { return { ok: false, error: String(e.message || e), log: L }; }
    install();
    G.on = true; G.blocked = []; G.cost = '';
    var out;
    try {
      await closeForms();
      say('Opening ' + TILE + ' in PACT');
      var list = await openRfp(say);
      var hit = findPendingJob(list, row.job_name);
      if (!hit) return (out = done({ ok: true, status: 'not_pending', note: 'job not in PACT\'s Pending List (' + list.length + ' jobs); material not issued yet?' }));
      say('Pending List: searching ' + hit.name);
      await pickPendingJob(hit.name, say);
      say('Link Info: Stage 1');
      var li = await linkInfo(true);
      if (li && li.dryStop) { say(li.note); return (out = done({ ok: true, status: 'dry', stop: li.dryStop, note: li.note })); }
      say('Batch Allocation = Batch ' + row.batch);
      await setBatch(row.batch);
      say('Qty ' + row.qty);
      await setQty(row.qty);
      say('Waiting for PACT\'s material cost');
      var mc = '';
      for (var i = 0; i < 20 && !(num(mc) > 0); i++) { mc = costFields().MaterialCost; if (!(num(mc) > 0)) await sleep(500); }
      if (!(num(mc) > 0)) fail('PACT shows no MaterialCost for this batch ("' + (mc || '') + '"): material issue not posted yet? (nothing saved)' + (G.cost ? ' PACT said: ' + G.cost.slice(0, 160) : ''));
      say('Lot window');
      var lot = await lotWindow(row.production_date, true);
      if (lot && lot.dryStop) { say(lot.note); return (out = done({ ok: true, status: 'dry', stop: lot.dryStop, note: lot.note })); }
      say('Narration');
      var nar = document.querySelector('#CommonNarration'); if (!nar) fail('no Narration box');
      nar.focus(); (nar.tagName === 'TEXTAREA' ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value') : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')).set.call(nar, narrationText(row.ref, row.note));
      nar.dispatchEvent(new Event('input', { bubbles: true })); nar.dispatchEvent(new Event('change', { bubbles: true }));
      say('Cost: OverHeadCost and UnitCost');
      var cc = await costCalc();
      var pb = postButtons();
      if (pb.length !== 1) fail('Post button found ' + pb.length + ' times on screen (expected 1; nothing saved)');
      var note = 'everything filled (UnitCost ' + cc.costs.UnitCost + ', line rate ' + cc.line.UnitPrice + '); Post found and NOT pressed, nothing was saved';
      say(note);
      return (out = done({ ok: true, status: 'dry', stop: 'post', note: note }));
    } catch (e) {
      return (out = done({ ok: false, error: String((e && e.message) || e).split('\n')[0] }));
    } finally {
      // leave PACT as found: the unsaved receipt tab is closed (a question about saving is answered No)
      try { out && (out.closed = await closeRfpTab()); } catch (e) { if (out) out.closed = false; }
      G.on = false;
    }
  };
  window.sukhnaWipPost.__test = { rowMatches: rowMatches, findPendingJob: findPendingJob, lotDates: lotDates, narrationText: narrationText, validRow: validRow, allowed: allowed, apiPath: apiPath };
})();
