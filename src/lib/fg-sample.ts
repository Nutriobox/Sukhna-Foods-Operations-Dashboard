/**
 * FG sample stickers before the Batch 1 quantity (owner 2026-12-26: "Once the existing WIP process is completed, keep
 * the FG Batch 1 quantity input locked. Enable the Sample Stickers button. Allow the operator to print two sample
 * stickers. After successful sample printing, automatically unlock the FG Batch 1 quantity input. No separate
 * approval is required.").
 *
 * PACT prints a sticker only for a receipt that is already posted, so the two samples are PACT's own sticker of the
 * product's LAST receipt (owner: "Yes, last receipt is fine"), fetched by the FG robot's existing "Reprint stickers
 * of a receipt" step (owner: "Build: robot fetch"). The robot is not changed: the dashboard writes the same request
 * file as that Reprint button, for 2 stickers. Nothing is posted and no challan, queue row or print job of the real
 * FG entry is touched, so the samples are never part of the FG quantity.
 *
 * FG only, Batch 1 only. Off unless the server setting FG_SAMPLE_FIRST is "on". No table: one small record per job in
 * the private bucket fg-robot, _print/samples/<date>/<job>.json, the same on every screen.
 * Pure helpers only here (tested in tests/fg-sample.test.mjs); the server part is fg-sample-server.ts.
 */

