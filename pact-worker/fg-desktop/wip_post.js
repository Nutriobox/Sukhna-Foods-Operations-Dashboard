// wip_post.js — enter ONE dashboard WIP challan in PACT as a "Receipts From Production - WIP"
// voucher (RFP). Called by wip_agent.py (Python Playwright is not installed on the box).
//
// Owner 2026-12-04: "if i submit the data through the sukhna WIP then also update our PACT data".
// Robot login = the worker's existing PACT_USER (owner's choice 2026-12-04).
//
// Steps (mapped by hand in PACT on 2026-12-04, nothing saved):
//   Home > Flows tile "Receipt From Production - WIP" -> new Draft (PACT loads the Link panel's
//   Pending List of Jobs: Document/GetLinkDetails) -> tick the job -> "Link Info" dialog:
//   Stages = Stage 1 -> tick the WIP item -> Add Rows -> Ok  => PACT fills header Stages +
//   Production Order and adds the line (Warehouse De-Canting Area, Qty 0, Yield = BOM per batch)
//   -> Batch Allocation = "Batch N" (type-ahead list, exact name) -> line Qty = challan qty ->
//   Narration = "Entered by AI - DASH-WIP-<entry id>" -> Post (only when armed).
//
// SAFE BY DEFAULT
//   * Dry run unless WIP_ARMED=1 (wip_agent.py sets it only when /opt/pact-jobpmr/ARM_WIP exists):
//     the form is filled and screenshotted, Post is never clicked, and the network guard blocks
//     every write anyway (the post call is allowed only when armed).
//   * A job that is not in PACT's Pending List (material not issued yet) -> status "not_pending";
//     the queue row stays pending and is tried again later.
//
// Input : JSON file named by WIP_ROW_FILE: { ref, job_name, batch, qty }
// Output: ONE JSON object on STDOUT (logs on STDERR):
//   { ok:true, status:"dry"|"posted"|"not_pending", doc, shot, blocked } | { ok:false, error, shot }
// Run on the worker:  WIP_ROW_FILE=/tmp/row.json node --env-file=/opt/pact-worker/.env wip_post.js

const fs = require('fs');
const path = require('path');
const J = require('./lib/job-pmr');

const log = (...a) => console.error(...a);
const ARMED = process.env.WIP_ARMED === '1';
const norm = J.norm;

// FG mode (owner 2026-12-05 "Yes, build + dry run"): WIP_KIND=fg runs the same steps on "FG Receipt
// from Production" (document 41043, guard profile 'fg-receipt'). Its form has the same field ids
// as the WIP form (read-only look 2026-12-05). The Link Info stage is NOT guessed: without
// FG_STAGE the run stops at Link Info and reports the stages and items PACT offers.
const FG = process.env.WIP_KIND === 'fg';
const KIND = FG
  ? { tile: 'FG Receipt from Production', doc: '41043', profile: 'fg-receipt', ref: /^DASH-FG-\d+$/, stage: process.env.FG_STAGE || '' }
  : { tile: 'Receipt From Production - WIP', doc: '40999', profile: 'wip-rfp', ref: /^DASH-WIP-\d+$/, stage: 'Stage 1' };
const rfpTile = (page) => page.getByRole('link', { name: KIND.tile, exact: true }).filter({ visible: true }).first();

// Pending-list rows come from PACT's own response (scrolling the virtual list misses rows).
// Pure, tested: returns { index, row } of the job whose name matches exactly, or null.
function findPendingJob(list, jobName) {
  const want = norm(jobName);
  for (let i = 0; i < list.length; i++) {
    const r = list[i] || {};
    for (const v of Object.values(r)) if (typeof v === 'string' && norm(v) === want) return { index: i, row: r, name: v };
  }
  return null;
}

// 'YYYY-MM-DD' -> '04/Dec/2026' (PACT's date in SetQuickBatch). Pure, tested.
// 'YYYY-MM-DD' (or 'dd/mm/yyyy') -> '04/Dec/2026', the form PACT sends in its API params.
function pactDate(iso) {
  const dm = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(iso || ''));
  if (dm) iso = dm[3] + '-' + dm[2] + '-' + dm[1];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) throw new Error('bad date ' + iso);
  return m[3] + '/' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[2] - 1] + '/' + m[1];
}

function validRow(row) {
  if (!row || typeof row !== 'object') throw new Error('row file is not an object');
  if (!KIND.ref.test(String(row.ref || ''))) throw new Error('bad ref');
  if (!String(row.job_name || '').trim()) throw new Error('job_name missing');
  const b = Number(row.batch); if (!Number.isInteger(b) || b < 1 || b > 99) throw new Error('bad batch');
  const q = Number(row.qty); if (!(q > 0 && q < 1e8)) throw new Error('bad qty');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(row.production_date || ''))) throw new Error('bad production_date');
  // Optional extra narration text (e.g. "only for testing"); plain characters only, short.
  const note = String(row.note || '').replace(/[^A-Za-z0-9 .,()\/-]/g, '').trim().slice(0, 60);
  // edit_doc: change the qty of a voucher this robot already posted ("RFP-26-27/10121").
  let edit = null;
  if (row.edit_doc) {
    const m = /^(?:RFP-)?(\d{2}-\d{2}\/)(\d{3,7})$/.exec(String(row.edit_doc).trim());
    if (!m) throw new Error('bad edit_doc');
    edit = { prefix: m[1], no: m[2] };
  }
  return { ref: row.ref, job_name: String(row.job_name).trim(), batch: b, qty: q, production_date: row.production_date, note, edit };
}

async function openNewRfp(page, sess) {
  // The FG form asks for its pending list twice (GetLinkDetails 76 and 79): keep every answer.
  const rows = [];
  const onResp = async (r) => {
    if (!/\/api\/Document\/GetLinkDetails/i.test(r.url()) || r.status() !== 200) return;
    try { const j = await r.json(); rows.push(...((j.Tables && j.Tables[0]) || [])); } catch (e) { /* not json */ }
  };
  page.on('response', onResp);
  const resp = page.waitForResponse((r) => /\/api\/Document\/GetLinkDetails/i.test(r.url()) && r.status() === 200, { timeout: 60000 });
  await rfpTile(page).click();
  const first = await resp;
  if (!FG) {   // WIP: unchanged, the one answer
    page.off('response', onResp);
    const j = await first.json();
    await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
    return (j.Tables && j.Tables[0]) || [];
  }
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(2000);
  page.off('response', onResp);
  // FG form: PACT also reads the linked form 41042's number (blocked) and shows an error box.
  if (sess) await J.closeBlockedCallErrors(sess, { waitMs: 3000 });
  return rows;
}

// Tick the job in the Link panel's Pending List (CDK virtual scroll of label.list-row).
// Row text on screen may carry more than the name (codes, dates), so match the name as a whole
// phrase: "... Batch - 1" must not match "... Batch - 10".
function rowMatches(text, jobName) {
  const t = norm(text), n = norm(jobName);
  let i = t.indexOf(n);
  while (i >= 0) {
    const after = t.charAt(i + n.length), before = i ? t.charAt(i - 1) : '';
    if (!/\d/.test(after) && !/[A-Z0-9]/.test(before)) return true;
    i = t.indexOf(n, i + 1);
  }
  return false;
}

// The pending list is a virtual scroller (~4,300 rows; row heights vary), so only ~20 rows are in
// the DOM at a time. Start at the row's proportional position and sweep outward a screen at a time
// until the whole list has been seen.
async function tickJob(page, jobName, index, total) {
  const vp = page.locator('cdk-virtual-scroll-viewport.list-body').filter({ visible: true }).first();
  await vp.waitFor({ state: 'visible' });
  const geo = await vp.evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
  const step = Math.max(100, Math.floor(geo.ch * 0.8));
  const est = Math.round((index / Math.max(1, total)) * geo.sh - geo.ch / 2);
  const tops = [est];
  for (let k = 1; k * step < geo.sh + geo.ch; k++) tops.push(est + k * step, est - k * step);
  const seen = new Set();
  for (const y of tops) {
    const top = Math.max(0, Math.min(geo.sh - geo.ch, y));
    if (seen.has(top)) continue; seen.add(top);
    await vp.evaluate((e, v) => { e.scrollTop = v; }, top);
    await page.waitForTimeout(250);
    const texts = await vp.locator('label.list-row').allInnerTexts();
    const hits = texts.map((t, i) => (rowMatches(t, jobName) ? i : -1)).filter((i) => i >= 0);
    if (hits.length > 1) throw new Error(`${hits.length} rows on screen match the job name; not guessing`);
    if (hits.length === 1) {
      const cb = vp.locator('label.list-row').nth(hits[0]).locator('input[type=checkbox]');
      await cb.check();
      return;
    }
  }
  const sample = await vp.locator('label.list-row').allInnerTexts().catch(() => []);
  process.stderr.write('tickJob: last rows on screen: ' + JSON.stringify(sample.slice(0, 5)) + '\n');
  throw new Error('job is in the pending list data but its row was not found on screen');
}

