/**
 * Secondary Packing: server side of its own data (table sp_packing_snapshots). Used only by
 * /api/sp-jobs and /api/sp-sync. Same idea as the PMR page's costing_snapshots:
 *   a sync step writes one snapshot row, the read route serves the newest good one.
 *
 * The sync step needs no PACT login: the worker already saves PACT's Process Flow report per
 * production date in Storage (bucket "pact-reports", <date>/process-flow.csv). refresh() reads that
 * copy and writes a new snapshot only when the copy changed (its eTag is kept in `source`).
 *
 * Reads (never writes) outside its own table: the report files, and pact_jobs_cache for the PACT
 * job code shown next to the job name. Writes: table sp_packing_snapshots only.
 */
import { parseCsv } from "@/lib/sp-punched";
import { buildSnapshot, nameKey, type SpJobRow, type SpSnapshot } from "@/lib/sp-data";

export const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
export const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
export const TABLE = "sp_packing_snapshots";
const BUCKET = "pact-reports";
const FILE = "process-flow.csv";
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Production dates kept fresh: the page lists the last 6 days, two more for a weekend. */
export const DAYS = 8;
const KEEP = 3; // snapshots kept per date
/** Oldest production date looked at (the page lists the last 6 days). */
export const sinceIso = () => new Date(Date.now() - (DAYS + 2) * 86400000).toISOString().slice(0, 10);

export const configured = () => !!(SUPABASE_URL && SERVICE_KEY);
const auth = () => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` });

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
export function rest(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { ...auth(), "content-type": "application/json", ...(init.headers || {}) },
    cache: "no-store",
  });
}
function storage(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/storage/v1/${path}`, { ...init, headers: { ...auth(), ...(init.headers || {}) }, cache: "no-store" });
}

/** Every row of a table: PostgREST gives at most 1000 rows a call, so a bigger table is read in pages.
 *  (2026-12-25: pact_fg_receipts had 1157 rows and the rows after the first 1000 were silently missing, so some
 *  carton jobs showed "FG not passed" although PACT had their FG receipt.) null = not readable. */
export async function restAll<T>(path: string, order: string, page = 1000, maxPages = 20): Promise<T[] | null> {
  const out: T[] = [];
  for (let i = 0; i < maxPages; i++) {
    const r = await rest(`${path}&order=${order}&limit=${page}&offset=${i * page}`);
    if (!r.ok) return null;
    const rows = (await r.json()) as T[];
    out.push(...rows);
    if (rows.length < page) return out;
  }
  return out;
}

