import { requireAdmin, authEnforced } from "@/lib/dashboard-auth";

/**
 * Submit target for the daily WIP entry screen. Records the user's Challan WIP
 * entries into a new `wip_entries` table. It NEVER writes to PACT.
 *
 * SAFE BY DEFAULT — it writes ONLY when
 *   (a) dashboard auth is enforced (DASHBOARD_AUTH_ENFORCED=true), AND
 *   (b) the caller is a signed-in admin, AND
 *   (c) Supabase + the wip_entries table are reachable.
 * In every other case it writes nothing and returns
 *   { ok:true, saved:false, source:"not_connected" }
 * so this endpoint is inert until the store is live and auth is on. There is no
 * path from here into PACT; posting to PACT (if ever wanted) is a separate,
 * explicitly-armed worker step, not this route.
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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type InEntry = { item_code?: unknown; item_name?: unknown; batch?: unknown; challan_wip?: unknown };

export async function POST(req: Request) {
  // Only an authed admin may ever write; otherwise inert (no write).
  const gate = await requireAdmin(req);
  if (!authEnforced() || !gate.ok || !gate.authed) {
    return json({ ok: true, saved: false, source: "not_connected" });
  }
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return json({ ok: true, saved: false, source: "not_connected" });
  }

  let body: { date?: unknown; entries?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }

  const date = typeof body?.date === "string" ? body.date : "";
  const rawEntries = Array.isArray(body?.entries) ? (body!.entries as InEntry[]) : [];
  if (!DATE_RE.test(date) || rawEntries.length === 0) {
    return json({ ok: false, error: "bad_input" }, 400);
  }

  // Validate / normalise. Batch 1..3, challan a finite non-negative number.
  const rows: {
    production_date: string;
    item_code: string;
    item_name: string | null;
    batch: number;
    challan_wip: number;
    entered_by: string | null;
  }[] = [];
  for (const e of rawEntries) {
    const item_code = typeof e.item_code === "string" ? e.item_code.trim() : "";
    const batch = Number(e.batch);
    const challan = Number(e.challan_wip);
    if (!item_code || !(batch >= 1 && batch <= 3) || !Number.isFinite(challan) || challan < 0) {
      return json({ ok: false, error: "bad_entry" }, 400);
    }
    rows.push({
      production_date: date,
      item_code,
      item_name: typeof e.item_name === "string" ? e.item_name : null,
      batch,
      challan_wip: challan,
      entered_by: gate.email || null,
    });
  }

  try {
    // Upsert on (production_date, item_code, batch) so a re-submit updates in place.
    const res = await fetch(
      `${SUPABASE_URL.replace(/\/$/, "")}/rest/v1/wip_entries?on_conflict=production_date,item_code,batch`,
      {
        method: "POST",
        headers: {
          apikey: SERVICE_KEY,
          authorization: `Bearer ${SERVICE_KEY}`,
          "content-type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify(rows),
        cache: "no-store",
      },
    );
    if (!res.ok) {
      // Table missing / not migrated yet => treat as not connected, write nothing.
      return json({ ok: true, saved: false, source: "not_connected" });
    }
    return json({ ok: true, saved: true, count: rows.length });
  } catch {
    return json({ ok: true, saved: false, source: "not_connected" });
  }
}
