/**
 * Read-only Jobs list for the WIP page, served from the `pact_jobs_cache`
 * table (filled by the read-only sync on the PACT box). This route NEVER
 * writes anything and never touches PACT.
 *
 * PUBLIC READ-ONLY: the Jobs list (job codes, names and production dates — no
 * PII) is served to anyone, so the live WIP page shows the cached PACT jobs
 * without requiring a login. Writes elsewhere (/api/wip-entries) remain gated by
 * requireAdmin; this route has no write path. It reads the cache and returns:
 *   { source: "pact",  last_synced, jobs }   rows found
 *   { source: "empty", last_synced }         cache has no rows yet
 *   { source: "error" }                      Supabase unreachable / misconfigured
 * The live WIP page treats anything other than "pact" rows as "PACT data
 * unavailable" and never shows sample data. "sample" is reached only on
 * localhost with ?sample=1, never from this route's real-data path.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function sb(path: string) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` },
    cache: "no-store",
  });
}

// Most recent successful sync time, so an empty cache can still report "last synced".
async function lastOkSync(): Promise<string | null> {
  try {
    const res = await sb(
      "pact_jobs_sync_runs?status=eq.ok&select=finished_at&order=finished_at.desc&limit=1",
    );
    if (!res.ok) return null;
    const rows = (await res.json()) as { finished_at: string | null }[];
    return Array.isArray(rows) && rows[0] ? rows[0].finished_at : null;
  } catch {
    return null;
  }
}

type CacheRow = {
  job_code: string;
  order_code: string | null;
  name: string | null;
  production_date: string | null;
  synced_at: string | null;
};

type FlowRow = {
  job_name: string;
  batch: string;
  production_date: string;
  issued: boolean;
  produced?: boolean | null; // Stock Production (RMIssueNo ITP-...), owner 2026-12-05
  synced_at: string | null;
};

type JobOut = {
  code: string;
  name: string;
  batch?: string;
  issue_to_production?: boolean;
  issue_whole_job?: boolean;
  stock_production?: boolean; // jobs list colour (owner 2026-12-05); absent until the column exists
  ideal_wip?: number | null; // per batch, from the BOM's Stage-1 output (pact_bom_ideal)
  ideal_unit?: string | null;
  bom_code?: string | null;
  punched_wip?: number | null; // PACT "Receipt From Production - WIP" total for this job + batch
  punched_docs?: number | null; // number of RFP vouchers summed
  challans?: RfpEntry[] | null; // each PACT RFP voucher for this batch (= a challan), oldest first
  // FG side (FG receipts page): BOM last-stage output, PACT FG receipts, dashboard entries.
  ideal_fg?: number | null;
  ideal_fg_unit?: string | null;
  punched_fg?: number | null;
  punched_fg_docs?: number | null;
  fg_challans?: RfpEntry[] | null;
  wip_entered?: number | null; // total WIP challans entered on the dashboard for this batch
  wip_posted?: number; // of those, posted in PACT by the robot (queue row done); absent = not known
};
type RfpEntry = { doc: string; date: string; qty: number };

// Punched WIP from PACT (pact_wip_receipts, filled from the BI report "List of Receipt From
// Production - WIP"). Keyed by exact job name + batch number; several RFP vouchers add up.
const batchNo = (b: string) => parseInt(String(b || "").replace(/\D+/g, ""), 10) || 1;
type Punched = { qty: number; docs: number; entries: RfpEntry[] };
// WIP: pact_wip_receipts (Stage 1). FG: pact_fg_receipts ("List of FG Receipt From Productions").
async function punchedByJobBatch(table = "pact_wip_receipts?select=job_name,batch_no,qty,docs,entries&stage=eq.Stage%201"): Promise<Map<string, Punched>> {
  const out = new Map<string, Punched>();
  try {
    // Supabase returns at most 1000 rows per request; the receipts tables hold more (1175 on 2026-12-22, when the
    // newest receipts were cut off and the FG page showed "WIP not done"). Read every page, in a fixed order.
    type Row = { job_name: string; batch_no: number; qty: number; docs: number; entries: RfpEntry[] | null };
    const rows: Row[] = [];
    let ok = false;
    for (let off = 0; off < 50000; off += 1000) {
      const r = await sb(`${table}&order=job_name,batch_no,product_code&limit=1000&offset=${off}`);
      if (!r.ok) break;
      ok = true;
      const page = (await r.json()) as Row[];
      rows.push(...page);
      if (page.length < 1000) break;
    }
    if (ok) {
      for (const p of rows) {
        const k = `${p.job_name.trim().toUpperCase()}|${p.batch_no}`;
        const e = out.get(k) || { qty: 0, docs: 0, entries: [] };
        e.qty += Number(p.qty) || 0;
        e.docs += Number(p.docs) || 0;
        if (Array.isArray(p.entries)) e.entries.push(...p.entries);
        out.set(k, e);
      }
      for (const e of out.values()) {
        e.entries.sort((a, b) => (a.date + a.doc).localeCompare(b.date + b.doc, undefined, { numeric: true }));
      }
    }
  } catch {
    /* Punched from PACT is optional; the page falls back to Challan entries */
  }
  return out;
}

