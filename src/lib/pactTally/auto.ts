/**
 * Automatic posting: may this PACT sales invoice go to Tally by itself now, and if not, why? Pure, tested in tests/pact-tally-auto.test.mjs.
 * It never loosens a check: an invoice must be "ready" in validate.ts first. This only adds when it may go.
 */
import type { Checked, Invoice, Posted } from "./validate";

export type Auto = { enabled: boolean; since: string; edu: boolean; changed_by?: string | null; last_run?: string | null; last_result?: string | null };
export type AutoJob = { status: string; attempts: number; updated_at?: string; error?: string | null; tally_voucher_no?: string | null } | undefined;
/** PACT sends an invoice again on every save (one came 25 times), so it must be quiet for a while before it counts as finished. */
export const QUIET_MS = 15 * 60000, MAX_TRIES = 5;
/** Waiting time before try 2, 3, 4, 5: 2, 5, 15 and 60 minutes. */
const WAIT_MIN = [0, 2, 5, 15, 60];
export const EDU_DAYS = ["01", "02", "31"];
const dmy = (d: string) => d.split("-").reverse().join("-");

export type Next = { go: boolean; green: boolean; why: string[]; wait?: "list" | "quiet" | "retry" | "look" };
export function next(inv: Invoice, e: Pick<Checked, "status" | "issues" | "inTally">, job: AutoJob, a: Auto, posted: Posted, stop: string, now = Date.now()): Next {
  const no = (why: string[], wait?: Next["wait"]): Next => ({ go: false, green: false, why, wait });
  const changed = e.issues.filter((x) => /^Already in Tally \(.*but different|carry this PACT number|cancelled in Tally/.test(x.message)).map((x) => x.message);
  if (job?.status === "verified" && !changed.length) return { go: false, green: true, why: [] };
  if (job?.status === "verified") return no([`It was posted as voucher ${job.tally_voucher_no || "-"}, but PACT or Tally was changed after that.`, ...changed]);
  if (e.status === "in_tally" && e.inTally && !e.inTally.optional) return { go: false, green: true, why: [] };
  if (e.status === "in_tally") return no(["It is in Tally only as an optional voucher, which is not in the accounts yet."]);
  if (job && ["queued", "posting"].includes(job.status)) return no(["It is on its way to Tally. It turns green after it is read back."]);
  if (job && ["unknown", "review"].includes(job.status)) return no([job.error || "Tally gave no clear answer.", ...(job.status === "unknown" ? ["Tally is asked again by itself. It is not sent a second time before that is clear."] : ["A person must look at this voucher in Tally."])], job.status === "unknown" ? "look" : undefined);
  if (e.status !== "ready") return no(e.issues.map((x) => x.message), e.issues.length && e.issues.every((x) => ["posted", "existing"].includes(x.code)) ? "list" : undefined);
  if (!a.enabled) return no(["All checks passed. Automatic posting is switched off."]);
  if (inv.date < a.since) return no([`All checks passed, but it is dated before ${dmy(a.since)}, when automatic posting started. Older invoices are never posted by themselves.`]);
  if (a.edu && !EDU_DAYS.includes(inv.date.slice(8))) return no(["All checks passed, but this Tally has no licence (Educational mode). It accepts only entries dated the 1st, 2nd or 31st of a month."]);
  if (inv.branch !== "TEST" && posted && Date.parse(posted.syncedAt) < Date.parse(inv.receivedAt)) return no(["All checks passed. Waiting for PACT's own posted list to be read again, to confirm that this invoice is posted in PACT."], "list");
  if (now - Date.parse(inv.receivedAt) < QUIET_MS) return no(["All checks passed. PACT changed it a few minutes ago, so it waits 15 minutes in case more is being added."], "quiet");
  if (job?.status === "failed") {
    if (job.attempts >= MAX_TRIES) return no([`Tally refused it ${job.attempts} times: ${job.error || "no reason given"}`]);
    if (now - Date.parse(job.updated_at || "") < WAIT_MIN[Math.min(job.attempts, 4)] * 60000) return no([`The last try did not work: ${job.error || "no reason given"} It is tried again by itself (try ${job.attempts + 1} of ${MAX_TRIES}).`], "retry");
  }
  if (stop) return no([`All checks passed. Waiting for Tally: ${stop}`]);
  return { go: true, green: false, why: ["All checks passed. It is posted within about a minute."] };
}

export const OLD_WHY = "PACT started sending prices and GST on 27 October 2026. This invoice is older, so its amounts cannot be checked and it is not posted.";
export const OUT_WHY = "A stock movement, not a sale. No Tally voucher type for stock transfers has been confirmed yet, so nothing is posted.";
/** The checks as a person reads them: which part of the document each reason belongs to. */
export const CHECKS: [string, string[]][] = [["PACT's own posted list", ["source", "posted"]], ["Invoice number and date", ["date"]], ["Party name and Tally ledger", ["party"]], ["Party GSTIN", ["gstin"]], ["Product, quantity and UOM", ["lines"]], ["HSN code", ["hsn"]], ["Rate and taxable amount", ["amount"]], ["CGST, SGST and IGST", ["tax"]], ["Tally stock items", ["item"]], ["Tally ledgers and voucher type", ["ledger", "masters", "choice", "reference", "company"]], ["Invoice total", ["balance"]], ["Not in Tally already", ["existing", "books"]]];