// Owner 2026-12-04: "click on Pending List and search the product" (recorded hand entry, RFP 10129):
// Pending List link -> "Search" box (Production Order / Full Text / Contains) -> type the job name ->
// click its row ("CLEAR SELECTION (1)") -> OK -> Link Info opens.
async function pickPendingJob(page, jobName) {
  await page.locator('a.quicklink').filter({ hasText: /^\s*Pending List\s*$/ }).filter({ visible: true }).first().click();
  const dlg = page.locator('modal-container, [role=dialog], .modal').filter({ hasText: 'Detailed Search' }).filter({ visible: true }).first();
  await dlg.waitFor({ state: 'visible', timeout: 30000 });
  const box = dlg.locator('input[placeholder^="Search"]').filter({ visible: true }).first();
  await box.click();
  await box.fill(jobName);
  await box.press('Control+f');   // PACT runs the search on Ctrl+F (owner 2026-12-04)
  // rows whose Name is exactly this job (whole phrase: "Batch - 1" must not match "Batch - 10")
  let hits = [];
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(500);
    const texts = await dlg.locator('.slick-row').filter({ visible: true }).allInnerTexts();
    hits = texts.map((t, k) => (rowMatches(t, jobName) ? k : -1)).filter((k) => k >= 0);
    if (hits.length && texts.length <= 50) break;
  }
  if (hits.length !== 1) throw new Error(`Pending List search shows ${hits.length} rows for "${jobName}" (expected 1; nothing saved)`);
  const row = dlg.locator('.slick-row').filter({ visible: true }).nth(hits[0]);
  // The owner clicked the name text (an inner <div> of the Name cell); PACT then shows
  // "CLEAR SELECTION (1)". Try the same target first, then the cell itself; check after each.
  // Selected = PACT marks the row's cells "selected" (probe 2026-12-04; the "CLEAR SELECTION (1)"
  // text seen in the owner's window does not always render).
  const sel = row.locator('.slick-cell.selected').first();
  const nameCell = row.locator('.slick-cell').filter({ hasText: /\S/ }).nth(2);
  const targets = [
    ['name text', nameCell.locator('div, span').filter({ hasText: /\S/ }).last()],
    ['name cell', nameCell],
    ['code cell', row.locator('.slick-cell').filter({ hasText: /\S/ }).nth(1)],
  ];
  let picked = '';
  for (const [what, t] of targets) {
    if (!(await t.count())) continue;
    await t.click({ timeout: 5000 }).catch(() => {});
    if (await sel.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) { picked = what; break; }
  }
  if (!picked) {
    const dbg = await row.evaluate((r) => ({ row: r.className, cells: [...r.children].map((c) => c.className + ' | ' + c.innerHTML.slice(0, 160)) })).catch(() => null);
    process.stderr.write('Pending List row: ' + JSON.stringify(dbg) + '\n');
    process.stderr.write('Pending List dialog text: ' + JSON.stringify((await dlg.innerText().catch(() => '')).slice(0, 400)) + '\n');
    throw new Error('Pending List: the job row did not get selected (nothing saved)');
  }
  log('  Pending List: job selected (' + picked + ')');
  await dlg.locator('button, span.primary-btn-wicon, [role=button]').filter({ hasText: /^\s*OK\s*$/ }).filter({ visible: true }).first().click();
  await dlg.waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});
}

// FG stage = the one stage whose single Link Info row is an FG item ("1 FG0069 Pizza Base ...").
// Pure, tested. Throws (never guesses) when that is not exactly one stage.
function pickFgStage(byStage) {
  // PACT FG codes are "FG0069" or "FGO827" (letter O; 86 of 140 FG codes, owner 2026-12-07 "Yes, change robot").
  const fg = Object.keys(byStage).filter((k) => byStage[k].length === 1 && /^\d+\s+FGO?\d+\b/.test(byStage[k][0]));
  if (fg.length !== 1) throw new Error('Link Info: ' + fg.length + ' stages with one FG item (expected 1): ' + JSON.stringify(byStage).slice(0, 300));
  return fg[0];
}

async function linkInfo(page, sess) {
  const dlg = page.locator('modal-container, [role=dialog], .modal').filter({ hasText: 'Link Info' }).filter({ visible: true }).first();
  await dlg.waitFor({ state: 'visible', timeout: 30000 });
  let stage = KIND.stage;
  if (!stage) {
    // FG (dry run 2026-12-05, Pizza Base): Stage 1 lists the WIP item (WP0047, Pcs), the last
    // stage lists the FG item (FG0069, Pkt). Pick the stage whose ONLY item has an FG code;
    // anything else (none, two, several items) stops the run. Choosing a stage is a read.
    await page.waitForTimeout(3000);
    const stSel = dlg.locator('select').filter({ has: page.locator('option', { hasText: /^\s*Stage \d+\s*$/ }) }).first();
    const byStage = {};
    for (const label of await stSel.evaluate((s) => [...s.options].map((o) => o.text.trim()).filter(Boolean))) {
      await stSel.selectOption({ label });
      await page.waitForTimeout(2500);
      byStage[label] = await dlg.locator('.slick-row').filter({ visible: true }).allInnerTexts()
        .then((a) => a.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 10));
    }
    log('  Link Info (FG) items by stage: ' + JSON.stringify(byStage));
    stage = pickFgStage(byStage);
    await stSel.selectOption({ label: stage });
    await page.waitForTimeout(2500);
  } else {
    const stageRe = new RegExp('^\\s*' + stage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$');
    const stages = dlg.locator('select').filter({ has: page.locator('option', { hasText: stageRe }) }).first();
    await stages.selectOption({ label: stage });
  }
  const items = dlg.locator('input[type=checkbox]').filter({ visible: true });
  // first visible checkbox is "Select All"; the product rows follow it.
  await page.waitForFunction((el) => el && el.querySelectorAll('input[type=checkbox]').length >= 2, await dlg.elementHandle(), { timeout: 20000 });
  const n = await items.count();
  if (n !== 2) throw new Error(`Link Info shows ${n - 1} items for ${stage} (expected exactly 1 item)`);
  await items.nth(1).check();
  await dlg.getByRole('button', { name: 'Add Rows' }).click();
  // Lot-tracked items: PACT checks/creates the lot here (IsBatchExists, SetQuickBatch). In a test run
  // SetQuickBatch is blocked and PACT shows an error naming it: close it (only if the guard caused it).
  if (sess) {
    const before = sess.guard.blocked.length;
    await J.closeBlockedCallErrors(sess, { waitMs: 3000 });
    const lotBlocked = sess.guard.blocked.slice(before).some((b) => /Inventory\/SetQuickBatch/.test(b.path));
    if (lotBlocked) log('  test run: PACT would create the lot record here (SetQuickBatch blocked, nothing saved)');
  }
  await dlg.getByText(stage, { exact: true }).nth(1).waitFor({ state: 'visible', timeout: 15000 });   // lower grid row
  await dlg.getByRole('button', { name: 'Ok', exact: true }).click();
  // Ok is where PACT creates the lot for lot-tracked items (Vada Pao, 2026-12-04 failure.png: the
  // "Error!" box naming Inventory/SetQuickBatch appeared after Ok and Link Info stayed open).
  // Wait for Link Info to close OR for PACT's error box; never wait blind.
  const err = page.getByText(/Failed to execute 'send' on 'XMLHttpRequest'/).filter({ visible: true });
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    if (!(await dlg.isVisible().catch(() => false))) return;
    if (await err.count()) {
      const text = (await err.first().innerText().catch(() => '')) || '';
      const p = (text.match(/\/api\/([A-Za-z_\/]+)/) || [])[1] || '';
      if (sess && /^Inventory\/SetQuickBatch$/.test(p) && sess.guard.blocked.some((b) => b.path === p) && !ARMED) {
        const e = new Error('test run stops at Link Info Ok: this item is lot-tracked and PACT creates the lot record here (SetQuickBatch); that write is allowed only on a real post, so nothing was saved');
        e.dryStop = 'lot';
        throw e;
      }
      throw new Error('PACT error after Link Info Ok: ' + text.replace(/\s+/g, ' ').slice(0, 200));
    }
    await page.waitForTimeout(250);
  }
  throw new Error('Link Info did not close within 30 s after Ok');
}

async function setBatch(page, batch) {
  const name = 'Batch ' + batch;
  const box = page.locator('#dcCCNID34');
  await box.click();
  await box.fill(name);
  const opt = page.getByText(name, { exact: true }).filter({ visible: true }).first();
  await opt.waitFor({ state: 'visible', timeout: 15000 });
  await opt.click();
  const v = await box.inputValue().catch(() => '');
  if (norm(v) !== norm(name)) throw new Error(`Batch Allocation shows "${v}", expected "${name}"`);
}