export const SAMPLE_COUNT = 2;
export const SAMPLE_DIR = "_print/samples";
export const RECEIPT_DIR = "_robot/fg/receipt-prints";          // the robot's own request folder (fg_receipt_print.py)
export const WAIT_MS = 15 * 60 * 1000;                           // a try with no answer for this long counts as failed
export const MAX_TRIES = 6;                                      // sample prints asked for one job
export const SAMPLE_LAYOUTS = ["AllSure Label", "FG Label", "Manufacture For", "Small Label", "Sticker_Small"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOC_RE = /^(?:FGRN-)?(\d{2}-\d{2}\/)(\d{1,7})$/i;
const CODE_RE = /^[A-Z]{2}[A-Z0-9]{3,10}$/;                      // what the robot accepts as an item code

/** Pure. The switch: on only for a clear "on". */
export const sampleOn = (v: unknown): boolean => String(v == null ? "" : v).trim().toLowerCase() === "on";

/** Pure. A name for comparing: capitals, single spaces. */
export const nameKey = (s: unknown): string => String(s == null ? "" : s).replace(/\s+/g, " ").trim().toUpperCase();

/** Pure. The product a PACT job makes, from its name: "Created by AI - ALOO SAMOSA (125 GMS) 26-12-2026 3.5BATCH"
 *  -> "ALOO SAMOSA (125 GMS)". The same cut as the jobs list makes for its BOM (wip-jobs productKey): the prefix goes,
 *  then everything from the first date / batch word on. A name with neither is taken whole. */
export function productOfJob(jobName: unknown): string {
  const s = String(jobName == null ? "" : jobName).replace(/^\s*created by ai\s*-\s*/i, "")
    .replace(/\s+(?:\d{1,2}(?:-|\s*\/\s*)[\d`\/-]*\d{2}\b|\d+(?:\.\d+)?\s*-?\s*batch|batch|\d+\s*-?\s*carton|carton\s+second|secondary\s+carton).*$/i, "");
  return nameKey(s);
}
/** Pure. A search pattern for PACT's FG report: the words of the product, anything between them ("" = too little
 *  to search by). Only a first sieve: pickReceipt compares the whole name. */
export function productLike(product: string): string {
  const words = nameKey(product).split(/[^A-Z0-9]+/).filter(Boolean);
  return words.join("").length >= 3 ? words.join("*") : "";
}

/** Pure. Where a job's sample record is kept; null = not a usable date / job. */
export function sampleFile(date: unknown, jobKey: unknown): string | null {
  const d = String(date || ""), k = String(jobKey == null ? "" : jobKey).trim();
  if (!DATE_RE.test(d) || !k || k.length > 200) return null;
  return `${SAMPLE_DIR}/${d}/${k.replace(/[^A-Za-z0-9-]/g, "_")}.json`;
}

export type ReceiptRow = { job_name?: string | null; batch_no?: number | null; product_code?: string | null; product_name?: string | null;
  entries?: { doc?: string; qty?: number; date?: string }[] | null };
export type Receipt = { doc: string; no: number; qty: number; date: string; code: string; name: string; job_name: string; batch: number };

/** Pure. The newest posted FG receipt of this product in PACT's own FG report (by date, then by number). Job names
 *  are typed by hand and often differ from the item's name ("MUTTON GALOUTI - SUKHAN -(40 GMS/480 GMS)" makes item
 *  "Mutton Galouti (40 Gms/480 Gms)"), so first the receipts of jobs with the SAME job product are taken (PACT's own
 *  word on what that job makes); only when there are none, the receipts of an item with exactly that name. Only a
 *  receipt the robot can open and check is taken: a plain number, an item code and a quantity. null = none. */
export function pickReceipt(rows: ReceiptRow[] | null | undefined, product: string): Receipt | null {
  const want = nameKey(product);
  if (!want) return null;
  return newest((rows || []).filter((r) => productOfJob(r.job_name) === want)) || newest((rows || []).filter((r) => nameKey(r.product_name) === want));
}
function newest(rows: ReceiptRow[]): Receipt | null {
  let best: Receipt | null = null;
  for (const r of rows) {
    const code = String(r.product_code || "").trim().toUpperCase(), batch = Number(r.batch_no);
    if (!CODE_RE.test(code) || !Number.isInteger(batch) || batch < 1) continue;
    for (const e of r.entries || []) {
      const m = DOC_RE.exec(String(e?.doc || "").trim()), qty = Number(e?.qty);
      if (!m || !(qty > 0)) continue;
      const c: Receipt = { doc: String(e.doc).trim(), no: Number(m[2]), qty, date: String(e.date || "").slice(0, 10), code,
        name: String(r.product_name || "").trim(), job_name: String(r.job_name || ""), batch };
      if (!best || c.date > best.date || (c.date === best.date && c.no > best.no)) best = c;
    }
  }
  return best;
}

export type Try = { id: string; at: string; doc: string; code: string; product: string; layout: string; small: boolean;
  device_id: string; device_name: string; by: string };
export type Done = { how: "printed" | "skipped" | "none"; at: string; by?: string; why?: string; try?: string };
export type Rec = { v: 1; date: string; job_key: string; job_name: string; batch: 1; tries: Try[]; done: Done | null };

/** Pure. A stored record, checked; null = not one. */
export function cleanRec(v: unknown): Rec | null {
  const r = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!r || !DATE_RE.test(String(r.date || "")) || !String(r.job_key || "")) return null;
  const tries = (Array.isArray(r.tries) ? r.tries : []).filter((t): t is Try => !!t && typeof t === "object" && UUID_RE.test(String((t as Try).id || "")) && !!(t as Try).at);
  const d = r.done && typeof r.done === "object" ? (r.done as Done) : null;
  const done = d && (d.how === "printed" || d.how === "skipped" || d.how === "none") ? d : null;
  return { v: 1, date: String(r.date), job_key: String(r.job_key), job_name: String(r.job_name || ""), batch: 1, tries, done };
}
export function newRec(date: string, jobKey: string, jobName: string): Rec {
  return { v: 1, date, job_key: jobKey, job_name: jobName, batch: 1, tries: [], done: null };
}

/** What the robot's request file and the screen's print job say about one try. */
export type ReqNow = { status?: string; note?: string | null } | null;
export type ScreenNow = { status?: string; note?: string | null } | null;
export type TryNow = { state: "waiting" | "printed" | "failed"; step: string };

/** Pure. One try, from the robot's request file (pending | done | failed + note) and, once the robot has handed the
 *  job to the screen, that screen's own answer (printed | failed). "Printed" is only what the screen's app says. */
export function tryNow(t: Try, req: ReqNow, screen: ScreenNow, now: number): TryNow {
  const age = now - Date.parse(t.at), where = t.device_name || "the screen";
  const late: TryNow = { state: "failed", step: `No answer after ${Math.round(WAIT_MS / 60000)} minutes: the robot or ${where} did not finish the sample` };
  if (!req) return age > 60000 ? { state: "failed", step: "The sample request was not found again" } : { state: "waiting", step: "Sending the request" };
  if (req.status === "failed") return { state: "failed", step: String(req.note || "The robot could not make the sample").slice(0, 300) };
  if (req.status === "done") {
    if (screen && screen.status === "printed") return { state: "printed", step: `Printed on ${where}` };
    if (screen && screen.status === "failed") return { state: "failed", step: `${where} did not print it: ${String(screen.note || "no reason given").slice(0, 200)}` };
    if (age > WAIT_MS) return late;
    return { state: "waiting", step: screen && screen.status === "sending" ? `${where} is printing it` : `Sent to ${where}: waiting for it to print` };
  }
  if (age > WAIT_MS) return late;
  return { state: "waiting", step: String(req.note || "Waiting for the robot (it does one job at a time)").slice(0, 300) };
}

export type View = { state: "new" | "waiting" | "failed" | "printed" | "skipped" | "none"; step: string; doc: string; at: string;
  tries: number; layout: string; small: boolean; device: string; open: boolean; can_skip: boolean };

/** Pure. What the FG page shows for a job: `open` = the Batch 1 quantity box may be used. */
export function viewOf(rec: Rec | null, last: TryNow | null): View {
  const t = rec && rec.tries.length ? rec.tries[rec.tries.length - 1] : null;
  const base = { doc: t ? t.doc : "", at: t ? t.at : "", tries: rec ? rec.tries.length : 0, layout: t ? t.layout : "", small: !!(t && t.small), device: t ? t.device_name : "" };
  if (rec && rec.done) {
    const d = rec.done;
    return { ...base, state: d.how, open: true, can_skip: false, at: d.at,
      step: d.how === "printed" ? "Sample printed" : d.how === "skipped" ? "Went on without a sample" + (d.why ? ": " + d.why : "") : "No earlier receipt of this product in PACT: no sample to print" };
  }
  if (!t || !last) return { ...base, state: "new", step: "", open: false, can_skip: false };
  if (last.state === "printed") return { ...base, state: "printed", step: last.step, open: true, can_skip: false };
  return { ...base, state: last.state, step: last.step, open: false, can_skip: last.state === "failed" };
}

/** Pure. May one more sample be asked for this job now? "" = yes; else why not. */
export function tryRefused(rec: Rec | null, last: TryNow | null): "" | "done" | "waiting" | "too_many" {
  if (rec && rec.done) return "done";
  if (last && last.state === "printed") return "done";
  if (last && last.state === "waiting") return "waiting";
  if (rec && rec.tries.length >= MAX_TRIES) return "too_many";
  return "";
}
/** Pure. "Go on without sample" is offered only after a try that failed (printer off, robot too slow ...), so the
 *  quantity box never stays locked for good; it is never a way to skip a sample that was not tried. */
export function skipAllowed(rec: Rec | null, last: TryNow | null): boolean {
  return !!rec && !rec.done && rec.tries.length > 0 && !!last && last.state === "failed";
}

export const cleanLayout = (v: unknown): string => (typeof v === "string" && SAMPLE_LAYOUTS.includes(v) ? v : "FG Label");
export const cleanWho = (v: unknown): string => String(v == null ? "" : v).replace(/[\r\n|]+/g, " ").trim().slice(0, 60);
export const isUuid = (v: unknown): boolean => typeof v === "string" && UUID_RE.test(v);
export const receiptRef = (r: { no: number }): string => `FGRN-${r.no}`;   // the print job name the robot gives a receipt's stickers
