/**
 * Was the dashboard updated since this page was opened? An open page keeps its old code until it is refreshed (owner 2026-12-29: the old
 * Save button; 2026-12-31: bill 1230 without its products, half an hour after the update). Asked when a bill is opened for PACT.
 * Test: tests/fresh-page.test.mjs
 */
const FILE = /\/_next\/static\/chunks\/app\/page[^"'?\\]*\.js/;
/** `now`: the page as the server gives it. False when either side cannot be told. */
export function outdated(scripts: string[], now: string): boolean {
  const mine = scripts.map((s) => FILE.exec(s)?.[0]).find(Boolean), live = FILE.exec(now)?.[0];
  return !!mine && !!live && mine !== live;
}
const KEY = "si-reopen";
/** Refreshes an outdated page and opens the same bill again. At most once a minute, so it can never go round in circles. */
export async function refreshIfOutdated(billId: number): Promise<void> {
  const t0 = Date.now();
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY + "-at") || 0) < 60000) return;
    const now = await (await fetch("/", { cache: "no-store", signal: AbortSignal.timeout(4000) })).text();
    if (Date.now() - t0 > 4000 || !outdated(Array.from(document.scripts, (s) => s.src), now)) return;
    sessionStorage.setItem(KEY + "-at", String(Date.now())); sessionStorage.setItem(KEY, String(billId));
    location.reload();
  } catch { /* offline: goes on as it is */ }
}
/** The bill that was open when the page refreshed itself; once. */
export function billToReopen(): number | null {
  try { const v = Number(sessionStorage.getItem(KEY)); sessionStorage.removeItem(KEY); return v > 0 ? v : null; } catch { return null; }
}
