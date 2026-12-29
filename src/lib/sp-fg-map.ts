/**
 * Secondary Packing: the FG receipt of a carton job chosen by hand (owner 2026-12-28: "manual mapping of fg if it
 * is not autofetch"). The page and the Secondary robot find the FG receipt of the packs inside a carton by the job
 * names (same date, same batch, same first three words). When the two names are written differently
 * ("DAL DHABA - APNI MANDI" / "DAL DHABA (1 KG) APNI MANDI") nothing is found. Staff then pick the FG receipt from
 * PACT's own list. Only the receipt is chosen: the Batch No is still read from PACT for that receipt, never typed
 * and never made up. Kept as one small file in the private bucket fg-robot (no database change).
 * No imports: the tests load this file as it is.
 */
export const FG_MAP_FILE = "_robot/sp/fg-map.json";

export type FgPick = { fg_job: string; fg_batch: number; at: string; by?: string };
export type FgMap = Record<string, FgPick>;
export type FgRow = { job_name: string | null; batch_no: number | null; product_code: string | null; product_name?: string | null; entries?: { doc?: string | null; qty?: number | null }[] | null };
export type Candidate = { fg_job: string; fg_batch: number; product_code: string; product_name: string; fgrn: string[]; qty: number; same_date: boolean; same_batch: boolean; score: number };

const DATE = /(\d{2})-(\d{2})-(\d{4})/;
const CARTON = /CARTON|SECOND/i;
const AI = /^\s*created\s+by\s+ai\s*-\s*/i;
/** words that say nothing about the product */
const PLAIN = new Set(["APNI", "MANDI", "GMS", "GM", "KG", "KGS", "PACK", "PKT", "PCS", "PC", "CARTON", "SECONDARY", "BATCH", "FOR", "THE", "AND", "CART"]);

const clean = (t: unknown) => String(t ?? "").trim().replace(/\s+/g, " ");
/** Pure, tested. One carton job + batch. */
export const mapKey = (job: unknown, batch: unknown) => clean(job).toUpperCase() + "|" + (Math.trunc(Number(batch)) || 0);

/** Pure, tested. The stored file -> only well-formed picks. */
export function cleanMap(data: unknown): FgMap {
  const out: FgMap = {};
  if (!data || typeof data !== "object" || Array.isArray(data)) return out;
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    const p = v as Partial<FgPick> | null;
    const job = clean(p?.fg_job), b = Math.trunc(Number(p?.fg_batch));
    if (!/\|\d+$/.test(k) || !job || !(b >= 1) || CARTON.test(job)) continue;
    out[k] = { fg_job: job, fg_batch: b, at: String(p?.at || ""), ...(p?.by ? { by: String(p.by).slice(0, 80) } : {}) };
  }
  return out;
}
export const pickFor = (map: FgMap | null | undefined, job: unknown, batch: unknown): FgPick | null => (map && map[mapKey(job, batch)]) || null;

const productWords = (t: unknown) => Array.from(new Set(clean(t).replace(AI, "").toUpperCase().split(/[^A-Z]+/).filter((w) => w.length > 1 && !PLAIN.has(w))));

/** Pure, tested. Does this FG receipt row exist, as one row of pact_fg_receipts that is not a carton job? */
export function rowOf(fgRows: FgRow[], fgJob: unknown, fgBatch: unknown): FgRow[] {
  const j = clean(fgJob), b = Math.trunc(Number(fgBatch));
  return (fgRows || []).filter((r) => clean(r.job_name) === j && Number(r.batch_no || 0) === b && !CARTON.test(j));
}

/** Pure, tested. The FG receipts staff may choose for a carton job: never a carton job, at least one product word in
 *  common; same date first, then same batch, then the closest name. */
export function candidates(cartonJob: string, batch: number, fgRows: FgRow[], limit = 60): Candidate[] {
  const date = (clean(cartonJob).match(DATE) || [""])[0];
  const mine = productWords(cartonJob);
  const out: Candidate[] = [];
  for (const r of fgRows || []) {
    const name = clean(r.job_name), code = clean(r.product_code).toUpperCase(), b = Math.trunc(Number(r.batch_no || 0));
    if (!name || !code || !(b >= 1) || CARTON.test(name)) continue;
    const theirs = new Set(productWords(name));
    const score = mine.filter((w) => theirs.has(w)).length;
    if (!score) continue;
    const entries = r.entries || [];
    out.push({ fg_job: name, fg_batch: b, product_code: code, product_name: clean(r.product_name), same_date: !!date && name.includes(date), same_batch: b === Number(batch), score,
      fgrn: Array.from(new Set(entries.map((e) => clean(e.doc)).filter(Boolean))), qty: entries.reduce((s, e) => s + (Number(e.qty) || 0), 0) });
  }
  const isoOf = (n: string) => { const m = n.match(DATE); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
  out.sort((a, b) => Number(b.same_date) - Number(a.same_date) || b.score - a.score || isoOf(b.fg_job).localeCompare(isoOf(a.fg_job))
    || Number(b.same_batch) - Number(a.same_batch) || a.fg_job.localeCompare(b.fg_job) || a.fg_batch - b.fg_batch);
  return out.slice(0, limit);
}
