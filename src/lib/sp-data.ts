/**
 * Secondary Packing: its OWN data, built the way the PMR page gets its BOMs (owner 2026-12-14:
 * "fetch from Supabase the same way as PMR; new, separate tables, routes and code").
 *
 *   PACT Process Flow report of one production date (already saved by the worker as a CSV)
 *     -> buildSnapshot()  -> one row in table sp_packing_snapshots (data = SpJobRow[])
 *     -> /api/sp-jobs     -> the Secondary Packing page
 *
 * Pure functions only: no network, nothing written. Used by nothing but Secondary Packing.
 *
 * One SpJobRow = one carton job + batch:
 *   issued   "ready to pack": some line of the job + batch carries an Issue No (same rule the
 *            jobs list uses for Issue To Production)
 *   ideal    planned cartons = the number written in the PACT job name
 *            ("... 24 Carton Secondry 10-12-2026" = 24, "... 10-12-2026 26-CARTON SECONDARY" = 26).
 *            Not known (null) when the name has no number. A job with more than one batch is stored
 *            without a number per batch; when served, its number counts for the whole job
 *            (wholeJobIdeal).
 *   ssp      PACT's Stock Secondary Packing vouchers (columns Secondary No / Unit / SecondryQty)
 *   punched  total of ssp; pending = ideal - punched (negative = packed more than planned)
 */

export type SpSsp = { doc: string; date: string; qty: number };
export type SpJobRow = {
  job_code: string;
  job_name: string;
  batch: string; // as PACT writes it, e.g. "Batch 1"
  batch_no: number;
  issued: boolean;
  product_code: string | null; // the carton product, known once an SSP voucher exists
  product_name: string | null;
  unit: string;
  ideal: number | null;
  ideal_source: string;
  punched: number;
  pending: number | null;
  ssp: SpSsp[];
};
export type SpSnapshot = { production_date: string; synced_at?: string | null; data: SpJobRow[] };

/** A Secondary Packing job is a PACT job named "... Carton Secondary / Secondry" (same test as the page). */
export const CARTON_JOB_RE = /carton\s*-?\s*sec/i;
export const isCartonJob = (name: unknown) => CARTON_JOB_RE.test(String(name ?? ""));

