/**
 * Stock Inward vouchers as PACT itself sent them (server only, read only). PACT posts every voucher within seconds of Save, and
 * again when it is changed there, into the AI Food Inspector project's `pact_events`; the newest post of a voucher is what PACT has.
 * Env: AIFI_SUPABASE_URL, AIFI_SUPABASE_SERVICE_KEY (already set for PACT to Tally).
 */
import { keyOf, sameBillNo } from "./historyMatch";
import { nearInvoice } from "./purchaseInvoice";
import { matchSupplier } from "./suppliers";
import { sb } from "./wip-entries";

type Raw = { voucher_no?: string; voucher_date?: string; invoice_no?: string; party?: { name?: string; gstin?: string }; items?: { code?: string; name?: string; unit_name?: string; qty?: number; base_qty?: number; amount?: number; batch_no?: string; mfg_date?: string; exp_date?: string }[] };
type Post = { voucher_no: string; received_at: string; raw: Raw };
type Head = { voucher_no: string; inv: string | null; day: string | null; gst: string | null; name: string | null };
const s = (v: unknown) => String(v ?? "").trim();
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}/.test(s(v)) ? s(v).slice(0, 10) : "");

async function feed<T>(path: string): Promise<T[]> {
  const url = (process.env.AIFI_SUPABASE_URL || "").replace(/\/$/, ""), key = process.env.AIFI_SUPABASE_SERVICE_KEY || "";
  if (!url || !key) throw new Error("PACT feed not configured");
  const r = await fetch(`${url}/rest/v1/pact_events?event=eq.STOCK_INWARD&token_ok=is.true&${path}`, { cache: "no-store", signal: AbortSignal.timeout(10000), headers: { apikey: key, authorization: `Bearer ${key}` } });
  if (!r.ok) throw new Error("PACT feed HTTP " + r.status);
  return r.json();
}
const q = (v: string) => encodeURIComponent('"' + v.replace(/["\\]/g, "") + '"');

export type FeedVoucher = { docNo: string; date: string; supplier: string; billNo: string; value: number; at: string; gone?: boolean; lines: { code: string; name: string; uom: string; qty: number; baseQty: number; rate: number; value: number; batch: string; mfg: string; exp: string }[] };
const toVoucher = (p: Post): FeedVoucher => ({
  docNo: p.voucher_no, date: day(p.raw.voucher_date), supplier: s(p.raw.party?.name), billNo: s(p.raw.invoice_no), at: p.received_at,
  value: (p.raw.items || []).reduce((a, i) => a + (Number(i.amount) || 0), 0),
  lines: (p.raw.items || []).map((i) => ({ code: s(i.code), name: s(i.name) || s(i.code), uom: s(i.unit_name), qty: Number(i.qty) || 0, baseQty: Number(i.base_qty) || 0, rate: 0, value: Number(i.amount) || 0, batch: s(i.batch_no), mfg: day(i.mfg_date), exp: day(i.exp_date) })),
});

async function newest(docNos: string[]): Promise<FeedVoucher[]> {
  if (!docNos.length) return [];
  const by = new Map<string, Post>();
  for (const p of await feed<Post>(`select=voucher_no,received_at,raw&voucher_no=in.(${docNos.map(q).join(",")})&order=id.desc&limit=200`)) if (!by.has(p.voucher_no) && p.raw?.items?.length) by.set(p.voucher_no, p);
  return [...by.values()].map(toVoucher);
}

/** One voucher by its number, or null when PACT never sent it (before November 2026). */
export const feedVoucher = async (docNo: string): Promise<FeedVoucher | null> => (await newest([docNo]))[0] || null;

/** This supplier's vouchers with this bill number. `gone` = PACT's own list, read later, does not have it any more. */
export async function feedVouchers(bill: { vendor: string; vendorGst: string; invoice: string; date: string }): Promise<FeedVoucher[]> {
  if (!keyOf(bill.invoice)) return [];
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(bill.date), add = (n: number) => new Date(Date.parse(bill.date + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  const sel = "select=voucher_no,inv:raw->>invoice_no,day:raw->>voucher_date,gst:raw->party->>gstin,name:raw->party->>name&order=id.desc&limit=1000";
  const [exact, near] = await Promise.all([feed<Head>(`${sel}&raw->>invoice_no=eq.${encodeURIComponent(bill.invoice)}`), dated ? feed<Head>(`${sel}&raw->>voucher_date=gte.${add(-7)}&raw->>voucher_date=lte.${add(45)}`) : []]);
  const names = [bill.vendor, matchSupplier(bill.vendorGst, bill.vendor).supplier?.name].map(keyOf).filter(Boolean), gst = keyOf(bill.vendorGst);
  const mine = (h: Head) => (!!gst && keyOf(h.gst) === gst) || names.includes(keyOf(h.name));
  // A short number ("495") is used again and again: only near the bill date.
  const ok = (h: Head) => mine(h) && (keyOf(h.inv) === keyOf(bill.invoice) ? keyOf(bill.invoice).length >= 8 || !dated || nearInvoice(bill.date, day(h.day)) : dated && sameBillNo(h.inv, bill.invoice));
  const found = await newest([...new Set([...exact, ...near].filter(ok).map((h) => h.voucher_no))].slice(0, 10));
  if (!found.length) return found;
  try {
    const r = await sb("costing_snapshots?select=data,synced_at&report=eq.si&row_count=gt.0&order=synced_at.desc&limit=1");
    const snap = r.ok ? ((await r.json()) as { data: unknown[][]; synced_at: string }[])[0] : null;
    if (snap?.data?.length) {
      const h = snap.data[0].map((x) => s(x).toLowerCase()), iDoc = h.indexOf("doc no"), iDay = h.indexOf("doc date");
      const rows = snap.data.slice(1), docs = new Set(rows.map((x) => s(x[iDoc]))), first = rows.map((x) => day(x[iDay])).filter(Boolean).sort()[0] || "9999";
      for (const v of found) if (iDoc >= 0 && v.date >= first && Date.parse(v.at) < Date.parse(snap.synced_at) - 30 * 60e3 && !docs.has(v.docNo)) v.gone = true;
    }
  } catch { /* not known: a person is asked as before */ }
  return found;
}

export type LivePost = FeedVoucher & { id: number };
/**
 * For the dashboard's 15 second sync (owner 2027-01-01): what PACT posted after post number `after`, oldest first, or without it the
 * newest post of each voucher of the last `days` days. A voucher changed in PACT is posted again under a higher number.
 */
export async function feedSince(after: number | null, days = 16): Promise<LivePost[]> {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const rows = await feed<Post & { id: number }>(`select=id,voucher_no,received_at,raw&${after != null ? `id=gt.${after}&order=id.asc&limit=200` : `received_at=gte.${since}&order=id.desc&limit=1000`}`);
  const by = new Map<string, LivePost>();
  for (const p of rows) { if (!p.voucher_no || !p.raw?.items?.length) continue; const old = by.get(p.voucher_no); if (!old || p.id > old.id) by.set(p.voucher_no, { ...toVoucher(p), id: p.id }); }
  return [...by.values()].sort((a, b) => a.id - b.id);
}

/** When PACT last sent anything at all, and when its full Stock Inward report was last read. */
export async function feedHealth(): Promise<{ lastPostAt: string; reportAt: string }> {
  const url = (process.env.AIFI_SUPABASE_URL || "").replace(/\/$/, ""), key = process.env.AIFI_SUPABASE_SERVICE_KEY || "";
  const first = async (r: Response, k: string) => (r.ok ? s(((await r.json()) as Record<string, unknown>[])[0]?.[k]) : "");
  const [a, b] = await Promise.all([
    fetch(`${url}/rest/v1/pact_events?select=received_at&token_ok=is.true&order=id.desc&limit=1`, { cache: "no-store", signal: AbortSignal.timeout(8000), headers: { apikey: key, authorization: `Bearer ${key}` } }).then((r) => first(r, "received_at")).catch(() => ""),
    sb("costing_snapshots?select=synced_at&report=eq.si&row_count=gt.0&order=synced_at.desc&limit=1").then((r) => first(r, "synced_at")).catch(() => ""),
  ]);
  return { lastPostAt: a, reportAt: b };
}
