/**
 * Stock Inward vouchers in PACT for the "See all bills" page (owner 2026-12-18).
 * Source: PACT's "List Of Stock Inward Reports Detailed", the same hourly snapshot the Costing / Rate
 * dashboard reads (Supabase `costing_snapshots`, report = 'si', written by the EC2 worker:
 * scripts/sync-costing-si.js). Nothing is asked from PACT here, so the page opens at once.
 *
 *   GET /api/si-list?days=15   (1..120, default 15, counted back from today, India time)
 *     -> { ok, from, to, synced_at, vouchers: [{ docNo, date, supplier, billNo, value, lines: [{ code, name, uom, qty, baseQty, rate, value, batch, labels }] }] }
 *
 * billNo = PACT's Bill No (in the sync since 2026-12-18); for an older snapshot it falls back to the bill entered
 * through this dashboard (table `bills`, matched on the PACT Doc No). Lines carry name, UOM (purchase units),
 * qty (approved), batch and PACT's No Of Labels.
 */
import { SERVICE_KEY, SUPABASE_URL, json } from "@/lib/wip-entries";
import { withSiDetails } from "@/lib/siSnapshot";
import catalog from "@/lib/pact-catalog.json";

export const dynamic = "force-dynamic";

const NAME_BY_CODE = new Map<string, string>();
for (const p of catalog as { code?: string; name?: string }[]) if (p.code && p.name) NAME_BY_CODE.set(p.code, p.name);

// Read-only page: on a PC without the service key, the public key can read the same report.
const KEY = SERVICE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
const sb = (path: string) => fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: KEY, authorization: `Bearer ${KEY}` }, cache: "no-store" });

type Snap = { data: unknown[][]; synced_at: string };
type Line = { code: string; name: string; uom: string; qty: number; baseQty: number; rate: number; value: number; batch: string; labels: number | null };
type Voucher = { docNo: string; date: string; supplier: string; billNo: string; billId: number | null; value: number; lines: Line[] };
let cache: { at: number; snap: Snap } | null = null;
const TTL_MS = 60 * 1000;
const istDay = (ms: number) => new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

export async function GET(req: Request) {
  if (!SUPABASE_URL || !KEY) return json({ ok: false, error: "not_connected", vouchers: [] });
  const days = Math.min(120, Math.max(1, parseInt(new URL(req.url).searchParams.get("days") || "15", 10) || 15));
  const to = istDay(Date.now()), from = istDay(Date.now() - (days - 1) * 24 * 3600 * 1000);
  try {
    if (!cache || Date.now() - cache.at > TTL_MS) {
      const r = await sb(`costing_snapshots?select=data,synced_at&report=eq.si&row_count=gt.0&order=synced_at.desc&limit=1`);
      if (!r.ok) return json({ ok: false, error: "unavailable", vouchers: [] });
      const s0 = ((await r.json()) as Snap[])[0];
      if (!s0 || !Array.isArray(s0.data) || !s0.data.length) return json({ ok: false, error: "no_snapshot", vouchers: [] });
      cache = { at: Date.now(), snap: { ...s0, data: await withSiDetails(s0.data, sb) } };
    }
    const snap = cache.snap;
    const head = (snap.data[0] as unknown[]).map((h) => String(h).trim().toLowerCase());
    const col = (n: string) => head.indexOf(n);
    const iDoc = col("doc no"), iDate = col("doc date"), iAcc = col("account name"), iCode = col("product code"), iQty = col("base qty"), iRate = col("purchaserate"), iVal = col("value");
    // added to the sync 2026-12-18; older snapshots do not have them (-1)
    const iBill = col("bill no"), iName = col("product name"), iUom = col("purchase units"), iAq = col("approve qty"), iBatch = col("batch no"), iLab = col("no of labels");
    const txt = (row: unknown[], i: number) => (i >= 0 ? String(row[i] ?? "").trim() : "");
    if (iDoc < 0 || iDate < 0 || iCode < 0) return json({ ok: false, error: "unexpected_report_shape", vouchers: [] });
    const num = (v: unknown) => Number(String(v ?? "").replace(/,/g, "")) || 0;
    const byDoc = new Map<string, Voucher>();
    for (const row of snap.data.slice(1)) {
      const date = String(row[iDate] ?? "").slice(0, 10);
      const docNo = String(row[iDoc] ?? "").trim();
      if (!docNo || date < from || date > to) continue;
      let v = byDoc.get(docNo);
      if (!v) { v = { docNo, date, supplier: iAcc >= 0 ? String(row[iAcc] ?? "").trim() : "", billNo: txt(row, iBill), billId: null, value: 0, lines: [] }; byDoc.set(docNo, v); }
      if (!v.billNo) v.billNo = txt(row, iBill);
      const code = String(row[iCode] ?? "").trim();
      const value = iVal >= 0 ? num(row[iVal]) : 0;
      v.value += value;
      v.lines.push({
        code, name: txt(row, iName) || NAME_BY_CODE.get(code) || code, uom: txt(row, iUom), qty: iAq >= 0 ? num(row[iAq]) : 0,
        baseQty: iQty >= 0 ? num(row[iQty]) : 0, rate: iRate >= 0 ? num(row[iRate]) : 0, value, batch: txt(row, iBatch),
        labels: iLab >= 0 && String(row[iLab] ?? "") !== "" ? num(row[iLab]) : null,
      });
    }
    // supplier bill numbers for vouchers entered through this dashboard
    try {
      const b = await sb(`bills?select=id,invoice,items&created_at=gte.${encodeURIComponent(new Date(Date.now() - (days + 20) * 24 * 3600 * 1000).toISOString())}`);
      if (b.ok) for (const bill of (await b.json()) as { id: number; invoice: string | null; items: { pactDocNo?: string }[] | null }[]) {
        for (const it of bill.items || []) {
          const v = it && it.pactDocNo ? byDoc.get(String(it.pactDocNo).trim()) : undefined;
          if (v) { if (!v.billNo) v.billNo = String(bill.invoice || "").trim(); v.billId = bill.id; }
        }
      }
    } catch { /* bill numbers are optional */ }
    const n = (d: string) => Number(d.replace(/^.*\//, "")) || 0;
    const vouchers = [...byDoc.values()].sort((a, b) => (a.date === b.date ? n(b.docNo) - n(a.docNo) : a.date < b.date ? 1 : -1));
    return json({ ok: true, from, to, synced_at: snap.synced_at, vouchers });
  } catch {
    return json({ ok: false, error: "unavailable", vouchers: [] });
  }
}