/** "… 24 Carton Secondry …" -> 24 ; "… 26-CARTON SECONDARY" -> 26 ; no number there -> null. */
export function idealFromJobName(name: unknown): number | null {
  const m = String(name ?? "").match(/(\d+(?:\.\d+)?)\s*-?\s*carton\s*-?\s*sec/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function batchNo(batch: unknown): number {
  const n = parseInt(String(batch ?? "").replace(/\D+/g, ""), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

const norm = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const r3 = (n: number) => Math.round(n * 1000) / 1000;
function num(v: unknown): number {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}
/** "10/12/2026" or "10-12-2026" (day first, as PACT writes it) -> "2026-12-10"; anything else -> "". */
function isoOf(v: unknown): string {
  const m = String(v ?? "").trim().match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : "";
}
export const nameKey = (name: unknown) => String(name ?? "").trim().toUpperCase();

/**
 * Parsed Process Flow CSV (header row first) of one production date -> the carton jobs of that
 * date, one row per job + batch, in the order the report lists them.
 * Returns null when the report has no JOB column (not a Process Flow report): "could not read",
 * which is different from "no carton jobs that day" ([]).
 * codeByName: PACT job code by job name (upper case, trimmed), when known.
 */
export function buildSnapshot(rows: string[][], date: string, codeByName: Record<string, string> = {}): SpJobRow[] | null {
  if (!rows.length) return null;
  const head = rows[0].map(norm);
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const cJob = col("job");
  if (cJob < 0) return null;
  const cDate = col("productiondate");
  const cBatch = col("batchallocation");
  const cIssue = col("issueno");
  const cCode = col("productcode");
  const cName = col("productname");
  const cNo = col("secondaryno");
  const cUnit = col("secondaryunit");
  const cQty = col("secondryqty", "secondaryqty");
  const cell = (r: string[], c: number) => (c >= 0 ? String(r[c] ?? "").trim() : "");

  const out = new Map<string, SpJobRow>();
  const batchesOfJob = new Map<string, Set<number>>();
  for (const r of rows.slice(1)) {
    const job = cell(r, cJob);
    if (!job || !isCartonJob(job)) continue;
    const d = isoOf(cell(r, cDate));
    if (d && d !== date) continue; // a line of another production date
    const batch = cell(r, cBatch) || "Batch 1";
    const bn = batchNo(batch);
    const key = `${nameKey(job)}|${bn}`;
    let g = out.get(key);
    if (!g) {
      g = {
        job_code: codeByName[nameKey(job)] || "", job_name: job, batch, batch_no: bn, issued: false,
        product_code: null, product_name: null, unit: "Carton", ideal: null, ideal_source: "", punched: 0, pending: null, ssp: [],
      };
      out.set(key, g);
      if (!batchesOfJob.has(nameKey(job))) batchesOfJob.set(nameKey(job), new Set());
      batchesOfJob.get(nameKey(job))!.add(bn);
    }
    if (cell(r, cIssue)) g.issued = true;
    const doc = cell(r, cNo);
    if (!doc) continue;
    const qty = num(cell(r, cQty));
    g.punched += qty;
    if (!g.product_code && cell(r, cCode)) { g.product_code = cell(r, cCode); g.product_name = cell(r, cName) || null; }
    if (cell(r, cUnit)) g.unit = cell(r, cUnit);
    const e = g.ssp.find((x) => x.doc === doc);
    if (e) e.qty += qty;
    else g.ssp.push({ doc, date, qty });
  }
  return [...out.values()].map((g) => {
    const many = (batchesOfJob.get(nameKey(g.job_name))?.size || 1) > 1;
    const fromName = idealFromJobName(g.job_name);
    const ideal = many ? null : fromName;
    const punched = r3(g.punched);
    return {
      ...g,
      ideal,
      ideal_source: ideal !== null ? "job name" : many && fromName !== null ? "job name has one number for several batches" : "no carton number in the job name",
      punched,
      pending: ideal !== null ? r3(ideal - punched) : null,
      ssp: g.ssp.map((e) => ({ ...e, qty: r3(e.qty) })),
    };
  });
}

/** One job + batch as the Secondary Packing page reads it (same field names as the jobs list). */
export function toPageJob(r: SpJobRow, code = "", fgLot: unknown = undefined) {
  return {
    code: code || r.job_code || "",
    name: r.job_name,
    batch: r.batch,
    issue_to_production: !!r.issued,
    ideal_fg: r.ideal,
    ideal_fg_unit: r.unit || "Carton",
    punched_sp: r.ssp.length ? r.punched : null, // null = PACT has no SSP voucher for it yet
    punched_sp_docs: r.ssp.length || null,
    sp_challans: r.ssp.length ? r.ssp : null,
    sp_pending: r.pending,
    sp_product_code: r.product_code,
    sp_product_name: r.product_name,
    sp_ideal_source: r.ideal_source,
    ...(fgLot === undefined ? {} : { sp_fg_lot: fgLot }), // the inside FG lot(s) + stock (src/lib/sp-fg-lot.ts)
  };
}

/**
 * A job with several batches has ONE planned number in its PACT job name. Owner 2026-12-14
 * ("Yes, show it"): that number is the Ideal for the whole job. The page adds up the batches of a
 * job, so the number is put on the job's first batch and the other batches carry none; the job's
 * Ideal and Pending then come out for the whole job. Applied when the list is served: the stored
 * rows keep the plain facts (no number per batch).
 */
export function wholeJobIdeal(rows: SpJobRow[]): SpJobRow[] {
  const byJob = new Map<string, SpJobRow[]>();
  for (const r of rows) {
    const k = nameKey(r.job_name);
    if (!byJob.has(k)) byJob.set(k, []);
    byJob.get(k)!.push(r);
  }
  return rows.map((r) => {
    const all = byJob.get(nameKey(r.job_name))!;
    const n = all.length > 1 ? idealFromJobName(r.job_name) : null;
    if (n === null) return r;
    const first = all.reduce((a, b) => (b.batch_no < a.batch_no ? b : a));
    if (r !== first) return { ...r, ideal: null, pending: null, ideal_source: "counted on the job's first batch" };
    const packed = r3(all.reduce((sum, x) => sum + (Number(x.punched) || 0), 0));
    return { ...r, ideal: n, pending: r3(n - packed), ideal_source: "job name, for the whole job" };
  });
}

/**
 * Newest snapshot per production date -> the grouped list the page expects
 * ([{ date, code, jobs }], newest date first). `snapshots` may hold several per date in any order.
 */
export function groupsFrom(snapshots: SpSnapshot[], codeByName: Record<string, string> = {},
  fgLotOf?: (jobName: string, batchNo: number) => unknown) {
  const newest = new Map<string, SpSnapshot>();
  for (const s of snapshots) {
    const cur = newest.get(s.production_date);
    if (!cur || String(s.synced_at || "") > String(cur.synced_at || "")) newest.set(s.production_date, s);
  }
  return [...newest.values()]
    .sort((a, b) => (a.production_date < b.production_date ? 1 : -1))
    .map((s) => ({
      date: s.production_date,
      code: "",
      // same order as the shared jobs list: job name, then batch
      jobs: wholeJobIdeal(Array.isArray(s.data) ? s.data : [])
        .sort((a, b) => a.job_name.localeCompare(b.job_name, "en") || a.batch_no - b.batch_no)
        .map((r) => toPageJob(r, codeByName[nameKey(r.job_name)] || "", fgLotOf ? fgLotOf(r.job_name, r.batch_no) : undefined)),
    }));
}
