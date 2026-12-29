// bom_read.js — READ-ONLY: Ideal WIP / FG per batch from PACT BOMs, for the WIP / FG pages.
//
// Owner 2026-12-04: "Yes, both" (load missing BOMs now + make it automatic) and approved the
// guard calls: Bill Of Materials list (cost centre 76, grid view 243), GetScreenInfo (76) and
// Inventory/GetBOM. Nothing is saved: the Edit BOM screen's Save / Delete calls are not on the
// guard's allowlist, and this script never clicks them.
//
// Path in PACT (same clicks as a person, captured 2026-12-04): Home > Flows > "Bill Of Materials"
// (loads the BOM list), type the BOM code in the list's Search box + Enter, double-click the row
// whose BOM Code cell is exactly that code (opens Edit BOM: GET Inventory/GetBOM), back to the list.
//
// Input: JSON array of product keys (see lib/bom.js productKey) in the file named by BOM_WANTED_FILE.
// Output: ONE JSON object on STDOUT (logs on STDERR), for bom_sync.py:
//   { ok, source:"pact", list:<BOM list size>, rows:[pact_bom_ideal rows], read:[codes],
//     no_wip:[codes], failed:[{code,error}], missing:[keys], ambiguous:[{key,codes}], blocked, login }
// Run on the worker:  node --env-file=/opt/pact-worker/.env bom_read.js
// Env (optional): BOM_MAX (default 40 BOMs per run), HEADED=1.

const fs = require('fs');
const path = require('path');
const J = require('./lib/job-pmr');
const B = require('./lib/bom');

const MAX = Number(process.env.BOM_MAX || 40);
const log = (...a) => console.error(...a);

async function closeGuardDialogs(sess, waitMs = 3000) {
  const { page, guard } = sess;
  const msg = page.getByText(/Failed to execute 'send' on 'XMLHttpRequest'/).filter({ visible: true });
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    if (await msg.count()) {
      const text = (await msg.first().innerText().catch(() => '')) || '';
      const p = (text.match(/\/api\/([A-Za-z_\/]+)/) || [])[1];
      if (!p || !guard.blocked.some((b) => b.path === p)) throw new Error(`PACT error dialog not caused by the guard: ${text.slice(0, 160)}`);
      await page.keyboard.press('Escape');
      await msg.first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
      continue;
    }
    await page.waitForTimeout(250);
  }
}

// Home > Flows tile "Bill Of Materials" -> every BOM row (grid view 243).
// The whole list (1249 rows on 2026-12-04) comes in ONE response. Its body must be awaited
// before returning: run 1 on the box (2026-12-04 06:54 UTC) returned an empty list because a
// response listener was removed while it was still reading the body.
async function readBomList(page) {
  const resp = page.waitForResponse((r) => /\/api\/Common\/GetCostCenterSummary/i.test(r.url()), { timeout: 45000 });
  // Home tile is a link (same locator style as the PMR tile in lib/job-pmr.js).
  await page.getByRole('link', { name: 'Bill Of Materials', exact: true }).filter({ visible: true }).first().click();
  const r = await resp;
  if (r.status() !== 200) throw new Error('BOM list HTTP ' + r.status());
  const j = await r.json();
  const rows = [];
  for (const t of (j.Tables || [])) for (const x of t) if (x && 'BOMCode' in x && 'NodeID' in x) rows.push(x);
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  const byNode = new Map();
  for (const x of rows) byNode.set(x.NodeID, x);
  return [...byNode.values()];
}

const listTab = (page) => page.locator('[role="tab"]').filter({ hasText: /^\s*Bill Of Materials\s*$/ }).filter({ visible: true }).first();

async function readOneBom(sess, bom) {
  const { page } = sess;
  if (await listTab(page).count()) await listTab(page).click();
  const search = page.getByPlaceholder('Search...').filter({ visible: true }).first();
  await search.fill(bom.code);
  await search.press('Enter');
  const cell = page.locator('[role="gridcell"]').filter({ hasText: new RegExp('^\\s*' + bom.code + '\\s*$') }).filter({ visible: true }).first();
  await cell.waitFor({ state: 'visible', timeout: 15000 });
  const resp = page.waitForResponse((r) => /\/api\/Inventory\/GetBOM\?/i.test(r.url())
    && decodeURIComponent(new URL(r.url()).searchParams.get('param') || '').startsWith('[' + bom.id + ','), { timeout: 30000 });
  resp.catch(() => {});   // if the dblclick below throws, this promise must not crash the run later
  // Only a dblclick EVENT (as in the manual capture): Playwright's dblclick() also sends two single
  // clicks, which open the row's quick view (GetCostCenterQuickViewDefn, guard-blocked; box run 2).
  await cell.dispatchEvent('dblclick');
  const r = await resp;
  if (r.status() !== 200) throw new Error('GetBOM HTTP ' + r.status());
  const parsed = B.parseGetBom(await r.json());
  if (parsed.code !== bom.code) throw new Error(`opened ${parsed.code}, expected ${bom.code}`);
  await closeGuardDialogs(sess);
  return parsed;
}

