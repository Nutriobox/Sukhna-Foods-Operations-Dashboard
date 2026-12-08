import { NextResponse } from "next/server";

/**
 * The full B2B sales-order register — EVERY Factory Sales Order, posted and
 * non-posted — read from Supabase `all_sales_orders`. The PACT sync writes this
 * table from the "Pending Sales Order Quantity" report and keeps ordered /
 * delivered / pending quantities and a status of pending | partial | dispatched.
 *
 * Powers the dashboard's "Sales Order Register" page. Server-side (service key).
 * PostgREST caps a single response at 1000 rows, so the list is fetched in pages
 * via the Range header to return the WHOLE register.
 *
 *  GET /api/all-sales-orders        -> { ok, synced, counts, orders: [{soNumber, customer, ordered, delivered, pending, status, items}] }
 *  GET /api/all-sales-orders?so=XX  -> { ok, order: {soNumber, customer, ordered, delivered, pending, status, items} }
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,OPTIONS" };
const PAGE = 1000;

function creds() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return { url, key };
}
function headers() {
  const { key } = creds();
  return { apikey: key as string, Authorization: `Bearer ${key}` };
}
function num(v: unknown): number { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/** Fetch every row of a PostgREST query, paging past the 1000-row cap with Range. */
async function fetchAll(urlStr: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (let from = 0; ; from += PAGE) {
    const r = await fetch(urlStr, {
      headers: { ...headers(), "Range-Unit": "items", Range: `${from}-${from + PAGE - 1}` },
      cache: "no-store",
    });
    const rows = (await r.json()) as unknown;
    if (!Array.isArray(rows)) { if (from === 0) throw new Error("bad response"); break; }
    out.push(...(rows as Array<Record<string, unknown>>));
    if (rows.length < PAGE) break;
  }
  return out;
}

function mapRow(o: Record<string, unknown>) {
  return {
    soNumber: o.so_number ?? "",
    customer: o.customer ?? "",
    ordered: num(o.ordered_qty),
    delivered: num(o.delivered_qty),
    pending: num(o.pending_qty),
    status: (o.status as string) || "pending",
    items: Array.isArray(o.items) ? o.items : [],
    syncedAt: o.synced_at ?? null,
  };
}

export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: CORS }); }

export async function GET(req: Request) {
  const { url, key } = creds();
  if (!url || !key) return NextResponse.json({ ok: false, error: "Supabase not configured." }, { status: 500, headers: CORS });
  const sp = new URL(req.url).searchParams;
  const so = sp.get("so");
  const base = `${url}/rest/v1/all_sales_orders`;
  try {
    if (so) {
      const r = await fetch(`${base}?so_number=eq.${encodeURIComponent(so)}&select=*&limit=1`, { headers: headers(), cache: "no-store" });
      const rows = (await r.json()) as Array<Record<string, unknown>>;
      const o = Array.isArray(rows) ? rows[0] : undefined;
      if (!o) return NextResponse.json({ ok: false, error: "not found" }, { status: 404, headers: CORS });
      return NextResponse.json({ ok: true, order: mapRow(o) }, { headers: CORS });
    }

    const rows = await fetchAll(
      `${base}?select=so_number,customer,ordered_qty,delivered_qty,pending_qty,status,items,synced_at&order=so_number.desc`
    );
    const orders = rows.map(mapRow);
    const counts: Record<string, number> = { all: orders.length, pending: 0, partial: 0, dispatched: 0 };
    let synced: unknown = null;
    for (const o of orders) {
      if (counts[o.status] != null) counts[o.status] += 1;
      if (o.syncedAt && (synced == null || String(o.syncedAt) > String(synced))) synced = o.syncedAt;
    }
    return NextResponse.json({ ok: true, synced, counts, orders }, { headers: CORS });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500, headers: CORS });
  }
}
