/**
 * Live Usage Monitor data for the Production Tracking Overview page (owner 2 Jan 2027). READ-ONLY: every call to
 * Supabase here is a GET (checked by `get()` below); nothing is written, PACT is not contacted, no robot, printer or
 * queue is touched. Counting rules: src/lib/usage-monitor.ts.
 *
 *   GET ?from=YYYY-MM-DD&to=YYYY-MM-DD   (IST days; default today; at most 31 days)
 *   -> { ok, from, to, now, sync: { last_ok, age_min, stale }, comparison, summary, rows, unavailable: [..] }
 *
 * Kept light for a 15-second refresh: small column lists, day-bounded queries, a 10-second answer cache per range,
 * a 60-second cache for the list of vouchers the queues ever claimed, and sticker counts read from each printed
 * job's file once (cached; at most a few new files per call, the rest show as "counting").
 */
import { build, cleanRange, countLabels, docKey, windowIso, type Module, type QueueRow, type Receipt, type PrintReq } from "@/lib/usage-monitor";
import { secondaryByJobBatch } from "@/lib/sp-punched";
import { SLIP_DIR, jobKey } from "@/lib/fg-job-slip";

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const STALE_MIN = 15;
const NEW_FILES_PER_CALL = 6;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The only door to Supabase: GET, never anything else. */
async function get(path: string, ms = 8000): Promise<Response> {
  return fetch(`${SUPABASE_URL}${path}`, {
    method: "GET", cache: "no-store", signal: AbortSignal.timeout(ms),
    headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` },
  });
}
async function rows<T>(path: string): Promise<T[] | null> {
  try {
    let out: T[] = [];
    for (let from = 0; from < 20000; from += 1000) {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        method: "GET", cache: "no-store", signal: AbortSignal.timeout(8000),
        headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, Range: `${from}-${from + 999}` },
      });
      if (!r.ok) return null;
      const j = (await r.json()) as T[];
      out = out.concat(j);
      if (j.length < 1000) return out;
    }
    return out;
  } catch { return null; }
}

const answerCache = new Map<string, { at: number; body: unknown }>();
let claimedCache: { at: number; val: Record<Module, Map<string, QueueRow> | null> } | null = null;
const labelCache = new Map<number, number | null>();        // print_requests.id -> labels (null = not a label file)
const fileCache = new Map<string, { at: number; text: string | null; modified: string | null }>();
const jobSlipCache = new Map<string, { qty: number; uom: string; operator: string; job: string }>();   // slip files are create-only

/** FG job slip files (Storage fg-robot/_print/job-slips/<jobKey>/<00001>.json), found by their print ref
 *  FGJS-<first 10 of jobKey>-<no>-SLIP among the day's FG job names. GET only. */
async function jobSlips(prints: PrintReq[], jobs: string[]) {
  const keys = new Map<string, string>();
  for (const j of jobs) { const k = jobKey(j); keys.set(k.slice(0, 10).toUpperCase(), k); }
  for (const p of prints) {
    const m = /^FGJS-([A-Z0-9]{1,10})-(\d+)-SLIP$/i.exec(p.ref);
    if (!m || jobSlipCache.has(p.ref)) continue;
    const k = keys.get(m[1].toUpperCase());
    if (!k) continue;
    try {
      const r = await get(`/storage/v1/object/fg-robot/${SLIP_DIR}/${k}/${m[2].padStart(5, "0")}.json`);
      if (!r.ok) continue;
      const rec = (await r.json()) as { qty?: number; uom?: string; operator?: string; job?: string };
      jobSlipCache.set(p.ref, { qty: Number(rec.qty) || 0, uom: String(rec.uom || ""), operator: String(rec.operator || ""), job: String(rec.job || "") });
    } catch { /* read on a later call */ }
  }
  return jobSlipCache;
}

async function claimedAll(): Promise<Record<Module, Map<string, QueueRow> | null>> {
  if (claimedCache && Date.now() - claimedCache.at < 60000) return claimedCache.val;
  const one = async (t: string) => {
    const r = await rows<QueueRow>(`${t}?select=ref,entry_id,status,pact_doc,note,created_at,finished_at&pact_doc=not.is.null`);
    return r ? new Map(r.map((x) => [docKey(x.pact_doc), x])) : null;
  };
  const val = { wip: await one("wip_pact_queue"), fg: await one("fg_pact_queue"), sp: await one("sp_pact_queue") };
  claimedCache = { at: Date.now(), val };
  return val;
}

async function processFlow(day: string): Promise<{ text: string | null; modified: string | null } | null> {
  const c = fileCache.get(day);
  if (c && Date.now() - c.at < 60000) return c;
  try {
    const r = await get(`/storage/v1/object/pact-reports/${day}/process-flow.csv`);
    const v = r.status === 404 || r.status === 400 ? { at: Date.now(), text: null, modified: null }
      : r.ok ? { at: Date.now(), text: await r.text(), modified: r.headers.get("last-modified") } : null;
    if (v) fileCache.set(day, v);
    return v;
  } catch { return null; }
}

async function countNewLabels(prints: PrintReq[]) {
  let budget = NEW_FILES_PER_CALL;
  for (const p of prints) {
    if (labelCache.has(p.id)) { p.labels = labelCache.get(p.id) ?? null; continue; }
    if (p.status !== "printed" || /-SLIP$/i.test(p.ref) || !(p as { file_path?: string }).file_path) continue;
    if (budget-- <= 0) continue;
    try {
      const fp = String((p as { file_path?: string }).file_path);
      const r = await get(`/storage/v1/object/fg-robot/${fp.split("/").map(encodeURIComponent).join("/")}`, 15000);
      if (!r.ok) continue;
      const n = countLabels(Buffer.from(await r.arrayBuffer()).toString("latin1"));
      labelCache.set(p.id, n); p.labels = n;
    } catch { /* counted on a later call */ }
  }
}

export async function GET(req: Request) {
  const u = new URL(req.url);
  const range = cleanRange(u.searchParams.get("from"), u.searchParams.get("to"), Date.now());
  if (!range) return json({ ok: false, error: "bad_range" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const ck = `${range.from}|${range.to}`;
  const hit = answerCache.get(ck);
  if (hit && Date.now() - hit.at < 10000) return json(hit.body);

  const { from, to } = range;
  const { a, b } = windowIso(from, to);
  const prev = new Date(Date.parse(`${from}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const unavailable: string[] = [];
  const need = <T,>(name: string, v: T | null) => { if (v == null) unavailable.push(name); return v; };

  const qSel = "select=ref,entry_id,job_key,job_name,batch,qty,pact_qty,status,pact_doc,note,created_at,finished_at";
  const queue = async (t: string, extra = "") => {
    const made = await rows<QueueRow>(`${t}?${qSel}${extra}&created_at=gte.${a}&created_at=lt.${b}`);
    const done = await rows<QueueRow>(`${t}?${qSel}${extra}&finished_at=gte.${a}&finished_at=lt.${b}`);
    if (!made || !done) return null;
    const seen = new Set<string>();
    return made.concat(done).filter((r) => (seen.has(r.ref) ? false : (seen.add(r.ref), true)));
  };
  const [wq, fq, sq, claimed, wr, fr, prints, devices, fgJobs, otps, runs] = await Promise.all([
    queue("wip_pact_queue"), queue("fg_pact_queue", ",server"), queue("sp_pact_queue", ",server"), claimedAll(),
    rows<{ job_name: string; product_code: string; product_name: string; entries: { doc: string; qty: number; date: string; seen?: string; units?: string }[] }>(`pact_wip_receipts?select=job_name,product_code,product_name,entries&last_doc_date=gte.${prev}`),
    rows<{ job_name: string; product_code: string; product_name: string; entries: { doc: string; qty: number; date: string; seen?: string; units?: string }[] }>(`pact_fg_receipts?select=job_name,product_code,product_name,entries&last_doc_date=gte.${prev}`),
    rows<PrintReq & { file_path: string }>(`print_requests?select=id,ref,size,status,device_id,created_at,printed_at,note,copies,file_path&created_at=gte.${a}&created_at=lt.${b}`),
    rows<{ id: string; name: string }>("print_devices?select=id,name"),
    rows<{ entry_id: number; device_id: string | null }>(`fg_print_jobs?select=entry_id,device_id&updated_at=gte.${new Date(Date.parse(a) - 7 * 86400000).toISOString()}`),
    rows<{ ref: string; doc: string; operator: string; created_at: string }>(`sticker_reprint_otps?select=ref,doc,operator,created_at&created_at=gte.${a}&created_at=lt.${b}`),
    rows<{ finished_at: string; status: string }>("pact_jobs_sync_runs?select=finished_at,status&status=eq.ok&order=finished_at.desc&limit=1"),
  ]);

  // PACT copies -> receipts per module
  const flat = (m: Module, list: typeof wr) => (list ? list.flatMap((j) => (j.entries || []).map((e): Receipt => ({
    module: m, doc: e.doc, qty: Number(e.qty) || 0, date: e.date, seen: e.seen || null, units: e.units || null,
    code: j.product_code, product: j.product_name, job: j.job_name,
  }))) : null);
  const days: string[] = [];
  for (let d = Date.parse(`${from}T00:00:00Z`); d <= Date.parse(`${to}T00:00:00Z`); d += 86400000) days.push(new Date(d).toISOString().slice(0, 10));
  let sp: Receipt[] | null = [];
  let spRead: string | null = null;
  for (const d of days) {
    const f = await processFlow(d);
    if (!f) { sp = null; break; }
    if (!f.text) continue;
    if (f.modified && (!spRead || f.modified > spRead)) spRead = f.modified;
    for (const j of secondaryByJobBatch(f.text, d) || []) for (const e of j.entries)
      sp.push({ module: "sp", doc: e.doc, qty: e.qty, date: e.date || d, seen: null, units: j.unit, code: null, product: null, job: j.job_name });
  }
  if (prints) await countNewLabels(prints);
  const slipsFg = prints ? await jobSlips(prints, [...(fq || []).map((r) => r.job_name), ...(fr || []).map((r) => r.job_name)]) : undefined;

  const out = build({
    from, to,
    queues: { wip: need("WIP queue", wq), fg: need("FG queue", fq), sp: need("Secondary queue", sq) },
    claimed,
    receipts: { wip: need("PACT WIP receipts", flat("wip", wr)), fg: need("PACT FG receipts", flat("fg", fr)), sp: need("PACT Secondary (Process Flow)", sp) },
    prints: need("print jobs", prints),
    devices: need("screens", devices),
    fgDevice: new Map((fgJobs || []).filter((x) => x.device_id).map((x) => [x.entry_id, String(x.device_id)])),
    otps,
    jobSlips: slipsFg,
  });
  const lastOk = runs && runs[0] ? runs[0].finished_at : null;
  const age = lastOk ? Math.round((Date.now() - Date.parse(lastOk)) / 60000) : null;
  const body = {
    ok: true, from, to, now: new Date().toISOString(),
    sync: { last_ok: lastOk, age_min: age, stale: age == null || age > STALE_MIN, secondary_file: spRead },
    ...out, unavailable,
  };
  answerCache.set(ck, { at: Date.now(), body });
  if (answerCache.size > 50) answerCache.delete(answerCache.keys().next().value as string);
  return json(body);
}
