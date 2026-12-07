/**
 * Challan WIP entries for the WIP page, stored in Supabase `wip_challan_entries`
 * (sql/wip_challan_entries.sql). It NEVER writes to PACT.
 *
 * Owner decision 2026-12-03: anyone who can open the WIP page may add entries
 * (no login), so the page works on factory computers/phones.
 *   GET  ?date=YYYY-MM-DD[&kind=fg]  -> { ok, source:"server", entries: { "jobKey|batch": [{qty, at}] } }
 *   POST { date, kind?, entries:[{ item_code, item_name, batch, challan_wip, at? }] }
 * kind = "wip" (default, WIP receipts page), "fg" (FG receipts page) or "sp" (Stock Secondary Packing).
 *        -> { ok, saved:true, count }  |  { ok:true, saved:false, source:"not_connected" }
 * POST only INSERTS validated rows (append-only); there is no edit or delete path.
 *
 * No batch locks (owner 2026-12-03: "not lock any"): every batch accepts more challans.
 * Each entry may carry pact_qty = the PACT punched total when it was entered (null when the
 * batch was not in PACT yet). The page adds entries WITH pact_qty on top of PACT ("extra");
 * entries without it are assumed to be in PACT's own receipts already.
 * GET entries are { qty, at, pact } (pact = pact_qty). Needs sql/wip_challan_extra.sql.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const TABLE = "wip_challan_entries";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ENTRIES = 50;
// "sp" = Stock Secondary Packing page (owner 2026-12-05; needs sql/secondary_packing_kind.sql)
const kindOf = (v: unknown) => (v === "fg" || v === "sp" ? v : "wip");

// Production dates the page can enter: the last 10 days up to tomorrow (IST-safe margin).
function dateAllowed(d: string): boolean {
  if (!DATE_RE.test(d)) return false;
  const t = Date.parse(d + "T00:00:00Z");
  if (!Number.isFinite(t)) return false;
  const now = Date.now();
  return t >= now - 11 * 86400000 && t <= now + 2 * 86400000;
}

function sbHeaders(extra: Record<string, string> = {}) {
  return { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra };
}

type Row = { id: number; job_key: string; batch: number; qty: number; client_at: string | null; created_at: string; pact_qty: number | null };

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const date = sp.get("date") || "";
  const kind = kindOf(sp.get("kind"));
  if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: true, source: "not_connected", entries: {} });
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/${TABLE}?select=id,job_key,batch,qty,client_at,created_at,pact_qty` +
        `&production_date=eq.${date}&kind=eq.${kind}&order=created_at.asc,id.asc`,
      { headers: sbHeaders(), cache: "no-store" },
    );
    if (!res.ok) return json({ ok: true, source: "not_connected", entries: {} });
    const entries: Record<string, { id: number; qty: number; at: string; pact: number | null }[]> = {};
    for (const r of (await res.json()) as Row[]) {
      const k = `${r.job_key}|${r.batch}`;
      (entries[k] = entries[k] || []).push({ id: r.id, qty: Number(r.qty), at: r.client_at || r.created_at, pact: r.pact_qty === null || r.pact_qty === undefined ? null : Number(r.pact_qty) });
    }
    return json({ ok: true, source: "server", entries });
  } catch {
    return json({ ok: true, source: "not_connected", entries: {} });
  }
}

type InEntry = { item_code?: unknown; item_name?: unknown; batch?: unknown; challan_wip?: unknown; at?: unknown; pact_qty?: unknown };

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: true, saved: false, source: "not_connected" });

  let body: { date?: unknown; entries?: unknown; kind?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  const date = typeof body?.date === "string" ? body.date : "";
  const kind = kindOf(body?.kind);
  const raw = Array.isArray(body?.entries) ? (body.entries as InEntry[]) : [];
  if (!dateAllowed(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (raw.length === 0 || raw.length > MAX_ENTRIES) return json({ ok: false, error: "bad_input" }, 400);

  const rows = [];
  for (const e of raw) {
    const key = typeof e.item_code === "string" ? e.item_code.trim() : "";
    const name = typeof e.item_name === "string" ? e.item_name.trim().slice(0, 300) : null;
    const batch = Number(e.batch);
    const qty = Number(e.challan_wip);
    const at = typeof e.at === "string" && Number.isFinite(Date.parse(e.at)) ? new Date(e.at).toISOString() : null;
    const pq = e.pact_qty === null || e.pact_qty === undefined || e.pact_qty === "" ? null : Number(e.pact_qty);
    if (pq !== null && (!Number.isFinite(pq) || pq < 0 || pq >= 1e8)) return json({ ok: false, error: "bad_entry" }, 400);
    if (!key || key.length > 300 || !Number.isInteger(batch) || batch < 1 || batch > 50 || !Number.isFinite(qty) || qty <= 0 || qty >= 1e8) {
      return json({ ok: false, error: "bad_entry" }, 400);
    }
    rows.push({ production_date: date, kind, job_key: key, job_name: name, batch, qty, client_at: at, pact_qty: pq });
  }

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}`, {
      method: "POST",
      headers: sbHeaders({ "content-type": "application/json", Prefer: "return=minimal" }),
      body: JSON.stringify(rows),
      cache: "no-store",
    });
    if (!res.ok) return json({ ok: true, saved: false, source: "not_connected" });
    return json({ ok: true, saved: true, count: rows.length });
  } catch {
    return json({ ok: true, saved: false, source: "not_connected" });
  }
}
