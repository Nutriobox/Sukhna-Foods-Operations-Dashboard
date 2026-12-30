/* Job + PMR robot for PACT web, run in PACT's own page (owner 2026-12-19: post from Chrome, not the AWS desktop
 * robot; one PMR in about 40 s; the dashboard updated job by job). Loaded into a PACT window opened by
 * /pmr/ (same site), like /extension/pact-filler.js. See pact-worker/PMR-WEB-NOTES.md for the screens.
 *
 *   window.sukhnaPmrJob({ bomCode, bomName, docName, batches, prodDate:"dd/mm/yyyy", folder, outputs:[{stage,code,name,uom}] })
 *       -> { ok, jobNo, error }                  A new job in that Jobs folder (the folder is made if missing).
 *   window.sukhnaPmrPost({ jobNo, docName, batchNo, batchQty, docDate:"dd/mm/yyyy" })
 *       -> { ok, pmrNo, lines, error }           PMR through PACT's Link (all BOM lines at once), then Post.
 *
 *   window.sukhnaVoucher({ kind, location, head, lines, file })   (Closing Stock > PACT Posting)
 *       -> { ok, voucher, posted, failed, error }   Scrap / Excess voucher: Import, batch per line, Post.
 *
 * Steps are sent with postMessage({ sukhnaPactStep:{ text } }) for the dashboard's timer card.
 */
