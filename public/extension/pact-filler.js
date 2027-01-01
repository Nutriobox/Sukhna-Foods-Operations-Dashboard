// The Stock Inward filler. Injected into the PACT web page itself (world: MAIN)
// by background.js, so it sees the same DOM a person sees. Everything it does is
// what a person would do: open Flows > Stock Inward, pick the supplier, type the
// bill, add each product line with its unit level, quantity and batch, then Post.
//
// Rules it follows:
//  - Nothing is guessed. Supplier and product are picked only on an exact match
//    (supplier by name, product by PACT code) and read back before going on.
//  - Any PACT "Error!" box stops the run with PACT's own message.
//  - dryRun fills everything except the batch "Save & Add" (which creates the
//    batch record in PACT) and never presses Post.
//  - Post is pressed once. It is never retried here: a failed Post must be
//    checked in PACT by a person before anything is sent again.
//
// Selectors come from the live PACT screen (App/DB/API 29.0.8, Dec 2026):
//   supplier #100, bill no #BillNo, bill date #BillDate, narration #CommonNarration,
//   delivery date #dcAlpha10, supplier code #dcAlpha13, doc no #TxtVoucherNo;
//   product grid columns: 2 Product Code, 4 Product Name, 6 Purchase Unit Level,
//   7 Purchase Units, 8 Approve Qty, 9 Base Qty; batch box #MfgDate #ExpiryDate #QTY.