// Line Qty (captured 2026-12-04): the product grid is a SlickGrid; clicking the "Qty" cell opens
// input.PactTextBoxEditor with the text selected; type + Tab commits (Yield Diff = Qty - Yield,
// TotalRecQty = Qty). Committing opens "Generate Batch Numbers" (see lotDialog).
async function setQty(page, qty) {
  const hdr = page.locator('.slick-header-column').filter({ hasText: /^\s*Qty\s*$/ }).filter({ visible: true }).first();
  const idx = await hdr.evaluate((h) => [...h.parentElement.children].indexOf(h));
  // FG form (dry run 2026-12-05): its grid freezes the first 5 columns into a left pane and the
  // column tags restart in the right pane (Units = l0, Qty = l1), so "l<idx>" of the first row
  // hit Product Alias Code. FG: take the cell from the row of the SAME pane as the Qty header.
  let cell;
  if (FG) {
    if (await page.locator('input.PactTextBoxEditor').filter({ visible: true }).count()) {
      await page.keyboard.press('Escape');   // PACT leaves the Alias Code editor open after Link Info
      await page.waitForTimeout(500);
    }
    const markQty = () => hdr.evaluate((h, i) => {
      document.querySelectorAll('[data-wip-qty]').forEach((e) => e.removeAttribute('data-wip-qty'));
      const pane = h.closest('.slick-pane');
      const side = pane && /slick-pane-right/.test(pane.className) ? 'slick-pane-right' : 'slick-pane-left';
      const root = pane ? pane.parentElement : null;
      if (!root) return 'no pane';
      const panes = [...root.querySelectorAll('.slick-pane.' + side)].filter((p) => !/slick-pane-header/.test(p.className));
      // cell tags count columns across BOTH panes (Qty = l6 = 5 frozen + 1), the header only its pane
      if (side === 'slick-pane-right') { const lh = root.querySelector('.slick-pane-header.slick-pane-left'); i += lh ? lh.querySelectorAll('.slick-header-column').length : 0; }
      const cells = [];
      for (const p of panes) {
        // first line = the row drawn highest (rows are placed by style.top, not DOM order)
        const rows = [...p.querySelectorAll('.slick-row')].sort((x, y) => (parseFloat(x.style.top) || 0) - (parseFloat(y.style.top) || 0));
        const r = rows[0];
        if (r) cells.push([...r.children].map((c) => c.className.replace(/slick-cell ?/, '').slice(0, 30) + ':' + (c.innerText || '').trim().slice(0, 12)));
        const c = r && r.querySelector('.slick-cell.l' + i);
        if (c) { c.setAttribute('data-wip-qty', '1'); return 'ok ' + side; }
        const vp = p.querySelector('.slick-viewport');
        if (vp && vp.scrollLeft) { vp.scrollLeft = 0; return 'scrolled'; }
      }
      if (cells.length) return 'no Qty cell in ' + side + ' first row: ' + JSON.stringify(cells).slice(0, 600);
      let up = h, chain = [];
      for (let k = 0; k < 6 && up; k++) { chain.push(up.className); up = up.parentElement; }
      const g = pane.closest('.slickgrid-container, .slick-grid, [class*=slickgrid_]') || root.parentElement;
      return 'no Qty cell in ' + side + ' ' + JSON.stringify({ chain, rootKids: [...root.children].map((c) => c.className + ' rows=' + c.querySelectorAll('.slick-row').length),
        rowParents: [...(g || document).querySelectorAll('.slick-row')].filter((r) => r.offsetParent).slice(0, 2).map((r) => { const a = []; let u = r; for (let k = 0; k < 5 && u; k++) { a.push(u.className); u = u.parentElement; } return a; }) });
    }, idx);
    let marked = await markQty();
    if (marked === 'scrolled') { await page.waitForTimeout(600); marked = await markQty(); }
    log('  FG Qty cell: ' + marked);
    if (!/^ok/.test(marked)) throw new Error('FG form: ' + marked + ' (nothing saved)');
    cell = page.locator('[data-wip-qty="1"]');
  } else {
    const row = page.locator('.slick-row').filter({ visible: true }).first();
    // SlickGrid tags each cell with its column number (class "l<n> r<n>") and draws only the columns
    // that are on screen, so counting cells breaks when the grid scrolls sideways (2026-12-04: the
    // robot typed into Yield). Always address the cell by its column tag.
    cell = row.locator('.slick-cell.l' + idx).first();
    if (!(await cell.count())) {
      await page.locator('.slick-viewport').filter({ visible: true }).first().evaluate((v, i) => {
        const h = document.querySelectorAll('.slick-header-column')[i]; if (h) v.scrollLeft = Math.max(0, h.offsetLeft - 200);
      }, idx);
      await page.waitForTimeout(500);
    }
  }
  await cell.scrollIntoViewIfNeeded();
  await cell.click();
  const ed = FG ? cell.locator('input.PactTextBoxEditor') : page.locator('input.PactTextBoxEditor');
  await ed.waitFor({ state: 'visible', timeout: 10000 });
  // Typed key by key like a person: a pasted value (fill) updates the cell but PACT then does not
  // open "Generate Batch Numbers" (worker dry run 2026-12-04 08:25: lot cells stayed empty).
  // The first keystroke is sometimes lost while the editor opens (2026-12-04: "100" arrived as
  // "00" = 0). Check the editor text before Tab and retype until it is exactly the qty.
  let typed = '';
  for (let tries = 1; tries <= 3; tries++) {
    await page.waitForTimeout(300 * tries);
    await ed.press('Control+A');
    await ed.press('Backspace');
    await ed.pressSequentially(String(qty), { delay: 80 });
    typed = await ed.inputValue().catch(() => '?');
    if (Number(typed.replace(/,/g, '')) === Number(qty)) break;
    log('  Qty editor shows "' + typed + '" after typing ' + qty + '; typing again');
  }
  await ed.press('Tab');
  await page.waitForTimeout(1500);
  const line = await gridLine(page);
  log('  grid line after Qty: ' + JSON.stringify(line));
  if (Number(String(line.Qty || '').replace(/,/g, '')) !== Number(qty)) {
    // Say what PACT showed instead of guessing (2026-12-04: Orange Ice Tea Qty went back to 0).
    const msgs = await page.evaluate(() => [...document.querySelectorAll('.toast, .toast-message, [role=alert], .swal2-html-container, .swal2-title, modal-container, .modal-body')]
      .filter((e) => e.offsetParent).map((e) => (e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 200)).filter(Boolean)).catch(() => []);
    log('  Qty did not stick: editor had "' + typed + '"; PACT showed ' + JSON.stringify(msgs));
    throw new Error(`Qty cell shows "${line.Qty}" after typing ${qty} (editor had "${typed}"; PACT: ${msgs.join(' | ').slice(0, 200) || 'no message'})`);
  }
  return line;
}

// First visible product line of the main grid as { header: text } (read back to check the form).
async function gridLine(page) {
  if (FG) return page.evaluate(() => {   // frozen panes: read each header pane with its own rows
    const out = {};
    const hdrPanes = [...document.querySelectorAll('.slick-pane-header')].filter((p) => p.offsetParent);
    for (const hp of hdrPanes) {
      const side = /slick-pane-right/.test(hp.className) ? 'slick-pane-right' : 'slick-pane-left';
      const names = [...hp.querySelectorAll('.slick-header-column')].map((h) => (h.innerText || '').trim());
      const dp = [...hp.parentElement.querySelectorAll('.slick-pane.' + side)].find((p) => !/slick-pane-header/.test(p.className) && p.querySelector('.slick-row'));
      const row = dp && [...dp.querySelectorAll('.slick-row')].sort((x, y) => (parseFloat(x.style.top) || 0) - (parseFloat(y.style.top) || 0))[0];
      const off = side === 'slick-pane-right' ? [...hp.parentElement.querySelectorAll('.slick-pane-header.slick-pane-left .slick-header-column')].length : 0;
      if (row) names.forEach((n, i) => { const c = row.querySelector('.slick-cell.l' + (i + off)); if (n && c && !(n in out)) out[n] = (c.innerText || '').trim(); });
    }
    return out;
  });
  return page.evaluate(() => {
    const vis = (e) => !!(e && e.offsetParent);
    const hdrs = [...document.querySelectorAll('.slick-header-column')].filter(vis);
    const row = [...document.querySelectorAll('.slick-row')].find(vis);
    if (!row || !hdrs.length) return {};
    const parent = hdrs[0].parentElement;
    const names = [...parent.children].map((h) => (h.innerText || '').trim());
    // By column tag (class "l<n>"), never by position: only on-screen columns are drawn.
    const out = {};
    names.forEach((n, i) => { const c = row.querySelector('.slick-cell.l' + i); if (n && c) out[n] = (c.innerText || '').trim(); });
    return out;
  });
}

