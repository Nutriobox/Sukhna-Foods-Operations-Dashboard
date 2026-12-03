/**
 * "Sync from PACT" button on the WIP / FG page (owner 2026-12-04: live fetch of the
 * Process Flow report, plus the 30-min auto refresh).
 *
 *   POST { source? }  -> queues a read in Supabase `pact_sync_requests` (sql/pact_live_sync.sql)
 *                        -> { ok, request }  (an already queued/running request is reused)
 *   GET               -> { ok, request, last_synced }  (latest request + Process Flow freshness)
 *
 * The EC2 worker checks the queue every minute (pact-worker/run-reports-request.sh), reads
 * the three PACT reports READ-ONLY and marks the request done/error. Nothing here touches PACT.
 * Like /api/wip-entries, anyone who can open the page may use it (owner 2026-12-03), so
 * requests are throttled: one open request at a time, and not more than one per 2 minutes.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const MIN_GAP_MS = 2 * 60 * 1000;
const STUCK_MS = 30 * 60 * 1000;   // a request open this long is treated as abandoned

type Req = { id: number; status: string; requested_at: string; started_at: string | null; finished_at: string | null; note: string | null };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
const sbHeaders = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

async function latest(): Promise<Req | null> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/pact_sync_requests?select=id,status,requested_at,started_at,finished_at,note&order=id.desc&limit=1`,
    { headers: sbHeaders(), cache: "no-store" });
  if (!r.ok) throw new Error("requests " + r.status);
  return ((await r.json()) as Req[])[0] || null;
}

async function lastSynced(): Promise<string | null> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/pact_process_flow_cache?select=synced_at&order=synced_at.desc&limit=1`,
    { headers: sbHeaders(), cache: "no-store" });
  if (!r.ok) return null;
  return ((await r.json()) as { synced_at: string }[])[0]?.synced_at || null;
}

export async function GET() {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const [request, synced] = await Promise.all([latest(), lastSynced()]);
    return json({ ok: true, request, last_synced: synced });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let source = "wip-page";
  try {
    const b = await req.json();
    if (b && (b.source === "fg-page" || b.source === "wip-page")) source = b.source;
  } catch { /* body optional */ }
  try {
    const cur = await latest();
    const now = Date.now();
    if (cur) {
      const open = cur.status === "queued" || cur.status === "running";
      if (open && now - Date.parse(cur.requested_at) < STUCK_MS) return json({ ok: true, request: cur, reused: true });
      if (!open && now - Date.parse(cur.requested_at) < MIN_GAP_MS) return json({ ok: true, request: cur, reused: true });
    }
    const r = await fetch(`${SUPABASE_URL}/rest/v1/pact_sync_requests`, {
      method: "POST",
      headers: sbHeaders({ "content-type": "application/json", Prefer: "return=representation" }),
      body: JSON.stringify([{ source }]),
      cache: "no-store",
    });
    if (!r.ok) return json({ ok: false, error: "unavailable" });
    const [row] = (await r.json()) as Req[];
    return json({ ok: true, request: row, reused: false });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
