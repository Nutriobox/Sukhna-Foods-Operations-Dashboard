/**
 * Dry Store "balance to return" for the WIP page's "Material Return to Store" tab (owner 2026-12-08:
 * "return to the dry store", "Balance to return", "After Stock Production", "Hide packing items").
 * Source: Supabase public.pact_dry_store_balance, worked out read-only from PACT BI "Process Flow
 * Report" (10247) by pact-worker (lib/process-flow.js dryStoreBalances, reports_sync.py).
 *
 *   GET ?from=YYYY-MM-DD&to=YYYY-MM-DD  (production dates; default: the last 31 days, IST)
 *     -> { ok, from, to, rows:[{job_name, production_date, last_production_date, batches, batches_produced, product_code, product_name, units,
 *          issued, used, excess, balance, produced, status, issue_nos, production_nos, excess_nos}],
 *          synced_at, latest_production_date }
 * Read-only. Never touches PACT.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const TABLE = "pact_dry_store_balance";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 400;
const PAGE = 1000;
const COLS = "job_name,production_date,last_production_date,batches,batches_produced,product_code,product_name,units,issued,used,excess,balance,produced,status,issue_nos,production_nos,excess_nos,synced_at";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

// Calendar day in IST (plant time), offset by `days`.
function istDay(days = 0) {
  const d = new Date(Date.now() + 5.5 * 3600e3 + days * 86400e3);
  return d.toISOString().slice(0, 10);
}

async function sbGet(path: string) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` },
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`supabase ${r.status}`);
  return (await r.json()) as Record<string, unknown>[];
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const to = sp.get("to") || istDay(0);
  const from = sp.get("from") || istDay(-31);
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) return json({ ok: false, error: "bad_date" }, 400);
  if ((Date.parse(to) - Date.parse(from)) / 86400e3 > MAX_DAYS) return json({ ok: false, error: "range_too_long" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    // Supabase returns at most 1000 rows per request: read the range in pages.
    const readAll = async () => {
      const out: Record<string, unknown>[] = [];
      for (let off = 0; off < 30000; off += PAGE) {
        const part = await sbGet(`${TABLE}?select=${COLS}&production_date=gte.${from}&production_date=lte.${to}&order=production_date.desc,job_name.asc,product_code.asc&limit=${PAGE}&offset=${off}`);
        out.push(...part);
        if (part.length < PAGE) break;
      }
      return out;
    };
    const [rows, last, latest] = await Promise.all([
      readAll(),
      sbGet(`${TABLE}?select=synced_at&order=synced_at.desc&limit=1`),
      sbGet(`${TABLE}?select=production_date&order=production_date.desc&limit=1`),
    ]);
    return json({
      ok: true, from, to, rows,
      synced_at: last[0]?.synced_at ?? null,
      latest_production_date: latest[0]?.production_date ?? null,
    });
  } catch (e) {
    const msg = String((e as Error)?.message || e);
    // Table not created yet (sql/pact_dry_store_balance.sql not applied) -> say so plainly.
    return json({ ok: false, error: /supabase 404/.test(msg) ? "not_set_up" : "unavailable" });
  }
}
