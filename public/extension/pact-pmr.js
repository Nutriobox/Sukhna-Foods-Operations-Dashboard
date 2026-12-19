/* Job + PMR robot for PACT web, run in PACT's own page (owner 2026-12-19: post from Chrome, not the AWS desktop
 * robot; one PMR in about 40 s; the dashboard updated job by job). Loaded into a PACT window opened by
 * /pmr/ (same site), like /extension/pact-filler.js. See pact-worker/PMR-WEB-NOTES.md for the screens.
 *
 *   window.sukhnaPmrJob({ bomName, docName, batches, prodDate:"dd/mm/yyyy" })
 *       -> { ok, jobNo, template, error }       Job made by cloning the newest job of the same BOM (PACT's web page
 *                                                cannot save a job typed from scratch: its Output tab crashes).
 *   window.sukhnaPmrPost({ jobNo, docName, batchNo, batchQty, docDate:"dd/mm/yyyy" })
 *       -> { ok, pmrNo, lines, error }           PMR through PACT's Link (all BOM lines at once), then Post.
 *
 * Steps are sent with postMessage({ sukhnaPactStep:{ text } }) for the dashboard's timer card.
 */
(function () {
  if (window.sukhnaPmrJob) return;
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var vis = function (e) { return !!e && e.getBoundingClientRect().width > 0; };
  var norm = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase(); };
  var step = function (t) { try { window.postMessage({ sukhnaPactStep: { text: t } }, '*'); } catch (e) { /* */ } };
  var fail = function (m) { throw new Error(m); };
  var until = async function (f, ms, what) {
    var t = Date.now();
    for (;;) { var v = f(); if (v) return v; if (Date.now() - t > ms) fail('PACT: timed out waiting for ' + what); await sleep(80); }
  };
  var setVal = function (el, v) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  var KC = { Enter: 13, Tab: 9, Escape: 27, Delete: 46, Backspace: 8 };
  var keyEv = function (el, type, k) {
    var ev = new KeyboardEvent(type, { key: k, code: k, bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'keyCode', { get: function () { return KC[k] || 0; } });
    Object.defineProperty(ev, 'which', { get: function () { return KC[k] || 0; } });
    el.dispatchEvent(ev);
  };
  var key = function (el, k) {
    ['keydown', 'keypress', 'keyup'].forEach(function (t) {
      var ev = new KeyboardEvent(t, { key: k, code: k, bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'keyCode', { get: function () { return KC[k] || 0; } });   // Chrome ignores keyCode in the init
      Object.defineProperty(ev, 'which', { get: function () { return KC[k] || 0; } });
      el.dispatchEvent(ev);
    });
  };
  var typeInto = async function (el, text) {
    el.focus(); el.click(); setVal(el, '');
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
      setVal(el, el.value + ch);
      el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      await sleep(15);
    }
  };
  var setDate = function (el, dmy) {
    el.focus(); el.click(); setVal(el, dmy); el.dispatchEvent(new Event('change', { bubbles: true }));
    key(el, 'Enter'); el.dispatchEvent(new Event('blur')); el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  };
  var q = function (sel, root) { return Array.prototype.find.call((root || document).querySelectorAll(sel), vis) || null; };
  var qa = function (sel, root) { return Array.prototype.filter.call((root || document).querySelectorAll(sel), vis); };
  var byText = function (sel, re, root) { return qa(sel, root).find(function (e) { return re.test((e.innerText || '').trim()); }) || null; };
  var clickEl = function (e) { (e.closest('button,a') || e).click(); };
  // SlickGrid rows only select on pointer events that carry a position (19-12 test: plain clicks kept the old row)
  var realClick = function (el) {
    var b = el.getBoundingClientRect(), o = { bubbles: true, cancelable: true, view: window, clientX: b.x + Math.min(20, b.width / 2), clientY: b.y + b.height / 2, button: 0 };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (t) { el.dispatchEvent(new (t.indexOf('pointer') === 0 ? PointerEvent : MouseEvent)(t, o)); });
  };
  var navTab = async function (name) {
    var a = qa('a.nav-link').find(function (e) { return e.innerText.trim() === name; });
    if (!a) fail('tab ' + name + ' not found');
    realClick(a); await sleep(250);
  };
  // the job code on the job page is text, not a box
  var shownCode = function () {
    var l = qa('label, span, div').find(function (e) { return e.children.length === 0 && e.innerText.trim() === 'Code' && !e.closest('.slick-header'); });
    if (!l) return '';
    var p = l.parentElement, inp = p.querySelector('input');
    var t = (inp && inp.value) || (p.innerText || '').replace(/^\s*Code\s*/, '');
    return (t.match(/[A-Z]\d{5,7}/) || [''])[0];
  };
  var modals = function () { return qa('modal-container'); };
  var modal = function (re) { return modals().find(function (m) { return re.test(m.innerText || ''); }) || null; };
  var errBox = function () { return modals().find(function (m) { return /^\s*(Error!|Warning)/i.test(m.innerText || ''); }) || null; };
  // PACT's warning banner at the top ("Product not selected at row no.22")
  var toast = function () {
    return qa('div, span, p').filter(function (e) { var b = e.getBoundingClientRect(); return e.children.length <= 2 && b.top < 110 && b.top > 50 && /not selected|required|cannot|invalid|mandatory|please/i.test(e.innerText || ''); })
      .map(function (e) { return e.innerText.trim(); }).slice(0, 1).join(' | ');
  };
  var sugs = function () { return qa('.suggestions__list-name'); };
  var pick = async function (text, ms) {
    var w = norm(text);
    var h = await until(function () { return sugs().find(function (e) { return norm(e.innerText) === w; }); }, ms || 8000, '"' + text + '" in PACT\'s list');
    h.click(); await sleep(150);
  };
  window.confirm = function () { return true; };   // PACT asks "New Document?" / "discard changes?" with confirm()

  // ---------- tabs ----------
  var tabTitle = function (name) { return qa('.PACTTabItemTitle').find(function (e) { return e.innerText.trim() === name; }) || null; };
  var closeTab = async function (name) {
    var t = tabTitle(name); if (!t) return;
    var x = t.closest('li,div').querySelector('svg, i, .close, [class*=close], img') || t.nextElementSibling;
    (x.closest('a,span,button') || x).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await until(function () { return !tabTitle(name); }, 5000, 'tab ' + name + ' to close');
  };
  var openTile = async function (name, re) {
    var t = tabTitle(name);
    if (t) { t.click(); await sleep(250); return; }
    var fl = tabTitle('Flows'); if (fl) { fl.click(); await sleep(300); }
    var a = await until(function () { return qa('a').find(function (e) { return re.test((e.innerText || '').trim()); }); }, 10000, 'the ' + name + ' tile');
    a.click();
    await until(function () { return tabTitle(name); }, 15000, name + ' to open');
  };
  var headerBtn = function (re) { return qa('span, button, a').find(function (e) { return e.children.length < 3 && re.test((e.innerText || '').trim()) && e.getBoundingClientRect().y < 160; }) || null; };

  // ---------- Job ----------
  var gridRows = function (root) {
    return qa('.slick-row', root).filter(function (r) { return !r.closest('modal-container') || root; })
      .sort(function (a, b) { return parseFloat(a.style.top) - parseFloat(b.style.top); });
  };
  var cellText = function (r, c) { var x = r.querySelector('.slick-cell.l' + c); return x ? (x.innerText || '').trim() : ''; };

  window.sukhnaPmrJob = async function (job) {
    var t0 = Date.now();
    try {
      if (!job || !job.bomName || !job.docName || !job.prodDate) fail('job details missing');
      for (var nm of ['Add Edit Jobs', 'Edit Jobs', 'Add Jobs']) await closeTab(nm);
      step('Job: finding the last job of ' + job.bomName);
      await openTile('Jobs', /^Jobs$/i);
      var box = await until(function () { return qa('input').find(function (e) { return /Search\.\.\./.test(e.placeholder || ''); }); }, 10000, 'the Jobs search box');
      box.focus(); setVal(box, job.bomName); key(box, 'Enter');
      // the funnel button right of the search box applies the filter
      var bb = box.getBoundingClientRect();
      var fun = qa('button, span, i, svg, a').filter(function (e) { var r = e.getBoundingClientRect(); return r.left >= bb.right - 2 && r.left < bb.right + 60 && Math.abs((r.top + r.bottom) / 2 - (bb.top + bb.bottom) / 2) < 14; })[0];
      if (!fun) fail('the Jobs search funnel was not found');
      (fun.closest('button,a') || fun).dispatchEvent(new MouseEvent('click', { bubbles: true }));
      var want = norm(job.bomName);
      var strip = function (s) { return norm(s).replace(/^created by ai - /, '').replace(/^test /, ''); };
      var row = await until(function () {
        return gridRows().find(function (r) { var n = strip(cellText(r, 1)); return /^[A-Z]\d{5,}$/.test(cellText(r, 0)) && n.indexOf(want + ' ') === 0; });
      }, 15000, 'a job of ' + job.bomName + ' in the Jobs list (make one by hand once)');
      var template = cellText(row, 0);
      realClick(row.querySelector('.slick-cell.l1') || row.querySelector('.slick-cell'));
      await until(function () { return /\bactive\b/.test(row.className); }, 3000, 'job ' + template + ' to be selected');
      step('Job: copying ' + template);
      realClick(await until(function () { return headerBtn(/^Edit$/); }, 5000, 'Edit'));
      var det = await until(function () { return qa('button').find(function (b) { return b.innerText.trim() === 'Details'; }); }, 10000, 'the job to open');
      det.click();
      var clone = await until(function () { return tabTitle('Edit Jobs') && headerBtn(/^Clone$/); }, 15000, 'the job page');
      await until(function () { return shownCode() === template; }, 10000, 'job ' + template + ' to load (opened ' + shownCode() + ')');
      realClick(clone);
      var jobNo = await until(function () { var c = shownCode(); return c && c !== template ? c : null; }, 15000, 'the copy');
      // Output tab must carry this BOM (stage 1 and 2)
      await navTab('Output');
      await until(function () { return gridRows().some(function (r) { return norm(r.innerText).indexOf(want) >= 0; }); }, 6000, 'BOM ' + job.bomName + ' on the Output tab of ' + template);
      await navTab('General');
      var name = q('#Name'), alias = q('#AliasName'), size = q('#ccAlpha50'), pd = q('#ccAlpha49'), link = q('#CCNID35');
      if (!name || !size || !pd) fail('job fields not found');
      setVal(name, job.docName); name.dispatchEvent(new Event('change', { bubbles: true }));
      if (alias) { setVal(alias, job.docName); alias.dispatchEvent(new Event('change', { bubbles: true })); }
      setVal(size, String(job.batches || 1)); size.dispatchEvent(new Event('change', { bubbles: true }));
      setDate(pd, job.prodDate);
      if (link) { setVal(link, ''); link.dispatchEvent(new Event('change', { bubbles: true })); link.dispatchEvent(new Event('blur')); }
      await sleep(200);
      step('Job: saving ' + jobNo);
      realClick(headerBtn(/^Save$/));
      await until(function () { var c = shownCode(); return (c && c !== jobNo) || errBox(); }, 20000, 'PACT to save the job');
      if (errBox()) fail('PACT says: ' + errBox().innerText.replace(/\s+/g, ' ').slice(0, 250));
      await closeTab('Add Edit Jobs');
      return { ok: true, jobNo: jobNo, template: template, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };

  // ---------- PMR ----------
  // the grid only draws the rows in view: scroll to the end to read the last lines
  var tailRows = async function () {
    var vp = qa('.slick-viewport').find(function (e) { return !e.closest('modal-container'); });
    if (!vp) return [];
    vp.scrollTop = vp.scrollHeight; await sleep(250);
    var rows = gridRows().map(function (r) { return { n: cellText(r, 0), code: cellText(r, 3), ref: cellText(r, 14), jq: cellText(r, 15), el: r }; });
    return rows.filter(function (r) { return r.code || r.ref || r.jq; });
  };
  window.sukhnaPmrPost = async function (p) {
    var t0 = Date.now();
    try {
      if (!p || !p.jobNo || !p.batchNo) fail('PMR details missing');
      step('PMR ' + p.docName + ' batch ' + p.batchNo + ': opening');
      var fresh = !tabTitle('Production Material Request');
      await openTile('Production Material Request', /^Production\s+Material\s+Request$/i);
      if (!fresh) { realClick(await until(function () { return headerBtn(/^New$/); }, 5000, 'New')); await sleep(600); }
      var dd = await until(function () { return q('#DocDate'); }, 15000, 'the PMR page');
      var vno = await until(function () { var v = q('#TxtVoucherNo'); return v && v.value ? v : null; }, 10000, 'the PMR number');
      if (p.docDate) setDate(dd, p.docDate);
      // Link > Search (jobs) > the job > OK
      step('PMR: linking job ' + p.jobNo);
      // "Pending List" (of "Pending List | Link | Map") opens PACT's job search; OK there opens Link Info
      var findPl = function () { return qa('a.quicklink').find(function (e) { return e.innerText.trim() === 'Pending List'; }); };
      if (!findPl()) {   // the side panel may be on ShortCut / Doc History: open its Link tab
        var side = qa('span').find(function (e) { return e.children.length === 0 && e.innerText.trim() === 'Link' && e.getBoundingClientRect().left > window.innerWidth - 120; });
        if (side) realClick(side);
      }
      var link = await until(findPl, 10000, 'Pending List');
      link.click();
      var sm = await until(function () { return modal(/^\s*Search/); }, 15000, 'the job search');
      var row = await until(function () { return gridRows(sm).find(function (r) { return (r.innerText || '').indexOf(p.jobNo) >= 0; }); }, 6000, 'job ' + p.jobNo).catch(function () { return null; });
      if (!row) {
        var sb = qa('input', sm).find(function (e) { return /Search/.test(e.placeholder || ''); });
        if (sb) { sb.focus(); setVal(sb, p.jobNo); key(sb, 'Enter'); }
        row = await until(function () { return gridRows(sm).find(function (r) { return (r.innerText || '').indexOf(p.jobNo) >= 0; }); }, 10000, 'job ' + p.jobNo + ' in Link search');
      }
      var cb = row.querySelector('input[type=checkbox]');
      if (cb) cb.click(); else realClick(row.querySelector('.slick-cell.l1') || row.querySelector('.slick-cell'));
      await sleep(150);
      byText('button', /^OK$/i, sm).click();
      var li = await until(function () { return modal(/Link Info/); }, 20000, 'Link Info');
      byText('a', /Select All Stages/, li).click();
      await until(function () { return qa('.slick-row', li).length > 0; }, 15000, 'BOM lines');
      await sleep(250);
      if (!p.noSelectAll) { var all = qa('input[type=checkbox]', li)[0]; if (all && !all.checked) all.click(); }
      await sleep(150);
      byText('button', /^Ok$/i, li).click();
      await until(function () { return !modal(/Link Info/); }, 30000, 'the lines to load');
      var filled = function () { return gridRows().filter(function (r) { return cellText(r, 3); }); };
      var n = await until(function () { var f = filled(); return f.length ? f.length : 0; }, 20000, 'the PMR lines');
      await sleep(400); n = filled().length;
      // PACT's Link adds one empty line holding only the job and Job Qty; a line without a product stops Post
      // ("Product not selected at row no.22"). Empty its cells like a person would: select, Delete, Tab.
      for (var guard = 0; guard < 3; guard++) {
        var stray0 = (await tailRows()).filter(function (r) { return !r.code; });
        if (!stray0.length) break;
        for (var col of [15, 14, 12]) {
          var rr = (await tailRows()).filter(function (r) { return !r.code; })[0]; if (!rr) break;
          var cell = rr.el.querySelector('.slick-cell.l' + col); if (!cell || !(cell.innerText || '').trim()) continue;
          cell.scrollIntoView({ block: 'nearest', inline: 'nearest' }); await sleep(120);
          realClick(cell); await sleep(300);
          var ed = cell.querySelector('input'); if (!ed) continue;
          ed.focus(); try { ed.setSelectionRange(0, ed.value.length); } catch (e) { /* */ }
          keyEv(ed, 'keydown', 'Delete');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(ed, '');
          ed.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentForward' }));
          keyEv(ed, 'keyup', 'Delete'); await sleep(250);
          keyEv(ed, 'keydown', 'Tab'); keyEv(ed, 'keyup', 'Tab'); await sleep(350);
        }
        if (document.activeElement) keyEv(document.activeElement, 'keydown', 'Escape');
        await sleep(200);
      }
      var vp0 = qa('.slick-viewport').find(function (e) { return !e.closest('modal-container'); }); if (vp0) vp0.scrollTop = 0;
      var probe = {};
      probe.afterLink = (await tailRows()).filter(function (r) { return !r.code; }).map(function (r) { return r.n; }).join(',');
      // header after the lines (typing it before made a stray line; 19-12 test)
      step('PMR: lines loaded, batch ' + p.batchNo);
      var ba = q('#dcCCNID34'), wantBa = 'Batch ' + p.batchNo;
      if (norm(ba.value) !== norm(wantBa)) {
        // the whole text in one go: typing letter by letter let PACT's list fill in "Batch 3" and run on ("Batch 3atch 1")
        ba.focus(); setVal(ba, wantBa); ba.dispatchEvent(new KeyboardEvent('keyup', { key: String(p.batchNo).slice(-1), bubbles: true }));
        await pick(wantBa);
      }
      probe.afterAlloc = (await tailRows()).filter(function (r) { return !r.code; }).map(function (r) { return r.n; }).join(',');
      var aj = q('#dcAlpha19');
      aj.focus(); setVal(aj, String(p.batchQty || 1)); aj.dispatchEvent(new Event('change', { bubbles: true })); aj.dispatchEvent(new Event('blur'));
      await sleep(300);
      if (norm(q('#dcCCNID34').value) !== norm('Batch ' + p.batchNo)) fail('Batch Allocation shows "' + q('#dcCCNID34').value + '"');
      var jobBox = q('#dcCCNID11');
      if (jobBox && p.docName && norm(jobBox.value).indexOf(norm(p.docName).slice(0, 25)) < 0) fail('PMR is on job "' + jobBox.value + '"');
      // no half lines (a line without a product stops Post)
      var strays = (await tailRows()).filter(function (r) { return !r.code; });
      if (vp0) vp0.scrollTop = 0;
      if (strays.length) fail('a line without a product is in the PMR (row ' + strays[0].n + ') ' + JSON.stringify(probe));
      var pmrNo = vno.value, pre = ((q('select', vno.parentElement.parentElement) || {}).value || '26-27/');
      probe.afterSize = (await tailRows()).filter(function (r) { return !r.code; }).map(function (r) { return r.n; }).join(',');
      if (p.dryRun) return { ok: true, dryRun: true, probe: probe, pmrNo: 'PMR-' + pre + pmrNo, ms: Date.now() - t0 };
      step('PMR: posting ' + pmrNo);
      realClick(headerBtn(/^Post$/));
      await until(function () { var v = q('#TxtVoucherNo'); return (v && v.value && v.value !== pmrNo) || errBox() || /not selected|required|error/i.test(toast()); }, 30000, 'PACT to post');
      if (errBox()) fail('PACT says: ' + errBox().innerText.replace(/\s+/g, ' ').slice(0, 250));
      if (/not selected|required|error/i.test(toast())) fail('PACT says: ' + toast().slice(0, 250));
      return { ok: true, pmrNo: 'PMR-' + pre + pmrNo, lines: n, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };
})();
