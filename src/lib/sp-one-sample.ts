/**
 * Secondary Packing one-time test carton per job (owner 1 Jan 2027). Same rules as FG's test label
 * (src/lib/fg-one-sample.ts, reused read-only: planLine, docOf, sampleDoc, verifiedDoc, adjustedDoc, viewOf), its own
 * files, and the two-stickers-per-carton rule kept:
 *
 *  1. Batch 1 of a carton job with Punched Packing = 0 keeps its quantity box locked. "Print Test Label & Verify" posts
 *     1 carton in PACT (an ordinary Secondary challan of qty 1) and its sticker prints ONCE (the doubling of
 *     src/lib/sp-sticker-double.ts is skipped for that one challan: a "single" marker file, written before it is queued).
 *  2. MIS checks the sticker and gives the MIS email code (the Secondary reprint code, kind sp_voucher): "verified".
 *  3. The first quantity X posts X - 1 cartons (their stickers doubled as usual: 2 (X - 1)), and the test carton's own
 *     PACT sticker file goes to the same screen once more as a production reprint (ref SSP-<no>, doubled: 2), with no
 *     code and no PACT entry. X = 30: PACT 1 + 29 = 30; stickers 1 test + 58 + 2 = 61.
 *  4. Later quantities post and print as before.
 *
 * Nothing here touches PACT or the robot.
 */
import type { OsDoc, OsView } from "@/lib/fg-one-sample";
import { viewOf } from "@/lib/fg-one-sample";

export const SP_OS_DIR = "_print/spsample/one";
export const SP_OS_BATCH = 1;

const hex = (k: string) => Buffer.from(k, "utf8").toString("hex");
export function spOsPath(key: string, batch: number): string { return `${SP_OS_DIR}/${hex(key)}-${batch}.json`; }
export function spClaimPath(key: string, batch: number, what: "adjust" | "sample"): string { return `${SP_OS_DIR}/${hex(key)}-${batch}.${what}.json`; }
/** The test carton's challan: its sticker job is printed once, not twice. Only DASH-SP-<id> refs. */
export function singlePath(ref: string): string | null { return /^DASH-SP-\d{1,9}$/.test(ref) ? `${SP_OS_DIR}/single-${ref}.json` : null; }

/** Pure, tested. PACT's SSP number -> the reprint ref the screens and the doubling rule know: "26-27/4672" -> "SSP-4672". */
export function sspRef(pactDoc: unknown): string | null {
  const m = /(\d{1,9})\s*$/.exec(String(pactDoc ?? "").trim());
  return m ? `SSP-${m[1]}` : null;
}

export type PrRow = { status: string; created_at?: string | null };
/** Pure, tested. Where the test carton of one job is, for the page (the FG views). The robot hands PACT's sticker to the
 *  screen as a print job (print_requests, ref DASH-SP-<id>): printed = the screen printed it; failed = the screen's job
 *  failed, or PACT has the carton for over 10 minutes and no sticker job came. */
export function spView(d: OsDoc | null, q: { status: string; finished_at?: string | null } | null, prs: PrRow[], nowMs: number): OsView {
  const live = prs.filter((p) => p.status !== "cancelled");
  const printed = live.some((p) => p.status === "printed");
  const last = live[0];
  const late = !!q && q.status === "done" && !live.length && !!q.finished_at && nowMs - Date.parse(q.finished_at) > 10 * 60 * 1000;
  return viewOf(d, q, printed, (!!last && last.status === "failed") || late);
}