/** Production dates that have a saved report, newest first. */
export async function reportDates(limit = DAYS): Promise<string[]> {
  const r = await storage(`object/list/${BUCKET}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prefix: "", limit: 200, sortBy: { column: "name", order: "desc" } }),
  });
  if (!r.ok) throw new Error(`report list ${r.status}`);
  const items = (await r.json()) as { name?: string }[];
  const since = sinceIso();
  return items.map((x) => String(x.name || "")).filter((n) => DATE_RE.test(n) && n >= since).sort().reverse().slice(0, limit);
}

export type Stamp = { etag: string; modified: string | null };
/** The saved report's eTag and last-written time (from the bucket listing, never a cached copy). */
export async function reportStamp(date: string): Promise<Stamp | null> {
  const r = await storage(`object/list/${BUCKET}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prefix: `${date}/`, limit: 20, search: FILE }),
  });
  if (!r.ok) throw new Error(`report info ${r.status}`);
  const f = ((await r.json()) as { name?: string; updated_at?: string; metadata?: { eTag?: string; lastModified?: string } }[]).find((x) => x.name === FILE);
  if (!f) return null;
  return { etag: String(f.metadata?.eTag || "").replace(/"/g, ""), modified: f.metadata?.lastModified || f.updated_at || null };
}

export type SnapRow = { id: number; production_date: string; synced_at: string; status: string; row_count: number; source: string; error?: string; data?: SpJobRow[] };
const etagOf = (source: unknown) => (String(source || "").match(/etag=([0-9a-f]+)/i) || [])[1] || "";

/** Newest attempt (ok or failed) per date from `since` on, without the data. */
export async function latestAttempts(since: string): Promise<Map<string, SnapRow>> {
  const out = new Map<string, SnapRow>();
  const r = await rest(`${TABLE}?select=id,production_date,synced_at,status,row_count,source,error&production_date=gte.${since}&order=id.desc&limit=200`);
  if (!r.ok) throw new Error(r.status === 404 ? "no_table" : `snapshots ${r.status}`);
  for (const s of (await r.json()) as SnapRow[]) if (!out.has(s.production_date)) out.set(s.production_date, s);
  return out;
}

/** Newest GOOD snapshot per date since `sinceIso`, with the data (what the page is served). */
export async function goodSnapshots(sinceIso: string): Promise<SpSnapshot[]> {
  const r = await rest(`${TABLE}?select=production_date,synced_at,data&status=eq.ok&production_date=gte.${sinceIso}&order=id.desc&limit=200`);
  if (!r.ok) throw new Error(r.status === 404 ? "no_table" : `snapshots ${r.status}`);
  const seen = new Set<string>();
  const out: SpSnapshot[] = [];
  for (const s of (await r.json()) as SpSnapshot[]) {
    if (seen.has(s.production_date)) continue;
    seen.add(s.production_date);
    out.push(s);
  }
  return out;
}

/**
 * PACT job code by job name, carton jobs only (read-only; the code is shown beside the job name).
 * dateFilter: a PostgREST condition such as "production_date=eq.2026-12-10".
 */
export async function jobCodes(dateFilter: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  try {
    const r = await rest(`pact_jobs_cache?select=job_code,name&${dateFilter}&name=ilike.*carton*sec*`);
    if (!r.ok) return out;
    for (const j of (await r.json()) as { job_code: string; name: string | null }[]) if (j.name) out[nameKey(j.name)] = j.job_code;
  } catch {
    /* the code is shown for reference only; names still work */
  }
  return out;
}

async function insertSnapshot(row: { production_date: string; status: "ok" | "failed"; row_count: number; source: string; error: string; data: SpJobRow[] }) {
  const r = await rest(TABLE, { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(row) });
  if (!r.ok) throw new Error(r.status === 404 ? "no_table" : `save ${r.status}`);
  // Keep the table small: only the newest KEEP snapshots of that date stay.
  try {
    const old = await rest(`${TABLE}?select=id&production_date=eq.${row.production_date}&order=id.desc&limit=1&offset=${KEEP}`);
    const ids = old.ok ? ((await old.json()) as { id: number }[]) : [];
    if (ids[0]) await rest(`${TABLE}?production_date=eq.${row.production_date}&id=lte.${ids[0].id}`, { method: "DELETE" });
  } catch {
    /* trimming can wait for the next sync */
  }
}

export type Built = { date: string; result: "built" | "unchanged" | "no_report" | "failed"; rows?: number; error?: string; modified?: string | null };

/** Build one date's snapshot from the saved report, unless the report did not change. */
export async function refreshDate(date: string, last: SnapRow | undefined, force: boolean): Promise<Built> {
  const stamp = await reportStamp(date);
  if (!stamp) return { date, result: "no_report" };
  if (!force && last && stamp.etag && etagOf(last.source) === stamp.etag) return { date, result: "unchanged", rows: last.row_count, modified: stamp.modified };
  const fail = async (error: string): Promise<Built> => {
    await insertSnapshot({ production_date: date, status: "failed", row_count: 0, source: `${FILE} etag=${stamp.etag}`, error: error.slice(0, 300), data: [] });
    return { date, result: "failed", error, modified: stamp.modified };
  };
  const f = await storage(`object/${BUCKET}/${date}/${FILE}`);
  if (!f.ok) return fail(`report file ${f.status}`);
  // The eTag of the copy actually read goes into `source`: if a cached copy was served, the next
  // sync sees a different eTag in the listing and reads again.
  const readTag = String(f.headers.get("etag") || stamp.etag).replace(/"/g, "");
  const codes = await jobCodes(`production_date=eq.${date}`);
  const data = buildSnapshot(parseCsv(await f.text()), date, codes);
  if (data === null) return fail("the saved report has no JOB column");
  await insertSnapshot({ production_date: date, status: "ok", row_count: data.length, source: `${FILE} etag=${readTag}`, error: "", data });
  return { date, result: "built", rows: data.length, modified: stamp.modified };
}

const failedBuild = (date: string) => (e: unknown): Built => ({ date, result: "failed", error: String((e as Error).message || e) });
function newestReport(built: Built[]): string | null {
  let newest = "";
  for (const b of built) {
    const t = b.modified ? new Date(b.modified) : null;
    if (t && !isNaN(t.getTime()) && t.toISOString() > newest) newest = t.toISOString();
  }
  return newest || null;
}

/**
 * Bring the snapshots of the recent dates (or one date) up to the saved reports.
 * Returns what happened per date and the newest report time (= last PACT read).
 */
export async function refresh(opts: { date?: string; force?: boolean } = {}): Promise<{ built: Built[]; report_synced_at: string | null }> {
  const [dates, last] = await Promise.all([opts.date ? Promise.resolve([opts.date]) : reportDates(), latestAttempts(opts.date || sinceIso())]);
  const built = await Promise.all(dates.map((d) => refreshDate(d, last.get(d), !!opts.force).catch(failedBuild(d))));
  if (built.some((b) => b.error === "no_table")) throw new Error("no_table");
  return { built, report_synced_at: newestReport(built) };
}

/**
 * What the Secondary Packing page is served, in two rounds of parallel reads: the recent dates are
 * brought up to the saved reports (only changed dates are rebuilt), then the newest good snapshot
 * per date is returned with the job codes. A report that cannot be checked never hides the data
 * already in the table (`note` says what was skipped).
 */
export async function serve(): Promise<{ snaps: SpSnapshot[]; codes: Record<string, string>; report_synced_at: string | null; note: string }> {
  const since = sinceIso();
  let note = "";
  const [dates, last] = await Promise.all([
    reportDates().catch((e) => {
      note = "reports not checked: " + String((e as Error).message || e).slice(0, 100);
      return [] as string[];
    }),
    latestAttempts(since),
  ]);
  const [built, before, codes] = await Promise.all([
    Promise.all(dates.map((d) => refreshDate(d, last.get(d), false).catch(failedBuild(d)))),
    goodSnapshots(since),
    jobCodes(`production_date=gte.${since}`),
  ]);
  if (built.some((b) => b.error === "no_table")) throw new Error("no_table");
  const failed = built.filter((b) => b.result === "failed").map((b) => b.date);
  if (failed.length) note = (note ? note + "; " : "") + "not rebuilt: " + failed.join(", ");
  const snaps = built.some((b) => b.result === "built") ? await goodSnapshots(since) : before;
  return { snaps, codes, report_synced_at: newestReport(built), note };
}

/**
 * Inputs of the FG lot column (owner 2026-12-18): the FG receipts (pact_fg_receipts, read-only) and PACT's
 * Batch-wise stock - the same snapshot /api/costing/bs serves to the Closing Stock page (costing_snapshots,
 * report "bs", newest with data). Nothing is copied or written. Any failure -> null (the column says so).
 */
export async function fgLotInputs(): Promise<{ fg: import("./sp-fg-lot").FgReceiptRow[]; stock: unknown; stock_synced_at: string | null; bom: unknown; bom_synced_at: string | null } | null> {
  try {
    const [fgAll, rs, rb] = await Promise.all([
      restAll<import("./sp-fg-lot").FgReceiptRow>("pact_fg_receipts?select=job_name,batch_no,product_code,product_name,entries", "job_name.asc,batch_no.asc,product_code.asc"),
      rest("costing_snapshots?report=eq.bs&row_count=gt.0&select=synced_at,data&order=synced_at.desc&limit=1"),
      // the BOM master the PMR page uses (owner 2026-12-19); not readable -> the page only misses the carton numbers
      rest("costing_snapshots?report=eq.bom&row_count=gt.0&select=synced_at,data&order=synced_at.desc&limit=1").catch(() => null),
    ]);
    if (!fgAll || !rs.ok) return null;
    const fg = fgAll;
    const snap = ((await rs.json()) as { synced_at: string; data: unknown }[])[0];
    const bom = rb && rb.ok ? ((await rb.json().catch(() => [])) as { synced_at: string; data: unknown }[])[0] : undefined;
    return { fg, stock: snap ? snap.data : [], stock_synced_at: snap ? snap.synced_at : null, bom: bom ? bom.data : [], bom_synced_at: bom ? bom.synced_at : null };
  } catch {
    return null;
  }
}

