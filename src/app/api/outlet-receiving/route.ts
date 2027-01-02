import { NextResponse } from "next/server";
import { documentLines, documentList, type Post, type ReportLine } from "@/lib/outletReceiving";

/**
 * Stock Outward to Outlet documents for the "Outlet Stock Receiving and Scanning" page (owner 2 Jan 2027). READ ONLY: it has no POST and
 * writes nothing, in PACT or in the database. How the two PACT readings are put together: src/lib/outletReceiving.ts.
 *
 *   GET ?from=YYYY-MM-DD&to=YYYY-MM-DD   -> { ok, docs:[{doc,date,time,outlet,type,products,fresh?}], reportAt, feed }
 *   GET ?from&to&find=<product or batch> -> { ok, docs:["SOT-AF/26-27/5304", ...] }
 *   GET ?doc=SOT-AF/26-27/5304           -> { ok, doc, date, time, outlet, type, narration, lines:[...], exact, note }
 *
 * Env: SUPABASE_URL + SUPABASE_SERVICE_KEY; AIFI_SUPABASE_URL + AIFI_SUPABASE_SERVICE_KEY (PACT's own messages; without them the report alone is shown).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BASE = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, ""), KEY = process.env.SUPABASE_SERVICE_KEY || "";
const FEED = (process.env.AIFI_SUPABASE_URL || "").replace(/\/$/, ""), FEED_KEY = process.env.AIFI_SUPABASE_SERVICE_KEY || "";
const DAY = /^\d{4}-\d{2}-\d{2}$/, DOC = /^[A-Z]{2,5}-[A-Z0-9]{1,6}\/\d\d-\d\d\/\d{1,7}$/i;
const istDay = (back = 0) => new Date(Date.now() + 5.5 * 3600e3 - back * 864e5).toISOString().slice(0, 10);

async function get<T>(base: string, key: string, path: string): Promise<T[]> {
  const r = await fetch(`${base}/rest/v1/${path}`, { cache: "no-store", signal: AbortSignal.timeout(12000), headers: { apikey: key, authorization: `Bearer ${key}` } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function all<T>(path: string, max = 20000): Promise<T[]> {
  const out: T[] = [];
  for (let off = 0; off < max; off += 1000) { const p = await get<T>(BASE, KEY, `${path}&limit=1000&offset=${off}`); out.push(...p); if (p.length < 1000) break; }
  return out;
}
const feed = <T,>(path: string) => (FEED && FEED_KEY ? get<T>(FEED, FEED_KEY, `pact_events?event=eq.STOCK_OUTWARD_OUTLET&token_ok=is.true&${path}`).catch(() => null) : Promise.resolve(null));
/** When PACT's report was last read to the end. */
const reportAt = async () => { try { return (await get<{ updated_at: string }>(BASE, KEY, "pact_jobs?select=updated_at&invoice=eq.sync%3Aoutlet-outward&status=eq.done&order=updated_at.desc&limit=1"))[0]?.updated_at || null; } catch { return null; } };
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { "cache-control": "no-store" } });

export async function GET(req: Request) {
  if (!BASE || !KEY) return json({ ok: false, error: "Supabase not configured." }, 500);
  const sp = new URL(req.url).searchParams, doc = (sp.get("doc") || "").trim();
  try {
    if (doc) {
      if (!DOC.test(doc)) return json({ ok: false, error: "Not a Stock Outward number." }, 400);
      const q = encodeURIComponent(doc);
      const [lines, head, posts, at] = await Promise.all([
        all<ReportLine>(`pact_stock_outlet_outward?select=product_name,unit,outlet_qty,batch_no,outlet_issue_type,narration&doc_no=eq.${q}&order=id.asc`),
        get<{ doc_date: string; doc_time: string | null; transfer_location: string; category: string | null }>(BASE, KEY, `pact_stock_outlet_outward_docs?select=doc_date,doc_time,transfer_location,category&doc_no=eq.${q}&limit=1`),
        feed<Post>(`select=id,received_at,raw&voucher_no=eq.${q}&order=id.asc&limit=40`), reportAt(),
      ]);
      if (!lines.length && !posts?.length) return json({ ok: false, error: "PACT has no such Stock Outward document." }, 404);
      const d = documentLines(lines, posts || [], at), one = (k: "type" | "narration") => [...new Set(d.lines.map((l) => l[k]).filter(Boolean))].join(", ");
      const known = documentList(head.map((h) => ({ ...h, doc_no: doc, line_count: lines.length })), (posts || []).map((p) => ({ ...p, voucher_no: doc })), "0000", "9999")[0];
      return json({ ok: true, doc, date: known?.date || "", time: known?.time || "", outlet: known?.outlet || "", type: one("type"), narration: one("narration"), ...d });
    }
    const to = DAY.test(sp.get("to") || "") ? sp.get("to")! : istDay(), from = DAY.test(sp.get("from") || "") ? sp.get("from")! : istDay(30), find = (sp.get("find") || "").replace(/[^\p{L}\p{N} /.&+-]/gu, " ").trim();
    if (sp.get("find") !== null) {
      if (find.length < 2) return json({ ok: true, docs: [] });
      const like = encodeURIComponent(`"*${find}*"`);
      const rows = await all<{ doc_no: string }>(`pact_stock_outlet_outward?select=doc_no&doc_date=gte.${from}&doc_date=lte.${to}&or=(product_name.ilike.${like},batch_no.ilike.${like})&order=id.asc`);
      return json({ ok: true, docs: [...new Set(rows.map((r) => r.doc_no))] });
    }
    const [rows, posts, at] = await Promise.all([
      all<Parameters<typeof documentList>[0][number]>(`pact_stock_outlet_outward_docs?select=doc_no,doc_date,doc_time,transfer_location,category,line_count&doc_date=gte.${from}&doc_date=lte.${to}&order=doc_date.desc,doc_no.desc`),
      feed<Post & { voucher_no: string }>(`select=id,voucher_no,received_at,raw&received_at=gte.${new Date(Date.now() - 36 * 3600e3).toISOString()}&order=id.desc&limit=200`), reportAt(),
    ]);
    return json({ ok: true, from, to, docs: documentList(rows, posts || [], from, to), reportAt: at, feed: posts !== null });
  } catch (e) {
    return json({ ok: false, error: "Could not read the Stock Outward data: " + String((e as Error).message || e).slice(0, 120) }, 502);
  }
}
