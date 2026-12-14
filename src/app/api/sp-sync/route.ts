/**
 * Secondary Packing: sync its own data (table sp_packing_snapshots). The PMR page's twin is
 * /api/sync-costing; this one needs no PACT login because the worker already saves PACT's
 * Process Flow report per production date in Storage.
 *
 *   POST                 -> rebuild the snapshots of the recent dates whose report changed
 *   POST ?date=YYYY-MM-DD -> only that date
 *   POST ?force=1         -> rebuild even when the report did not change
 *        -> { ok, report_synced_at, built: [{ date, result: built | unchanged | no_report | failed, rows }] }
 *   GET                  -> the newest snapshot attempt per recent date (no data), to look at
 *
 * Writes only table sp_packing_snapshots. Nothing is sent to PACT, no robot is involved.
 */
import { DATE_RE, configured, json, latestAttempts, refresh, reportDates, sinceIso } from "@/lib/sp-store";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

let lastForce = 0; // a forced rebuild at most every 20 s per server instance

export async function POST(req: Request) {
  if (!configured()) return json({ ok: false, error: "not_connected" });
  const u = new URL(req.url);
  const date = u.searchParams.get("date") || "";
  if (date && !DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
  let force = u.searchParams.get("force") === "1";
  if (force && Date.now() - lastForce < 20000) force = false;
  if (force) lastForce = Date.now();
  try {
    const r = await refresh({ date: date || undefined, force });
    return json({ ok: true, ...r });
  } catch (e) {
    const msg = String((e as Error).message || e);
    return json({ ok: false, error: msg === "no_table" ? "no_table" : msg.slice(0, 200) });
  }
}

export async function GET() {
  if (!configured()) return json({ ok: false, error: "not_connected" });
  try {
    const [dates, last] = await Promise.all([reportDates(), latestAttempts(sinceIso())]);
    return json({
      ok: true,
      snapshots: dates.map((d) => {
        const s = last.get(d);
        return s ? { date: d, synced_at: s.synced_at, status: s.status, row_count: s.row_count, source: s.source, error: s.error || "" } : { date: d, status: "none" };
      }),
    });
  } catch (e) {
    const msg = String((e as Error).message || e);
    return json({ ok: false, error: msg === "no_table" ? "no_table" : msg.slice(0, 200) });
  }
}