// "Generate Batch Numbers" (stock lot of the WIP item) opens after Qty: Batch Number is filled by
// PACT, Manufacturing Date* and Expiry Date* are required, then Save.
// Owner 2026-12-04: Manufacturing = the challan's date, Expiry = that date + N days
// (N = WIP_LOT_EXPIRY_DAYS in the .env; unset -> the robot stops here, never guesses).
// Pure, tested: 'YYYY-MM-DD' + days -> { mfg:'dd/mm/yyyy', exp:'dd/mm/yyyy' } (PACT shows dd/mm/yyyy).
function lotDates(isoDate, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ''));
  if (!m) throw new Error('bad challan date ' + isoDate);
  const n = /^\s*\d+\s*$/.test(String(days ?? '')) ? Number(days) : NaN;   // '' / unset must NOT become 0
  if (!Number.isInteger(n) || n < 0 || n > 3650) throw new Error('WIP_LOT_EXPIRY_DAYS is not set to a whole number of days');
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const f = (x) => [x.getUTCDate(), x.getUTCMonth() + 1].map((v) => String(v).padStart(2, '0')).join('/') + '/' + x.getUTCFullYear();
  const e = new Date(d.getTime() + n * 86400000);
  return { mfg: f(d), exp: f(e) };
}

// FG shelf life list (owner provides): pact-worker/fg-shelf-life.json = { "FG0069": 90, ... } days,
// keyed by PACT's FG product code. Pure, tested (list passed in by tests).
function fgShelfLife(code, list) {
  if (list === undefined) {
    const f = process.env.FG_SHELF_LIFE_FILE || path.join(__dirname, 'fg-shelf-life.json');
    try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { list = {}; }
  }
  const v = list && Object.prototype.hasOwnProperty.call(list, String(code || '').trim()) ? list[String(code).trim()] : undefined;
  return Number.isInteger(v) && v >= 0 && v <= 3650 ? v : null;
}
function fgLotDates(isoDate, code, name, list) {
  const days = fgShelfLife(code, list);
  if (days === null) {
    const e = new Error(`shelf life missing for ${code || '?'} (${name || 'unknown item'}): add it to the FG shelf-life list, then press Retry (nothing saved)`);
    e.manual = true;
    throw e;
  }
  return lotDates(isoDate, days);
}

