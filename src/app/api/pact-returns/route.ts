/**
 * PACT material returns for the WIP page's "Material Return to Store" tab (owner 2026-12-08).
 * Source: Supabase public.pact_material_returns, filled read-only from PACT BI report
 * "List of Material Return to Stores" (10210) by pact-worker/reports_sync.py (kind mat_return).
 *
 *   GET ?from=YYYY-MM-DD&to=YYYY-MM-DD  (default: the last 31 days, IST)
 *     -> { ok, from, to, rows:[{doc_no, doc_date, product_code, product_name, stage, units, qty,
 *          value, unit_price, lines, lots, batch_label, batch_no, bom, production_order, warehouse}],
 *          synced_at, latest_doc_date }
 * Read-only. Never touches PACT.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const TABLE = "pact_material_returns";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 400;
const PAGE = 1000;
const COLS = "doc_no,doc_date,product_code,product_name,stage,units,qty,value,unit_price,lines,lots,batch_label,batch_no,bom,production_order,warehouse,synced_at";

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
      for (let off = 0; off < 20000; off += PAGE) {
        const part = await sbGet(`${TABLE}?select=${COLS}&doc_date=gte.${from}&doc_date=lte.${to}&order=doc_date.desc,doc_no.desc,stage.asc,product_code.asc&limit=${PAGE}&offset=${off}`);
        out.push(...part);
        if (part.length < PAGE) break;
      }
      return out;
    };
    const [rows, last, latest] = await Promise.all([
      readAll(),
      sbGet(`${TABLE}?select=synced_at&order=synced_at.desc&limit=1`),
      sbGet(`${TABLE}?select=doc_date&order=doc_date.desc&limit=1`),
    ]);
    return json({
      ok: true, from, to, rows,
      synced_at: last[0]?.synced_at ?? null,
      latest_doc_date: latest[0]?.doc_date ?? null,
    });
  } catch (e) {
    const msg = String((e as Error)?.message || e);
    // Table not created yet (sql/pact_material_returns.sql not applied) -> say so plainly.
    return json({ ok: false, error: /supabase 404/.test(msg) ? "not_set_up" : "unavailable" });
  }
}
