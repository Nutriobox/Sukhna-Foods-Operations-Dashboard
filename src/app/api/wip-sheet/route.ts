import { requireAdmin, authEnforced } from "@/lib/dashboard-auth";

/**
 * Read-only WIP sheet for one production date, served from `wip_sheet_cache`
 * (filled by the read-only PACT sheet sync on the PACT box). NEVER writes,
 * never touches PACT.
 *
 * SAFE BY DEFAULT — real rows are returned ONLY when
 *   (a) dashboard auth is enforced (DASHBOARD_AUTH_ENFORCED=true), AND
 *   (b) the caller is a signed-in admin.
 * Otherwise it returns { source: "sample" } with NO rows, so wiring the cache
 * can never leak real data while auth is off. The WIP page treats anything
 * other than fresh "pact" rows as "Not connected", and only shows sample
 * numbers on localhost with ?sample=1 (never from this route).
 *
 * Shape (authed admin):
 *   { source:"pact", date, items:[ { item_code, item_name, ideal_wip,
 *                                    batches:[ {batch, punched_wip}, ... ] } ] }
 *   { source:"empty", date }     no rows cached for this date
 *   { source:"error" }           Supabase unreachable / misconfigured / bad input
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function sb(path: string) {
  return fetch(`${SUPABASE_URL.replace(/\/$/, "")}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` },
    cache: "no-store",
  });
}

type SheetRow = {
  production_date: string | null;
  item_code: string;
  item_name: string | null;
  ideal_wip: number | null;
  batch: number | null;
  punched_wip: number | null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request) {
  const date = new URL(req.url).searchParams.get("date") || "";

  // Real rows only for a signed-in admin with auth enforced; else no rows.
  const gate = await requireAdmin(req);
  if (!authEnforced() || !gate.ok || !gate.authed) {
    return json({ ok: true, source: "sample", date });
  }
  if (!SUPABASE_URL || !SERVICE_KEY || !DATE_RE.test(date)) {
    return json({ ok: true, source: "error", date });
  }

  try {
    const res = await sb(
      `wip_sheet_cache?production_date=eq.${encodeURIComponent(date)}` +
        `&select=production_date,item_code,item_name,ideal_wip,batch,punched_wip` +
        `&order=item_code.asc,batch.asc`,
    );
    if (!res.ok) return json({ ok: true, source: "error", date });
    const rows = (await res.json()) as SheetRow[];
    if (!Array.isArray(rows) || rows.length === 0) {
      return json({ ok: true, source: "empty", date });
    }

    // Group flat rows into one entry per item with its batch list.
    const byItem = new Map<
      string,
      { item_code: string; item_name: string; ideal_wip: number; batches: { batch: number; punched_wip: number }[] }
    >();
    for (const r of rows) {
      const code = r.item_code;
      if (!code) continue;
      if (!byItem.has(code)) {
        byItem.set(code, {
          item_code: code,
          item_name: r.item_name || code,
          ideal_wip: Number(r.ideal_wip) || 0,
          batches: [],
        });
      }
      const it = byItem.get(code)!;
      if (!it.ideal_wip && r.ideal_wip) it.ideal_wip = Number(r.ideal_wip) || 0;
      if (r.batch != null) it.batches.push({ batch: Number(r.batch), punched_wip: Number(r.punched_wip) || 0 });
    }

    const items = [...byItem.values()];
    return json({ ok: true, source: "pact", date, items });
  } catch {
    return json({ ok: true, source: "error", date });
  }
}