// Job name -> product/BOM name. PACT job names are typed by hand, e.g.
//   "PIZZA BASE (150 GMS/4 PCS) 03-12-2026 2-batch"
//   "Created by AI - 65 MASALA (1 KG) 01-12-2026 1BATCH"
//   "PANEER G+(2 KG) 5 Batch 02-12-2026" / "ALFREDO SAUCE ... Batch-1"
//   "PERI PERI YOGURT DIP (500 GMS 29-11-2026 1-batch"   (missing ")")
// Drop the "Created by AI -" prefix, cut at the first date / batch / carton token,
// close any unbalanced "(", then compare case- and space-insensitively.
function productKey(name: string): string {
  let s = String(name || "").replace(/^\s*created by ai\s*-\s*/i, "");
  s = s.replace(
    /\s+(?:\d{1,2}(?:-|\s*\/\s*)[\d`\/-]*\d{2}\b|\d+(?:\.\d+)?\s*-?\s*batch|batch|\d+\s*-?\s*carton|carton\s+second|secondary\s+carton).*$/i,
    "",
  );
  const open = (s.match(/\(/g) || []).length - (s.match(/\)/g) || []).length;
  if (open > 0) s += ")".repeat(open);
  return s
    .toUpperCase()
    .replace(/\s+/g, " ")
    .replace(/\s*([()\/-])\s*/g, "$1")
    .replace(/[.\s]+$/, "")
    .trim();
}

type BomIdeal = {
  bom_code: string; bom_name: string; ideal_qty: number; unit: string | null;
  fg_qty: number | null; fg_unit: string | null;
};
async function bomIdealByProduct(): Promise<Map<string, BomIdeal>> {
  const out = new Map<string, BomIdeal>();
  try {
    let r = await sb("pact_bom_ideal?select=bom_code,bom_name,ideal_qty,unit,fg_qty,fg_unit");
    if (!r.ok) r = await sb("pact_bom_ideal?select=bom_code,bom_name,ideal_qty,unit"); // before the FG columns exist
    if (r.ok) for (const b of (await r.json()) as BomIdeal[]) out.set(productKey(b.bom_name), b);
  } catch {
    /* Ideal is optional; the list still works without it */
  }
  return out;
}

// WIP challans entered on the dashboard (wip_challan_entries, kind wip), summed per
// "date|jobKey|batch". The FG page uses it to open a batch once its WIP is done.
// Owner 2026-12-25 ("Failed or pending transactions must not unlock the next stage"): `posted` counts only the
// challans the WIP robot really posted (its queue row is "done"), plus old challans that never had a queue row.
// posted = null when the queue cannot be read; the page then uses the old rule (entered).
async function wipEnteredByDateJobBatch(dates: string[]): Promise<{ entered: Map<string, number>; posted: Map<string, number> | null }> {
  const out = new Map<string, number>();
  let posted: Map<string, number> | null = null;
  if (!dates.length) return { entered: out, posted: new Map() };
  try {
    const [r, rq] = await Promise.all([
      sb(`wip_challan_entries?select=id,production_date,job_key,batch,qty&kind=eq.wip&production_date=in.(${dates.join(",")})&limit=5000`),
      sb(`wip_pact_queue?select=entry_id,status&production_date=in.(${dates.join(",")})&limit=5000`).catch(() => null),
    ]);
    if (r.ok) {
      const rows = (await r.json()) as { id: number; production_date: string; job_key: string; batch: number; qty: number }[];
      const state = new Map<number, string>();
      const queueOk = !!(rq && rq.ok);
      if (queueOk) for (const q of (await rq!.json()) as { entry_id: number; status: string }[]) state.set(Number(q.entry_id), String(q.status || ""));
      if (queueOk) posted = new Map();
      for (const e of rows) {
        const k = `${e.production_date}|${e.job_key}|${e.batch}`;
        out.set(k, (out.get(k) || 0) + (Number(e.qty) || 0));
        const st = state.get(Number(e.id));
        if (posted && (st === undefined || st === "done")) posted.set(k, (posted.get(k) || 0) + (Number(e.qty) || 0));
      }
    }
  } catch {
    /* optional */
  }
  return { entered: out, posted };
}

// Preferred source: the Process Flow Report cache (one row per Job + Batch +
// Production Date, with Issue To Production). Returns null when that table is
// missing or empty, so the route falls back to the plain Jobs cache.
async function fromProcessFlow() {
  const order = "&order=production_date.desc,job_name.asc,batch.asc";
  let res = await sb(`pact_process_flow_cache?select=job_name,batch,production_date,issued,produced,synced_at${order}`);
  // Column "produced" not added yet (sql/pact_process_flow_cache_produced.sql): old select.
  if (!res.ok) res = await sb(`pact_process_flow_cache?select=job_name,batch,production_date,issued,synced_at${order}`);
  if (!res.ok) return null;
  const rows = (await res.json()) as FlowRow[];
  if (!Array.isArray(rows) || rows.length === 0) return null;

  // Job code by name, from the Jobs cache (same PACT job names), for the Code column.
  const dates = [...new Set(rows.map((r) => r.production_date))];
  const codeByName = new Map<string, string>();
  try {
    const jr = await sb(
      `pact_jobs_cache?select=job_code,name&production_date=in.(${dates.join(",")})`,
    );
    if (jr.ok) {
      for (const j of (await jr.json()) as { job_code: string; name: string | null }[]) {
        if (j.name) codeByName.set(j.name.trim().toUpperCase(), j.job_code);
      }
    }
  } catch {
    /* codes are cosmetic; names still show */
  }

  const [ideal, punched, punchedFg, entered] = await Promise.all([
    bomIdealByProduct(),
    punchedByJobBatch(),
    punchedByJobBatch("pact_fg_receipts?select=job_name,batch_no,qty,docs,entries"),
    wipEnteredByDateJobBatch(dates),
  ]);
  // Owner 2026-12-15: MIS issues the material for ALL batches of a job in one store issue,
  // which PACT books to Batch 1 / 2 only. So a job counts as issued for every batch once any
  // of its batches has a store issue (SIP-...) in the Process Flow report (WIP page only).
  const jobIssued = new Set<string>();
  for (const r of rows) if (r.issued) jobIssued.add(`${r.production_date}|${r.job_name.trim().toUpperCase()}`);
  const byDate = new Map<string, { date: string; code: string; jobs: JobOut[] }>();
  let lastSynced = "";
  for (const r of rows) {
    if (r.synced_at && r.synced_at > lastSynced) lastSynced = r.synced_at;
    if (!byDate.has(r.production_date)) byDate.set(r.production_date, { date: r.production_date, code: "", jobs: [] });
    const bom = ideal.get(productKey(r.job_name));
    const jk = `${r.job_name.trim().toUpperCase()}|${batchNo(r.batch)}`;
    const pun = punched.get(jk);
    const fg = punchedFg.get(jk);
    const code = codeByName.get(r.job_name.trim().toUpperCase()) || "";
    const entKey = `${r.production_date}|${code || r.job_name}|${batchNo(r.batch)}`;
    const ent = entered.entered.get(entKey);
    byDate.get(r.production_date)!.jobs.push({
      code,
      name: r.job_name,
      batch: r.batch,
      issue_to_production: !!r.issued,
      // WIP page only (FG / Secondary keep the per-batch issue_to_production).
      issue_whole_job: jobIssued.has(`${r.production_date}|${r.job_name.trim().toUpperCase()}`),
      ...(typeof r.produced === "boolean" ? { stock_production: r.produced } : {}),
      ideal_wip: bom ? Number(bom.ideal_qty) : null,
      ideal_unit: bom ? bom.unit : null,
      bom_code: bom ? bom.bom_code : null,
      punched_wip: pun ? Math.round(pun.qty * 1000) / 1000 : null,
      punched_docs: pun ? pun.docs : null,
      challans: pun && pun.entries.length ? pun.entries : null,
      ideal_fg: bom && bom.fg_qty !== null && bom.fg_qty !== undefined ? Number(bom.fg_qty) : null,
      ideal_fg_unit: bom ? bom.fg_unit || null : null,
      punched_fg: fg ? Math.round(fg.qty * 1000) / 1000 : null,
      punched_fg_docs: fg ? fg.docs : null,
      fg_challans: fg && fg.entries.length ? fg.entries : null,
      wip_entered: ent || null,
      ...(entered.posted ? { wip_posted: entered.posted.get(entKey) || 0 } : {}),
    });
  }
  const jobs = [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
  return { ok: true, source: "pact", report: "process_flow", last_synced: lastSynced || null, jobs };
}

export async function GET() {
  // Public read-only: the Jobs list (codes/names/dates, no PII) is served to
  // everyone so the live page shows cached PACT jobs without a login.
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return json({ ok: true, source: "error" });
  }

  try {
    const flow = await fromProcessFlow().catch(() => null);
    if (flow) return json(flow);

    const res = await sb(
      "pact_jobs_cache?select=job_code,order_code,name,production_date,synced_at&order=production_date.desc,job_code.desc",
    );
    if (!res.ok) return json({ ok: true, source: "error" });
    const rows = (await res.json()) as CacheRow[];
    if (!Array.isArray(rows) || rows.length === 0) {
      return json({ ok: true, source: "empty", last_synced: await lastOkSync() });
    }

    // Group flat rows by production_date -> the same shape the WIP list expects.
    const byDate = new Map<string, { date: string; code: string; jobs: { code: string; name: string }[] }>();
    let lastSynced = "";
    for (const r of rows) {
      const date = r.production_date || "";
      if (!date) continue;
      if (r.synced_at && r.synced_at > lastSynced) lastSynced = r.synced_at;
      if (!byDate.has(date)) byDate.set(date, { date, code: r.order_code || "", jobs: [] });
      const g = byDate.get(date)!;
      if (!g.code && r.order_code) g.code = r.order_code;
      g.jobs.push({ code: r.job_code, name: r.name || r.job_code });
    }

    const jobs = [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
    return json({ ok: true, source: "pact", last_synced: lastSynced || (await lastOkSync()), jobs });
  } catch {
    return json({ ok: true, source: "error" });
  }
}
