/**
 * FG one-time sample per batch (owner 31 Dec 2026). Pure rules; the server part is fg-one-sample-server.ts.
 *
 *  1. A batch with Punched FG = 0 keeps its quantity box locked. "Print Test Label & Verify" posts exactly 1 FG
 *     unit in PACT (an ordinary challan of qty 1, marked one_sample "sample") and its 1 sticker prints as usual.
 *     MIS checks that sticker and gives the MIS email code; with the right code the batch is "verified".
 *  2. The FIRST quantity after that (e.g. 192) posts 192 - 1 = 191 and the sample receipt's 1 sticker is reprinted
 *     once, with no code: PACT 1 + 191 = 192, stickers 1 + 191 + 1 = 193. A first quantity of 1 posts nothing and only
 *     reprints the sample sticker. The batch is then "adjusted".
 *  3. Later quantities post and print in full.
 *
 * One small file per batch in Storage (fg-robot/_print/fgsample/one/...): written before anything is queued, so a
 * refresh, a closed app or a power cut finds the same step, and a repeated Submit (same challan line key) gets the
 * same answer instead of a second deduction or a second reprint.
 */

export const OS_DIR = "_print/fgsample/one";

export type OsState = "sample" | "verified" | "adjusted";
export type OsDoc = {
  v: 1; key: string; batch: number; state: OsState;
  ref: string; entry_id: number; date: string; at: string; device: string | null;   // the 1-unit sample challan
  verified_at?: string; verified_by?: string; otp?: string | null;
  adjusted_at?: string; adjusted_ck?: string | null; adjusted_qty?: number;           // the first quantity as typed
  reprint_at?: string | null; reprint_note?: string;
  auto_retry_at?: string | null;                                                     // the one automatic sticker retry of the test label (31 Dec)
};

export function cleanKey(k: unknown): string | null {
  const s = String(k ?? "").trim();
  return s && s.length <= 80 && !/[\u0000-\u001f]/.test(s) ? s : null;
}
export function cleanBatch(b: unknown): number | null {
  const n = Number(b);
  return Number.isInteger(n) && n >= 1 && n <= 999 ? n : null;
}
/** The file of one batch. The job key is hex-coded so any code (spaces, slashes) is a safe file name. */
export function osPath(key: string, batch: number): string {
  return `${OS_DIR}/${Buffer.from(key, "utf8").toString("hex")}-${batch}.json`;
}
/** Create-only claim files (owner 31 Dec, safety fix 2): the store refuses a second create, so of two screens
 *  submitting at the same moment only one gets the claim. "adjust" = the one-time 1-unit deduction, "sample" = the
 *  1-unit test label challan. */
export function claimPath(key: string, batch: number, what: "adjust" | "sample"): string {
  return `${OS_DIR}/${Buffer.from(key, "utf8").toString("hex")}-${batch}.${what}.json`;
}
/** owner 31 Dec (go-live word): the test label is Batch 1 only; records of other batches are never used. */
export const OS_BATCH = 1;

export function docOf(v: unknown): OsDoc | null {
  if (!v || typeof v !== "object") return null;
  const d = v as Partial<OsDoc>;
  if (d.v !== 1 || !cleanKey(d.key) || !cleanBatch(d.batch) || !/^(sample|verified|adjusted)$/.test(String(d.state))) return null;
  if (typeof d.ref !== "string" || !Number.isInteger(d.entry_id)) return null;
  return d as OsDoc;
}

/** What one submitted challan line becomes. */
export type Plan =
  | { kind: "normal" }                                   // no sample record, or already adjusted: as before
  | { kind: "sample" }                                   // the 1-unit sample challan itself (new)
  | { kind: "sample_again"; ref: string; entry_id: number } // the same sample sent again: its challan, not a second one
  | { kind: "first"; post: number; reprint: boolean }    // first quantity: post qty-1; reprint the sample (not if done)
  | { kind: "refuse"; error: "sample_not_verified" | "sample_exists" | "sample_qty" | "first_is_one" };

export function planLine(doc: OsDoc | null, qty: number, isSample: boolean, ck: string | null): Plan {
  if (isSample) {
    if (qty !== 1) return { kind: "refuse", error: "sample_qty" };
    if (!doc) return { kind: "sample" };
    return doc.state === "sample" ? { kind: "sample_again", ref: doc.ref, entry_id: doc.entry_id } : { kind: "refuse", error: "sample_exists" };
  }
  if (!doc) return { kind: "normal" };
  if (doc.state === "sample") return { kind: "refuse", error: "sample_not_verified" };
  if (doc.state === "adjusted") {
    // the first quantity sent again (answer lost): the same deduction, the reprint is not asked twice
    if (ck && doc.adjusted_ck && ck === doc.adjusted_ck && doc.adjusted_qty === qty) return qty > 1 ? { kind: "first", post: qty - 1, reprint: !doc.reprint_at } : { kind: "refuse", error: "first_is_one" };
    return { kind: "normal" };
  }
  // verified: this is the first quantity
  if (qty <= 1) return { kind: "refuse", error: "first_is_one" };   // the page sends a first quantity of 1 as "reprint only"
  return { kind: "first", post: qty - 1, reprint: true };
}

export function sampleDoc(key: string, batch: number, ref: string, entryId: number, date: string, device: string | null, at: string): OsDoc {
  return { v: 1, key, batch, state: "sample", ref, entry_id: entryId, date, at, device };
}
export function verifiedDoc(d: OsDoc, by: string, otp: string | null, at: string): OsDoc {
  return { ...d, state: "verified", verified_at: at, verified_by: by, otp };
}
export function adjustedDoc(d: OsDoc, qty: number, ck: string | null, at: string): OsDoc {
  return { ...d, state: "adjusted", adjusted_at: at, adjusted_qty: qty, adjusted_ck: ck, reprint_at: null };
}

/** Where the sample of one batch is, for the page. */
export type OsView = "none" | "posting" | "post_failed" | "printing" | "print_failed" | "ready" | "verified" | "adjusted";
export function viewOf(d: OsDoc | null, q: { status: string; note?: string | null } | null, printed: boolean, printFailed: boolean): OsView {
  if (!d) return "none";
  if (d.state === "verified") return "verified";
  if (d.state === "adjusted") return "adjusted";
  if (!q || q.status === "pending" || q.status === "processing") return "posting";
  if (q.status !== "done") return "post_failed";
  if (printed) return "ready";
  return printFailed ? "print_failed" : "printing";
}

/** owner 31 Dec 2026: the robot's own word on the test label's sticker (its report.json "sticker"). A failure there while
 *  the print job is not (yet) asked again = the sticker was not made: shown as failed, so a retry is offered. A job asked
 *  again ("reprint requested", still pending) is in progress, whatever the older report says. Pure, tested. */
export function robotFailed(job: { status: string; note: string | null } | null, sticker: { ok?: boolean; error?: string } | null): string | null {
  if (!sticker || sticker.ok !== false || !job || job.status === "printed") return null;
  if (job.status === "pending" && /^reprint/i.test(job.note || "")) return null;
  return String(sticker.error || "the robot did not make the sticker").slice(0, 200);
}
