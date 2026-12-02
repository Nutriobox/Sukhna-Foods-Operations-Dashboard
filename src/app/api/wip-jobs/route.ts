import { requireAdmin, authEnforced } from "@/lib/dashboard-auth";

/**
 * Read-only Jobs list for the WIP page, served from the `pact_jobs_cache`
 * table (filled by the read-only sync on the PACT box). This route NEVER
 * writes anything and never touches PACT.
 *
 * SAFE BY DEFAULT: real job data is returned ONLY when
 *   (a) dashboard auth is enforced (DASHBOARD_AUTH_ENFORCED=true), AND
 *   (b) the caller is a signed-in admin.
 * In every other case — auth off, not signed in, empty cache, or any error —
 * it returns { source: "sample" } and NO real rows, so the WIP page falls back
 * to its clearly-labelled sample data. This means wiring up the cache can never
 * leak real job data while auth is still off.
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

type CacheRow = {
  job_code: string;
  order_code: string | null;
  name: string | null;
  production_date: string | null;
  synced_at: string | null;
};

export async function GET(req: Request) {
  // Fall back to sample unless we can prove the caller is an authed admin.
  const gate = await requireAdmin(req);
  if (!authEnforced() || !gate.ok || !gate.authed) {
    return json({ ok: true, source: "sample" });
  }
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return json({ ok: true, source: "sample" });
  }

  try {
    const res = await sb(
      "pact_jobs_cache?select=job_code,order_code,name,production_date,synced_at&order=production_date.desc,job_code.desc",
    );
    if (!res.ok) return json({ ok: true, source: "sample" });
    const rows = (await res.json()) as CacheRow[];
    if (!Array.isArray(rows) || rows.length === 0) {
      return json({ ok: true, source: "sample" });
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
    return json({ ok: true, source: "pact", last_synced: lastSynced || null, jobs });
  } catch {
    return json({ ok: true, source: "sample" });
  }
}