/* exported sukhnaFillStockInward */
async function sukhnaFillStockInward(job) {
  const bill = job.bill || {};
  const dryRun = !!job.dryRun;
  const t0 = Date.now();
  const log = [];
  const step = (text, extra) => {
    const s = { jobId: job.jobId, text, ms: Date.now() - t0, ...(extra || {}) };
    log.push(`${(s.ms / 1000).toFixed(1)}s ${text}`);
    try { window.postMessage({ sukhnaPactStep: s }, '*'); } catch (e) { /* ignore */ }
  };
  const fail = (msg) => { const e = new Error(msg); e.pact = true; throw e; };
  let saving = false;   // Save was pressed and PACT has not answered: the bill may be in PACT

  // ---------- helpers ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
  const num = (s) => { const n = parseFloat(String(s == null ? '' : s).replace(/,/g, '')); return isFinite(n) ? n : NaN; };
  const until = async (fn, { timeout = 10000, every = 150, what = 'condition' } = {}) => {
    const end = Date.now() + timeout;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) fail(`timed out waiting for ${what}`);
      await sleep(every);
    }
  };
  const setVal = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const KEYS = { Enter: 13, Tab: 9, Escape: 27, ArrowDown: 40 };
  const key = (el, k) => { for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: k, code: k, keyCode: KEYS[k] || 0, which: KEYS[k] || 0, bubbles: true, cancelable: true })); };
  const typeInto = async (el, text) => {
    el.focus(); el.click(); setVal(el, '');
    for (const ch of String(text)) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
      setVal(el, el.value + ch);
      el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      await sleep(35);
    }
  };
  // The whole text at once. Typed letter by letter, PACT completes the box after the first letter with the first name of its list and the rest
  // is added to that: "Anada Dairy" became "Aakriti Packagingnada Dairy" and was not found (31 Dec 2026, bill 125751, six times).
  const enterText = async (el, text) => {
    const k = String(text).slice(-1);
    el.focus(); el.click(); setVal(el, '');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    setVal(el, String(text));
    el.dispatchEvent(new KeyboardEvent('keyup', { key: k, bubbles: true }));
    await sleep(35);
  };
  // PACT's own voucher number has STI- in front; for some logins its form shows only "26-27/".
  const fullNo = (no) => { const s = String(no || '').trim(); return /^\d{2}-\d{2}\/\d+$/.test(s) ? 'STI-' + s : s; };
  const setDate = async (el, dmy) => {
    el.focus(); el.click(); setVal(el, dmy);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    key(el, 'Enter');
    el.dispatchEvent(new Event('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await sleep(300);
    if (el.value !== dmy) fail(`date box ${el.id || ''} shows "${el.value}" instead of ${dmy}`);
  };
  const modals = () => [...document.querySelectorAll('modal-container')].filter(vis);
  const errorBox = () => modals().find((m) => /^\s*(Error!|Warning)/i.test(m.innerText || '') || /error/i.test((m.querySelector('h4,.modal-title,.modal-header') || {}).innerText || ''));
  const checkError = () => { const m = errorBox(); if (m) fail('PACT says: ' + (m.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300)); };
  const pickSuggestion = async (wanted, { timeout = 10000 } = {}) => {
    const w = norm(wanted);
    return until(() => {
      const opts = [...document.querySelectorAll('.suggestions__list-name')].filter(vis);
      const hit = opts.find((e) => norm(e.innerText) === w);
      if (hit) { hit.click(); return hit.innerText.trim(); }
      return null;
    }, { timeout, what: `"${wanted}" in PACT's list` });
  };
  const pane = () => {
    // the Stock Inward page currently in front (its supplier box is visible)
    const s = [...document.querySelectorAll('input[id="100"]')].find(vis);
    return s ? s.closest('.tab-pane') || document : null;
  };
  const q = (sel) => { const p = pane() || document; return [...p.querySelectorAll(sel)].find(vis) || null; };
  const grid = () => { const p = pane() || document; return [...p.querySelectorAll('.slick-viewport')].find(vis) || null; };
  const rowEls = () => { const g = grid(); return g ? [...g.querySelectorAll('.slick-row')].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)) : []; };
  // PACT draws only the rows near the screen and draws them anew while lines are added. A row is therefore known by its place in the
  // grid (top / height), never by counting the drawn ones, and a cell is looked up again every time it is needed: kept from before, it
  // can be one PACT has already thrown away (2027-01-01: every bill stopped at its 8th line, "timed out waiting for ... product box",
  // while PACT had that box open).
  const rowH = () => { const e = rowEls()[0]; return (e && e.offsetHeight) || 28; };
  const rowNow = (r) => { const h = rowH(); return rowEls().find((e) => Math.round(parseFloat(e.style.top) / h) === r) || null; };
  const cell = (r, c) => { const row = rowNow(r); return row ? row.querySelector('.slick-cell.l' + c) : null; };
  // Brings a line of the grid onto the screen. false: the grid has no such line.
  const showRow = async (r) => {
    for (let i = 0; i < 20; i++) {
      const g = grid(); if (!g) return false;
      const h = rowH(), top = r * h;
      if (rowNow(r) && top >= g.scrollTop - 1 && top + h <= g.scrollTop + g.clientHeight + 1) return true;
      const to = Math.max(0, top < g.scrollTop ? top : top + 2 * h - g.clientHeight), was = g.scrollTop;
      if (Math.abs(to - was) >= 1) { g.scrollTop = to; g.dispatchEvent(new Event('scroll')); }
      await sleep(80);
      if (rowNow(r) && Math.abs(g.scrollTop - was) < 1) return true;   // as far as the grid goes
    }
    return !!rowNow(r);
  };
  const cellText = (r, c) => { const x = cell(r, c); if (!x) return ''; const ed = x.querySelector('input,select'); return (x.innerText || '').trim() || (ed ? String(ed.value || '').trim() : ''); };
  const clickCell = async (r, c) => {
    await showRow(r);
    let x = await until(() => cell(r, c), { timeout: 5000, what: `grid row ${r + 1}` });
    x.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await sleep(0);
    x = cell(r, c) || x;   // the scrolling may have drawn it anew
    for (const t of ['mousedown', 'mouseup', 'click']) x.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
  };
  // The box PACT opens in a cell. Waits for it to be there and to stay there; when it does not come, the cell is pressed again.
  // Only opens a box: nothing is typed here, so pressing twice cannot double anything.
  const openEditor = async (r, c, kind, what) => {
    const now = () => { const x = cell(r, c); return x && x.querySelector(kind); };
    const steady = async (ms) => {
      let last = null, since = 0;
      // At least 8 looks: in a Chrome tab nobody is looking at, one short wait takes a second or more.
      for (let n = 0, end = Date.now() + ms; n < 8 || Date.now() < end; n++) {
        const e = now();
        if (!e) last = null;
        else if (e !== last) { last = e; since = Date.now(); }
        else if (Date.now() - since >= 150) return e;
        await sleep(50);
      }
      return null;
    };
    for (let t = 0; t < 4; t++) {
      checkError();
      if (t) step(`${what} did not open, pressing it again`);
      await clickCell(r, c);
      const e = await steady(t ? 4000 : 2500);
      if (e) return e;
    }
    fail(`timed out waiting for ${what}`);
  };
  // Packing (owner 2027-01-01): 15 PrintUnitsLevel, 16 Packing Units, 17 PackingSize, 18 Barcode Net Weight. PACT draws only the columns
  // near the screen: in a narrow window they are brought in first, and the grid goes back to its first column after.
  const showCol = async (r, c) => { await showRow(r); if (!cell(r, c)) await firstCol(); const g = grid(); for (let i = 0; i < 20 && g && !cell(r, c); i++) { g.scrollLeft += 250; g.dispatchEvent(new Event('scroll')); await sleep(120); } return cell(r, c); };
  const firstCol = async () => { const g = grid(); if (g && g.scrollLeft) { g.scrollLeft = 0; g.dispatchEvent(new Event('scroll')); await sleep(200); } };
  const packText = (r) => `${cellText(r, 15)} ${cellText(r, 16)} ${num(cellText(r, 17))}`;
  const packIs = (r, p) => cellText(r, 15) === p.level && norm(cellText(r, 16)) === norm(p.unit) && Math.abs(num(cellText(r, 17)) - Number(p.size)) < 0.005;
  // The packing size changed in the dashboard, for this line of this voucher only. PACT works out the net weight and the number of labels
  // from it by its own formulas; quantity, rate and amount must stay as they were.
  const setPacking = async (r, p, tag) => {
    const money = async () => { const v = []; for (const c of [8, 9, 19, 20]) { await showCol(r, c); v.push(num(cellText(r, c))); } return v.join(' / '); };
    const packCols = async () => { for (const c of [15, 17]) await showCol(r, c); };
    const before = await money(); await packCols(); const was = packText(r);
    step(`${tag}: packing ${p.level} ${p.unit} ${p.size}`);
    if (cellText(r, 15) !== p.level) {
      const sel = await openEditor(r, 15, 'select', `${tag} packing level list`);
      if (![...sel.options].some((o) => o.value === p.level)) fail(`${tag}: packing level ${p.level} is not offered by PACT`);
      sel.value = p.level; sel.dispatchEvent(new Event('change', { bubbles: true })); sel.dispatchEvent(new Event('input', { bubbles: true }));
      key(sel, 'Enter');
      await until(() => cellText(r, 15) === p.level && norm(cellText(r, 16)) === norm(p.unit), { timeout: 5000, what: `${tag} packing unit ${p.unit}` });
    }
    // Typed also when it stands there already: PACT works out the net weight only when the size is entered.
    const se = await openEditor(r, 17, 'input', `${tag} PackingSize box`);
    setVal(se, String(p.size)); se.dispatchEvent(new Event('change', { bubbles: true })); key(se, 'Enter');
    await packCols();
    await until(() => { checkError(); return packIs(r, p); }, { timeout: 5000, what: `${tag} PackingSize ${p.size}` });
    await sleep(300);
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.slick-cell')) { key(document.activeElement, 'Escape'); await sleep(200); }
    await packCols();
    if (!packIs(r, p)) fail(`${tag}: PackingSize shows "${packText(r)}", expected ${p.level} ${p.unit} ${p.size}`);
    const now = packText(r); await showCol(r, 18); step(`${tag}: packing size ${was} -> ${now}, net weight ${cellText(r, 18)}`);
    const after = await money();
    if (after !== before) fail(`${tag}: PACT changed the quantity or amount with the packing size (${before} became ${after})`);
    await firstCol();
  };
  const titleText = () => { const h = [...document.querySelectorAll('h1,h2,.page-title,.pageTitle')].find((e) => vis(e) && /Stock Inward/i.test(e.innerText)); return h ? h.innerText.replace(/\s+/g, ' ').trim() : ''; };

  // PACT labels (owner 2026-12-18): on the SAVED voucher go to Actions > Barcode, choose the Print Layout
  // (the one picked in the web app: job.labelLayout, e.g. "Internal Label") and press OK. PACT then makes
  // the label PDF and opens it in a window (SessionManager.printTab -> window.open). That window.open is
  // caught here and the PDF address is handed back (labelUrl): the web app opens it for printing.
  let labelUrl = '';
  // Opens a saved voucher and makes sure it is the right one. Before a label print, and after a posting as the proof that PACT has it.
  const openVoucher = async (digits, expect, say) => {
    const no = await until(() => q('#TxtVoucherNo'), { timeout: 15000, what: 'the Doc No box' });
    step(say);
    no.focus(); setVal(no, String(digits)); no.dispatchEvent(new Event('change', { bubbles: true })); key(no, 'Enter');
    // The voucher must really be on screen before Barcode is pressed (owner 2026-12-18: a print must never
    // come from whatever was open before): the Doc No box shows this number, the grid has this voucher's
    // product, and the bill number / supplier match when the web app knows them.
    const gridCodes = () => [...document.querySelectorAll('.slick-cell')].filter(vis).map((c) => (c.textContent || '').trim().toUpperCase());
    await until(() => {
      checkError();
      if ((q('#TxtVoucherNo') || {}).value !== String(digits)) return false;
      const g = grid(); if (g && g.scrollTop > 0) { g.scrollTop = 0; g.dispatchEvent(new Event('scroll')); }   // the first line is looked for below
      const bn = q('#BillNo'), sup = q('input[id="100"]');
      if (!sup || !sup.value.trim()) return false;                       // a new, empty form has no supplier
      if (expect.billNo && !(bn && norm(bn.value) === norm(expect.billNo))) return false;
      if (expect.supplier && norm(sup.value) !== norm(expect.supplier)) return false;
      if (expect.firstCode && !gridCodes().includes(String(expect.firstCode).toUpperCase())) return false;
      return true;
    }, { timeout: 25000, what: `voucher ${digits} to load${expect.supplier ? ' for ' + expect.supplier : ''}` });
    if (expect.supplierCode) await until(() => (q('#dcAlpha13') || {}).value === String(expect.supplierCode), { timeout: 8000, what: 'the supplier of that voucher' });
    await sleep(800);
  };
  const printLabelsFor = async (digits, expect, isOpen) => {
    const layout = String(job.labelLayout || '').trim();
    if (!layout) fail('no label layout chosen in the web app');
    if (!isOpen) await openVoucher(digits, expect, `Labels: opening voucher ${digits}`);
    const barcodeBtn = () => [...document.querySelectorAll('span.rightbtnDoc')].find((e) => vis(e) && /^\s*Barcode\s*$/i.test(e.textContent || ''));
    if (!barcodeBtn()) {
      const a = [...document.querySelectorAll('a.nav-link span')].find((e) => vis(e) && /^\s*Actions\s*$/i.test(e.textContent || ''));
      if (!a) fail('the Actions panel was not found on the voucher');
      a.click();
    }
    const bb = await until(barcodeBtn, { timeout: 8000, what: 'Barcode in the Actions panel' });
    step('Labels: Actions > Barcode');
    const opened = [];
    const realOpen = window.open;
    window.open = function (u) { opened.push(String(u || '')); return null; };
    try {
      bb.click();
      const box = await until(() => { checkError(); return [...document.querySelectorAll('.master-screen')].find((x) => vis(x) && /Print Layout/i.test(x.innerText || '') && x.querySelector('select')); }, { timeout: 10000, what: 'the Print Layout box' })
        .catch((e) => { if (opened.length) return null; throw e; });   // only one layout defined: PACT prints at once, no box
      if (box) {
        const sel = box.querySelector('select');
        const opt = [...sel.options].find((o) => norm(o.text) === norm(layout));
        if (!opt) { const c = [...box.querySelectorAll('button')].find((x) => /cancel/i.test(x.innerText)); if (c) c.click(); fail(`PACT has no print layout "${layout}" (it has: ${[...sel.options].map((o) => o.text.trim()).join(', ')})`); }
        sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(400);
        step(`Labels: layout ${opt.text.trim()}, OK`);
        [...box.querySelectorAll('button')].find((x) => /^\s*OK\s*$/i.test(x.innerText)).click();
      }
      await until(() => { const err = errorBox(); if (err) fail('PACT stopped the label print: ' + (err.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200)); return opened.some((u) => /Attachments\//i.test(u)); }, { timeout: 180000, every: 400, what: 'PACT to make the labels' });
    } finally { window.open = realOpen; }
    labelUrl = opened.find((u) => /Attachments\//i.test(u));
    step(`Labels: ready for voucher ${digits}`);
    return 'printed';
  };

  try {
    // A dashboard page opened before 29 Dec 2026 still waits for a person to press Save (waitSave). An open page keeps its old code until
    // it is refreshed, so such a page does not post any more: it says why and refreshes itself. Nothing has been touched in PACT yet.
    if (job.waitSave) {
      try { if (window.parent !== window) window.parent.setTimeout('location.reload()', 7000); } catch (e) { /* the person refreshes */ }
      fail('this page was open since before the last update. It refreshes by itself now: open the bill again and press Confirm & Post in PACT');
    }
    // ---------- 0. signed in? ----------
    if (/#\/login/i.test(location.hash) || [...document.querySelectorAll('#txtPassword')].some(vis)) fail('LOGIN_REQUIRED');
    checkError();
    if (modals().length) fail('a PACT window is already open on this tab: ' + (modals()[0].innerText || '').replace(/\s+/g, ' ').slice(0, 120) + ' — close it and try again');

    // ---------- 1. open a fresh Stock Inward ----------
    const siTab = () => [...document.querySelectorAll('.PACTTabItemTitle')].find((e) => vis(e) && norm(e.innerText) === 'stock inward');
    if (siTab()) {
      // A Stock Inward tab is already open in PACT. Close it only if it is empty;
      // an unfinished entry is left for a person to look at.
      siTab().click(); await sleep(800);
      if ((q('input[id="100"]') || {}).value || cellText(0, 2)) fail('PACT already has an unfinished Stock Inward open. Finish or close it in PACT (without saving), then try again');
      const x = siTab().closest('li').querySelector('.tabclose'); if (x) { x.click(); await sleep(800); }
    }
    step('Opening Flows > Stock Inward');
    const flowsTab = [...document.querySelectorAll('.PACTTabItemTitle')].find((e) => vis(e) && norm(e.innerText) === 'flows');
    if (flowsTab) { flowsTab.click(); await sleep(500); }
    const link = await until(() => [...document.querySelectorAll('a')].find((a) => vis(a) && norm(a.innerText) === 'stock inward'), { timeout: 15000, what: 'the Stock Inward link on Flows' });
    link.click();
    // Voucher prefix / location box (seen on some logins): pick Factory.
    await sleep(1200);
    const vp = modals().find((m) => /prefix|location/i.test(m.innerText || ''));
    if (vp) {
      step('Choosing location Factory');
      const btn = vp.querySelector('.List__button'); if (btn) { btn.click(); await sleep(500); }
      const opt = [...document.querySelectorAll('.suggestions__list-name, li, span, div')].find((e) => vis(e) && norm(e.innerText) === norm(bill.company || 'Factory'));
      if (!opt) fail('location "Factory" not found in the voucher prefix box');
      opt.click(); await sleep(400);
      const ok = [...vp.querySelectorAll('button')].find((b) => /^\s*ok\s*$/i.test(b.innerText)); if (ok) ok.click();
      await until(() => !modals().includes(vp), { timeout: 8000, what: 'the prefix box to close' });
    }
    await until(() => q('input[id="100"]') && q('#TxtVoucherNo'), { timeout: 15000, what: 'the Stock Inward form' });
    checkError();
    if (q('input[id="100"]').value.trim() || cellText(0, 2)) {
      fail('the Stock Inward form already has data in it (an unfinished entry). Close that Stock Inward tab in PACT without saving, then try again');
    }
    const prefixSel = q('select');
    const docNo = fullNo((prefixSel ? (prefixSel.selectedOptions[0] || {}).text || '' : '') + (q('#TxtVoucherNo').value || ''));
    step(`Form open (next doc no ${docNo})`, { docNo });
    if (job.mode === 'labels') {
      // reprint request: only load the saved voucher and press Save & Barcode
      const digits = String(job.docNo || '').replace(/^.*\//, '');
      if (!/^\d+$/.test(digits)) fail('no PACT voucher number for the labels');
      const labels = await printLabelsFor(digits, { billNo: bill.billNo, supplier: bill.supplier, supplierCode: bill.supplierCode, firstCode: (bill.items && bill.items[0] && bill.items[0].code) || '' });
      try { if (!modals().length && siTab()) { const x = siTab().closest('li').querySelector('.tabclose'); if (x) x.click(); } } catch (e) { /* leave it open */ }
      return { ok: true, labelsOnly: true, labels, labelUrl, docNo: job.docNo, log };
    }

    // ---------- 2. header ----------
    step(`Supplier: ${bill.supplier}`);
    {
      // Up to three times: PACT's list sometimes does not answer. Nothing is on the form yet, so nothing can double.
      let picked = '', listed = [], shown = '';
      for (let t = 0; t < 3 && !picked; t++) {
        if (t) step(`Supplier: ${bill.supplier} (PACT's list did not answer, trying again)`);
        await enterText(q('input[id="100"]'), bill.supplier);
        try { picked = await pickSuggestion(bill.supplier, { timeout: 7000 }); }
        catch (e) {
          checkError();
          listed = [...document.querySelectorAll('.suggestions__list-name')].filter(vis).map((x) => (x.innerText || '').trim()).filter((x) => x && !/^\d+$/.test(x));
          shown = (q('input[id="100"]') || {}).value || '';
        }
      }
      if (!picked) {
        fail(norm(shown) !== norm(bill.supplier) ? `PACT's supplier box shows "${shown}" instead of "${bill.supplier}"`
          : listed.length ? `PACT's supplier list has no "${bill.supplier}". It offers: ${listed.slice(0, 4).join(', ')}. Pick that name in Party name`
          : `PACT's supplier list gave nothing for "${bill.supplier}" (tried 3 times). Check that this supplier is open in PACT for this login, or pick its PACT name in Party name`);
      }
    }
    if (bill.supplierCode) {
      await until(() => (q('#dcAlpha13') || {}).value === String(bill.supplierCode), { timeout: 6000, what: `supplier code ${bill.supplierCode}` });
    } else {
      await until(() => norm(q('input[id="100"]').value) === norm(bill.supplier), { timeout: 4000, what: 'the supplier to be set' });
    }
    const billNoEl = q('#BillNo');
    await typeInto(billNoEl, bill.billNo);
    billNoEl.dispatchEvent(new Event('change', { bubbles: true })); billNoEl.blur();
    if (billNoEl.value !== String(bill.billNo)) fail(`Bill No shows "${billNoEl.value}"`);
    await setDate(q('#BillDate'), bill.billDate);
    if (bill.narration && q('#CommonNarration')) {
      const n = q('#CommonNarration'); setVal(n, bill.narration); n.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const del = q('#dcAlpha10');
    if (del) await setDate(del, bill.deliveryDate || bill.billDate);
    checkError();
    step(`Header done (bill ${bill.billNo}, ${bill.billDate})`);

    // ---------- 3. product lines ----------
    const items = bill.items || [];
    const batches = [];   // per line: PACT batch number + dates, for the stickers
    for (let r = 0; r < items.length; r++) {
      const it = items[r];
      const tag = `line ${r + 1} ${it.code}`;
      step(`${tag}: product`);
      let ed = await openEditor(r, 2, 'input', `${tag} product box`);
      await typeInto(ed, it.code);
      // PACT's list sometimes does not answer the typing (2026-12-25: line 3 of a bill stopped there, and went through on
      // the next run). The code is typed once more before giving up; nothing is on the line yet, so nothing can double.
      try { await pickSuggestion(it.code, { timeout: 5000 }); }
      catch (e) {
        checkError();
        if (cellText(r, 4)) throw e;
        step(`${tag}: PACT's list did not open, typing the code again`);
        const again = await openEditor(r, 2, 'input', `${tag} product box`);
        await enterText(again, it.code);
        await pickSuggestion(it.code);
        ed = again;
      }
      key(ed, 'Enter');
      await until(() => cellText(r, 4), { timeout: 10000, what: `${tag} product name to load` });
      const pname = cellText(r, 4);
      if (it.name && norm(pname) !== norm(it.name)) fail(`${tag}: PACT loaded "${pname}", expected "${it.name}"`);
      if (document.activeElement) key(document.activeElement, 'Escape');
      await sleep(250);

      step(`${tag}: unit level ${it.unitLevel}`);
      const sel = await openEditor(r, 6, 'select', `${tag} unit level list`);
      if (![...sel.options].some((o) => o.value === it.unitLevel)) fail(`${tag}: unit level ${it.unitLevel} is not offered (has ${[...sel.options].map((o) => o.value).join(', ')})`);
      sel.value = it.unitLevel; sel.dispatchEvent(new Event('change', { bubbles: true })); sel.dispatchEvent(new Event('input', { bubbles: true }));
      key(sel, 'Enter');
      await until(() => cellText(r, 6) === it.unitLevel && (!it.unit || norm(cellText(r, 7)) === norm(it.unit)), { timeout: 5000, what: 'x' }).catch(() => {});
      await sleep(150);
      if (cellText(r, 6) !== it.unitLevel) fail(`${tag}: unit level shows "${cellText(r, 6)}"`);
      if (it.unit && norm(cellText(r, 7)) !== norm(it.unit)) fail(`${tag}: PACT unit is "${cellText(r, 7)}", expected "${it.unit}"`);

      step(`${tag}: quantity ${it.qty} ${cellText(r, 7)}`);
      let qe = (cell(r, 8) || document.createElement('i')).querySelector('input');
      if (!qe || document.activeElement !== qe) qe = await openEditor(r, 8, 'input', `${tag} quantity box`);
      await typeInto(qe, String(it.qty));
      key(qe, 'Enter');
      await until(() => Math.abs(num(cellText(r, 8)) - Number(it.qty)) < 1e-6, { timeout: 5000, what: `${tag} quantity ${it.qty}` });
      if (it.baseQty != null) await until(() => Math.abs(num(cellText(r, 9)) - Number(it.baseQty)) < 1e-6, { timeout: 5000, what: `${tag} base qty ${it.baseQty}` });

      step(`${tag}: batch`);
      // Enter on Base Qty opens PACT's "Generate Batch Numbers" box.
      let be = (cell(r, 9) || document.createElement('i')).querySelector('input');
      if (!be) be = await openEditor(r, 9, 'input', `${tag} base qty box`);
      key(be, 'Enter');
      const dlg = await until(() => modals().find((m) => /Generate Batch Numbers/i.test(m.innerText || '')), { timeout: 8000, what: `${tag} batch box` });
      const mfg = dlg.querySelector('#MfgDate');
      await setDate(mfg, it.mfgDate);
      const exp = dlg.querySelector('#ExpiryDate');
      if (it.expDate) await setDate(exp, it.expDate);
      await until(() => exp.value, { timeout: 5000, what: `${tag} expiry date` });
      const qty = dlg.querySelector('#QTY');
      const want = it.baseQty != null ? Number(it.baseQty) : num(cellText(r, 9));
      if (Math.abs(num(qty.value) - want) > 1e-6) { setVal(qty, String(want)); qty.dispatchEvent(new Event('change', { bubbles: true })); }
      const batchNo = (([...dlg.querySelectorAll('input')].find((x) => vis(x) && x.id !== 'MfgDate') || {}).value || '').trim();
      step(`${tag}: batch ${batchNo || '(auto)'} mfg ${mfg.value} exp ${exp.value} qty ${qty.value}`);
      if (dryRun) {
        const close = [...dlg.querySelectorAll('button')].find((b) => /close/i.test(b.innerText));
        if (close) close.click();
        await sleep(600);
        if (it.pack) await setPacking(r, it.pack, tag);
        continue;
      }
      const footer = () => { const m = (dlg.innerText || '').match(/Added:[^\n]*?([\d.,]+)\s*of\s*([\d.,]+)/i); return m ? { added: num(m[1]), total: num(m[2]) } : null; };
      const sa = [...dlg.querySelectorAll('span, button')].find((e) => vis(e) && norm(e.innerText) === 'save & add');
      if (!sa) fail(`${tag}: "Save & Add" not found in the batch box`);
      sa.click();
      // PACT lists the new batch in the box's own grid (Batch Number, dates, Quantity). On the live
      // screen the "Added: x of y" footer stays at 0 even when the batch row is there with the full
      // quantity (seen 16 Dec 2026, STI-26-27/2851), so the grid row is the proof; the footer also counts.
      const batchRows = () => [...dlg.querySelectorAll('.slick-row')].map((row) => [...row.querySelectorAll('.slick-cell')].map((c) => (c.innerText || '').trim())).filter((c) => c[1]);
      const addedQty = () => batchRows().reduce((t, c) => t + (num(c[4]) || 0), 0);
      await until(() => { checkError(); const f = footer(); return Math.abs(addedQty() - want) < 1e-6 || (f && f.total > 0 && Math.abs(f.added - f.total) < 1e-6); }, { timeout: 12000, what: `${tag} batch quantity to be fully added` });
      const made = batchRows().map((c) => `${c[1]} mfg ${c[2]} exp ${c[3]} qty ${c[4]}`).join('; ');
      const save = [...dlg.querySelectorAll('button')].find((b) => vis(b) && norm(b.innerText) === 'save');
      if (!save) fail(`${tag}: batch box Save button not found`);
      save.click();
      await until(() => { checkError(); return !modals().includes(dlg); }, { timeout: 10000, what: `${tag} batch box to close` });
      const lineBatch = await until(() => cellText(r, 12), { timeout: 6000, what: `${tag} batch number on the line` });
      if (cellText(r, 13) !== it.mfgDate) fail(`${tag}: Mfg Date on the line shows "${cellText(r, 13)}", expected ${it.mfgDate}`);
      if (it.expDate && cellText(r, 14) !== it.expDate) fail(`${tag}: Exp Date on the line shows "${cellText(r, 14)}", expected ${it.expDate}`);
      if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.slick-cell')) { key(document.activeElement, 'Escape'); await sleep(200); }
      batches.push({ line: r + 1, code: it.code, name: cellText(r, 4), batch: lineBatch, mfg: cellText(r, 13), exp: cellText(r, 14), qty: num(cellText(r, 8)), unit: cellText(r, 7), baseQty: num(cellText(r, 9)), baseUnit: cellText(r, 10) });
      step(`${tag}: batch saved ${lineBatch} (mfg ${cellText(r, 13)}, exp ${cellText(r, 14)})`, { batch: made });
      if (it.pack) await setPacking(r, it.pack, tag);
    }

    // ---------- 4. check every line before Post ----------
    const summary = [];
    for (let r = 0; r < items.length; r++) {
      const it = items[r];
      await showRow(r);
      if (cellText(r, 2).toUpperCase() !== String(it.code).toUpperCase()) fail(`line ${r + 1}: code shows "${cellText(r, 2)}"`);
      if (Math.abs(num(cellText(r, 8)) - Number(it.qty)) > 1e-6) fail(`line ${r + 1}: quantity shows "${cellText(r, 8)}"`);
      summary.push(`${cellText(r, 2)} ${cellText(r, 4)} ${cellText(r, 8)} ${cellText(r, 7)}`);
    }
    // Nothing PACT did for a later line may have put its own packing size back.
    const packed = items.map((it, r) => [it, r]).filter(([it]) => it.pack);
    for (const [it, r] of packed) { await showCol(r, 15); await showCol(r, 17); if (!packIs(r, it.pack)) fail(`line ${r + 1}: PackingSize shows "${packText(r)}", expected ${it.pack.level} ${it.pack.unit} ${it.pack.size}`); }
    if (packed.length) await firstCol();
    await showRow(items.length);
    if (cellText(items.length, 2)) fail(`the grid has an extra line ${items.length + 1} (${cellText(items.length, 2)})`);
    await showRow(0);
    if (dryRun) {
      step('Dry run finished: everything filled, nothing saved, Post not pressed', { done: true });
      return { ok: true, dryRun: true, posted: false, docNo, summary, log };
    }

    if (job.stopBeforePost) {
      step('Filled and batch saved; stopped before Post as asked', { done: true });
      return { ok: true, posted: false, stoppedBeforePost: true, docNo, summary, log };
    }

    // ---------- 5. Post (once) ----------
    step(`Posting ${docNo}`);
    // Owner 2026-12-16: use "Save & Barcode" (in PACT web it saves and posts exactly like Post:
    // STI-26-27/2860 was saved this way). Post only if that button is not on the screen.
    const postBtn = [...document.querySelectorAll('button')].find((b) => vis(b) && (b.title === 'Post' || /^\s*Post\s*$/.test(b.innerText)));
    if (!postBtn) fail('Post button not found');
    // Everything on the form was checked above. The dashboard now looks once more by itself that nobody else has posted this bill and
    // marks it as being saved (autoSave: no person is asked, owner 2026-12-29). A stop from it closes this PACT, so nothing is saved.
    const SAVING = 'Saving automatically. No action needed.';
    if (job.autoSave) {
      window.__sukhnaGo = false;
      step(SAVING, { lastCheck: true, lines: summary });
      await until(() => window.__sukhnaGo === true, { timeout: 90000, every: 100, what: 'the last check of the dashboard (nothing posted)' });
      checkError();
    }
    // PACT says why it refuses in a bar on the tab (.lblDispMsg) that is gone after 5 s (2026-12-24: a bill was
    // refused and nobody saw the reason). Every text in it since the press is kept here.
    const bar = () => [...document.querySelectorAll('.lblDispMsg')].filter(vis).map((e) => (e.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ');
    for (let i = 0; i < 30 && bar(); i++) await sleep(200);   // an older message must not be taken for the answer
    const barSaid = [];
    let early = [];   // said before the save went out: only a warning, PACT saved anyway
    const hearBar = () => { const t = bar(); if (t && !barSaid.includes(t) && !early.includes(t)) barSaid.push(t); };
    const refusal = () => barSaid.filter((t) => !/^\W*(saving|loading|please wait|saved|success)/i.test(t)).join(' | ').slice(0, 300);
    step(SAVING);
    saving = true;
    // PACT confirms with a short banner "Saved as STI-26-27/2851 [Posted]" and then clears the
    // form for the next entry. The banner is gone in a few seconds, so watch for it from before the click.
    // The number shown on the open form is only PACT's NEXT number: if someone else posts first, this
    // entry gets a later one (seen live 16 Dec 2026: form said 2852, PACT saved it as STI-26-27/2853).
    // So the real number is taken from PACT's own answer: the banner, or the reply to the save call.
    const voucherNoBefore = (q('#TxtVoucherNo') || {}).value || '';
    let banner = '';
    let savedNo = '';
    const NO_RE = /STI-\d{2}-\d{2}\/\d+/i;
    const seen = (txt) => {
      const m = String(txt || '').match(/Saved as\s+(\S+)\s*\[\s*Posted\s*\]/i);
      if (m) { if (!banner) { banner = m[0].replace(/\s+/g, ' ').trim(); savedNo = fullNo(m[1]); } }   // the banner is PACT's own word: it wins over the reply sniff
    };
    const mo = new MutationObserver((muts) => { for (const mu of muts) { const t = mu.target; seen(t && t.nodeType === 3 ? t.nodeValue : ''); mu.addedNodes && mu.addedNodes.forEach((n) => seen(n.textContent)); } hearBar(); });
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    const xhrSend = XMLHttpRequest.prototype.send;
    const xhrOpen = XMLHttpRequest.prototype.open;
    let saveStarted = false;
    let saveReply = 0;     // when PACT's server answered the save
    let replyBad = '';     // the save call itself failed (no answer, 500 ...): the bill may still be in
    let pending = 0;       // calls PACT is still waiting for (its own checks before the save)
    XMLHttpRequest.prototype.open = function (m, u, ...rest) { try { this.__siUrl = String(u || ''); } catch (e) { /* ignore */ } return xhrOpen.call(this, m, u, ...rest); };
    XMLHttpRequest.prototype.send = function (...args) {
      const isSave = /\/(Set\w*(Document|InvDoc)|PostInventoryDocument|PostVoucherSave)/i.test(this.__siUrl || '') && !/_Validate/i.test(this.__siUrl || '');
      if (isSave && !saveStarted) { saveStarted = true; hearBar(); early = barSaid.splice(0); }
      pending++;
      try { this.addEventListener('loadend', () => { pending--; if (isSave) { saveReply = Date.now(); if (this.status < 200 || this.status >= 300) replyBad = this.status ? `PACT's server answered ${this.status}` : "PACT's server did not answer"; } }); } catch (e) { pending--; }
      try { this.addEventListener('load', () => { try { if (!savedNo && typeof this.responseText === 'string' && this.responseText.length < 200000) { const m = this.responseText.match(NO_RE); if (m) savedNo = m[0]; } } catch (e) { /* not text */ } }); } catch (e) { /* ignore */ }
      return xhrSend.apply(this, args);
    };
    const unhook = () => { window.__sukhnaUnhook = null; mo.disconnect(); if (XMLHttpRequest.prototype.send !== xhrSend) XMLHttpRequest.prototype.send = xhrSend; XMLHttpRequest.prototype.open = xhrOpen; };
    window.__sukhnaUnhook = unhook;
    // Owner 2026-12-18: Ctrl+S is PACT's shortcut to save the document. Press it first; if PACT has not
    // started saving within 3 s (the shortcut did not take), press the Post button instead. Never both.
    {
      // PACT listens for Ctrl+S on the voucher form only, so the key must be pressed inside it.
      const no = q('#TxtVoucherNo');
      const tgt = vis(no) ? no : postBtn;
      for (const t of ['keydown', 'keyup']) tgt.dispatchEvent(new KeyboardEvent(t, { key: 's', code: 'KeyS', keyCode: 83, which: 83, ctrlKey: true, bubbles: true, cancelable: true }));
      // 3 s; longer (to 20 s) while PACT is still busy with its own checks. If it refused, Post is not pressed as well.
      for (let i = 0; i < (pending > 0 ? 100 : 15) && !saveStarted && !banner && !modals().length && !refusal(); i++) await sleep(200);
      if (!saveStarted && !banner && !modals().length && !refusal()) { step(SAVING, { by: 'Post button' }); postBtn.click(); } else step(saveStarted || banner ? SAVING : 'PACT is showing a message');
    }
    // Any other message PACT puts up instead of saving (6 s, no save started) is reported in its own words.
    let boxSince = 0, barSince = 0, idleSince = 0;
    const words = () => [...modals(), ...[...document.querySelectorAll('.toast-message, .toast-error, .toast-title, .alert-danger')].filter(vis)].map((e) => (e.innerText || '').replace(/\s+/g, ' ').trim()).concat(barSaid).filter(Boolean).join(' | ').slice(0, 300);
    const result = await until(async () => {
      if (!banner) { const live = [...document.querySelectorAll('body *')].find((e) => e.children.length === 0 && /Saved as/i.test(e.textContent || '')); if (live) seen(live.textContent); }
      if (banner) return { posted: true, title: banner };
      const sup = q('input[id="100"]');
      if (sup && !sup.value.trim() && !cellText(0, 2) && ((q('#TxtVoucherNo') || {}).value || '') !== voucherNoBefore) return { posted: true, title: 'PACT cleared the form and moved to the next doc no' };
      const err = errorBox();
      if (err) return { err: (err.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300) };
      // a "do you want to post" question: answer Yes / Ok once
      const ask = modals().find((m) => /\?/.test(m.innerText || '') && [...m.querySelectorAll('button')].some((b) => /^(yes|ok)$/i.test(b.innerText.trim())));
      if (ask && !ask.__answered) { ask.__answered = true; [...ask.querySelectorAll('button')].find((b) => /^(yes|ok)$/i.test(b.innerText.trim())).click(); return null; }
      if (saveStarted || !modals().length) boxSince = 0;
      else if (!boxSince) boxSince = Date.now();
      else if (Date.now() - boxSince > 6000) return { stuck: words() };
      // PACT's bar: refused before sending (nothing sent for 3 s after it), or refused by PACT's server (its reply came).
      hearBar();
      if (refusal() && !modals().length && (saveStarted ? saveReply : pending <= 0)) {
        if (!barSince) barSince = Date.now();
        else if (Date.now() - barSince > 3000) return { refused: refusal() };
      } else barSince = 0;
      // Both ways of saving were pressed and PACT has sent nothing and asked nothing for 15 s: it is not going to.
      if (saveStarted || pending > 0 || modals().length) idleSince = 0;
      else if (!idleSince) idleSince = Date.now();
      else if (Date.now() - idleSince > 15000) fail('PACT is not saving');
      const t = titleText();
      if (/posted/i.test(t)) return { posted: true, title: t };
      const toast = [...document.querySelectorAll('.toast-message, .toast-success, .toast-title')].filter(vis).map((e) => e.innerText.trim()).join(' ');
      if (/saved|posted|success/i.test(toast) && !/draft/i.test(t)) return { posted: true, title: t, toast };
      return null;
    }, { timeout: 45000, every: 400, what: 'PACT to confirm the Post' }).catch((e) => {
      const w = words();
      // No save call left PACT and it is not busy: the bill cannot be in PACT.
      if (!saveStarted && pending <= 0 && !barSaid.some((x) => /saved/i.test(x))) { saving = false; fail('PACT did not start saving and nothing was sent, so this bill is not saved. ' + (w ? 'PACT shows: ' + w : postBtn.disabled ? 'Its Post button is switched off' : 'PACT gave no reason')); }
      fail(e.message + (replyBad ? '. ' + replyBad : '') + (w ? '. PACT shows: ' + w : ''));
    });
    if (result.refused) {
      // Sure that it is not in PACT unless the save call failed on the way or PACT named a voucher.
      if (!replyBad && !savedNo) saving = false;
      fail((saving ? 'PACT says: ' : 'PACT did not save this bill. PACT says: ') + result.refused + (replyBad ? ` (${replyBad})` : ''));
    }
    if (result.stuck) fail('PACT shows: ' + result.stuck);
    saving = false;
    if (result.posted && !savedNo) await sleep(1500);   // give PACT's banner / reply a moment
    unhook();
    if (result.err) fail('Post did not go through. ' + result.err);
    const expectedNo = docNo;
    // Verify (owner 2026-12-29): open the voucher again and compare bill number, supplier and product. The number PACT gave
    // first; when it gave none (or that voucher is another bill), the number the form had.
    const who = { billNo: bill.billNo, supplierCode: bill.supplierCode, firstCode: (items[0] && items[0].code) || '' };
    let verified = '', verifyWhy = '';
    await sleep(1500);
    for (const no of [...new Set(banner ? [savedNo] : [savedNo, docNo])].filter((x) => /\d+$/.test(x || ''))) {
      try { await openVoucher(no.replace(/^.*\//, ''), who, `Saved. Checking voucher ${no} in PACT`); verified = no; verifyWhy = ''; break; }
      catch (e) { verifyWhy = e && e.message ? e.message : String(e); }
    }
    // The packing sizes as PACT has saved them, read from the voucher just opened.
    let packs = '', packWrong = '';
    if (verified && packed.length) {
      const bad = [], good = [];
      for (const [it, r] of packed) {
        await showRow(r);
        const same = cellText(r, 2).toUpperCase() === String(it.code).toUpperCase();
        await showCol(r, 15); await showCol(r, 17); await until(() => packIs(r, it.pack), { timeout: 4000, what: 'x' }).catch(() => {});
        (same && packIs(r, it.pack) ? good : bad).push(`line ${r + 1} ${packText(r)}${same && packIs(r, it.pack) ? '' : ` instead of ${it.pack.level} ${it.pack.unit} ${it.pack.size}`}`);
        await firstCol();
      }
      packs = good.join(', '); packWrong = bad.join(', ');
      step(packWrong ? `PACT saved another packing size: ${packWrong}` : `Packing size in PACT: ${packs}`);
    }
    // The quantities as PACT has saved them. A cell that is not on the screen is no proof of anything: the web app then compares with PACT's own message.
    let qtys = '', qtyWrong = '';
    if (verified) {
      const bad = [], saved = []; let seen = 0;
      for (let r = 0; r < items.length; r++) {
        const it = items[r], read = () => cellText(r, 2).toUpperCase() === String(it.code).toUpperCase() && cellText(r, 8) !== '';
        await showRow(r);
        await until(() => read() && Math.abs(num(cellText(r, 8)) - Number(it.qty)) < 1e-3, { timeout: seen < r ? 300 : 4000, what: 'x' }).catch(() => {});
        saved.push([cellText(r, 2), cellText(r, 8)]);
        if (!read()) continue;
        seen++;
        if (Math.abs(num(cellText(r, 8)) - Number(it.qty)) >= 1e-3) bad.push(`line ${r + 1} ${cellText(r, 4)}: ${cellText(r, 8)} instead of ${it.qty} ${it.unit}`);
      }
      // The same lines in another order are the same voucher.
      const key = (l) => l.map(([c, q]) => `${String(c).toUpperCase()} ${Math.round(num(String(q)) * 1000) / 1000}`).sort().join('|');
      const moved = seen === items.length && key(saved) === key(items.map((it) => [it.code, it.qty]));
      qtyWrong = moved ? '' : bad.join(', '); if (!qtyWrong && seen === items.length) qtys = `${seen} line${seen > 1 ? 's' : ''}`;
      if (qtyWrong) step(`PACT saved another quantity: ${qtyWrong}`); else if (qtys) step(`Quantities in PACT checked: ${qtys}`);
    }
    const finalNo = verified || savedNo || docNo;
    const docNoConfirmed = !!verified || !!banner;
    step(docNoConfirmed ? `Posted: ${finalNo}` : `Posted. PACT did not show the number (the form said ${expectedNo} before posting; check PACT's list)`, { docNo: finalNo });
    // labels: reopen the posted voucher and press Save & Barcode (PACT prints them)
    let labels = 'not printed';
    if (job.printLabels === false) labels = 'not asked';
    else if (!docNoConfirmed) labels = 'not printed: PACT did not show the voucher number';
    else if (qtyWrong) labels = `not printed: PACT saved another quantity, correct it in voucher ${finalNo} first (${qtyWrong})`;
    else if (packWrong) labels = `not printed: PACT saved another packing size, correct it in voucher ${finalNo} first (${packWrong})`;
    else if (!verified) labels = 'not printed: ' + (verifyWhy || 'the voucher could not be opened again');
    else {
      try { labels = await printLabelsFor(String(finalNo).replace(/^.*\//, ''), who, !!verified); }
      catch (e) { labels = 'not printed: ' + (e && e.message ? e.message : String(e)); step('Labels ' + labels); }
    }
    step(`Done: ${finalNo} (labels ${labels})`, { done: true, docNo: finalNo });
    // close the posted voucher's tab so the next entry starts on a fresh form
    await sleep(1500);
    try { if (!modals().length && siTab()) { const x = siTab().closest('li').querySelector('.tabclose'); if (x) x.click(); } } catch (e) { /* leave it open */ }
    return { ok: true, posted: true, docNo: finalNo, docNoConfirmed, verified: !!verified, verifyWhy, packs, packWrong, qtys, qtyWrong, expectedNo, title: result.title, toast: result.toast || '', summary, batches, labels, labelUrl, log };
  } catch (e) {
    try { if (typeof window.__sukhnaUnhook === 'function') window.__sukhnaUnhook(); } catch (x) { /* ignore */ }
    const msg = e && e.message ? e.message : String(e);
    step('Stopped: ' + msg, { done: true, error: msg });
    return { ok: false, posted: false, unsure: saving, error: msg, log };
  }
}

// ---------------------------------------------------------------- labels for any saved voucher
// Owner 2026-12-18 (Closing Stock > Batch-wise): print PACT's labels for the voucher a batch came from:
// FG Receipt from Production (FGRN, primary FG) or Stock Secondary Packing (SSP, secondary).
// Opens that form from Flows, searches the voucher by its number, checks the product is on it, then
// Barcode (toolbar button, or Actions > Barcode) > Print Layout (the one chosen in the web app) > OK.
// PACT makes the label PDF and opens it with window.open; that address is caught and returned.
// Nothing is saved or posted.
async function sukhnaDocLabels(job) {
  const t0 = Date.now(), log = [];
  const step = (text) => { log.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${text}`); try { window.postMessage({ sukhnaPactStep: { jobId: job.jobId, text } }, '*'); } catch (e) { /* ignore */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (e) => !!e && e.getBoundingClientRect().width > 0;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const until = async (f, ms, what) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw new Error('PACT: ' + what); await sleep(300); } };
  const errBox = () => [...document.querySelectorAll('.toast-error, .alert-danger, .errormsg, .error-message')].find(vis);
  const realOpen = window.open;
  try {
    const m = /^(.*?)(\d+)\s*$/.exec(String(job.docNo || '').trim());
    if (!m) throw new Error(`bad voucher number "${job.docNo}"`);
    const digits = m[2], year = (/(\d{2}-\d{2})/.exec(m[1]) || [])[1] || '';
    const layout = String(job.labelLayout || '').trim();
    if (!layout) throw new Error('no label layout chosen in the web app');
    if (/#\/login/i.test(location.hash)) throw new Error('LOGIN_REQUIRED');
    // close other open forms so the voucher opens in a clean tab
    for (const t of [...document.querySelectorAll('.PACTTabItemTitle')].filter((x) => vis(x) && norm(x.innerText) !== 'flows')) {
      const x = t.closest('li') && t.closest('li').querySelector('.tabclose'); if (x) { x.click(); await sleep(900); }
    }
    const flows = [...document.querySelectorAll('.PACTTabItemTitle')].find((x) => norm(x.innerText) === 'flows'); if (flows) flows.click();
    step(`Opening Flows > ${job.form}`);
    const link = await until(() => [...document.querySelectorAll('.dashfavbtn a')].find((e) => norm(e.textContent) === norm(job.form)), 20000, `"${job.form}" in Flows for this user`);
    link.click();
    const no = await until(() => [...document.querySelectorAll('#TxtVoucherNo')].find(vis), 20000, `the ${job.form} form did not open`);
    await sleep(800);
    if (year) {   // a voucher of another financial year: pick that year's series next to the Doc No box
      let box = no.parentElement; let sel = null;
      for (let i = 0; i < 4 && box && !sel; i++) { sel = box.querySelector('select'); box = box.parentElement; }
      if (sel && !norm(sel.options[sel.selectedIndex] && sel.options[sel.selectedIndex].text).includes(year)) {
        const o = [...sel.options].find((x) => x.text.includes(year));
        if (o) { sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); await sleep(600); }
      }
    }
    step(`Searching voucher ${job.docNo}`);
    no.focus(); no.value = digits; no.dispatchEvent(new Event('input', { bubbles: true })); no.dispatchEvent(new Event('change', { bubbles: true }));
    for (const t of ['keydown', 'keypress', 'keyup']) no.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    const code = String(job.expectCode || '').toUpperCase();
    await until(() => {
      const e = errBox(); if (e) throw new Error('PACT: ' + norm(e.innerText).slice(0, 160));
      const cells = [...document.querySelectorAll('.slick-cell')].filter(vis).map((c) => c.textContent.trim().toUpperCase());
      return no.value === digits && cells.length && (!code || cells.includes(code));
    }, 20000, `voucher ${job.docNo} did not load${code ? ` with product ${code}` : ''}`);
    await sleep(700);
    let btn = [...document.querySelectorAll('button')].find((x) => vis(x) && /^\s*Barcode\s*$/i.test(x.innerText || ''));
    if (!btn) {
      const act = () => [...document.querySelectorAll('span.rightbtnDoc')].find((e) => vis(e) && /^\s*Barcode\s*$/i.test(e.textContent || ''));
      if (!act()) { const a = [...document.querySelectorAll('a.nav-link span')].find((e) => vis(e) && /^\s*Actions\s*$/i.test(e.textContent || '')); if (a) a.click(); }
      btn = await until(act, 8000, 'no Barcode button or Actions > Barcode on this voucher');
      step('Actions > Barcode');
    } else step('Barcode');
    const opened = [];
    window.open = function (u) { opened.push(String(u || '')); return null; };
    btn.click();
    const box = await until(() => {
      if (opened.length) return 'none';
      return [...document.querySelectorAll('.master-screen')].find((x) => vis(x) && /Print Layout/i.test(x.innerText || '') && x.querySelector('select'));
    }, 12000, 'the Print Layout box did not open');
    if (box !== 'none') {
      const sel = box.querySelector('select');
      const opt = [...sel.options].find((o) => norm(o.text) === norm(layout));
      if (!opt) {
        const c = [...box.querySelectorAll('button')].find((x) => /cancel/i.test(x.innerText)); if (c) c.click();
        throw new Error(`${job.form} has no print layout "${layout}" (it has: ${[...sel.options].map((o) => o.text.trim()).join(', ')})`);
      }
      sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(400);
      step(`Layout ${opt.text.trim()}, OK`);
      [...box.querySelectorAll('button')].find((x) => /^\s*OK\s*$/i.test(x.innerText)).click();
    }
    await until(() => { const e = errBox(); if (e) throw new Error('PACT stopped the label print: ' + norm(e.innerText).slice(0, 160)); return opened.some((u) => /Attachments\//i.test(u)); }, 180000, 'PACT did not make the labels within 3 minutes');
    const labelUrl = opened.find((u) => /Attachments\//i.test(u));
    step(`Labels ready for ${job.docNo}`);
    return { ok: true, labels: 'printed', labelUrl, docNo: job.docNo, log };
  } catch (e) {
    step('Stopped: ' + (e.message || e));
    return { ok: false, error: String(e.message || e), log };
  } finally {
    window.open = realOpen;
  }
}
