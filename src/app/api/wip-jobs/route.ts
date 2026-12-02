/**
 * Read-only Jobs list for the WIP page, served from the `pact_jobs_cache`
 * table (filled by the read-only sync on the PACT box). This route NEVER
 * writes anything and never touches PACT.
 *
 * PUBLIC READ-ONLY: the Jobs list (job codes, names and production dates — no
 * PII) is served to anyone, so the live WIP page shows the cached PACT jobs
 * without requiring a login. Writes elsewhere (/api/wip-entries) remain gated by
 * requireAdmin; this route has no write path. It reads the cache and returns:
 *   { source: "pact",  last_synced, jobs }   rows found
 *   { source: "empty", last_synced }         cache has no rows yet
 *   { source: "error" }                      Supabase unreachable / misconfigured
 * The live WIP page treats anything other than "pact" rows as "PACT data
 * unavailable" and never shows sample data. "sample" is reached only on
 * localhost with ?sample=1, never from this route's real-data path.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function sb(path: string) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` },
    cache: "no-store",
  });
}

// Most recent successful sync time, so an empty cache can still report "last synced".
async function lastOkSync(): Promise<string | null> {
  try {
    const res = await sb(
      "pact_jobs_sync_runs?status=eq.ok&select=finished_at&order=finished_at.desc&limit=1",
    );
    if (!res.ok) return null;
    const rows = (await res.json()) as { finished_at: string | null }[];
    return Array.isArray(rows) && rows[0] ? rows[0].finished_at : null;
  } catch {
    return null;
  }
}

type CacheRow = {
  job_code: string;
  order_code: string | null;
  name: string | null;
  production_date: string | null;
  synced_at: string | null;
};

export async function GET() {
  // Public read-only: the Jobs list (codes/names/dates, no PII) is served to
  // everyone so the live page shows cached PACT jobs without a login.
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return json({ ok: true, source: "error" });
  }

  try {
    const res = await sb(
      "pact_jobs_cache?select=job_code,order_code,name,production_date,synced_at&order=production_date.desc,job_code.desc",
    );
    if (!res.ok) return json({ ok: true, source: "error" });
    const rows = (await res.json()) as CacheRow[];
    if (!Array.isArray(rows) || rows.length === 0) {
      return json({ ok: true, source: "empty", last_synced: await lastOkSync() });
    }

    // Group flat rows by production_date -> the same shape the WIP list expects.
    const byDate = new Map<string, { date: string; code: string; jobs: { code: string; name: string }[] }>();
    let lastSynced = "";
    for (const r of rows) {
      const date = r.production_date || "";
      if (!date) continue;
      if (r.synced_at && r.synced_at > lastSynced) lastSynced = r.synced_at;
      if (!byDate.has(date)) byDate.set(date, { date, code: r.order_code || "", jobs: [] });
      const g = byDate.get(date)!;
      if (!g.code && r.order_code) g.code = r.order_code;
      g.jobs.push({ code: r.job_code, name: r.name || r.job_code });
    }

    const jobs = [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
    return json({ ok: true, source: "pact", last_synced: lastSynced || (await lastOkSync()), jobs });
  } catch {
    return json({ ok: true, source: "error" });
  }
}
