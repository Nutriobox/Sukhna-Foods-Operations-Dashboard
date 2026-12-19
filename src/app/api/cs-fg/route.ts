/**
 * Closing Stock > Finished Goods page (owner 2026-12-19): batch allocation ("Batch 1", "Batch 2"...) per PACT
 * voucher. The stock itself comes from the BatchWise StockAnalysis snapshot (/api/costing/bs), which has no
 * batch allocation; that is known from the hourly FG receipts sync (pact_fg_receipts: one row per job + batch,
 * with its FGRN vouchers) and, for Secondary Packing done through the dashboard, from sp_pact_queue.
 *
 *   GET /api/cs-fg  ->  { ok, alloc: { "FGRN-26-27/8977": { batch: 1, job: "HAZELNUT COFFEE ... 3-batch" }, ... } }
 */
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
export const dynamic = "force-dynamic";

type Alloc = Record<string, { batch: number | string; job: string; unit?: string; qty?: number }>;
let cache: { at: number; alloc: Alloc } | null = null;

export async function GET() {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected", alloc: {} });
  if (cache && Date.now() - cache.at < 120000) return json({ ok: true, alloc: cache.alloc });
  const alloc: Alloc = {};
  try {
    for (let from = 0; from < 6000; from += 1000) {   // PostgREST gives 1000 rows a call
      const r = await sb(`pact_fg_receipts?select=job_name,batch_no,entries&order=last_doc_date.desc.nullslast&offset=${from}&limit=1000`);
      if (!r.ok) break;
      const rows = (await r.json()) as { job_name: string; batch_no: number | string; entries: { doc?: string }[] | null }[];
      for (const x of rows) for (const e of x.entries || []) if (e && e.doc && !alloc[e.doc]) alloc[e.doc] = { batch: x.batch_no, job: x.job_name || "" };
      if (rows.length < 1000) break;
    }
    // Owner 2026-12-19: the Costing dashboard's Process Flow snapshot (report pf, last 10 days) carries each FG
    // voucher's Batch Allocation, FG Units and FG Qty exactly as PACT has them; it wins over the receipts sync.
    const pf = await sb(`costing_snapshots?select=data&report=eq.pf&row_count=gt.0&order=synced_at.desc&limit=1`);
    if (pf.ok) {
      const rows = ((await pf.json()) as { data: unknown[][] }[])[0]?.data || [];
      const h = (rows[0] || []).map((x) => String(x));
      const c = (n: string) => h.indexOf(n);
      const iNo = c("FG No"), iBa = c("Batch Allocation"), iU = c("FG Units"), iQ = c("FG Qty"), iJ = c("JOB");
      if (iNo >= 0) for (const r of rows.slice(1)) {
        const doc = String(r[iNo] || ""); if (!doc) continue;
        const ba = String(r[iBa] || "").replace(/^Batch\s*/i, "");
        alloc[doc] = { batch: ba || (alloc[doc] && alloc[doc].batch) || "", job: String(r[iJ] || ""), unit: String(r[iU] || ""), qty: Number(r[iQ]) || 0 };
      }
    }
    const s = await sb(`sp_pact_queue?select=job_name,batch,pact_doc&pact_doc=not.is.null&order=id.desc&limit=1000`);
    if (s.ok) for (const x of (await s.json()) as { job_name: string; batch: number | string; pact_doc: string }[]) {
      const doc = /^SSP-/i.test(x.pact_doc) ? x.pact_doc : "SSP-" + x.pact_doc;
      if (!alloc[doc]) alloc[doc] = { batch: x.batch, job: x.job_name || "" };
    }
  } catch { return json({ ok: false, error: "unavailable", alloc }); }
  cache = { at: Date.now(), alloc };
  return json({ ok: true, alloc });
}
