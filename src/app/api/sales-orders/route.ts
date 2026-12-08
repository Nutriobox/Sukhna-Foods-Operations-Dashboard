import { NextResponse } from "next/server";

/**
 * Sales orders for the Android app's "Fetch sales order" screen.
 *
 * PENDING / PARTIAL orders (still have qty to dispatch) come from Supabase
 * `pending_sales_orders` — the PACT "Pending Sales Order Quantity" sync fills
 * this table. These stay fully SCANNABLE: id, detail-by-id and the dispatch
 * flow are untouched.
 *
 * FULLY-DISPATCHED orders are dropped by the PACT pending report, so they are
 * merged in from `all_sales_orders` (status = 'dispatched'), mapped to
 * status "completed" so the app shows them LOCKED (no re-dispatch). This makes
 * the Honeywell list show EVERY factory sales order — posted and non-posted —
 * with no app rebuild needed. Server-side (service key) — no keys in the app.
 *
 * PostgREST caps a single response at 1000 rows, so both lists are paged via the
 * Range header to return the whole set.
 *
 *  GET /api/sales-orders        -> { ok, orders: [{id, vendor, soNumber, soDate, status, itemCount}] }
 *  GET /api/sales-orders?id=NN  -> { ok, order: {..., items:[{code,name,qty,unit,rate}]} }
 *  GET /api/sales-orders?so=XX  -> { ok, order: {..., items:[...]} }  (falls back to all_sales_orders)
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

// Map an all_sales_orders item {product, ordered, delivered, pending} to the
// shape the app's SalesOrderItem.fromJson reads {code,name,unit,rate,qty,ordered,delivered}.
function mapAllItems(items: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(items)) return [];
  return items.map((raw) => {
    const it = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    return {
      code: "",
      name: it.product ?? "",
      unit: "",
      rate: "",
      hsn: "",
      ordered: Number(it.ordered ?? 0),
      delivered: Number(it.delivered ?? 0),
      qty: Number(it.pending ?? 0),
    };
  });
}

export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: CORS }); }

export async function GET(req: Request) {
  const { url, key } = creds();
  if (!url || !key) return NextResponse.json({ ok: false, error: "Supabase not configured." }, { status: 500, headers: CORS });
  const sp = new URL(req.url).searchParams;
  const id = sp.get("id");
  const so = sp.get("so");
  const base = `${url}/rest/v1/pending_sales_orders`;
  const allBase = `${url}/rest/v1/all_sales_orders`;
  try {
    if (so) {
      // Pending/partial first (scannable, full item detail from the pending report).
      const r = await fetch(`${base}?so_number=eq.${encodeURIComponent(so)}&select=*`, { headers: headers(), cache: "no-store" });
      const rows = (await r.json()) as Array<Record<string, unknown>>;
      const o = Array.isArray(rows) ? rows[0] : undefined;
      if (o) {
        return NextResponse.json({
          ok: true,
          order: { id: o.id, vendor: o.vendor_name, soNumber: o.so_number, soDate: o.so_date, status: o.status, items: Array.isArray(o.items) ? o.items : [] },
        }, { headers: CORS });
      }
      // Fallback: a fully-dispatched order dropped from the pending feed — serve it
      // read-only from all_sales_orders so the app's "View" still works (locked).
      try {
        const ra = await fetch(`${allBase}?so_number=eq.${encodeURIComponent(so)}&select=*&limit=1`, { headers: headers(), cache: "no-store" });
        const arows = (await ra.json()) as Array<Record<string, unknown>>;
        const a = Array.isArray(arows) ? arows[0] : undefined;
        if (a) {
          return NextResponse.json({
            ok: true,
            order: { id: a.id, vendor: a.customer, soNumber: a.so_number, soDate: "", status: "completed", items: mapAllItems(a.items) },
          }, { headers: CORS });
        }
      } catch { /* all_sales_orders not available — fall through to 404 */ }
      return NextResponse.json({ ok: false, error: "not found" }, { status: 404, headers: CORS });
    }
    if (id) {
      // Detail by id stays pending-only: only scannable (pending) orders are ever
      // looked up by id, so the dispatch flow is unchanged.
      const r = await fetch(`${base}?id=eq.${encodeURIComponent(id)}&select=*`, { headers: headers(), cache: "no-store" });
      const rows = (await r.json()) as Array<Record<string, unknown>>;
      const o = rows[0];
      if (!o) return NextResponse.json({ ok: false, error: "not found" }, { status: 404, headers: CORS });
      return NextResponse.json({
        ok: true,
        order: {
          id: o.id, vendor: o.vendor_name, soNumber: o.so_number, soDate: o.so_date,
          status: o.status, items: Array.isArray(o.items) ? o.items : [],
        },
      }, { headers: CORS });
    }

    // ---- LIST: pending/partial (scannable) + fully-dispatched (locked) ----
    const rows = await fetchAll(`${base}?select=id,vendor_name,so_number,so_date,status,items&order=created_at.desc`);
    const orders = rows.map((o) => ({
      id: o.id, vendor: o.vendor_name, soNumber: o.so_number, soDate: o.so_date, status: o.status,
      itemCount: Array.isArray(o.items) ? o.items.length : 0,
    }));

    // Merge fully-dispatched orders (not in the pending feed) as LOCKED rows.
    const have = new Set<string>();
    for (const o of orders) if (o.soNumber != null) have.add(String(o.soNumber));
    try {
      const arows = await fetchAll(`${allBase}?status=eq.dispatched&select=id,customer,so_number,items&order=so_number.desc`);
      for (const a of arows) {
        const son = a.so_number == null ? "" : String(a.so_number);
        if (!son || have.has(son)) continue;
        have.add(son);
        orders.push({
          id: a.id,
          vendor: a.customer,
          soNumber: a.so_number,
          soDate: "",
          status: "completed",           // -> app shows it as COMPLETED / locked
          itemCount: Array.isArray(a.items) ? a.items.length : 0,
        });
      }
    } catch { /* all_sales_orders not available yet — return the pending list only */ }

    return NextResponse.json({ ok: true, orders }, { headers: CORS });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500, headers: CORS });
  }
}