// FG lots the robot has made (owner 2026-12-08 "fix the lot"). PACT offers <alias>/<ddmmyy>01 every
// time and never reuses a lot, and a lot is saved (SetQuickBatch) BEFORE PACT checks the receipt, so a
// try that fails later (rate 0, issue voucher not posted) leaves a lot behind (FN0024/07122601,
// FNO827/08122601, FN0049/08122601, FN0056/08122601). The robot keeps its own list and never makes a
// second lot for the same challan or the same lot number: such a challan is entered by hand.
// File: { "<lot no>": { ref, job, at } }. Pure helpers take the list, tested.
const FG_LOTS_FILE = () => process.env.FG_LOTS_FILE || path.join(__dirname, 'fg-lots-made.json');
function readFgLots() { try { const j = JSON.parse(fs.readFileSync(FG_LOTS_FILE(), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (e) { return {}; } }
function fgLotConflict(lots, ref, lotNo) {
  const list = lots || {};
  if (lotNo && list[lotNo]) return { lot: lotNo, ...list[lotNo], why: 'same-lot' };
  const hit = Object.entries(list).find(([, v]) => v && ref && v.ref === ref);
  return hit ? { lot: hit[0], ...hit[1], why: 'same-challan' } : null;
}
function fgLotStopText(c) {
  return c.why === 'same-challan'
    ? `an earlier robot try for this challan already made lot ${c.lot} in PACT (${c.at || '?'}); the robot does not try again. Enter this challan by hand in PACT using lot ${c.lot} (nothing saved)`
    : `lot ${c.lot} already exists in PACT (made by the robot for ${c.ref || '?'} at ${c.at || '?'}) and PACT offers the same number again. Enter this challan by hand in PACT using lot ${c.lot} (nothing saved)`;
}
function recordFgLot(lotNo, ref, job) {
  const lots = readFgLots();
  lots[lotNo] = { ref: ref || '', job: job || '', at: new Date().toISOString() };
  fs.writeFileSync(FG_LOTS_FILE(), JSON.stringify(lots, null, 2));
}

// Steps copied from the owner's hand entry (recording 2026-12-04, RFP 26-27/10129):
// dates -> Save & Add ("Saved Succesfully", PACT adds the lot row with Quantity 1.0000) ->
// type the full received qty into that row's Quantity ("Added: Batch Numbers X of X") -> Save.
async function lotDialog(page, isoDate, sess, ref) {
  const dlg = page.locator('modal-container').filter({ hasText: 'Generate Batch Numbers' }).first();
  // Not every WIP item is lot-tracked (PACT Batches list 2026-12-04: only 2 WIP lots that day).
  const shown = await dlg.waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false);
  if (!shown) return false;
  // FG (owner 2026-12-05): Mfg = challan production date, Expiry = Mfg + the item's shelf life
  // from the owner's list (fg-shelf-life.json, by FG product code). Missing -> stop, never guess.
  const fgLine = FG ? await gridLine(page) : null;
  const { mfg, exp } = FG ? fgLotDates(isoDate, fgLine['Product Code'], fgLine['Product Name'])
    : lotDates(isoDate, process.env.WIP_LOT_EXPIRY_DAYS);
  const lotRows = () => dlg.evaluate((root) => [...root.querySelectorAll('.slick-row')].filter((r) => r.offsetParent)
    .map((r) => [...r.querySelectorAll('.slick-cell')].map((c) => (c.innerText || '').trim()))
    .filter((cells) => cells.slice(1).some((t) => t !== '')));
  // Robot armed run 2026-12-04 11:51: the dialog already listed a lot row for the whole job
  // (109,060) while this entry needed 1,400. The owner's entry started empty. Never guess which
  // lot to use: stop if anything is listed before we add ours.
  // Owner 2026-12-04: "Save & Add, or if a batch exists, the latest batch is taken (scroll down)".
  // So: lots already listed -> use the last one (latest), no new lot; none listed -> Save & Add.
  const pre = await lotRows();
  if (pre.length) log('  lot dialog already lists ' + pre.length + ' lot(s); using the latest: ' + JSON.stringify(pre[pre.length - 1]).slice(0, 160));
  // Each date box is the ONE input in the smallest block that holds its label (2026-12-04 Orange Ice
  // Tea: a wider match found the Manufacturing box twice, so Expiry stayed empty).
  const mark = (re, tag) => dlg.evaluate((root, a) => {
    const rx = new RegExp(a.re, 'i');
    const lab = [...root.querySelectorAll('label, span, div')].find((e) => e.children.length === 0 && rx.test((e.textContent || '').trim()));
    let box = lab; while (box && box !== root && box.querySelectorAll('input').length !== 1) box = box.parentElement;
    const inp = box && box !== root ? box.querySelector('input') : null;
    if (inp) inp.setAttribute('data-wip-lot', a.tag);
    return !!inp;
  }, { re: re, tag });
  // (the label is "Manufactury Date" in PACT; '\\w' because this is a JS string: a plain '\w'
  // turned into 'w' and the box was never found, robot armed run 2026-12-04 11:51)
  for (const [re, tag, v] of [['^Manufactu\\w* Date', 'mfg', mfg], ['^Expiry Date', 'exp', exp]]) {
    if (!(await mark(re, tag))) throw new Error('lot dialog: no "' + tag + '" date box found (nothing posted)');
    const inp = dlg.locator(`input[data-wip-lot="${tag}"]`);
    await inp.click();
    await inp.fill(v);
    await inp.press('Tab');
    let got = await inp.inputValue().catch(() => '');
    if (got !== v) got = await pickDate(page, inp, v);   // the owner used the calendar; typed text may not stick
    if (got !== v) throw new Error(`lot dialog: ${tag} date shows "${got}", expected "${v}" (nothing posted)`);
  }
  // Batch Number is a read-only box PACT fills (59, 60, ...): read it from the dialog text.
  const batchNo = ((await dlg.innerText().catch(() => '')).match(/Batch Number\s*\*?\s*\n\s*(\S+)/) || [])[1] || '';
  const note = async () => ((await dlg.innerText().catch(() => '')).match(/Added:[^\n]*/) || [''])[0].trim();
  const nums = (s) => { const m = /Batch Numbers\s+([\d.,]+)\s+of\s+([\d.,]+)/i.exec(s); return m ? [m[1], m[2]].map((x) => Number(x.replace(/,/g, ''))) : null; };
  log('  lot dialog: lot no. ' + batchNo + ', dates ' + mfg + ' / ' + exp + '; ' + (await note()));
  let targetNo;
  if (pre.length) {
    targetNo = pre[pre.length - 1][1];                    // latest listed lot (owner's rule)
  } else {
    // WIP lots are numbers (59, 60); FG lots look like FN0069/05122601 (dry run 2026-12-05)
    if (!(FG ? /^[A-Z][A-Z0-9]{0,11}\/\d{6,10}$/ : /^\d{1,7}$/).test(batchNo)) throw new Error('lot dialog: Batch Number box shows "' + batchNo + '" (nothing posted)');
    if (FG) {
      // Checks that used to come AFTER the lot was saved now come BEFORE it (owner 2026-12-08), so a
      // failed try leaves no lot. PACT fills the line rate when Qty is typed (robot log 2026-12-08:
      // same UnitPrice before and after the lot), so a rate of 0 is known here already.
      const now = await gridLine(page);
      log('  FG checks before Save & Add: rate ' + now.UnitPrice + ', lot ' + batchNo);
      if (!(num(now.UnitPrice) > 0)) throw new Error(`FG line rate is 0 (UnitPrice "${now.UnitPrice}"); no lot was made, nothing saved`);
      const c = fgLotConflict(readFgLots(), ref, batchNo);
      if (c) { const e = new Error(fgLotStopText(c)); e.manual = true; throw e; }
    }
    if (!ARMED) {   // test run: Save & Add would create lot record <batchNo>; stop here, dates already checked
      const e = new Error('test run stops at Save & Add: lot ' + batchNo + ' (' + mfg + ' to ' + exp + ') would be created here; that write is allowed only on a real post, so nothing was saved');
      e.dryStop = 'lot-add';
      throw e;
    }
    // Save & Add creates the lot record (SetQuickBatch [0,true,"<lot no>",mfg,exp,...]): armed runs only.
    // FG: PACT always offers <alias>/<ddmmyy>01; when that lot already exists it answers "Duplicate
    // batch number" (nothing made). The Batch Number is a read-only label, so "...02" cannot be typed
    // (2026-12-07) and the box cannot pick an existing lot (probe 2026-12-08): one try, then by hand.
    if (sess && ARMED) sess.guard.lotWindow = { open: true, kind: 'batch', fg: FG, max: 1, allowed: [], date: pactDate(isoDate), exp: pactDate(exp) };
    let lotNo = batchNo;
    try {
      for (let attempt = 1; ; attempt++) {
        if (attempt > 1) {
          const m = /^(.*\/\d{6})(\d{2,4})$/.exec(lotNo);
          if (!FG || !m || attempt > 9) throw new Error('lot dialog: lot ' + lotNo + ' already exists in PACT and no free next number was found (nothing posted)');
          const next = m[1] + String(Number(m[2]) + 1).padStart(m[2].length, '0');
          if (!(await mark('^Batch Number', 'lotno'))) {
            log('  lot dialog: Batch Number html: ' + JSON.stringify(await dlg.evaluate((root) => { const l = [...root.querySelectorAll('*')].find((e) => /^\s*Batch Number\s*\*?\s*$/.test(e.textContent || '') && e.children.length <= 2); let b = l; for (let i = 0; i < 3 && b && b.parentElement; i++) b = b.parentElement; return b ? b.outerHTML.replace(/\s+/g, ' ').slice(0, 1500) : 'label not found'; }).catch((e) => String(e))));
          }
          if (!(await mark('^Batch Number', 'lotno'))) throw new Error('lot dialog: lot ' + lotNo + ' already exists and the Batch Number box cannot be typed in (nothing posted)');
          const box = dlg.locator('input[data-wip-lot="lotno"]');
          await box.click(); await box.press('Control+A'); await box.press('Backspace'); await box.pressSequentially(next, { delay: 40 }); await box.press('Tab');
          const got = await box.inputValue().catch(() => '');
          if (got !== next) throw new Error('lot dialog: Batch Number box shows "' + got + '", expected ' + next + ' (nothing posted)');
          log('  lot dialog: ' + lotNo + ' already exists in PACT -> trying ' + next);
          lotNo = next;
        }
        if (sess && sess.guard.lotWindow) sess.guard.lotWindow.lastAnswer = '';
        // "Save & Add" is a <span class="primary-btn-wicon">, not a <button> (owner recording 2026-12-04).
        await dlg.locator('button, span.primary-btn-wicon, [role=button]').filter({ hasText: /^\s*Save\s*&\s*Add\s*$/ }).filter({ visible: true }).first().click();
        const saved = await dlg.getByText(/Saved Succes/i).first().waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false);
        if (saved) {
          if (FG) {   // remember it at once: any later stop must say which lot now exists
            if (sess) sess.fgLotMade = lotNo;
            try { recordFgLot(lotNo, ref, fgLine && fgLine['Production Order']); } catch (er) { log('  could not write ' + FG_LOTS_FILE() + ': ' + er.message); }
          }
          break;
        }
        const ans = (sess && sess.guard.lotWindow && sess.guard.lotWindow.lastAnswer) || '';
        if (FG && /Duplicate batch number/i.test(ans)) {
          const e = new Error(`lot ${lotNo} already exists in PACT (another receipt of this item today, or an earlier try). The robot cannot pick an existing lot: enter this challan by hand in PACT using lot ${lotNo} (nothing saved)`);
          e.manual = true;
          throw e;
        }
        log('  lot dialog text after Save & Add: ' + JSON.stringify(((await dlg.innerText().catch(() => '')) || '').slice(0, 600)) + ' answer: ' + ans.slice(0, 200));
        throw new Error('lot dialog: no "Saved Succesfully" after Save & Add (' + (ans ? 'PACT: ' + ans.slice(0, 120) : sess && sess.guard.blocked.length ? 'guard blocked ' + sess.guard.blocked[sess.guard.blocked.length - 1].path : 'no blocked call') + ')');
      }
    } finally { if (sess && sess.guard.lotWindow) sess.guard.lotWindow.open = false; }
    await page.waitForTimeout(1000);
    const rows = await lotRows();
    if (rows.length !== 1 || rows[0][1] !== lotNo) throw new Error('lot dialog: expected exactly our lot ' + lotNo + ' after Save & Add, got ' + JSON.stringify(rows).slice(0, 200));
    targetNo = lotNo;
  }
  const before = nums(await note());
  if (!before) throw new Error('lot dialog: cannot read "Added: Batch Numbers X of Y" (' + (await note()) + ')');
  const need = before[1];
  log('  lot dialog: ' + (await note()) + ' -> setting Quantity of lot ' + targetNo + ' to ' + need);
  // The lot row's Quantity is typed to the full received qty (TotalRecQty), as the owner did.
  const qIdx = await dlg.locator('.slick-header-column').filter({ hasText: /^\s*Quantity\s*$/ }).first().evaluate((h) => [...h.parentElement.children].indexOf(h));
  const qCell = dlg.locator('.slick-row').filter({ visible: true }).filter({ has: page.locator('.slick-cell.l1', { hasText: new RegExp('^\\s*' + String(targetNo).replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&') + '\\s*$') }) }).last().locator('.slick-cell.l' + qIdx).first();
  if (!(await qCell.count())) throw new Error('lot dialog: lot row ' + targetNo + ' not found in the list (nothing posted)');
  for (let tries = 1; tries <= 3; tries++) {
    await qCell.click();
    const ed = dlg.locator('input.PactTextBoxEditor, .slick-cell.active input, .slick-cell.editable input').first();
    await ed.waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(300 * tries);
    await ed.press('Control+A'); await ed.press('Backspace');
    await ed.pressSequentially(String(need), { delay: 60 });
    const typed = await ed.inputValue().catch(() => '');
    await ed.press('Tab');
    await page.waitForTimeout(800);
    const now = nums(await note());
    if (now && now[0] === need && now[1] === need) break;
    log('  lot Quantity: editor had "' + typed + '", note says "' + (await note()) + '"' + (tries < 3 ? '; typing again' : ''));
    if (tries === 3) throw new Error('lot dialog: lot not set to the full qty ("' + (await note()) + '"; nothing posted)');
  }
  log('  lot dialog: ' + (await note()));
  // Like Save & Add, this Save may not be a real <button> (robot armed run 2026-12-04 12:07: role lookup timed out).
  await dlg.locator('button, span.primary-btn-wicon, [role=button]').filter({ hasText: /^\s*Save\s*$/ }).filter({ visible: true }).last().click();
  await dlg.waitFor({ state: 'hidden', timeout: 20000 });
  return true;
}

// Calendar fallback (the owner clicked the calendar icon, then the day). The picker shows one month
// with a few days of the months before/after, so: move to the right month, then pick the day cell
// from the correct end of the list. The box is read back by the caller; nothing is assumed.
async function pickDate(page, inp, v) {
  const [dd, mm, yyyy] = v.split('/').map(Number);
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const icon = inp.locator('xpath=ancestor::*[.//span[contains(@class,"List__button-icon")]][1]').locator('span.List__button-icon').first();
  await icon.click().catch(() => {});
  const head = page.getByText(/(January|February|March|April|May|June|July|August|September|October|November|December)\s*​?\s*\d{4}/).filter({ visible: true }).last();
  if (!(await head.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false))) return inp.inputValue().catch(() => '');
  for (let i = 0; i < 24; i++) {
    const t = (await head.innerText().catch(() => '')).replace(/[​\s]+/g, ' ');
    const m = /(\w+) (\d{4})/.exec(t); if (!m) break;
    const diff = (yyyy - +m[2]) * 12 + (mm - 1 - months.indexOf(m[1]));
    if (diff === 0) break;
    await page.getByText(diff > 0 ? '›' : '‹', { exact: true }).filter({ visible: true }).last().click();
    await page.waitForTimeout(200);
  }
  const days = page.locator('span.ng-star-inserted').filter({ hasText: new RegExp('^\\s*' + dd + '\\s*$') }).filter({ visible: true });
  const n = await days.count();
  if (n) await (dd >= 15 ? days.nth(n - 1) : days.first()).click();
  await page.waitForTimeout(300);
  return inp.inputValue().catch(() => '');
}

// Cost calculation: on Post, PACT says "Click on the UnitCost field to proceed with cost
// calculation" (worker armed run 2026-12-04 09:10, nothing saved). So click the UnitCost box in
// Extra Fields first, like staff do, and read back the cost fields. Any request the guard blocks
// during this click stops the run (nothing saved yet).
// Extra Fields ids = PACT column names from this document's definition (GetDocumentDefinition 40999):
// MaterialCost dcAlpha31 (filled by SpExt_ConsumtionCost after Batch Allocation; worker trace
// 2026-12-04: 10271.2 for Chilli Lime Batch 1), TotalCost dcAlpha33 = MaterialCost + overhead,
// UnitCost dcAlpha35 = TotalCost/TotalRecQty, TotalRecQty dcAlpha36 = Qty. PACT's rule "If(RATE=0)"
// refuses Post with "Click on the UnitCost field to proceed with cost calculation".
const OH_ID = 'dcAlpha32';
const OH_DEFAULT = '0';
const COST_IDS = { MaterialCost: 'dcAlpha31', TotalCost: 'dcAlpha33', UnitCost: 'dcAlpha35', TotalRecQty: 'dcAlpha36' };
// These four are display-only: <app-pacttextbox><label for="dcAlpha35">UnitCost</label>
// <label class="lblData input_cntrl disablecntrl">value</label> (worker page snapshot 09:24).
const costLabel = (page, id) => page.locator('app-pacttextbox').filter({ has: page.locator(`label[for="${id}"]`) }).locator('label.lblData').first();
async function costFields(page) {
  const out = {};
  for (const [name, id] of Object.entries(COST_IDS)) out[name] = await costLabel(page, id).textContent({ timeout: 3000 }).then((t) => (t || '').trim(), () => null);
  // OverHeadCost (dcAlpha32) is editable; TotalCost = MaterialCost+((OverHeadCost*TotalRecQty)/1000)
  // is NaN while it is empty, so PACT leaves TotalCost/UnitCost/line rate at 0.
  out.OverHeadCost = await page.locator('input#' + OH_ID).inputValue({ timeout: 3000 }).catch(() => null);
  return out;
}
const num = (v) => Number(String(v ?? '').replace(/,/g, ''));

async function costCalc(page, guard) {
  const blockedBefore = guard.blocked.length;
  log('  cost fields before UnitCost click: ' + JSON.stringify(await costFields(page)));
  const reqs = [];
  const onReq = (r) => { const m = /\/api\/([^?]+)(?:\?.*spName=(\w+))?/.exec(r.url()); if (m) reqs.push(r.method() + ' ' + m[1] + (m[2] ? ':' + m[2] : '')); };
  page.on('request', onReq);
  try {
    // OverHeadCost policy (user, 2026-12-04): 0 when PACT leaves it empty; never overwrite a value.
    const oh = page.locator('input#' + OH_ID);
    const ohNow = (await oh.inputValue().catch(() => '')).trim();
    if (ohNow === '') {
      await oh.scrollIntoViewIfNeeded();
      await oh.fill(OH_DEFAULT);
      await oh.press('Tab');
      await page.waitForTimeout(1500);
      log('  OverHeadCost was empty -> ' + OH_DEFAULT);
    } else {
      // Same value typed again + Tab: this is what makes PACT recalculate TotalCost/UnitCost after a
      // Qty change on a saved voucher (edit dry run 2026-12-04: without it the old rate stayed).
      await oh.scrollIntoViewIfNeeded();
      await oh.fill(ohNow);
      await oh.press('Tab');
      await page.waitForTimeout(1500);
      log('  OverHeadCost already ' + ohNow + ' (kept, re-entered to recalculate)');
    }
    // the caption label carries PACT's (click) handler; the value label has none
    const cap = page.locator(`label.input_cntrl_label[for="${COST_IDS.UnitCost}"]`).first();
    await cap.scrollIntoViewIfNeeded().catch(() => {});
    await cap.click({ timeout: 5000 }).catch((e) => log('  caption click: ' + String(e.message).split(String.fromCharCode(10))[0]));
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1500);
  } finally { page.off('request', onReq); }
  const costs = await costFields(page);
  const line = await gridLine(page);
  log('  cost fields after UnitCost click: ' + JSON.stringify(costs) + ' line UnitPrice ' + line.UnitPrice + ' Gross ' + line.Gross + ' requests: ' + JSON.stringify(reqs));
  if (!(num(costs.MaterialCost) > 0)) throw new Error(`PACT shows no MaterialCost for this batch ("${costs.MaterialCost}"): material issue not posted yet? (nothing saved)`);
  if (!(num(line.UnitPrice) > 0)) throw new Error(`line rate still 0 after the UnitCost click (UnitCost "${costs.UnitCost}"); PACT would refuse Post (nothing saved)`);
  const newly = guard.blocked.slice(blockedBefore).filter((b) => !/ESS\/GetQueryData/.test(b.path));
  if (newly.length) throw new Error('cost calculation needs a call the guard blocks (nothing saved): ' + newly.map((b) => b.method + ' ' + b.path).join(', '));
  return costs;
}

// FG (dry run 2026-12-05): PACT prices the FG line by itself (Pizza Base: UnitPrice 1.0844). The
// WIP cost steps (OverHeadCost 0, UnitCost click) are WIP rules and are NOT applied here; the
// cost boxes are only reported. A line rate of 0 stops the run.
async function fgCostCheck(page) {
  const costs = await costFields(page);
  const line = await gridLine(page);
  log('  FG cost fields (not changed): ' + JSON.stringify(costs) + ' line UnitPrice ' + line.UnitPrice + ' Gross ' + line.Gross);
  if (!(num(line.UnitPrice) > 0)) throw new Error(`FG line rate is 0 (UnitPrice "${line.UnitPrice}"); nothing saved`);
  return costs;
}

// Narration (owner 2026-12-04): "Entered by AI - DASH-WIP-<id>" [+ " - <note>"]. The ref stays in
// it so a voucher can always be traced back to its dashboard challan.
function narrationText(ref, note) {
  return 'Entered by AI - ' + ref + (note ? ' - ' + note : '');
}
async function setNarration(page, ref, note) {
  await page.locator('#CommonNarration').fill(narrationText(ref, note));
}

// What the save call's decoded body must start with (checked by the guard, see postWindowAllows).
function saveHeadNew() {
  // FG Receipt (41043): new voucher only (DocID 0); its prefix is not seen yet, so any short prefix.
  if (FG) return /^\[41043,0,"[A-Za-z0-9\/ -]{0,15}","\d{1,7}",/;
  return /^\[40999,0,"\d{2}-\d{2}\/","\d{1,7}",/;
}
function saveHeadEdit(prefix, no) {
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return new RegExp('^\\[40999,[1-9]\\d{0,9},"' + esc(prefix) + '","' + esc(no) + '",');
}

// Open a saved RFP by Doc No on the open form (GetEditData). Only a voucher whose narration carries
// this challan's ref is accepted: the robot never edits a hand-made voucher.
async function openSaved(page, edit, row) {
  const st0 = await docState(page);
  if (st0.prefix !== edit.prefix) throw new Error(`Doc No prefix is "${st0.prefix}", expected "${edit.prefix}" (nothing changed)`);
  await page.evaluate(() => {
    const vis = (e) => !!(e && e.offsetParent);
    const lab = [...document.querySelectorAll('label, span, div')].find((e) => vis(e) && /^\s*Doc No\s*\*?\s*$/.test(e.textContent || ''));
    let box = lab; for (let i = 0; i < 4 && box && !box.querySelector('input'); i++) box = box.parentElement;
    const inp = box && [...box.querySelectorAll('input')].filter(vis).pop();
    if (inp) inp.setAttribute('data-wip', 'docno');
  });
  const d = page.locator('[data-wip=docno]');
  const loaded = page.waitForResponse((r) => /\/api\/Document\/GetEditData/i.test(r.url()) && r.status() === 200, { timeout: 30000 });
  await d.click(); await d.fill(edit.no); await d.press('Enter');
  await loaded;
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2000);
  const st = await docState(page);
  const narr = await page.locator('#CommonNarration').inputValue().catch(() => '');
  const batch = await page.locator('#dcCCNID34').inputValue().catch(() => '');
  log('  opened ' + edit.prefix + edit.no + ': ' + JSON.stringify({ badge: st.badge, no: st.no, narr, batch }));
  if (st.no !== edit.no || !/^posted$/i.test(st.badge)) throw new Error(`RFP ${edit.prefix}${edit.no} did not open as Posted (badge "${st.badge}", no "${st.no}")`);
  if (!narr.includes(row.ref)) throw new Error(`RFP ${edit.prefix}${edit.no} is not this challan's voucher (narration "${narr}" has no ${row.ref}); change it by hand`);
  if (norm(batch) !== norm('Batch ' + row.batch)) throw new Error(`RFP ${edit.prefix}${edit.no} is for "${batch}", expected "Batch ${row.batch}"`);
}

// RFP number in PACT's own words: "RFP-26-27/10115", "26-27/10115". Pure, tested.
function findRfpNo(text) {
  const m = /\b(?:RFP-)?(\d{2}-\d{2}\/\d{3,7})\b/.exec(String(text || ''));
  return m ? m[1] : null;
}

// Doc No on the form: prefix select ("26-27/") + number box, and the status badge ("Draft").
async function docState(page) {
  return page.evaluate(() => {
    const vis = (e) => !!(e && e.offsetParent);
    const lab = [...document.querySelectorAll('label, span, div')].find((e) => vis(e) && /^\s*Doc No\s*\*?\s*$/.test(e.textContent || ''));
    let box = lab; for (let i = 0; i < 4 && box && !box.querySelector('input'); i++) box = box.parentElement;
    const sel = box && box.querySelector('select'); const inp = box && [...box.querySelectorAll('input')].filter(vis).pop();
    const badge = [...document.querySelectorAll('span, div, label')].find((e) => vis(e) && e.children.length === 0 && /^\s*(Draft|Posted|Approved|Saved)\s*$/i.test(e.textContent || ''));
    const toasts = [...document.querySelectorAll('.toast, .toast-message, .toast-title, [role=alert], .swal2-html-container, .swal2-title, .alert')]
      .filter(vis).map((e) => (e.innerText || '').trim()).filter(Boolean);
    return { prefix: sel ? (sel.options[sel.selectedIndex] || {}).text || '' : '', no: inp ? inp.value : '', badge: badge ? badge.textContent.trim() : '', toasts };
  });
}

// Toolbar Post button: <button class="secondary-btn" title="Post"><i ...></i>Post</button>
// (worker trace 2026-12-04 09:04). getByRole(name 'Post') + visible found nothing on the worker, so
// match the exact title and report what the page shows (dry runs log this too, read-only).
async function postButton(page) {
  const all = page.locator('button[title="Post"]');
  const n = await all.count();
  const diag = [];
  for (let i = 0; i < n; i++) {
    const b = all.nth(i);
    diag.push(await b.evaluate((e) => {
      const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
      let hid = null; for (let a = e; a; a = a.parentElement) { const c = getComputedStyle(a); if (c.display === 'none' || c.visibility === 'hidden') { hid = (a.tagName + '.' + a.className).slice(0, 60); break; } }
      return { text: (e.innerText || '').trim(), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), disabled: e.disabled, pe: cs.pointerEvents, hiddenBy: hid,
        vw: innerWidth, top: (document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) || {}).outerHTML?.slice(0, 80) || null };
    }));
  }
  const ok = diag.map((d, i) => (d.w > 0 && d.h > 0 && !d.hiddenBy && !d.disabled ? i : -1)).filter((i) => i >= 0);
  return { btn: ok.length === 1 ? all.nth(ok[0]) : null, diag };
}

// Post (owner 2026-12-04 "Yes, robot posts"). One click on the toolbar's Post, with the guard's
// post window open only for this click. Never clicks Post twice. If PACT asks "are you sure"
// (browser confirm) it is accepted; any other prompt or an in-app question stops the run.
// Returns the RFP number; if writes went through but no number can be read, it throws a
// "POSTED? check PACT" error so the queue row goes to failed (never retried by itself).
async function post(page, guard, outDir, { saveHead = saveHeadNew(), edit = null } = {}) {
  const before = await docState(page);
  log('  before Post: ' + JSON.stringify(before));
  if (!edit && !/^draft$/i.test(before.badge)) throw new Error(`form is not a Draft before Post (badge "${before.badge}")`);
  if (edit && before.no !== edit.no) throw new Error(`form shows Doc No "${before.no}", expected ${edit.no} (nothing saved)`);
  const pb = await postButton(page);
  log('  Post button: ' + JSON.stringify(pb.diag));
  if (!pb.btn) throw new Error('Post button not found exactly once on screen (nothing posted): ' + JSON.stringify(pb.diag).slice(0, 300));
  const dialogs = [];
  const onDialog = async (d) => {
    dialogs.push({ type: d.type(), message: d.message() });
    log(`  browser ${d.type()}: ${d.message()}`);
    if (d.type() === 'confirm' && dialogs.length === 1 && guard.postWindow && guard.postWindow.open) await d.accept();
    else await d.dismiss();
  };
  const responses = [];
  const onResp = async (r) => {
    const w = guard.postWindow; if (!w) return;
    const p = r.url();
    if (!w.allowed.some((a) => p.includes('/api/' + a.path))) return;
    let body = ''; try { body = await r.text(); } catch {}
    responses.push({ path: p.replace(/^.*\/api\//, '').split('?')[0], status: r.status(), body: body.slice(0, 20000) });
  };
  page.on('dialog', onDialog);
  page.on('response', onResp);
  guard.postWindow = { open: true, max: 3, allowed: [], saveHead, doc: FG ? '41043' : '40999' };
  try {
    await pb.btn.scrollIntoViewIfNeeded();
    await pb.btn.click();
    // Wait for the save call(s) to finish, then for the form to settle.
    const t0 = Date.now();
    while (Date.now() - t0 < 60000) {
      await page.waitForTimeout(1000);
      if (guard.postWindow.allowed.length && responses.length >= guard.postWindow.allowed.length) break;
    }
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(2000);
  } finally {
    guard.postWindow.open = false;
    page.off('dialog', onDialog);
    page.off('response', onResp);
  }
  const after = await docState(page);
  const record = { before, after, dialogs, allowed: guard.postWindow.allowed, responses };
  fs.writeFileSync(path.join(outDir, 'post-capture.json'), JSON.stringify(record, null, 2));
  log('  after Post: ' + JSON.stringify(after));
  log('  post window: ' + JSON.stringify(guard.postWindow.allowed.map((a) => a.path)) + ' responses ' + JSON.stringify(responses.map((r) => [r.path, r.status, r.body.slice(0, 300)])));
  await page.screenshot({ path: path.join(outDir, 'after-post.png'), fullPage: true }).catch(() => {});
  // PACT refuses the FG receipt while the job's Issue voucher is not posted (alert seen 2026-12-07).
  if (!guard.postWindow.allowed.length && dialogs.some((d) => /issue voucher posting process has not been completed/i.test(d.message))) {
    throw new Error('PACT: the Issue voucher for this job is not posted yet. Post the issue in PACT, then press Retry (nothing saved)');
  }
  if (!guard.postWindow.allowed.length) {
    const blocked = guard.blocked.slice(-5).map((b) => b.method + ' ' + b.path).join(', ');
    throw new Error(`Post sent nothing to PACT (nothing saved); last blocked: ${blocked || 'none'}`);
  }
  const bad = responses.find((r) => r.status >= 400);
  const doc = findRfpNo(responses.map((r) => r.body).join(' ')) || findRfpNo(after.toasts.join(' '))
    || (!/^draft$/i.test(after.badge) && after.prefix && /^\d+$/.test(after.no) ? after.prefix + after.no : null);
  if (bad && !doc) throw new Error(`POSTED? check PACT: save call ${bad.path} returned ${bad.status}: ${bad.body.slice(0, 200)}`);
  if (!doc) throw new Error(`POSTED? check PACT: ${guard.postWindow.allowed.length} save call(s) went through but no RFP number was read (form ${after.prefix}${after.no}, badge "${after.badge}")`);
  if (edit && doc.replace(/^RFP-/, '') !== edit.prefix + edit.no) throw new Error(`POSTED? check PACT: edit of ${edit.prefix}${edit.no} came back as ${doc}`);
  return FG ? doc.replace(/^RFP-/, '') : 'RFP-' + doc.replace(/^RFP-/, '');
}

// Edit flow (owner 2026-12-04 "update our code the same way as the 10121 fix"): open the robot's own
// saved RFP, set the new Qty (+ narration), recalculate cost, re-post the SAME voucher.
async function runEdit(sess, row, outDir) {
  const { page } = sess;
  await openNewRfp(page);
  await openSaved(page, row.edit, row);
  await setQty(page, row.qty);
  await setNarration(page, row.ref, row.note);
  await costCalc(page, sess.guard);
  // The line keeps its old rate until its Qty is committed again with the new header UnitCost
  // (edit dry run 2026-12-04), so type the same Qty once more, then recalculate.
  await setQty(page, row.qty);
  const costs = await costCalc(page, sess.guard);
  // After a qty change the line must carry the whole batch cost again (Gross = TotalCost).
  const line = await gridLine(page);
  const gross = num(line.Gross), total = num(costs.TotalCost);
  log('  edit check: Gross ' + gross + ' vs TotalCost ' + total);
  if (!(total > 0) || Math.abs(gross - total) > 0.05) throw new Error(`after the qty change Gross ${gross} != TotalCost ${total}; PACT did not recalculate (nothing saved)`);
  const shot = path.join(outDir, 'filled.png');
  await page.screenshot({ path: shot, fullPage: true });
  if (!ARMED) {
    log('  dry run: edit of ' + row.edit.prefix + row.edit.no + ' filled, Post not clicked');
    process.stdout.write(JSON.stringify({ ok: true, status: 'dry', shot, blocked: sess.guard.blocked.length }));
    await J.closeSession(sess);
    return 0;
  }
  const doc = await post(page, sess.guard, outDir, { saveHead: saveHeadEdit(row.edit.prefix, row.edit.no), edit: row.edit });
  process.stdout.write(JSON.stringify({ ok: true, status: 'posted', doc, shot, blocked: sess.guard.blocked.length }));
  await J.closeSession(sess);
  return 0;
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = process.env.PMR_WEB_OUT || path.join(__dirname, 'run-output', 'wip-' + stamp);
  let sess, shot = null, loggedIn = false;
  try {
    const row = validRow(JSON.parse(fs.readFileSync(process.env.WIP_ROW_FILE || '', 'utf8')));
    sess = await J.openSession({ outDir, log, headless: process.env.HEADED !== '1', trace: true, profile: KIND.profile });
    await J.login(sess);
    loggedIn = true;
    const { page } = sess;
    // Keep PACT's own cost answer (SpExt_ConsumtionCost, a read) so a "no MaterialCost" stop can
    // say what PACT returned for this job + batch.
    page.on('response', async (r) => {
      try {
        if (!/\/api\/Document\/GetData/i.test(r.url()) || !/SpExt_ConsumtionCost/i.test(r.url() + (r.request().postData() || ''))) return;
        sess.costAnswer = (await r.text()).slice(0, 600);
        let body = r.request().postData() || '';
        try { const j = JSON.parse(body); if (j && typeof j.al === 'string') body = Buffer.from(j.al, 'base64').toString('utf8'); } catch (e) { /* plain */ }
        sess.costAsk = (r.url().split('?')[1] || '') + ' | ' + body.slice(0, 800);
        if (process.env.WIP_COST_DEBUG === '1') process.stderr.write('PACT cost ask: ' + sess.costAsk + '\nPACT cost answer: ' + sess.costAnswer + '\n');
      } catch (e) { /* ignore */ }
    });
    // FG: real Post switched on by the owner 2026-12-07 ("Yes, switch to real"). Editing a saved
    // FG receipt is not built: a change after saving is done by hand in PACT.
    if (FG && row.edit) throw new Error('FG robot does not edit a saved FG receipt: change it by hand in PACT (nothing saved)');
    if (FG) page.on('response', async (r) => { if (/QueryCode=DOC020/i.test(r.url())) log('  FG DOC020 answer: ' + (await r.text().catch(() => '')).slice(0, 1500)); });
    if (FG) page.on('requestfailed', (r) => { if (/\/api\/Common\/GetDataSet\b/i.test(r.url())) log('  FG blocked GetDataSet: ' + decodeURIComponent(r.url().split('?')[1] || '').slice(0, 300)); });
    if (row.edit) return await runEdit(sess, row, outDir);
    if (FG) {   // one lot per challan (owner 2026-12-08): a Retry after a lot was made goes by hand
      const c = fgLotConflict(readFgLots(), row.ref, null);
      if (c) { const e = new Error(fgLotStopText(c)); e.manual = true; throw e; }
    }
    const pending = await openNewRfp(page, sess);
    const hit = findPendingJob(pending, row.job_name);
    if (!hit) {
      process.stdout.write(JSON.stringify({ ok: true, status: 'not_pending', note: `job not in PACT pending list (${pending.length} jobs); material not issued yet?` }));
      await J.closeSession(sess);
      return 0;
    }
    await pickPendingJob(page, hit.name);   // Pending List search, like staff (owner 2026-12-04)
    // Lot record only on a real (armed) post, only for this job + date (owner 2026-12-04).
    if (ARMED) sess.guard.lotWindow = { open: true, kind: 'job', max: 1, allowed: [], jobName: hit.name, date: pactDate(row.production_date) };
    try { await linkInfo(page, sess); } finally { if (sess.guard.lotWindow) sess.guard.lotWindow.open = false; }
    await setBatch(page, row.batch);
    await setQty(page, row.qty);
    // MaterialCost (SpExt_ConsumtionCost after Batch Allocation) empty = material issue not posted;
    // PACT would refuse Post. Stop here, BEFORE Save & Add creates a lot record (auto run 2026-12-04
    // 17:57: Orange Ice Tea made lot records, then failed on this check in costCalc). Checked after
    // Qty, not before: waiting for it before Qty left the line rate at 0 (Pizza Base test 18:05).
    let mc = FG ? '1' : '';   // FG: no MaterialCost box on the form; the line rate is checked instead
    for (let i = 0; i < 20 && !(num(mc) > 0); i++) { mc = (await costFields(page)).MaterialCost; if (!(num(mc) > 0)) await page.waitForTimeout(500); }
    if (!(num(mc) > 0)) { process.stderr.write("PACT cost answer (SpExt_ConsumtionCost): " + (sess.costAnswer || "none seen") + "\n"); throw new Error(`PACT shows no MaterialCost for this batch ("${mc || ""}"): material issue not posted yet? (nothing saved)`); }
    const lot = await lotDialog(page, row.production_date, sess, row.ref);
    log('  lot dialog: ' + (lot ? 'filled and saved' : 'not shown'));
    if (lot) log('  grid line after lot: ' + JSON.stringify(await gridLine(page)));
    await setNarration(page, row.ref, row.note);
    if (FG) await fgCostCheck(page); else await costCalc(page, sess.guard);
    shot = path.join(outDir, 'filled.png');
    await page.screenshot({ path: shot, fullPage: true });
    if (!ARMED) {
      log('  dry run: Post button seen as ' + JSON.stringify((await postButton(page)).diag) + ' (not clicked)');
      process.stdout.write(JSON.stringify({ ok: true, status: 'dry', shot, blocked: sess.guard.blocked.length }));
      await J.closeSession(sess);
      return 0;
    }
    const doc = await post(page, sess.guard, outDir);
    process.stdout.write(JSON.stringify({ ok: true, status: 'posted', doc, shot, blocked: sess.guard.blocked.length }));
    await J.closeSession(sess);
    return 0;
  } catch (e) {
    if (e && e.dryStop && !ARMED && sess) {   // planned end of a test run (lot-tracked item), not a failure
      shot = path.join(outDir, 'dry-stop.png');
      await sess.page.screenshot({ path: shot, fullPage: true }).catch(() => { shot = null; });
      log('  dry run: ' + e.message);
      process.stdout.write(JSON.stringify({ ok: true, status: 'dry', stop: e.dryStop, note: e.message, shot, blocked: sess.guard.blocked.length }));
      await J.closeSession(sess).catch(() => {});
      return 0;
    }
    // before_login: the stop came before PACT's form was opened (Chrome connect / login), so
    // nothing can have been saved; wip_agent.py may reopen Chrome and run once more.
    let msg = String(e && e.message ? e.message : e).split('\n')[0];
    // FG: a lot was saved by this try but the receipt was not: say so, the challan goes by hand.
    if (FG && sess && sess.fgLotMade && !msg.includes(sess.fgLotMade)) msg = msg.replace(/\s*\(?nothing (saved|posted)\)?\s*$/i, '') + `. Lot ${sess.fgLotMade} WAS made in PACT by this try: enter this challan by hand using lot ${sess.fgLotMade}`;
    process.stdout.write(JSON.stringify({ ok: false, error: msg, shot, before_login: !loggedIn }));
    if (sess) await J.closeSession(sess, { failed: true }).catch(() => {});
    return 1;
  }
}

if (require.main === module) main().then((c) => process.exit(c));

module.exports = { fgLotConflict, fgLotStopText, pickPendingJob, fgLotDates, fgShelfLife, pickFgStage, findPendingJob, validRow, lotDates, rowMatches, findRfpNo, narrationText, saveHeadNew, saveHeadEdit, pactDate };