(function () {
  if (window.sukhnaPmrJob) return;
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var vis = function (e) { return !!e && e.getBoundingClientRect().width > 0; };
  // Chrome does not run CSS transitions in a page it is not drawing (another tab in front, a PACT window covered by
  // another window). PACT opens its lists with one (visibility comes after a fade), so there a list stayed invisible
  // for good and read as empty: "batch N is not in PACT's Batch Allocation list", waits for Link Info that ran out
  // (measured on the owner's Chrome, 28-12-2026: 16 names in the list, visibility hidden, 2 transitions standing
  // still). While the page is hidden its transitions are finished at once; a page in front is left alone.
  var finishAnims = function () {
    if (!document.hidden || !document.getAnimations) return;
    try { document.getAnimations().forEach(function (x) { try { x.finish(); } catch (e) { /* endless: stays */ } }); } catch (e) { /* */ }
  };
  setInterval(finishAnims, 100);
  var norm = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase(); };
  var step = function (t) { try { window.postMessage({ sukhnaPactStep: { text: t } }, '*'); } catch (e) { /* */ } };
  var fail = function (m) { throw new Error(m); };
  // Chrome slows a page down (PACT too) while another tab or window covers it, so a wait ran out although nothing was
  // wrong (22-12: "timed out waiting for unit Pcs"). Only time with this tab in front counts.
  var until = async function (f, ms, what) {
    var spent = 0, last = Date.now();
    for (;;) {
      finishAnims(); var v = f(); if (v) return v;
      // The clock of a wait. Until 26-12-2026 it stood still while the tab was not in front, so a wait that is MEANT to
      // run out ("is this job already in PACT?" = 6 s without a row) never ended there: run #73 sat on job 4 for 9
      // minutes until the owner brought the tab back. Now it also runs in the background, at a quarter of the speed
      // (PACT is a good deal slower there; at half speed a grid read was cut short, 26-12 evening) and each poll counts
      // for at most 20 ms: where Chrome lets the tab poll only once a second the clock almost stands still.
      var now = Date.now(); spent += document.hidden ? Math.min(now - last, 80) / 4 : Math.min(now - last, 500); last = now;
      if (spent > ms) fail('PACT: timed out waiting for ' + what);
      await sleep(40);   // 80 until 23-12: a PMR has some 150 waits, half of each poll is lost time
    }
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
  // "Batch 13." / "batch =23" / "21." -> 13 / 23 / 21; anything else -> NaN
  var batchNoOf = function (t) { var m = /^\s*(?:batch)?\s*=?\s*(\d+)\s*\.?\s*$/i.exec(String(t || '')); return m ? Number(m[1]) : NaN; };
  // PACT shows the list it already had at once and draws it again when the server answers; a click on the first drawing
  // is lost (23-12: the Output product was not kept, so its unit list stayed empty: "unit Pcs / Pkt is not in the list").
  // Give back the entry only when it has stayed the same for a moment.
  var settled = async function (match, h) {
    for (var same = 0, n = 0; same < 5 && n < 50; n++) {
      await sleep(100);
      var h2 = match();
      if (h2 && h2 === h) same++; else { same = 0; if (h2) h = h2; }
    }
    return h && h.isConnected ? h : null;
  };
  var pick = async function (text, ms) {
    var w = norm(text), match = function () { return sugs().find(function (e) { return norm(e.innerText || e.textContent) === w; }); };
    var h = await until(match, ms || 8000, '"' + text + '" in PACT\'s list');
    h = (await settled(match, h)) || (await until(match, 3000, '"' + text + '" in PACT\'s list'));
    h.click(); await sleep(150);
  };
  // ---------- this robot may add, never delete (owner 2026-12-23: "in robot also dont allow any delete voucher in pact") ----------
  // It has no delete step. These three locks make sure a mistake in it cannot become one either:
  //  1. PACT asks "New Document?" / "discard changes?" with confirm(): those are answered Yes as before, but a question
  //     about deleting, removing or cancelling a record is answered No.
  //  2. A click the robot makes on a Delete / Remove control never reaches PACT.
  //  3. A Delete key the robot presses reaches PACT only inside the text box of a line cell being edited (emptying the
  //     stray PMR line); anywhere else (a selected job, folder or voucher) it is dropped.
  // A person working in this PACT window is not affected: only events made by script are checked (isTrusted false).
  var refused = window.__sukhnaRefused = window.__sukhnaRefused || [];
  window.confirm = function (m) {
    var t = String(m == null ? '' : m);
    if (/delet|remov|eras|purg|\bvoid\b|cancel\s+(this\s+|the\s+|selected\s+)?(voucher|document|job|record|entry)/i.test(t)) { refused.push('question: ' + t.slice(0, 120)); return false; }
    return true;
  };
  var delWord = /^\s*(delete|delete all|remove|remove all|cancel voucher|cancel document)\s*$/i;
  var noDelete = function (e) {
    if (e.isTrusted) return;
    var t = e.target, stop = false;
    if (/^key/.test(e.type)) {
      stop = (e.key === 'Delete' || e.keyCode === 46) && !(t && /^(INPUT|TEXTAREA)$/.test(t.tagName || '') && t.closest && t.closest('.slick-cell'));
    } else {
      for (var n = t, i = 0; n && n.nodeType === 1 && i < 4; n = n.parentElement, i++) {
        var own = n.textContent || '', tip = n.getAttribute('title') || n.getAttribute('aria-label') || '';   // textContent: no layout work on every click
        if ((own.length < 40 && delWord.test(own)) || delWord.test(tip)) { stop = true; break; }
      }
    }
    if (stop) { e.stopImmediatePropagation(); e.preventDefault(); refused.push(e.type + ': ' + String((t && (t.innerText || t.tagName)) || '').trim().slice(0, 40)); }
  };
  ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'keydown', 'keypress', 'keyup'].forEach(function (k) { window.addEventListener(k, noDelete, true); });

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
  // Scroll a PACT grid and wait until it has drawn the rows of that place. The grid draws a moment after the scroll,
  // later on a slower computer: reading at once saw the old rows, so lines were missed (23-12: a PMR of 17 lines read as
  // 9 / 14 / 17 on the same page).
  // Chrome sends a page its scroll events only while it is drawing, and a tab that is not in front is not drawn. So
  // PACT's grid never learnt that it had been scrolled, kept the rows of the old place, and the robot read only those
  // (26-12-2026: Saunth Chutney refused with "RM0103 is missing in PACT" - the first lines were never read).
  // The robot now tells the grid itself. In front this is one scroll event more, which changes nothing.
  var scrollSet = function (vp, y) { vp.scrollTop = y; try { vp.dispatchEvent(new Event('scroll')); } catch (e) { /* old browser */ } };
  var scrollGrid = async function (vp, y) {
    scrollSet(vp, y);
    await sleep(60);
    var top = vp.scrollTop, bot = Math.min(top + vp.clientHeight, vp.scrollHeight);
    await until(function () {
      var rs = qa('.slick-row', vp), rh = (rs[0] && rs[0].offsetHeight) || 28;
      var tops = rs.map(function (r) { return parseFloat(r.style.top); }).filter(function (t) { return !isNaN(t); });
      if (!tops.length) return true;
      // drawn = every row place between the top and the bottom of what is shown has its row
      var have = {}; tops.forEach(function (t) { have[Math.round(t / rh)] = 1; });
      for (var k = Math.ceil(top / rh); k * rh <= bot - rh + 2; k++) if (!have[k]) return false;
      return true;
    }, 2500, 'x').catch(function () { /* read what is there */ });
    await sleep(40);
  };

  // The job is made on PACT's own Add page: folder picked in Group, and one Output line per stage of the BOM (by BOM
  // code) with this job's size. It used to be a copy (Clone) of the last job of the BOM, which was wrong twice (22-12
  // test): the copy keeps the old job's Output size, and PACT's Link loads material for THAT size (a job for 6 cartons
  // copied from one of 8 asked for 8), and it stays in the old job's folder for good ("Auto Code Enabled, Cannot move").
  // PACT saves a typed Output line only when every cell has a value, Remarks and Status too.
  var outCell = function (i, col) {
    var rows = qa('.slick-row').filter(function (r) { return !r.closest('modal-container') && r.querySelector('.slick-cell.l1'); }).sort(function (x, y) { return parseFloat(x.style.top) - parseFloat(y.style.top); });
    return rows[i] ? rows[i].querySelector('.slick-cell.l' + col) : null;
  };
  var openCell = async function (i, col, tag) {
    for (var t = 0; t < 3; t++) {
      var c = await until(function () { return outCell(i, col); }, 5000, 'Output line ' + (i + 1));
      realClick(c);
      var ed = await until(function () { var x = outCell(i, col); return x && x.querySelector(tag); }, 1500, 'x').catch(function () { return null; });
      if (ed) return ed;
    }
    fail('Output line ' + (i + 1) + ' column ' + col + ' did not open');
  };
  // type in a PACT list box and pick the entry with exactly this text (its code column counts too)
  // `reopen` gives a fresh box: in the hidden PACT panel a list sometimes does not open the first time (22-12: "unit Pcs")
  var pickIn = async function (ed, text, what, firstCol, reopen) {
    var match = function () {
      return sugs().find(function (e) {
        if (norm(e.innerText) !== norm(text)) return false;
        // the unit list shows "Bottle | ML" (unit | its base unit): only the first column is the unit itself
        return !firstCol || (e.closest('.suggestions__item') || e.parentElement).querySelector('.suggestions__list-name') === e;
      });
    };
    // the first column of each entry of the open list (for the unit list: the units PACT has for this product)
    var firstNames = function () {
      var out = [];
      sugs().forEach(function (e) {
        if ((e.closest('.suggestions__item') || e.parentElement).querySelector('.suggestions__list-name') !== e) return;
        var x = (e.innerText || '').trim(); if (x && out.indexOf(x) < 0) out.push(x);
      });
      return out;
    };
    var offered = [], same = 0;
    for (var t = 0; t < 5; t++) {
      if (t) { keyEv(ed, 'keydown', 'Escape'); await sleep(250); if (reopen) ed = await reopen(); }
      ed.focus(); ed.click(); setVal(ed, text); ed.dispatchEvent(new KeyboardEvent('keyup', { key: text.slice(-1), bubbles: true }));
      var h = await until(match, 3500, 'x').catch(function () { return null; });
      if (h) h = await settled(match, h);
      if (h) { h.click(); await sleep(300); return; }
      // 28-12-2026 (#74, Lucknowi gravy): the unit list was open with "Nos" only and the robot went on asking for "Gms" for
      // seven minutes. A list that has come three times running with the same other entries is PACT's answer (the first
      // drawing can still be the list of the line before).
      var now = firstNames();
      same = now.length && now.join('|') === offered.join('|') ? same + 1 : 0;
      if (firstCol && same >= 2) break;
      offered = now;
    }
    var seen = sugs().map(function (e) { return e.innerText.trim(); }).filter(Boolean).slice(0, 8).join(', ');
    var err = new Error('PACT: ' + what + ' is not in PACT\'s list' + (seen ? ' (it shows: ' + seen + ')' : ' (the list did not open)'));
    err.offered = firstNames();      // what PACT's list held instead
    err.listed = !!firstCol && !!seen;   // unit list: PACT answered, the unit is not there (asking again does not help)
    throw err;
  };
  // Pick, leave the box, and read the line: an empty cell means PACT did not take the choice, so pick again.
  var pickCell = async function (i, col, text, what, firstCol) {
    var open = function () { return openCell(i, col, 'input'); };
    for (var t = 0; ; t++) {
      await pickIn(await open(), text, what, firstCol, open);
      var c = outCell(i, col), ed = c && c.querySelector('input');
      if (ed) { keyEv(ed, 'keydown', 'Tab'); keyEv(ed, 'keyup', 'Tab'); }
      await sleep(300);
      c = outCell(i, col);
      if (c && !c.querySelector('input') && (c.innerText || '').trim()) return;
      if (c && c.querySelector('input') && t < 3) { realClick(outCell(i, col === 1 ? 2 : 1)); await sleep(300); c = outCell(i, col); if (c && !c.querySelector('input') && (c.innerText || '').trim()) return; }
      if (t >= 3) fail('PACT: ' + what + ' was not kept on Output line ' + (i + 1));
      step('Job: ' + what + ' again (PACT did not keep it)');
      await sleep(500 * (t + 1));
    }
  };
  // Owner 28-12-2026: "every product unit is not gram - it need to fetch from master". The unit list of an Output line holds
  // the units PACT's Product Master has for that product. The BOM list's unit is asked first; when PACT does not have it for
  // the product and offers exactly one unit, that unit is taken (as PACT itself fills it for staff). -> the unit on the line
  var pickUnit = async function (i, want) {
    try { await pickCell(i, 6, want, 'unit ' + want, true); return want; }
    catch (e) {
      if (!e || !e.offered || e.offered.length !== 1 || norm(e.offered[0]) === norm(want)) throw e;
      var unit = e.offered[0];
      step('Job: unit ' + unit + ' from PACT\'s Product Master (the BOM list says ' + want + ')');
      if (document.activeElement) keyEv(document.activeElement, 'keydown', 'Escape');
      await sleep(300);
      await pickCell(i, 6, unit, 'unit ' + unit, true);
      return unit;
    }
  };
  var outText = async function (i, col, text) {
    var ed = await openCell(i, col, 'input');
    ed.focus(); setVal(ed, text); ed.dispatchEvent(new KeyboardEvent('keyup', { key: text.slice(-1), bubbles: true })); ed.dispatchEvent(new Event('change', { bubbles: true }));
    keyEv(ed, 'keydown', 'Tab'); keyEv(ed, 'keyup', 'Tab'); await sleep(200);
  };
  var outSelect = async function (i, col, re) {
    var se = await openCell(i, col, 'select');
    var k = Array.prototype.findIndex.call(se.options, function (o) { return re.test(o.text); });
    if (k < 0) fail('no choice ' + re + ' on Output line ' + (i + 1));
    se.selectedIndex = k; se.dispatchEvent(new Event('change', { bubbles: true })); await sleep(120);
    keyEv(se, 'keydown', 'Tab'); keyEv(se, 'keyup', 'Tab'); await sleep(200);
  };
  var saidSaved = null;   // PACT's "Saved as 'A004202'" banner
  new MutationObserver(function (ms) { ms.forEach(function (m) { m.addedNodes.forEach(function (n) { var t = /Saved\s+as\s+'?([A-Z]\d{5,7})/i.exec(n.innerText || ''); if (t) saidSaved = t[1]; }); }); }).observe(document.body, { childList: true, subtree: true });

  // a side form left open by a stopped run covers the page
  var closeForms = async function () {
    for (var t = 0; t < 4 && modals().length; t++) {
      var m = modals().pop(), x = byText('button', /^(Close|Cancel)$/i, m) || qa('button', m).find(function (b) { return !(b.innerText || '').trim(); });
      if (!x) break; x.click(); await sleep(400);
    }
  };
  // the folder's row in the Jobs tree (folders cannot be found with the search box); null when there is no such folder
  var folderRow = async function (folder) {
    await closeForms();
    await openTile('Jobs', /^Jobs$/i);
    var rootRow = function () { return gridRows().find(function (r) { return cellText(r, 0) === 'Production Order'; }); };
    // A search left in the box (the "is this job already in PACT" check of a continued run) keeps the list empty and
    // Reset does not clear it (23-12: "timed out waiting for the Jobs folders"): empty the box and search again first.
    var box = qa('input').find(function (e) { return /Search\.\.\./.test(e.placeholder || ''); });
    if (box && box.value) { box.focus(); setVal(box, ''); key(box, 'Enter'); pressFunnel(box); await sleep(600); }
    realClick(await until(function () { return headerBtn(/^Reset$/); }, 15000, 'Reset on Jobs'));
    await sleep(500);
    await until(function () { return rootRow() && gridRows().length > 3; }, 60000, 'the Jobs folders');   // the first list after login can take over 20 s
    var vp = qa('.slick-viewport').filter(function (e) { return !e.closest('modal-container') && e.scrollHeight > e.clientHeight; })[0], w = norm(folder);
    var find = function () { return gridRows().find(function (r) { return norm(cellText(r, 1)) === w && !/^[A-Z]\d{5,}$/.test(cellText(r, 0)); }); };
    if (vp) scrollSet(vp, 0);
    for (var y = 0; ; y += 300) {
      if (vp) await scrollGrid(vp, y);
      var r = find(); if (r) return r;
      if (!vp || vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2 || y > 15000) return null;
    }
  };
  // Add with the folder selected: PACT fills Group itself. (Typing in Group switches off PACT's own numbering and the job
  // is saved as "004209" instead of "A004209"; 22-12 test.)
  var addPage = async function (folder) {
    var row = await folderRow(folder); if (!row) return false;
    await selectRow(row, 'folder ' + folder);
    realClick(await until(function () { return headerBtn(/^Add$/); }, 5000, 'Add on Jobs'));
    var m = await until(function () { return modal(/Add Jobs(?!\s*Group)/); }, 10000, 'the new job form');
    (await until(function () { return byText('button', /^Details$/, m); }, 5000, 'Details')).click();
    await until(function () { return tabTitle('Add Jobs') && q('#Name') && q('#ccAlpha50') && q('#IsGroup'); }, 20000, 'the job page');
    await until(function () { return norm(q('#IsGroup').value) === norm(folder); }, 8000, 'Group ' + folder);
    await until(function () { return shownCode(); }, 8000, 'the job number');
    return true;
  };

  window.sukhnaPmrJob = async function (job) {
    var t0 = Date.now(), made = false;
    try {
      if (!job || !job.bomCode || !job.docName || !job.prodDate || !job.folder) fail('job details missing');
      if (!(job.outputs || []).length) fail('this plan has no BOM output lines: plan it again');
      var batches = Number(job.batches) || 1;
      // Owner 2026-12-22: "in job name you also need to mention Created by AI" - same name the AWS robot gave; the WIP, FG
      // and Production pages already read past this prefix.
      var jobName = /^\s*created by ai\b/i.test(job.docName) ? job.docName : 'Created by AI - ' + job.docName;
      for (var nm of ['Add Edit Jobs', 'Edit Jobs', 'Add Jobs']) await closeTab(nm);
      // resume: a run cut off just after Save may have made this job already - use it, do not make a second one
      if (job.reuse) {
        step('Job: checking whether ' + job.docName + ' is already in PACT');
        var old = (await findByName(jobName)) || (await findByName(job.docName));   // with or without "Created by AI - "
        if (old) return { ok: true, jobNo: old, reused: true, ms: Date.now() - t0 };
      }
      // Nothing is saved until every box has been read back, so a form that went wrong is simply opened afresh.
      for (var form = 0; ; form++) {
        try {
          step('Job: new job for ' + job.bomName);
          if (!(await addPage(job.folder))) {
            // several PACT windows (23-12-2026): the main page makes the folder once (sukhnaFolder); a window that does
            // not see it must not make a second one of the same name
            if (job.noFolder) fail('job folder ' + job.folder + ' was not found in PACT. Not made');
            await closeTab('Add Jobs'); await makeFolder(job.folder, job.prodDate); made = true; scanMemo = null;
            if (!(await addPage(job.folder))) fail('folder ' + job.folder + ' is not in PACT\'s Group list');
          }
          var name = q('#Name'), alias = q('#AliasName'), size = q('#ccAlpha50'), pd = q('#ccAlpha49');
          if (!name || !size || !pd) fail('job fields not found');
          setVal(name, jobName); name.dispatchEvent(new Event('change', { bubbles: true }));
          if (alias) { setVal(alias, jobName); alias.dispatchEvent(new Event('change', { bubbles: true })); }
          setVal(size, String(batches)); size.dispatchEvent(new Event('change', { bubbles: true })); size.dispatchEvent(new Event('blur'));
          setDate(pd, job.prodDate);
          await navTab('Output'); await sleep(300);
          // PACT web keeps only whole numbers in Output Size (0.6 becomes 1, even typed by hand; Job Size keeps 0.6). Give it the
          // next whole number; the PMR lines are set from the plan, so their quantities stay exact.
          var outSize = Math.ceil(batches - 1e-9);
          var outs = job.outputs.slice().sort(function (x, y) { return y.stage - x.stage; });   // Stage 2 first, as staff do
          for (var i = 0; i < outs.length; i++) {
            var o = outs[i];
            step('Job: Output Stage ' + o.stage + ' ' + o.name);
            // PACT sometimes gives an empty list once (seen with the unit list); filling the line again gets it
            for (var again = 0; ; again++) {
              try {
                await pickCell(i, 1, job.bomCode, 'BOM ' + job.bomCode);
                await pickCell(i, 2, 'Stage ' + o.stage, 'Stage ' + o.stage);
                await pickCell(i, 3, o.code, 'product ' + o.code);
                await outText(i, 4, String(outSize));
                o.unitSet = await pickUnit(i, o.uom);
                await outSelect(i, 5, /^BOM$/);
                await outText(i, 7, 'AI');
                await outSelect(i, 8, /In.?Progress/i);
                break;
              } catch (e) {
                if (again >= 1 || (e && e.listed)) throw e;
                step('Job: Output Stage ' + o.stage + ' again (' + String(e.message).replace(/^PACT: /, '') + ')');
                if (document.activeElement) keyEv(document.activeElement, 'keydown', 'Escape');
                await sleep(1200);
              }
            }
          }
          outs.forEach(function (o, k) {
            var tx = [1, 2, 3, 4, 5, 6].map(function (c) { var x = outCell(k, c); return x ? (x.innerText || '').trim() : ''; });
            if (!tx[0] || norm(tx[1]) !== 'stage ' + o.stage || !tx[2] || Math.abs(numOf(tx[3]) - outSize) > 0.001 || tx[4] !== 'BOM' || norm(tx[5]) !== norm(o.unitSet || o.uom)) fail('Output line ' + (k + 1) + ' shows ' + tx.join(' / '));
          });
          if (norm(q('#Name').value) !== norm(jobName) || norm(q('#IsGroup').value) !== norm(job.folder) || Math.abs(numOf(q('#ccAlpha50').value) - batches) > 0.001) fail('the job page does not show what was typed');
          if (!shownCode()) fail('PACT shows no proper job number (A00....)');
          break;
        } catch (e) {
          if (form >= 2 || (e && e.listed)) { await closeForms(); await closeTab('Add Jobs').catch(function () { /* reported below */ }); throw e; }
          step('Job: opening the form again (' + String(e.message).replace(/^PACT: /, '').slice(0, 80) + ')');
          await closeForms(); await closeTab('Add Jobs').catch(function () { /* next try reports it */ });
          await sleep(1500);
        }
      }
      if (job.dryRun) { await closeTab('Add Jobs'); return { ok: true, dryRun: true, madeFolder: made, units: job.outputs.map(function (o) { return o.code + ' ' + (o.unitSet || o.uom); }), ms: Date.now() - t0 }; }
      step('Job: saving');
      saidSaved = null;
      realClick(headerBtn(/^Save$/));
      await until(function () { return saidSaved || errBox() || (toast() && /required|mandatory|exist/i.test(toast())); }, 25000, 'PACT to save the job');
      if (errBox()) fail('PACT says: ' + errBox().innerText.replace(/\s+/g, ' ').slice(0, 250));
      if (!saidSaved) fail('PACT says: ' + toast().slice(0, 250));
      var jobNo = saidSaved;   // the number PACT really gave (staff make jobs at the same time)
      await closeTab('Add Jobs');
      var units = job.outputs.filter(function (o) { return o.unitSet && norm(o.unitSet) !== norm(o.uom); }).map(function (o) { return o.code + ' ' + o.unitSet + ' (BOM list: ' + o.uom + ')'; });
      return { ok: true, jobNo: jobNo, folder: job.folder, madeFolder: made, units: units, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };

  // PACT's search boxes filter only when the funnel button beside them is pressed (Enter does nothing)
  var pressFunnel = function (box, root) {
    var bb = box.getBoundingClientRect();
    var fun = qa('button, span, i, svg, a', root).filter(function (e) { var r = e.getBoundingClientRect(); return r.left >= bb.right - 2 && r.left < bb.right + 60 && Math.abs((r.top + r.bottom) / 2 - (bb.top + bb.bottom) / 2) < 14; })[0];
    if (!fun) return false;
    (fun.closest('button,a') || fun).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  };

  // ---------- Jobs list ----------
  var jobSearch = async function (text, ok, what, ms) {
    await openTile('Jobs', /^Jobs$/i);
    var box = await until(function () { return qa('input').find(function (e) { return /Search\.\.\./.test(e.placeholder || ''); }); }, 10000, 'the Jobs search box');
    box.focus(); setVal(box, text); key(box, 'Enter');
    if (!pressFunnel(box)) fail('the Jobs search funnel was not found');
    return until(function () { return gridRows().find(ok); }, ms || 15000, what);
  };
  // newest job with exactly this name, or '' ; the list is filtered on the server, so wait for it to settle
  var findByName = async function (name) {
    var w = norm(name);
    try {
      var r = await jobSearch(name, function (x) { return /^[A-Z]\d{5,}$/.test(cellText(x, 0)) && norm(cellText(x, 1)) === w; }, 'x', 6000);
      return cellText(r, 0);
    } catch (e) { if (/waiting for x$/.test(String(e.message))) return ''; throw e; }
  };
  var selectRow = async function (row, what) {
    realClick(row.querySelector('.slick-cell.l1') || row.querySelector('.slick-cell'));
    await until(function () { return /\bactive\b/.test(row.className) || row.querySelector('.active'); }, 3000, what + ' to be selected');
  };
  var makeFolder = async function (folder, prodDate, dry) {
    step('Folder: making ' + folder);
    var vp = qa('.slick-viewport').filter(function (e) { return !e.closest('modal-container') && e.scrollHeight > e.clientHeight; })[0];
    if (vp) { scrollSet(vp, 0); await sleep(200); }
    var root = await until(function () { return gridRows().find(function (r) { return cellText(r, 0) === 'Production Order'; }); }, 1500, 'root').catch(function () { return null; });
    if (!root) {
      realClick(headerBtn(/^Reset$/));
      root = await until(function () { return gridRows().find(function (r) { return cellText(r, 0) === 'Production Order'; }); }, 15000, 'the Production Order folder');
    }
    await selectRow(root, 'Production Order');
    realClick(await until(function () { return headerBtn(/^Group$/); }, 5000, 'Group'));
    var m = await until(function () { return modal(/Add Jobs Group/); }, 10000, 'the new folder form');
    var shows = function () { return /Group\s*\*\s*Production Order/i.test(m.innerText || '') || qa('input', m).some(function (e) { return norm(e.value) === 'production order'; }); };
    await until(shows, 8000, 'the new folder to be under Production Order');
    var nm = q('#Name', m), pd = q('#ccAlpha49', m);
    if (!nm || !pd) fail('folder fields not found');
    setVal(nm, folder); nm.dispatchEvent(new Event('change', { bubbles: true }));
    setDate(pd, prodDate); await sleep(250);
    if (nm.value !== folder || !pd.value) fail('the new folder form does not show what was typed');
    if (dry) { qa('button', m).find(function (b) { return !(b.innerText || '').trim(); }).click(); return; }
    byText('button', /^Save$/, m).click();
    await until(function () { return !nm.isConnected || nm.value === '' || errBox(); }, 15000, 'PACT to save the folder');
    if (errBox()) fail('PACT says: ' + errBox().innerText.replace(/\s+/g, ' ').slice(0, 250));
    var x = modal(/Add Jobs Group/) && qa('button', modal(/Add Jobs Group/)).find(function (b) { return !(b.innerText || '').trim(); });
    if (x) x.click();
    await until(function () { return !modal(/Add Jobs Group/); }, 5000, 'the folder form to close');
  };

  // ---------- PMR ----------
  // PACT's own answer to Post: { ErrorMessage:"Saved as 'PMR-26-27/11442'[Posted]", VoucherNo:"PMR-26-27/11442" }. The
  // number on the page before Post is only a guess: staff can take it in the same second (22-12: 11441 became 11442).
  var postReply = null;
  (function () {
    var P = XMLHttpRequest.prototype, open = P.open;
    P.open = function (m, u) {
      if (/SetTempInvDocument/i.test(String(u))) {
        this.addEventListener('load', function () {
          var t = ''; try { t = String(this.responseText || ''); } catch (e) { return; }
          var no = /"VoucherNo"\s*:\s*"([^"]+)"/.exec(t), msg = /"ErrorMessage"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(t);
          postReply = { no: no ? no[1].replace(/\\\//g, '/') : '', msg: msg ? msg[1] : '', saved: !!(msg && /saved\s+as/i.test(msg[1])) };
        });
      }
      return open.apply(this, arguments);
    };
  })();
  // the grid only draws the rows in view: scroll to the end to read the last lines
  var tailRows = async function () {
    var vp = qa('.slick-viewport').find(function (e) { return !e.closest('modal-container'); });
    if (!vp) return [];
    await scrollGrid(vp, vp.scrollHeight); await sleep(150);
    var rows = gridRows().map(function (r) { return { n: cellText(r, 0), code: cellText(r, 3), ref: cellText(r, 14), jq: cellText(r, 15), el: r }; });
    return rows.filter(function (r) { return r.code || r.ref || r.jq; });
  };
  // every product line, not only the rows in view
  var countLines = async function () {
    var vp = qa('.slick-viewport').find(function (e) { return !e.closest('modal-container'); }), seen = {};
    if (!vp) return 0;
    for (var y = 0; ; y += Math.max(60, vp.clientHeight - 40)) {
      await scrollGrid(vp, y);
      gridRows().forEach(function (r) { if (cellText(r, 3)) seen[cellText(r, 0)] = 1; });
      if (vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2 || !gridRows().some(function (r) { return cellText(r, 3); })) break;
    }
    return Object.keys(seen).length;
  };
  var numOf = function (t) { return parseFloat(String(t || '').replace(/,/g, '')) || 0; };
  var pmrView = function () { return qa('.slick-viewport').find(function (e) { return !e.closest('modal-container'); }); };
  // scroll until line n is drawn, and give its row
  var rowNo = async function (n) {
    var find = function () { return gridRows().find(function (r) { return cellText(r, 0) === String(n); }); };
    var r = find(), vp = pmrView();
    if (!r && vp) { var h = (gridRows()[0] || {}).offsetHeight || 26; scrollSet(vp, Math.max(0, (n - 3) * h)); r = await until(find, 3000, 'line ' + n); }
    return r;
  };
  var readLines = async function () {
    var vp = pmrView(), out = {};
    for (var y = 0; ; y += Math.max(60, vp.clientHeight - 60)) {
      await scrollGrid(vp, y);
      var some = false;
      gridRows().forEach(function (r) { if (cellText(r, 3)) { some = true; out[cellText(r, 0)] = { n: +cellText(r, 0), code: cellText(r, 3), qty: numOf(cellText(r, 6)) }; } });
      if (!some || vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2) break;
    }
    await scrollGrid(vp, 0);
    return Object.keys(out).map(function (k) { return out[k]; }).sort(function (a, b) { return a.n - b.n; });
  };
  var typeQty = async function (n, qty) {
    var r = await rowNo(n), cell = r.querySelector('.slick-cell.l6');
    realClick(cell);
    var ed = await until(function () { var x = r.isConnected ? r : gridRows().find(function (g) { return cellText(g, 0) === String(n); }); var c = x && x.querySelector('.slick-cell.l6'); return c && c.querySelector('input'); }, 2500, 'line ' + n + ' Qty to open');
    ed.focus(); try { ed.select(); } catch (e) { /* */ }
    var v = String(+qty.toFixed(3));
    keyEv(ed, 'keydown', v.slice(-1));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(ed, v);
    ed.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: v }));
    keyEv(ed, 'keyup', v.slice(-1)); ed.dispatchEvent(new Event('change', { bubbles: true }));
    keyEv(ed, 'keydown', 'Tab'); keyEv(ed, 'keyup', 'Tab');
    // PACT works the line out inside this Tab (about 0.4 s a line, its own sum): that is the time a quantity costs
    await until(function () { var x = gridRows().find(function (g) { return cellText(g, 0) === String(n); }); return x && Math.abs(numOf(cellText(x, 6)) - qty) < 0.02; }, 2500, 'line ' + n + ' to take ' + v);
  };
  // PACT web's Link loads material for the job's Output size (or what is left of it after an issue), while a PMR is for
  // one batch: on 22-12 each PMR of a 2-batch job came out double. Bring every line to this batch with one common
  // factor taken from the plan (BOM quantity x batch); checkPlan then compares each material and stops if one is off.
  // PACT redraws the lines while it works out a quantity: a read at that moment can miss a line. Read again (up to 4
  // times) until `ok` accepts the read; the last read is given back either way and the caller's own check decides.
  var readLinesUntil = async function (ok) {
    for (var t = 0, ls; ; t++) {
      ls = await readLines();
      if (t >= 3 || ok(ls)) return ls;
      await sleep(500);
    }
  };
  var planSum = function (plan) {
    var want = {};
    (plan || []).forEach(function (l) { if (l.materialCode && Number(l.qty) > 0) want[l.materialCode] = (want[l.materialCode] || 0) + Number(l.qty); });
    return want;
  };
  var scaleToBatch = async function (plan) {
    var want = planSum(plan), have = {}, rs = [];
    var before = await readLinesUntil(function (ls) { var g = {}; ls.forEach(function (l) { g[l.code] = 1; }); return Object.keys(want).every(function (c) { return g[c] || /^B(OM)?\d+$/.test(c); }); });
    if (!before.length) fail('no PMR lines');
    if (!Object.keys(want).length) fail('this plan has no materials: plan it again');
    before.forEach(function (l) { have[l.code] = (have[l.code] || 0) + l.qty; });
    Object.keys(want).forEach(function (c) { if (have[c] > 0) rs.push(want[c] / have[c]); });
    if (!rs.length) fail('PACT gives no quantity for this job (its material is already issued). Not posted');
    var ratio = rs.sort(function (x, y) { return x - y; })[Math.floor(rs.length / 2)];
    if (Math.abs(ratio - 1) < 1e-3) return { ratio: 1, lines: before.length };
    for (var i = 0; i < before.length; i++) {
      if (!before[i].qty) continue;
      step('PMR: batch quantity, line ' + (i + 1) + ' of ' + before.length);
      await typeQty(before[i].n, before[i].qty * ratio);
    }
    if (document.activeElement) keyEv(document.activeElement, 'keydown', 'Escape');
    await sleep(200);
    var after = await readLinesUntil(function (ls) { return ls.length === before.length; });
    if (after.length !== before.length) fail('the PMR has ' + after.length + ' lines instead of ' + before.length);
    return { ratio: +ratio.toFixed(4), lines: after.length, read: after };
  };
  // Last check before Post: every material against the plan (BOM quantity x batch). Catches what scaling cannot see:
  // once the store has issued part of a job, PACT's Link offers only the balance, which is not one batch.
  var checkPlan = async function (plan, first) {
    var want = planSum(plan), bad = [];
    var judge = function (ls) {
      var have = {}, b = [];
      ls.forEach(function (l) {
        if (!l.qty) b.push(l.code + ' is 0');
        have[l.code] = (have[l.code] || 0) + l.qty;
      });
      Object.keys(want).forEach(function (c) {
        if (/^B(OM)?\d+$/.test(c)) return;   // the pack job's own product is listed by BOM code in the plan
        if (have[c] == null) b.push(c + ' is missing in PACT');
        else if (Math.abs(have[c] - want[c]) > Math.max(0.05, want[c] * 0.005)) b.push(c + ' is ' + (+have[c].toFixed(2)) + ' in PACT, plan ' + (+want[c].toFixed(2)));
      });
      Object.keys(have).forEach(function (c) { if (want[c] == null) b.push(c + ' is not in the plan'); });
      return b;
    };
    // it is posted only when one full read agrees with the plan; `first` is the full read taken after the last quantity
    // went in (a second pass over the grid right after it told nothing new)
    if (first && first.length) bad = judge(first);
    if (!first || !first.length || bad.length) await readLinesUntil(function (ls) { bad = judge(ls); return !bad.length; });
    if (bad.length) fail('quantities do not match the plan: ' + bad.slice(0, 4).join('; ') + (bad.length > 4 ? '; +' + (bad.length - 4) + ' more' : '') + '. Not posted. Either material of this job is already issued, or the BOM changed: press Sync from PACT and plan again');
  };
  var pmrPostOnce = async function (p) {
    var t0 = Date.now(), sent = false, T = [], mark = function (k) { T.push(k + ' ' + ((Date.now() - t0) / 1000).toFixed(1)); };
    try {
      if (!p || !p.jobNo || !p.batchNo) fail('PMR details missing');
      step('PMR ' + p.docName + ' batch ' + p.batchNo + ': opening');
      var fresh = !tabTitle('Production Material Request');
      await openTile('Production Material Request', /^Production\s+Material\s+Request$/i);
      // After a post PACT is already on a new blank PMR: pressing New again only costs time (owner 23-12: posting is slow).
      var used = function () { var jb = q('#dcCCNID11'); return gridRows().some(function (r) { return cellText(r, 3); }) || !!(jb && jb.value); };
      if (!fresh && used()) { realClick(await until(function () { return headerBtn(/^New$/); }, 5000, 'New')); await until(function () { return !used(); }, 6000, 'a blank PMR'); await sleep(250); }
      var dd = await until(function () { return q('#DocDate'); }, 15000, 'the PMR page');
      var vno = await until(function () { var v = q('#TxtVoucherNo'); return v && v.value ? v : null; }, 10000, 'the PMR number');
      if (p.docDate) setDate(dd, p.docDate);
      mark('form');
      // Link > Search (jobs) > the job > OK
      step('PMR: linking job ' + p.jobNo);
      // "Pending List" (of "Pending List | Link | Map") opens PACT's job search; OK there opens Link Info
      var findPl = function () { return qa('a.quicklink').find(function (e) { return e.innerText.trim() === 'Pending List'; }); };
      if (!findPl()) {   // the side panel may be on ShortCut / Doc History: open its Link tab
        var side = qa('span').find(function (e) { return e.children.length === 0 && e.innerText.trim() === 'Link' && e.getBoundingClientRect().left > window.innerWidth - 120; });
        if (side) realClick(side);
      }
      var link = await until(findPl, 20000, 'Pending List');
      link.click();
      var sm = await until(function () { return modal(/^\s*Search/); }, 40000, 'the job search');
      mark('searchBox');
      var jobRow = function () { return gridRows(sm).find(function (r) { return (r.innerText || '').indexOf(p.jobNo) >= 0; }); };
      // the list opens on the newest jobs: today's job is on it as soon as it is drawn
      var row = await until(function () { return jobRow() || (gridRows(sm).length > 3 ? 'none' : null); }, 4000, 'x').catch(function () { return null; });
      if (row === 'none') { await sleep(150); row = jobRow() || null; }
      if (!row) {
        var sb = qa('input', sm).find(function (e) { return /Search/.test(e.placeholder || ''); });
        if (sb) { sb.focus(); setVal(sb, p.jobNo); key(sb, 'Enter'); pressFunnel(sb, sm); }
        row = await until(function () { return gridRows(sm).find(function (r) { return (r.innerText || '').indexOf(p.jobNo) >= 0; }); }, 30000, 'job ' + p.jobNo + ' in Link search');
      }
      mark('jobRow');
      var cb = row.querySelector('input[type=checkbox]');
      if (cb) cb.click(); else realClick(row.querySelector('.slick-cell.l1') || row.querySelector('.slick-cell'));
      await sleep(150);
      byText('button', /^OK$/i, sm).click();
      var li = await until(function () { return modal(/Link Info/); }, 60000, 'Link Info');
      mark('linkInfo');
      byText('a', /Select All Stages/, li).click();
      await until(function () { return qa('.slick-row', li).length > 0; }, 40000, 'BOM lines');
      mark('bomLines');
      await sleep(250);
      if (!p.noSelectAll) { var all = qa('input[type=checkbox]', li)[0]; if (all && !all.checked) all.click(); }
      await sleep(150);
      byText('button', /^Ok$/i, li).click();
      await until(function () { return !modal(/Link Info/); }, 90000, 'the lines to load');
      mark('linkClosed');
      var filled = function () { return gridRows().filter(function (r) { return cellText(r, 3); }); };
      var n = await until(function () { var f = filled(); return f.length ? f.length : 0; }, 60000, 'the PMR lines');
      mark('firstLines');
      // PACT puts the linked lines in one after another; on a slower computer a read right away saw 9 of 17 lines
      // (23-12: "the PMR has 17 lines instead of 9"). Wait until every planned material is there, or the count stops growing.
      var wantCodes = Object.keys(planSum(p.lines));
      for (var lastN = -1, sameN = 0, tw = 0; tw < 60; tw++) {
        var got = {}, ls = await readLines(); ls.forEach(function (l) { got[l.code] = 1; });
        if (ls.length === lastN) sameN++; else { sameN = 0; lastN = ls.length; }
        if ((wantCodes.length && wantCodes.every(function (c) { return got[c]; })) || sameN >= 6) break;
        await sleep(400);
      }
      n = filled().length; mark('allLines');
      // PACT's Link adds one empty line holding only the job and Job Qty; a line without a product stops Post
      // ("Product not selected at row no.22"). Empty its cells like a person would: select, Delete, Tab.
      for (var guard = 0; guard < 3; guard++) {
        var stray0 = (await tailRows()).filter(function (r) { return !r.code; });
        if (!stray0.length) break;
        for (var col of [15, 14, 12]) {
          var rr = (await tailRows()).filter(function (r) { return !r.code; })[0]; if (!rr) break;
          var cell = rr.el.querySelector('.slick-cell.l' + col); if (!cell || !(cell.innerText || '').trim()) continue;
          cell.scrollIntoView({ block: 'nearest', inline: 'nearest' }); await sleep(80);
          realClick(cell);
          var ed = await until(function () { return cell.querySelector('input'); }, 1200, 'x').catch(function () { return null; }); if (!ed) continue;
          ed.focus(); try { ed.setSelectionRange(0, ed.value.length); } catch (e) { /* */ }
          keyEv(ed, 'keydown', 'Delete');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(ed, '');
          ed.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentForward' }));
          keyEv(ed, 'keyup', 'Delete'); await sleep(120);
          keyEv(ed, 'keydown', 'Tab'); keyEv(ed, 'keyup', 'Tab');
          await until(function () { return !cell.isConnected || !cell.querySelector('input'); }, 1500, 'x').catch(function () { /* next pass checks */ }); await sleep(120);
        }
        if (document.activeElement) keyEv(document.activeElement, 'keydown', 'Escape');
        await sleep(200);
      }
      var vp0 = qa('.slick-viewport').find(function (e) { return !e.closest('modal-container'); }); if (vp0) scrollSet(vp0, 0);
      var probe = {}; mark('strayDone');
      probe.afterLink = (await tailRows()).filter(function (r) { return !r.code; }).map(function (r) { return r.n; }).join(',');
      // header after the lines (typing it before made a stray line; 19-12 test)
      mark('tail1'); step('PMR: lines loaded, batch ' + p.batchNo);
      var ba = q('#dcCCNID34'), wantBa = 'Batch ' + p.batchNo;
      if (batchNoOf(ba.value) !== Number(p.batchNo)) {
        // PACT's own batch names are not all "Batch N": 13 is "Batch 13." and there are "21." and "batch =23" (23-12: posting
        // stopped at batch 13). Pick the name whose number is this batch; the name column only (the code column has numbers too).
        var baMatch = function () {
          return sugs().find(function (e) { return (e.closest('.suggestions__item') || e.parentElement).querySelector('.suggestions__list-name') === e && batchNoOf(e.innerText || e.textContent) === Number(p.batchNo); });
        };
        var bh = null;
        for (var bt of [wantBa, String(p.batchNo)]) {
          // the whole text in one go: typing letter by letter let PACT's list fill in "Batch 3" and run on ("Batch 3atch 1")
          ba.focus(); setVal(ba, bt); ba.dispatchEvent(new KeyboardEvent('keyup', { key: String(p.batchNo).slice(-1), bubbles: true }));
          bh = await until(baMatch, 6000, 'x').catch(function () { return null; });
          if (bh) bh = await settled(baMatch, bh);
          if (bh) break;
        }
        if (!bh) fail('PACT: batch ' + p.batchNo + ' is not in PACT\'s Batch Allocation list');
        bh.click(); await sleep(250);
      }
      mark('batchAlloc'); var aj = q('#dcAlpha19');
      aj.focus(); setVal(aj, String(p.batchQty || 1)); aj.dispatchEvent(new Event('change', { bubbles: true })); aj.dispatchEvent(new Event('blur'));
      await sleep(300);
      if (batchNoOf(q('#dcCCNID34').value) !== Number(p.batchNo)) fail('Batch Allocation shows "' + q('#dcCCNID34').value + '"');
      var jobBox = q('#dcCCNID11');
      if (jobBox && p.docName && norm(jobBox.value).indexOf(norm(p.docName).slice(0, 25)) < 0) fail('PMR is on job "' + jobBox.value + '"');
      mark('header'); var scaled = await scaleToBatch(p.lines);
      mark('scaled'); await checkPlan(p.lines, scaled.read); mark('checked'); delete scaled.read;
      // no half lines (a line without a product stops Post)
      var strays = (await tailRows()).filter(function (r) { return !r.code; });
      if (vp0) scrollSet(vp0, 0);
      if (strays.length) fail('a line without a product is in the PMR (row ' + strays[0].n + ') ' + JSON.stringify(probe));
      var pmrNo = vno.value, pre = ((q('select', vno.parentElement.parentElement) || {}).value || '26-27/');
      mark('ready');
      if (p.dryRun) return { ok: true, dryRun: true, scaled: scaled, probe: probe, pmrNo: 'PMR-' + pre + pmrNo, ms: Date.now() - t0, t: T };
      n = scaled.lines;
      if (p.beforePost) await p.beforePost('PMR-' + pre + pmrNo);   // recorded first, so a cut-off run is never posted twice blindly
      step('PMR: posting ' + pmrNo);
      sent = true; postReply = null;
      realClick(headerBtn(/^Post$/));
      await until(function () { return postReply || errBox() || /not selected|required|error/i.test(toast()); }, 40000, 'PACT to post');
      if (postReply && !postReply.saved) { sent = false; fail('PACT says: ' + (postReply.msg || 'not posted').slice(0, 250)); }
      if (!postReply && errBox()) { sent = false; fail('PACT says: ' + errBox().innerText.replace(/\s+/g, ' ').slice(0, 250)); }
      if (!postReply && /not selected|required|error/i.test(toast())) { sent = false; fail('PACT says: ' + toast().slice(0, 250)); }
      if (!postReply || !postReply.no) fail('PACT did not give the PMR number');
      var realNo = postReply.no;
      await until(function () { var v = q('#TxtVoucherNo'); return v && v.value && v.value !== pmrNo; }, 15000, 'the next PMR').catch(function () { /* posted anyway */ });
      return { ok: true, pmrNo: realNo, lines: n, scaled: scaled, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), unsure: sent, ms: Date.now() - t0 };
    }
  };
  // PACT was only slow ("timed out waiting for Link Info"): nothing of this PMR is posted yet (unsure false), so the
  // same PMR is tried once more on a clean form before it is given up (owner 30-12-2026: a run stopped at PMR 11 of 40
  // and had to be started again by hand).
  window.sukhnaPmrPost = async function (p) {
    var r = await pmrPostOnce(p);
    if (!r || r.ok || r.unsure !== false || !/timed out waiting/i.test(r.error || '')) return r;
    step('PMR: PACT was slow (' + String(r.error).replace(/^PACT:\s*/, '') + ') · trying this PMR once more');
    try { await closeForms(); } catch (e) { /* the next try reports it */ }
    await sleep(1500);
    var r2 = await pmrPostOnce(p);
    r2.retried = 1; r2.first = r.error; r2.ms = (r2.ms || 0) + (r.ms || 0) + 1500;
    return r2;
  };

  // ---------- Job Batch Allocation - Report (read only) ----------
  // BI > List of Reports > "Job Batch Allocation - Report": its first page is the Jobs tree; a double-click on a date
  // folder puts it in the PRODUCTION ORDER filter, OK runs the report. PACT answers with one row per PMR line.
  var RPT = 'Job Batch Allocation - Report';
  var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  var isoOf = function (t) {   // "21/Dec/2026"
    var m = /^(\d{1,2})[\/-]([A-Za-z]{3}|\d{1,2})[\/-](\d{4})/.exec(String(t || '').trim()); if (!m) return '';
    var mo = MON[m[2].toLowerCase()] || +m[2]; return m[3] + '-' + ('0' + mo).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  };
  var rptReply = {};   // PACT's last report answer by its number of columns: 14 = Job Batch Allocation, 11 = Club RM
  var rptLast = null;  // and the last one of any shape (the BOM report is known by its column names)
  (function () {
    var P = XMLHttpRequest.prototype, open = P.open;
    P.open = function (m, u) {
      if (/ReportDataSet/i.test(String(u))) this.addEventListener('load', function () {
        try {
          var j = JSON.parse(this.responseText), t = (j.Tables || [])[0], c = (j.Columns || [])[0];
          if (Array.isArray(c) && Array.isArray(t)) { rptReply[c.length] = { cols: c, rows: t }; rptLast = { cols: c, rows: t }; }
        } catch (e) { /* another report */ }
      });
      return open.apply(this, arguments);
    };
  })();
  var dbl = function (el) {
    realClick(el); realClick(el);
    var b = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window, detail: 2, clientX: b.x + Math.min(20, b.width / 2), clientY: b.y + b.height / 2 }));
  };
  // Opens a BI report whose filter is the Jobs tree, ticks every folder of the date and runs it.
  // -> { reply:{cols,rows}|null (null = no folder with jobs for the date), list:[{name,date,code}], used:[folder names] }
  // BI > List of Reports > the report: leaves its filter page open (the one with OK)
  var openReport = async function (RPT, search) {
    await closeForms(); await closeTab(RPT);
    step('Opening ' + RPT);
    if (tabTitle('List of Reports')) { tabTitle('List of Reports').click(); await sleep(300); }
    else {
      var ln = await until(function () { return Array.prototype.find.call(document.querySelectorAll('a.link, a'), function (e) { return (e.textContent || '').trim() === 'List of Reports' && !/nav-link/.test(e.className); }); }, 15000, 'List of Reports in the BI menu');
      ln.click(); await until(function () { return tabTitle('List of Reports'); }, 15000, 'List of Reports to open');
    }
    var box = await until(function () { return qa('input').find(function (e) { return /Search\.\.\./.test(e.placeholder || ''); }); }, 15000, 'the report search box');
    await until(function () { return gridRows().length > 0; }, 15000, 'the report list');
    // 23-12-2026: with the same search still on the list from the run before, the row was found before PACT had drawn
    // the new answer and the double-click opened the report one row down ("Stage Wise BOM With Wastage"). So: wait for
    // PACT's answer, take the row as it is drawn now, and check which report opened; a wrong one is closed and tried again.
    var titles = function () { return qa('.PACTTabItemTitle').map(function (e) { return e.innerText.trim(); }); };
    var find = function () { return gridRows().find(function (r) { return norm(cellText(r, 0)) === norm(RPT); }); };
    for (var tries = 0; ; tries++) {
      var had = titles();
      box.focus(); setVal(box, search); key(box, 'Enter'); if (!pressFunnel(box)) fail('the report search funnel was not found');
      await sleep(250); await netQuiet(350, 8000);
      await until(find, 15000, RPT + ' in the list');
      await sleep(200);
      dbl((await until(find, 5000, RPT + ' in the list')).querySelector('.slick-cell'));
      var got = await until(function () {
        if (tabTitle(RPT) && byText('button', /^OK$/i)) return 'ok';
        return titles().find(function (t) { return t && t !== RPT && had.indexOf(t) < 0; }) || null;
      }, 25000, 'the report filter');
      if (got === 'ok') break;
      await sleep(600);
      if (tabTitle(RPT) && byText('button', /^OK$/i)) break;   // it was only named differently for a moment
      await closeTab(got).catch(function () { /* tried again below */ });
      if (tries >= 2) fail('PACT opened "' + got + '" instead of ' + RPT);
      var lr = tabTitle('List of Reports'); if (lr) { lr.click(); await sleep(400); }
      box = await until(function () { return qa('input').find(function (e) { return /Search\.\.\./.test(e.placeholder || ''); }); }, 15000, 'the report search box');
    }
  };
  // Where the time went (measured 24-12-2026, owner: "which report make to much time to sync"): PACT runs either
  // report in 1-2 s; 12 s of every call was this robot walking the whole folder tree (211 dates, back to the first
  // day) to find the two folders of one date, and it did so again for the Club RM Report a moment later.
  // Now: the tree is newest first, so the walk stops once it is well past the date; what one call saw is kept for
  // 3 minutes, so the Club RM Report (and tomorrow's date) do not walk again. `full` = the whole tree, for the
  // page's list of all dates (once a day, or the Sync button).
  var scanMemo = null;   // { at, full, target, folders:{code:{name,date,code,y}} }
  var folderReport = async function (RPT, search, date, ncols, pickOrder, full) {
    await openReport(RPT, search);
    var isTree = function () { return gridRows().some(function (r) { return cellText(r, 0) === 'Production Order'; }); };
    if (pickOrder) {   // Club RM opens on the Product list: "Select Cost Center" > Production Order shows the Jobs tree
      await sleep(600);
      if (!isTree()) {
        var has = function (sel, t) { return Array.prototype.some.call(sel.options, function (o) { return norm(o.text) === t; }); };
        var cc = await until(function () { return qa('select').find(function (x) { return x.getBoundingClientRect().width > 0 && has(x, 'production order') && has(x, 'product'); }); }, 15000, 'Select Cost Center');
        cc.selectedIndex = Array.prototype.findIndex.call(cc.options, function (o) { return norm(o.text) === 'production order'; });
        cc.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    await until(isTree, 25000, 'the job folders in the report filter');
    await sleep(500);
    step('Finding the folders of ' + date.split('-').reverse().join('-'));
    var vp = qa('.slick-viewport').filter(function (e) { return !e.closest('modal-container') && e.scrollHeight > e.clientHeight; })[0], folders = {}, used = [];
    var memo = scanMemo && Date.now() - scanMemo.at < 180000 && (scanMemo.full || (!full && date >= scanMemo.target)) ? scanMemo : null, whole = !!full;
    if (memo) { folders = memo.folders; whole = memo.full; }
    else {
      // "well past": 25 folders dated 4 or more days before the date have gone by (the order is by date, a few rows out)
      var cut = new Date(Date.parse(date + 'T00:00:00Z') - 4 * 86400000).toISOString().slice(0, 10), older = 0, ended = false;
      for (var y = 0; ; y += 250) {
        if (vp) await scrollGrid(vp, y);
        gridRows().forEach(function (r) {
          var code = cellText(r, 0), nm = cellText(r, 1), d = isoOf(cellText(r, 2));
          if (d && nm && !/^[A-Z]\d{4,}$/.test(code) && !folders[code]) { folders[code] = { name: nm, date: d, code: code, y: y }; if (d <= cut) older++; }   // A004.. / V2.. = a single job, not a folder
        });
        if (!vp || vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2 || y > 30000) { ended = true; break; }
        if (!full && older >= 25) break;
      }
      whole = !!full || ended;
      scanMemo = { at: Date.now(), full: whole, target: date, folders: folders };
    }
    // a double-click ticks every job of the folder: PACT shows "CLEAR SELECTION (37)"
    var ticked = function () { var m = 0; qa('*').forEach(function (e) { if (e.children.length <= 1) { var x = /CLEAR SELECTION\s*\((\d+)\)/i.exec(e.textContent || ''); if (x) m = Math.max(m, +x[1]); } }); return m; };
    var hit = Object.keys(folders).map(function (k) { return folders[k]; }).filter(function (f) { return f.date === date; });
    for (var f of hit) {
      var find = function () { return gridRows().find(function (r) { return cellText(r, 0) === f.code; }); }, fr = null;
      for (var t = Math.max(0, f.y - 250); !fr && t < f.y + 6000; t += 250) { if (vp) await scrollGrid(vp, t); fr = find(); }
      if (!fr) fail('folder ' + f.name + ' was not found again');
      var n0 = ticked();
      dbl(fr.querySelector('.slick-cell.l1') || fr.querySelector('.slick-cell'));
      var n1 = await until(function () { var n = ticked(); return n > n0 ? n : 0; }, 8000, 'x').catch(function () { return 0; });
      if (n1) { await sleep(400); used.push(f.name); }   // 0 = an empty folder
    }
    // the list of all dates goes back to the page only when the whole tree was walked: a part would wipe the old dates there
    var list = whole ? Object.keys(folders).map(function (k) { var o = folders[k]; return { name: o.name, date: o.date, code: o.code }; }) : [];
    if (!used.length) { await closeTab(RPT); return { reply: null, list: list, used: used }; }
    step('Running ' + RPT + ' for ' + used.join(' + '));
    rptReply[ncols] = null;
    byText('button', /^OK$/i).click();
    await until(function () { return rptReply[ncols] || (headerBtn(/^Regenerate$/) && qa('*').some(function (e) { return e.children.length === 0 && /Displaying\s+0\s+Rows/i.test(e.textContent || ''); })); }, 120000, 'PACT to run the report');
    var reply = rptReply[ncols] || { cols: [], rows: [] };
    await closeTab(RPT);
    return { reply: reply, list: list, used: used };
  };
  // { date:"2026-12-21" } -> { ok, data:[[header],[rows]], folders:[{name,date,code}], used:[folder names] }
  window.sukhnaAllocation = async function (p) {
    var t0 = Date.now();
    try {
      if (!p || !/^\d{4}-\d\d-\d\d$/.test(p.date || '')) fail('date missing');
      var r = await folderReport(RPT, 'Job Batch Allocation', p.date, 14, false, !!p.full);
      if (!r.reply) return { ok: true, data: null, folders: r.list, used: r.used, ms: Date.now() - t0 };
      var out = [['PMR No', 'Doc Date', 'Job', 'Batch', 'BOM', 'Stage', 'Warehouse', 'Line', 'Product Code', 'Product Name', 'Units', 'Wastage', 'Qty']];
      var c = r.reply.cols;
      r.reply.rows.forEach(function (o) {
        var v = c.map(function (k) { return o[k]; }); v.splice(1, 1);   // 2nd column = document version
        if (v[2] == null || v[2] === '') return;
        out.push([String(v[0] || ''), String(v[1] || '').slice(0, 10), String(v[2]), String(v[3] || ''), String(v[4] || ''), String(v[5] || ''), String(v[6] || ''), +v[7] || 0, String(v[8] || ''), String(v[9] || ''), String(v[10] || ''), parseFloat(v[11]) || 0, +v[12] || 0]);
      });
      // the columns carry coded names: make sure they are still in the order this was written for
      var bad = out.slice(1).find(function (w) { return !/^PMR/i.test(w[0]) || !(/^batch/i.test(w[3]) || !isNaN(batchNoOf(w[3]))) || !/^stage/i.test(w[5]) || !w[8]; });
      if (bad) fail('the report columns have changed in PACT: ' + JSON.stringify(bad).slice(0, 160));
      return { ok: true, data: out, folders: r.list, used: r.used, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };
  // ---------- Club RM Report (read only): every material of the date's PMRs with PACT's stock ----------
  // { date } -> { ok, data:[[header],[rows]]|null, used:[folder names] }   one row per PMR line
  window.sukhnaClub = async function (p) {
    var t0 = Date.now();
    try {
      if (!p || !/^\d{4}-\d\d-\d\d$/.test(p.date || '')) fail('date missing');
      var r = await folderReport('Club RM Report', 'Club RM', p.date, 11, true, false);
      if (!r.reply) return { ok: true, data: null, used: r.used, ms: Date.now() - t0 };
      var out = [['Product Name', 'Requested Qty', 'Available Qty', 'Issued Qty', 'Request No', 'Issue No', 'Warehouse', 'Production Order', 'Production Date']];
      var c = r.reply.cols;   // name, its id, requested, available, issued, request no, its version, issue no, warehouse, job, production date
      r.reply.rows.forEach(function (o) {
        var v = c.map(function (k) { return o[k]; });
        if (v[0] == null || v[0] === '') return;
        out.push([String(v[0]), +v[2] || 0, +v[3] || 0, +v[4] || 0, String(v[5] || ''), String(v[7] || ''), String(v[8] || ''), String(v[9] || ''), String(v[10] || '').slice(0, 10)]);
      });
      var good = out.slice(1).filter(function (w) { return /^PMR/i.test(w[4]) && /^\d{4}-\d\d-\d\d$/.test(w[8]); }).length;
      if (out.length > 1 && good < (out.length - 1) * 0.9) fail('the Club RM Report columns have changed in PACT: ' + JSON.stringify(out[1]).slice(0, 160));
      return { ok: true, data: out, used: r.used, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };
  // ---------- Outlet Material Request Summary (read only): the last outlet dispatch voucher ----------
  // Owner 2026-12-22: the Outlet Dispatch tool takes its start voucher number from this report when the working starts.
  // { prefix:"AF/26-27/" } -> { ok, last:5413, doc:"OMR-AF/26-27/5413", date:"2026-12-22", vouchers:n }   last 0 = none
  // The report has no date filter: PACT answers with every voucher line of the year (about 36 MB, 15 s).
  window.sukhnaLastOmr = async function (p) {
    var t0 = Date.now(), OMR = 'Outlet Material Request Summary';
    try {
      var prefix = norm((p && p.prefix) || ''); if (!prefix) fail('voucher prefix missing');
      await openReport(OMR, OMR);
      await sleep(800);
      step('Reading the outlet vouchers from PACT');
      rptReply[7] = null;
      byText('button', /^OK$/i).click();
      await until(function () { return rptReply[7] || (headerBtn(/^Regenerate$/) && qa('*').some(function (e) { return e.children.length === 0 && /Displaying\s+0\s+Rows/i.test(e.textContent || ''); })); }, 180000, 'PACT to run the report');
      var r = rptReply[7]; rptReply[7] = null;
      await closeTab(OMR);
      if (!r) return { ok: true, last: 0, doc: '', date: '', vouchers: 0, ms: Date.now() - t0 };
      // columns: doc no, doc type, prefix, number, date, location, issue type
      var c = r.cols, last = 0, doc = '', date = '', seen = {}, n = 0;
      r.rows.forEach(function (o) {
        var no = +o[c[3]];
        if (norm(o[c[2]]) !== prefix || !(no > 0)) return;
        if (!seen[no]) { seen[no] = 1; n++; }
        if (no > last) { last = no; doc = String(o[c[0]] || ''); date = String(o[c[4]] || '').slice(0, 10); }
      });
      // the columns carry coded names: make sure they are still in the order this was written for
      if (last && norm(doc).slice(-(prefix + last).length) !== prefix + last) fail('the report columns have changed in PACT: ' + doc);
      if (!last && r.rows.length && !r.rows.some(function (o) { return /\/$/.test(String(o[c[2]] || '').trim()) && +o[c[3]] > 0; })) fail('the report columns have changed in PACT');
      return { ok: true, last: last, doc: doc, date: date, vouchers: n, ms: Date.now() - t0 };
    } catch (e) {
      rptReply[7] = null;
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };
  // ---------- the day's job folder, once (owner 23-12-2026: "job folder is only 1") ----------
  // Before several PACT windows start adding their jobs: make sure the folder is there, making it if missing.
  //   window.sukhnaFolder({ folder, prodDate:"dd/mm/yyyy" }) -> { ok, made, ms }
  window.sukhnaFolder = async function (p) {
    var t0 = Date.now(), made = false;
    try {
      if (!p || !p.folder || !p.prodDate) fail('folder details missing');
      if (!(await folderRow(p.folder))) {
        await makeFolder(p.folder, p.prodDate); made = true; scanMemo = null;
        if (!(await folderRow(p.folder))) fail('folder ' + p.folder + ' is not in PACT after making it');
      }
      return { ok: true, made: made, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };

  // ---------- Jobs of one production date (read only): PMR page > Production ----------
  // Owner 2026-12-23: the tab said "6 jobs" for a day PACT had 9 jobs for, and showed a day "25-12-2026" PACT has no
  // folder for. Its job list came from the daily copy (AWS), which has not read tomorrow's folder yet and files a job
  // under the Production Date typed on it. This reads PACT's Jobs screen: every job with the date in its name or as its
  // Production Date. Nothing is selected, added or changed; the search box is emptied again at the end.
  //   window.sukhnaJobsOf({ date:"yyyy-mm-dd" }) -> { ok, jobs:[[code, name, "dd/Mon/yyyy"]], ms }
  window.sukhnaJobsOf = async function (p) {
    var t0 = Date.now();
    try {
      if (!p || !/^\d{4}-\d\d-\d\d$/.test(p.date || '')) fail('date missing');
      var a = p.date.split('-'), MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      var words = [a[2] + '-' + a[1] + '-' + a[0], a[2] + '/' + MON[+a[1] - 1] + '/' + a[0]], seen = {};
      await closeForms(); await openTile('Jobs', /^Jobs$/i);
      var box = await until(function () { return qa('input').find(function (e) { return /Search\.\.\./.test(e.placeholder || ''); }); }, 15000, 'the Jobs search box');
      await until(function () { return gridRows().length > 0; }, 60000, 'the Jobs list');
      var search = async function (t) {
        box.focus(); setVal(box, t); key(box, 'Enter'); if (!pressFunnel(box)) fail('the Jobs search funnel was not found');
        await sleep(300); await netQuiet(400, 20000); await sleep(300);
      };
      step('Reading the jobs of ' + words[0]);
      for (var i = 0; i < words.length; i++) {
        await search(words[i]);
        var vp = qa('.slick-viewport').filter(function (e) { return !e.closest('modal-container'); })[0];
        for (var y = 0; ; y += 250) {
          if (vp && y) await scrollGrid(vp, y);
          gridRows().forEach(function (row) {
            var c = cellText(row, 0), n = cellText(row, 1), d = cellText(row, 2);
            if (!c || !n || /^\s*\d{1,2}-\d{1,2}-\d{2,4}(\s+(created by ai|test.*))?\s*$/i.test(n)) return;   // a folder, not a job
            if (n.indexOf(words[0]) >= 0 || d === words[1]) seen[c] = [c, n, d];
          });
          if (!vp || vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2 || y > 40000) break;
        }
        if (vp) scrollSet(vp, 0);
      }
      await search('');   // a search left in the box keeps the list empty for the next job (23-12)
      return { ok: true, jobs: Object.keys(seen).sort().map(function (k) { return seen[k]; }), ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };

  // ---------- Stage Wise BOM With Wastage Summary (read only): the PMR page's product list ----------
  // Owner 2026-12-23: "all report sync you can route through chrome ... i dont want to dependent on costing app".
  // Until then the page took this list from the Costing dashboard's copy (/api/costing/bom, AWS robot, e-mail sign-in).
  // Same columns and the same sums as that copy (scripts/sync-costing-bom.js): Wastage % is PACT's Remarks column,
  // Raw Qty is IPQty (the issue quantity), Usage Qty = Raw Qty less the wastage.
  // 26-12-2026: a few BOM lines carry the wastage in PACT's OWN column (IPWastage) with nothing in Remarks (Malai Methi
  // Matar: onion 17, green chilli 13, ginger and garlic 5). For those PACT's PMR issues IPQty + that % (12650 -> 14800.5),
  // while this list said 12650, so the plan was short and the robot refused the PMR (owner: "this is not a PACT error").
  // For such a line: Usage Qty = IPQty, Wastage = IPWastage, Raw Qty = IPQty x (1 + IPWastage / 100), as PACT does.
  //   window.sukhnaBom() -> { ok, data:[[header],[rows]], rows, boms, ms }
  var BOM_RPT = 'Stage Wise BOM With Wastage Summary';
  var BOM_HEAD = ['Section', 'Stage', 'BOMCode', 'BOM', 'Product Code', 'Product Name', 'Unit', 'Usage Qty', 'Wastage', 'Raw Qty', 'OPQty', 'BOMStatus'];
  window.sukhnaBom = async function () {
    var t0 = Date.now();
    try {
      await openReport(BOM_RPT, BOM_RPT);   // the whole name: PACT has four reports that start with "Stage Wise BOM"
      step('Reading the BOM list from PACT');
      rptLast = null;
      var isBom = function () { return rptLast && rptLast.cols.indexOf('BOMCode') >= 0 && rptLast.cols.indexOf('IPQty') >= 0 ? rptLast : null; };
      byText('button', /^OK$/i).click();
      var rp = await until(isBom, 240000, 'PACT to run the BOM report');
      await closeTab(BOM_RPT).catch(function () { /* the data is read */ });
      var num = function (v) { var n = Number(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : 0; };
      var waste = function (r) { var v = String(r.Remarks == null ? '' : r.Remarks).trim(); if (!v) return 0; var n = Number(v.replace(/,/g, '')); return isFinite(n) && n > 0 ? n : 0; };
      var val = function (r, ks) { for (var i = 0; i < ks.length; i++) if (r[ks[i]] != null && r[ks[i]] !== '') return r[ks[i]]; return null; };
      var out = [BOM_HEAD], codes = {};
      rp.rows.forEach(function (r) {
        if (!r || !r.BOMCode) return;
        var raw = num(r.IPQty), w = waste(r), pw = w > 0 ? 0 : num(r.IPWastage);
        codes[r.BOMCode] = 1;
        if (pw > 0 && raw > 0) {   // wastage in PACT's own column: PACT adds it on top at the PMR
          out.push([val(r, ['Section']), val(r, ['Stage']), r.BOMCode, val(r, ['BOMName']), val(r, ['ProductCode']), val(r, ['ProductName']), val(r, ['Unit']),
            raw, pw, Math.round(raw * (1 + pw / 100) * 10000) / 10000, val(r, ['OPQty']), val(r, ['BOMStatus', 'BomStatus', 'Status'])]);
          return;
        }
        out.push([val(r, ['Section']), val(r, ['Stage']), r.BOMCode, val(r, ['BOMName']), val(r, ['ProductCode']), val(r, ['ProductName']), val(r, ['Unit']),
          w > 0 ? Math.round((raw - raw * w / 100) * 10000) / 10000 : raw, w, val(r, ['IPQty']), val(r, ['OPQty']), val(r, ['BOMStatus', 'BomStatus', 'Status'])]);
      });
      var nb = Object.keys(codes).length;
      // a short answer would wipe products off the Plan page: PACT has over a thousand BOMs
      if (out.length < 2000 || nb < 200) fail('PACT gave only ' + (out.length - 1) + ' BOM lines (' + nb + ' BOMs); the list was not changed');
      return { ok: true, data: out, rows: out.length - 1, boms: nb, cols: rp.cols.join(','), ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), ms: Date.now() - t0 };
    }
  };
  // ---------- Scrap / Excess voucher (Closing Stock > PACT Posting; owner 2026-12-23: "import it through PACT Chrome") ----------
  // What PACT's Import (Actions > Import) does on the web (23-12 test): it loads the sheet into the OPEN voucher (a second
  // import adds to the first), every column has to be mapped by hand each time, and it does not take the batch: Post
  // answers "Batch Number not defined for some products at row 1" with Batch No mapped to BatchNo and to BatchNumber.
  // The batch is given line by line in PACT's own "Generate Batch Numbers" box, which opens when the line's quantity is
  // confirmed:
  //   scrap  (stock out): the batches PACT can issue, one row per batch + receipt voucher; type the quantity on that row
  //   excess (stock in) : line 1 of the box has a list of the product's batches; choose the batch, type the quantity
  // Then Post; PACT numbers the voucher itself ("Saved as SDE-26-27/1228 [Posted]").
  // Batches that expired more than about six months before the voucher date are not in the scrap list at all.
  //   window.sukhnaVoucher({ kind:"cons"|"exc", location:"Factory", head:{ "Damage Type":"Sorting", "Batch Allocation":"Batch 1" } | { "Credit":"Production Wip" },
  //                          lines:[{code,name,wh,qty,batch,doc}],
  //                          file: async function(indexes) -> { name, bytes } })      the sheet for those lines, in order
  //     -> { ok, voucher, posted:[index], failed:[{i,reason}], error }
  // A line PACT cannot take (batch not offered, not enough balance) is left out and reported; the rest is posted.
  var docSave = null;
  (function () {
    var P = XMLHttpRequest.prototype, open = P.open;
    P.open = function (m, u) {
      if (/SetTempInvDocument/i.test(String(u))) this.addEventListener('load', function () {
        try { var r = ((JSON.parse(this.responseText).Tables || [])[0] || [])[0] || {}; docSave = { msg: String(r.ErrorMessage || '').replace(/\s+/g, ' ').trim(), voucher: String(r.VoucherNo || '') }; }
        catch (e) { docSave = { msg: 'PACT did not answer the save', voucher: '' }; }
      });
      return open.apply(this, arguments);
    };
  })();
  // PACT is still loading: a new voucher page keeps asking the server for several seconds after it shows (its Link
  // list alone is about 7 MB), and when that ends it sets the boxes at the top again. An import done before that lost
  // Damage Type and Batch Allocation (23-12: "Select Damage Type * at Extra Fields" at Post). Wait for it to go quiet.
  var xhrOpen = 0, xhrLast = Date.now();
  (function () {
    var P = XMLHttpRequest.prototype, send = P.send;
    P.send = function () {
      xhrOpen++; var done = false;
      this.addEventListener('loadend', function () { if (!done) { done = true; xhrOpen = Math.max(0, xhrOpen - 1); xhrLast = Date.now(); } });
      return send.apply(this, arguments);
    };
  })();
  var netQuiet = async function (quietMs, maxMs) {
    for (var t0 = Date.now(); Date.now() - t0 < maxMs;) { if (xhrOpen === 0 && Date.now() - xhrLast >= quietMs) return true; await sleep(150); }
    return false;
  };
  var V_FORMS = {
    cons: { tile: 'PRODXVAR SCRAP DAMAGE EXPIRY', re: /^PRODXVAR SCRAP DAMAGE EXPIRY$/i, qty: 'ScrapQty', word: 'scrap', head: ['Damage Type', 'Batch Allocation'],
      map: { 'Doc date': 'Document Date', 'Location': 'Location', 'Warehouse': 'Warehouse', 'Product name': 'Product Name', 'Unit': 'Units', 'Scrap qty': 'ScrapQty', 'Batch No': 'BatchNumber', 'Batch Allocation': 'Batch Allocation *', 'Damage Type': 'Damage Type *' } },
    exc: { tile: 'Excess of Stock', re: /^Excess of Stock$/i, qty: 'Qty', word: 'excess', head: ['Credit'],
      map: { 'Doc date': 'Document Date', 'Credit': 'Credit', 'Location': 'Location', 'Warehouse': 'Warehouse', 'Product name': 'Product Name', 'Unit': 'Units', 'Qty': 'Qty', 'Batch No': 'BatchNumber' } }
  };
  var vNum = function (t) { var n = parseFloat(String(t == null ? '' : t).replace(/,/g, '')); return isNaN(n) ? 0 : n; };
  var vQty = function (n) { return String(Math.round(n * 100) / 100); };
  var vOut = function (e) { return !e.closest('modal-container') && !e.closest('.pactdailog'); };
  var vHdr = function (root) { return qa('.slick-header-column', root).filter(function (h) { return root || vOut(h); }).map(function (h) { return (h.textContent || '').trim(); }); };
  var vCol = function (name, root) { var i = vHdr(root).indexOf(name); if (i < 0) fail('PACT: column "' + name + '" is not on the screen'); return i; };
  var vRows = function () { return qa('.slick-row').filter(function (r) { return vOut(r) && r.querySelector('.slick-cell.l1'); }).sort(function (a, b) { return parseFloat(a.style.top) - parseFloat(b.style.top); }); };
  var vVp = function () { return qa('.slick-viewport').filter(function (e) { return vOut(e) && e.getBoundingClientRect().width > 300; })[0] || null; };
  var vRowNow = function (n) { return vRows().find(function (r) { return cellText(r, 0) === String(n); }) || null; };
  // line n of the voucher, scrolled into the part of the grid PACT has drawn
  var vLine = async function (n) {
    var r = vRowNow(n); if (r) return r;
    var vp = vVp(), any = vRows()[0], rh = (any && any.offsetHeight) || 18;
    if (vp) { await scrollGrid(vp, Math.max(0, (n - 3) * rh)); r = vRowNow(n); }
    if (!r && vp) { for (var y = 0; !r && y <= vp.scrollHeight; y += Math.max(40, vp.clientHeight - 2 * rh)) { await scrollGrid(vp, y); r = vRowNow(n); } }
    return r;
  };
  var vFilled = function (r) { return !!(r && (cellText(r, 1) || cellText(r, 2) || cellText(r, 3))); };
  var vDocNo = function () {
    var s = q('app-voucher-no select'), i = q('app-voucher-no input');
    var pre = s && s.options[s.selectedIndex] ? s.options[s.selectedIndex].text.trim() : '', no = i ? String(i.value || '').trim() : '';
    return pre && no ? pre + no : '';
  };
  // a box at the top of the voucher (Damage Type, Batch Allocation, Credit): what it holds now
  var vHeadBox = function (name) {
    var l = qa('label').find(function (e) { return vOut(e) && norm(e.textContent).replace(/\s*\*$/, '') === norm(name); });
    if (!l) return null;
    var p = l.parentElement; for (var i = 0; i < 3 && p && !p.querySelector('input, select'); i++) p = p.parentElement;
    return (p && p.querySelector('input, select')) || null;
  };
  var vHead = function (name) {
    var e = vHeadBox(name); if (!e) return null;
    return String(e.tagName === 'SELECT' ? ((e.options[e.selectedIndex] || {}).text || '') : (e.value || '')).trim();
  };
  // The import looks these names up but a newly opened voucher does not show them (23-12: both boxes stayed empty and
  // Post said "Select Damage Type * at Extra Fields"); they are chosen here from PACT's own list.
  var vSetHead = async function (name, text) {
    var inp = vHeadBox(name); if (!inp) fail('PACT: the box "' + name + '" is not on the voucher');
    if (norm(vHead(name)) === norm(text)) return;
    inp.focus(); inp.click(); setVal(inp, text); inp.dispatchEvent(new KeyboardEvent('keyup', { key: text.slice(-1), bubbles: true }));
    try { await pick(text, 8000); }
    catch (e) { keyEv(inp, 'keydown', 'Escape'); fail('"' + text + '" is not in PACT\'s list of ' + name + '. Correct it in the voucher details.'); }
    await until(function () { return norm(vHead(name)) === norm(text); }, 5000, name + ' ' + text);
  };
  var vHeadMissing = function (F) { return (F.head || []).filter(function (h) { return !vHead(h); }); };
  var vBox = function () { return modal(/Generate Batch Numbers/); };
  var vEsc = async function () { var a = document.activeElement; if (a && a !== document.body) { keyEv(a, 'keydown', 'Escape'); keyEv(a, 'keyup', 'Escape'); } await sleep(200); };
  var vBoxClose = async function () {
    var m = vBox();
    if (m) { var b = byText('button', /^Close$/i, m); if (b) realClick(b); await until(function () { return !vBox(); }, 5000, 'x').catch(function () { /* */ }); }
    await vEsc();
  };
  var vNote = function (m) { var x = /Added:\s*Batch Numbers\s*([\d.,]+)\s*of\s*([\d.,]+)/i.exec(m.innerText || ''); return x ? [vNum(x[1]), vNum(x[2])] : null; };
  var vType = function (ed, text) {
    ed.focus(); setVal(ed, text); ed.dispatchEvent(new KeyboardEvent('keyup', { key: text.slice(-1), bubbles: true })); ed.dispatchEvent(new Event('change', { bubbles: true }));
    keyEv(ed, 'keydown', 'Tab'); keyEv(ed, 'keyup', 'Tab');
  };
  // a blank voucher of this kind; Excess first asks which location's numbers to use
  var vFresh = async function (F, location) {
    await closeForms(); await vBoxClose();
    var ib = qa('.pactdailog').find(function (x) { return x.querySelector('input[type=file]'); });
    if (ib) { var c = byText('button', /^Cancel$/i, ib); if (c) realClick(c); await sleep(400); }
    if (tabTitle(F.tile)) await closeTab(F.tile).catch(function () { /* cleared with New below */ });
    await openTile(F.tile, F.re);
    await until(function () { return modal(/Voucher Prefix/) || (headerBtn(/^Post$/) && vHdr().indexOf(F.qty) >= 0); }, 25000, 'the ' + F.word + ' voucher');
    await sleep(500);
    var pm = modal(/Voucher Prefix/);
    if (pm) {
      var inp = q('input', pm); if (!inp) fail('PACT: the voucher location box was not found');
      inp.focus(); inp.click(); setVal(inp, location); inp.dispatchEvent(new KeyboardEvent('keyup', { key: location.slice(-1), bubbles: true }));
      await pick(location, 10000);
      realClick(await until(function () { return byText('button', /^Ok$/i, pm); }, 3000, 'Ok'));
      await until(function () { return !modal(/Voucher Prefix/); }, 10000, 'the voucher numbers of ' + location);
    }
    await until(function () { return vDocNo() && vHdr().indexOf(F.qty) >= 0 && vRows().length; }, 20000, 'the voucher number');
    if (vRows().some(vFilled)) {   // a voucher left half-filled by a stopped run
      realClick(headerBtn(/^New$/));
      await until(function () { return !vRows().some(vFilled); }, 10000, 'a blank voucher');
      await sleep(500);
    }
    await sleep(400); await netQuiet(2000, 60000);
  };
  var vImport = async function (F, file, lines, idx) {
    var n = idx.length;
    var act = qa('span, a, li, div').find(function (e) { return e.children.length <= 1 && (e.textContent || '').trim() === 'Import' && vOut(e); });
    if (!act) {   // the Actions strip is folded away
      var strip = qa('span').find(function (e) { return e.children.length === 0 && (e.textContent || '').trim() === 'Actions' && !/subtitle/.test(e.className); });
      if (strip) { realClick(strip); await sleep(500); }
      act = await until(function () { return qa('span, a, li, div').find(function (e) { return e.children.length <= 1 && (e.textContent || '').trim() === 'Import' && vOut(e); }); }, 8000, 'Import under Actions');
    }
    realClick(act);
    var box = await until(function () { return qa('.pactdailog').find(function (x) { return x.querySelector('input[type=file]'); }); }, 10000, "PACT's Import box");
    var inp = Array.prototype.find.call(box.querySelectorAll('input[type=file]'), function (e) { return /xls/i.test(e.accept || ''); });
    if (!inp) fail("PACT: the file box of Import was not found");
    var dt = new DataTransfer(); dt.items.add(new File([file.bytes], file.name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    await until(function () { return gridRows(box).length > 0; }, 20000, 'PACT to read the sheet');
    await sleep(500);
    var vp = qa('.slick-viewport', box)[0];
    var findRow = async function (name) {
      var hit = function () { return gridRows(box).find(function (r) { return norm(cellText(r, 0)) === norm(name); }); };
      var r = hit();
      for (var y = 0; !r && vp && y <= vp.scrollHeight; y += 60) { scrollSet(vp, y); await sleep(220); r = hit(); }
      return r;
    };
    for (var name in F.map) {
      var row = await findRow(name); if (!row) fail('the sheet has no column "' + name + '"');
      realClick(row.querySelector('.slick-cell.l1'));
      var sel = await until(function () { return qa('select', box).find(function (s) { return s.closest('.slick-cell'); }); }, 3000, 'the field list of ' + name);
      var want = norm(F.map[name]), k = -1;
      Array.prototype.forEach.call(sel.options, function (o, j) { if (norm(o.text) === want) k = j; });   // the last one of that name (owner: Batch No = the last entry)
      if (k < 0) fail('PACT Import has no field "' + F.map[name] + '"');
      sel.selectedIndex = k; sel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(180);
    }
    if (vp) { scrollSet(vp, 0); await sleep(250); }
    var first = gridRows(box)[0]; if (first) { realClick(first.querySelector('.slick-cell.l0')); await sleep(350); }
    for (var nm in F.map) {   // every choice must be on the list before Ok
      var rr = await findRow(nm), c1 = rr && rr.querySelector('.slick-cell.l1'), s1 = c1 && c1.querySelector('select');
      var got = norm(s1 ? s1.options[s1.selectedIndex].text : (c1 ? c1.textContent : ''));
      if (got !== norm(F.map[nm])) fail('PACT Import did not keep the field of "' + nm + '"');
    }
    realClick(byText('button', /^Ok$/i, box));
    await until(function () { return !qa('.pactdailog').some(function (x) { return x.querySelector('input[type=file]'); }); }, 20000, 'the Import box to close');
    // the lines come in one by one, each with its own look-ups
    var codeCol = vCol('Product Code'), qtyCol = vCol(F.qty), t0 = Date.now(), last = null, limit = 30000 + n * 4000;
    for (;;) {
      last = await vLine(n);
      if (last && cellText(last, codeCol) && vNum(cellText(last, qtyCol)) > 0) break;
      if (Date.now() - t0 > limit) fail('PACT loaded only part of the sheet (line ' + n + ' did not arrive)');
      await sleep(400);
    }
    // PACT fills the boxes at the top (Damage Type, Batch Allocation, Credit) after the lines. Touching a line before
    // that stops it: the first robot run posted with both boxes empty ("Select Damage Type * at Extra Fields", 23-12).
    await netQuiet(1500, 45000);
    await sleep(600);
    if (vFilled(await vLine(n + 1))) fail('PACT has more lines on the voucher than the sheet');
    for (var j = 0; j < n; j++) {
      var L = lines[idx[j]], r2 = await vLine(j + 1);
      if (!r2) fail('line ' + (j + 1) + ' is missing in PACT');
      if (L.code && norm(cellText(r2, codeCol)) !== norm(L.code)) fail('line ' + (j + 1) + ' in PACT is ' + cellText(r2, codeCol) + ', not ' + L.code);
      if (Math.abs(vNum(cellText(r2, qtyCol)) - L.qty) > 0.006) fail('line ' + (j + 1) + ' in PACT has quantity ' + cellText(r2, qtyCol) + ', not ' + L.qty);
    }
  };
  // confirm the quantity of line n: PACT opens its batch box
  var vOpenBox = async function (n, qcol, qty) {
    var row = await vLine(n); if (!row) fail('line ' + n + ' is not on the voucher');
    for (var t = 0; ; t++) {
      realClick(row.querySelector('.slick-cell.l' + qcol));
      var ed = await until(function () { var r = vRowNow(n); return r && r.querySelector('.slick-cell.l' + qcol + ' input'); }, 2500, 'x').catch(function () { return null; });
      if (ed) { vType(ed, qty); break; }
      if (t >= 2) fail('the quantity of line ' + n + ' did not open');
      await sleep(400); row = await vLine(n);
    }
    var m = await until(vBox, 20000, "PACT's batch box");
    await sleep(600);
    return m;
  };
  var vBoxSave = async function (m, qty, what) {
    var nt = vNote(m);
    if (!nt || Math.abs(nt[0] - qty) > 0.006) fail('PACT counted ' + (nt ? nt[0] : 'nothing') + ' of ' + qty + ' for ' + what);
    realClick(byText('button', /^Save$/i, m));
    await until(function () { return !vBox(); }, 10000, 'the batch box to close');
    await vEsc();
  };
  // scrap: type the quantity against the batch (and its receipt voucher) in PACT's list of batches it can issue
  var vAllocOut = async function (n, qcol, L) {
    var m = await vOpenBox(n, qcol, vQty(L.qty));
    var bC = vCol('Batch Number', m), dC = vCol('Voucher No', m), balC = vCol('BalQty', m), qC = vCol('Quantity', m);
    var vp = qa('.slick-viewport', m)[0], found = [], seen = {};
    for (var y = 0; ; y += 150) {
      if (vp) await scrollGrid(vp, y);
      gridRows(m).forEach(function (r) {
        if (cellText(r, bC) !== L.batch) return;
        var k = cellText(r, 0); if (seen[k]) return; seen[k] = 1;
        found.push({ no: k, doc: cellText(r, dC), bal: vNum(cellText(r, balC)), y: y });
      });
      if (!vp || vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 2 || y > 200000) break;
    }
    if (!found.length) fail('PACT does not offer batch ' + L.batch + ' in ' + L.wh + ' for scrap (not in stock there, or expired too long ago for this voucher date)');
    var exact = found.filter(function (f) { return L.doc && f.doc === L.doc; }), use = exact.length ? exact : found;
    var have = use.reduce(function (s, f) { return s + f.bal; }, 0);
    if (have + 0.006 < L.qty) fail('PACT has only ' + vQty(have) + ' of batch ' + L.batch + ' in ' + L.wh + ', not ' + vQty(L.qty));
    var left = L.qty;
    for (var i = 0; i < use.length && left > 0.004; i++) {
      var f = use[i], take = Math.min(left, f.bal); if (take <= 0.004) continue;
      var rowOf = function () { return gridRows(m).find(function (r) { return cellText(r, 0) === f.no; }); };
      if (vp) await scrollGrid(vp, f.y);
      var r1 = rowOf(); if (!r1) fail('batch ' + L.batch + ' was not found again in PACT\'s list');
      realClick(r1.querySelector('.slick-cell.l' + qC));
      var ed = await until(function () { var r = rowOf(); return r && r.querySelector('.slick-cell.l' + qC + ' input'); }, 3000, 'the batch quantity');
      var before = (vNote(m) || [0])[0];
      vType(ed, vQty(take));
      await until(function () { var x = vNote(m); return x && Math.abs(x[0] - before - take) < 0.006; }, 5000, 'PACT to count the batch quantity');
      left -= take;
    }
    await vBoxSave(m, L.qty, 'batch ' + L.batch);
  };
  // excess: choose the batch on line 1 of the box, then its quantity
  var vAllocIn = async function (n, qcol, L) {
    var m = await vOpenBox(n, qcol, vQty(L.qty));
    var bC = vCol('Batch Number', m), qC = vCol('Quantity', m);
    var r0 = function () { return gridRows(m)[0]; };
    await until(r0, 8000, 'the batch box lines');
    realClick(r0().querySelector('.slick-cell.l' + bC));
    var sel = await until(function () { var r = r0(); return r && r.querySelector('.slick-cell.l' + bC + ' select'); }, 5000, 'the batch list');
    await until(function () { return sel.options.length > 0; }, 5000, 'the batches of the product').catch(function () { /* none */ });
    var k = Array.prototype.findIndex.call(sel.options, function (o) { return (o.text || '').trim() === L.batch; });
    if (k < 0) fail('batch ' + L.batch + ' is not in PACT\'s batch list of this product');
    sel.selectedIndex = k; sel.dispatchEvent(new Event('change', { bubbles: true })); await sleep(250);
    keyEv(sel, 'keydown', 'Tab'); keyEv(sel, 'keyup', 'Tab'); await sleep(500);
    if (cellText(r0(), bC) !== L.batch && !(r0().querySelector('.slick-cell.l' + bC + ' select'))) fail('PACT did not keep batch ' + L.batch);
    var ed = r0().querySelector('.slick-cell.l' + qC + ' input');
    if (!ed) { realClick(r0().querySelector('.slick-cell.l' + qC)); ed = await until(function () { return r0().querySelector('.slick-cell.l' + qC + ' input'); }, 3000, 'the batch quantity'); }
    vType(ed, vQty(L.qty));
    await until(function () { var x = vNote(m); return x && Math.abs(x[0] - L.qty) < 0.006; }, 5000, 'PACT to count the batch quantity');
    await vBoxSave(m, L.qty, 'batch ' + L.batch);
  };
  var vPost = async function (F) {
    docSave = null;
    var seen = [], mo = new MutationObserver(function (ms) { ms.forEach(function (x) { x.addedNodes.forEach(function (nd) { var t = String(nd.innerText || nd.textContent || '').replace(/\s+/g, ' ').trim(); if (t && t.length < 300) seen.push(t); }); }); });
    mo.observe(document.body, { childList: true, subtree: true });
    try {
      var miss = vHeadMissing(F); if (miss.length) fail(miss.join(' and ') + ' is empty on the voucher');
      realClick(await until(function () { return headerBtn(/^Post$/); }, 5000, 'Post'));
      var bad = /not defined|not selected|required|cannot|can't|invalid|mandatory|^(select|enter|choose)\b|please (enter|select|check)|insufficient|negative|exceed|not allowed|not available|already exist|should|must be|duplicate/i, t0 = Date.now(), warn = '';
      for (;;) {
        if (docSave) break;
        warn = seen.find(function (t) { return bad.test(t) && !/please wait/i.test(t); }) || '';
        if (warn && Date.now() - t0 > 1500) break;
        var eb = errBox(); if (eb) { warn = (eb.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200); break; }
        if (Date.now() - t0 > 120000) fail('PACT did not answer the Post within 2 minutes; check the ' + F.word + ' vouchers in PACT before posting again');
        await sleep(150);
      }
      if (!docSave) fail('PACT did not post the voucher: ' + warn);
      if (!/saved/i.test(docSave.msg) || !docSave.voucher) fail('PACT did not save the voucher: ' + (docSave.msg || 'no answer'));
      return docSave;
    } finally { mo.disconnect(); }
  };
  window.sukhnaVoucher = async function (p) {
    var res = { ok: false, voucher: '', posted: [], failed: [], error: '' }, F = V_FORMS[p && p.kind];
    try {
      if (!F) fail('voucher kind missing');
      var lines = (p.lines || []).map(function (l) { return { code: String(l.code || ''), name: String(l.name || ''), wh: String(l.wh || ''), batch: String(l.batch || '').trim(), doc: String(l.doc || '').trim(), qty: Math.round(Number(l.qty) * 100) / 100 }; });
      if (!lines.length) fail('no lines to post');
      lines.forEach(function (l, i) { if (!(l.qty > 0) || !l.batch) fail('line ' + (i + 1) + ' has no quantity or no batch'); });
      var location = String(p.location || 'Factory'), idx = lines.map(function (_, i) { return i; }), failed = {};
      var alloc = p.kind === 'exc' ? vAllocIn : vAllocOut;
      for (var pass = 1; ; pass++) {
        step('Opening the ' + F.word + ' voucher in PACT');
        await vFresh(F, location);
        step('Loading ' + idx.length + ' line' + (idx.length === 1 ? '' : 's') + ' into PACT' + (pass > 1 ? ' (without the lines PACT refused)' : ''));
        var file = await p.file(idx.slice());
        if (!file || !file.bytes) fail('the voucher sheet could not be made');
        await vImport(F, file, lines, idx);
        for (var hi = 0; hi < F.head.length; hi++) {
          var want = String((p.head && p.head[F.head[hi]]) || '').trim();
          if (want) await vSetHead(F.head[hi], want);
        }
        var miss = vHeadMissing(F); if (miss.length) fail(miss.join(' and ') + ' is empty: fill it in the voucher details');
        var qcol = vCol(F.qty), bad = [];
        for (var j = 0; j < idx.length; j++) {
          var L = lines[idx[j]];
          step('Batch ' + (j + 1) + ' of ' + idx.length + ': ' + L.name + ' ' + L.batch);
          try { await alloc(j + 1, qcol, L); }
          catch (e) { await vBoxClose(); bad.push(idx[j]); failed[idx[j]] = String((e && e.message) || e).replace(/^PACT: /, ''); }
        }
        if (!bad.length) break;
        idx = idx.filter(function (i) { return bad.indexOf(i) < 0; });
        if (!idx.length || pass >= 2) {   // nothing left, or PACT refused a line it took a minute ago: post nothing
          var nb = headerBtn(/^New$/); if (nb) { realClick(nb); await sleep(800); }
          if (idx.length) fail('PACT changed its mind about a batch between two tries; nothing was posted');
          break;
        }
      }
      res.failed = Object.keys(failed).map(function (k) { return { i: +k, reason: failed[k] }; });
      if (!idx.length) { res.error = 'PACT could not take any line: ' + res.failed[0].reason; return res; }
      step('Posting the ' + F.word + ' voucher');
      var sv = await vPost(F);
      res.ok = true; res.voucher = sv.voucher; res.posted = idx;
      return res;
    } catch (e) {
      try { await vBoxClose(); } catch (x) { /* */ }
      res.error = String((e && e.message) || e);
      if (res.failed.length === 0 && typeof failed === 'object') res.failed = Object.keys(failed || {}).map(function (k) { return { i: +k, reason: failed[k] }; });
      return res;
    }
  };
})();