// Office PC copy (owner 2026-12-29 "fixed it" = set up the Ideal refresh here): press PACT's own Signout before the
// browser closes, so this login's licence seat is freed at once (same step as reports_read.js, 2026-12-28). The
// guard here allows only Signout's GET Admin/GetAccessRights [6,GUID,...]. Never throws.
async function signOut(sess) {
  const { page } = sess;
  try {
    const link = page.getByText('Signout', { exact: true }).filter({ visible: true }).first();
    if (!(await link.count())) { log('  sign-out skipped (no Signout on screen)'); return; }
    const done = page.waitForResponse((r) => /\/api\/Admin\/GetAccessRights/i.test(r.url()), { timeout: 8000 }).then((r) => r.status()).catch(() => null);
    await link.click({ timeout: 5000 });
    const status = await done;
    log(`  signed out of PACT (${status === null ? 'no answer' : 'answer ' + status})`);
  } catch (e) { log('  sign-out failed: ' + String(e && e.message ? e.message : e).split('\n')[0].slice(0, 120)); }
}

(async () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = process.env.PMR_WEB_OUT || path.join(__dirname, 'run-output', 'bom-' + stamp);
  let sess;
  try {
    const wanted = JSON.parse(fs.readFileSync(process.env.BOM_WANTED_FILE || '', 'utf8'));
    if (!Array.isArray(wanted) || !wanted.length) throw new Error('BOM_WANTED_FILE has no product keys');
    sess = await J.openSession({ outDir, log, headless: process.env.HEADED !== '1', trace: false });
    await J.login(sess);
    const list = await readBomList(sess.page);
    if (!list.length) throw new Error('Bill Of Materials list came back empty');
    const m = B.matchWanted(list, wanted);
    log(`BOM list ${list.length}; wanted ${wanted.length}: found ${m.found.length}, missing ${m.missing.length}, ambiguous ${m.ambiguous.length}`);
    const rows = [], read = [], noWip = [], noWipKeys = [], failed = [];
    let inARow = 0;
    for (const bom of m.found.slice(0, MAX)) {
      // Box run 2026-12-04 07:16: one slow BOM left a PACT dialog open and the next 20 reads all
      // timed out on it (30 s each). Stop after 3 failures in a row; the rest are tried next run.
      if (inARow >= 3) { failed.push({ code: bom.code, key: bom.key, error: 'skipped after 3 failures in a row' }); continue; }
      try {
        const b = await readOneBom(sess, bom);
        inARow = 0;
        read.push(bom.code);
        const row = B.toIdealRow(b);
        if (row) rows.push(row); else { noWip.push(bom.code); noWipKeys.push(bom.key); }
        log(`  ${bom.code} ${row ? `WIP ${row.ideal_qty} ${row.unit}` : 'no WIP item at Stage 1 (skipped)'}`);
      } catch (e) {
        inARow++;
        failed.push({ code: bom.code, key: bom.key, error: String(e && e.message ? e.message : e).split('\n')[0] });
        log(`  ${bom.code} FAILED: ${failed[failed.length - 1].error}`);
        // Clear whatever is covering the list (guard error dialog, late-opening Edit BOM) before the next one.
        await closeGuardDialogs(sess, 2000).catch(() => {});
        await sess.page.keyboard.press('Escape').catch(() => {});
      }
    }
    process.stdout.write(JSON.stringify({
      ok: true, source: 'pact', list: list.length, rows, read, no_wip: noWip, no_wip_keys: noWipKeys, failed,
      missing: m.missing, ambiguous: m.ambiguous, blocked: sess.guard.blocked.length, login: sess.guard.login,
    }));
    await signOut(sess);
    await J.closeSession(sess, { failed: false });
    process.exit(0);
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e).split('\n')[0] }));
    if (sess) { await signOut(sess); await J.closeSession(sess, { failed: true }).catch(() => {}); }
    process.exit(1);
  }
})();
