/**
 * Automatic posting: may this PACT sales invoice go to Tally by itself now, and if not, why? Pure, tested in tests/pact-tally-auto.test.mjs.
 * It never loosens a check: an invoice must be "ready" in validate.ts first. This only adds when it may go.
 */
import type { Checked, Invoice, Posted } from "./validate";

export type Auto = { enabled: boolean; since: string; /** older documents may be posted from this day on; counts only for a TEST company */ history_from?: string | null; edu: boolean; changed_by?: string | null; last_run?: string | null; last_result?: string | null };
export type AutoJob = { status: string; attempts: number; updated_at?: string; error?: string | null; tally_voucher_no?: string | null; tally_master_id?: string | null; src?: string | null; /** "true" = an approver edited and approved it (manual.ts) */ manual?: string | null; /** "true" = it went in as an Optional voucher */ optional?: string | null } | undefined;
/** That a document is finished is proven in hits.ts, never by waiting. */
export const MAX_TRIES = 5;
/** Waiting time before try 2, 3, 4, 5: 2, 5, 15 and 60 minutes. */
const WAIT_MIN = [0, 2, 5, 15, 60];
export const EDU_DAYS = ["01", "02", "31"];
const dmy = (d: string) => d.split("-").reverse().join("-");

export type Next = { go: boolean; green: boolean; why: string[]; wait?: "list" | "retry" | "look"; /** compare the voucher in Tally with what PACT sends now; look only */ recheck?: boolean };
export function next(inv: Invoice, e: Pick<Checked, "status" | "issues" | "inTally" | "verify">, job: AutoJob, a: Auto, posted: Posted, stop: string, now = Date.now()): Next {
  const no = (why: string[], wait?: Next["wait"]): Next => ({ go: false, green: false, why, wait });
  const changed = e.issues.filter((x) => /^Already in Tally \(.*but different|carry this PACT number|cancelled in Tally/.test(x.message)).map((x) => x.message);
  // Edited and approved by a person: its values may differ from PACT on purpose, and the automatic posting never takes it over.
  if (job?.manual && job.status === "verified") { const two = changed.filter((x) => !/but different/.test(x)); return two.length ? no(two) : { go: false, green: true, why: [] }; }
  if (job?.manual && job.status === "failed") return no([`The manually approved voucher is not in Tally: ${job.error || "no reason given"} Open Edit & Approve to try again.`]);
  // Posted, and PACT sent something else later: a person corrects it in Tally. Never a second voucher.
  if (job && job.src && inv.content && job.src !== inv.content && ["verified", "review", "unknown"].includes(job.status)) return { ...no([`PACT sent a correction after this was posted as voucher ${job.tally_voucher_no || "-"}. Correct that voucher in Tally. No second voucher is made, and it turns green when Tally has the same values.`, ...(inv.hold ? [inv.hold] : [])]), recheck: !inv.hold && job.status !== "unknown" };
  // An Optional voucher is there to be completed by Accounts, or made Regular: other values in it are not a problem.
  if (job?.optional && job.status === "verified") { const two = changed.filter((x) => !/but different/.test(x)); return two.length ? no(two) : { go: false, green: true, why: [] }; }
  if (job?.status === "verified" && !changed.length) return { go: false, green: true, why: [] };
  if (job?.status === "verified") return no([`It was posted as voucher ${job.tally_voucher_no || "-"}, but PACT or Tally was changed after that.`, ...changed]);
  if (e.status === "in_tally" && e.inTally && !e.inTally.optional) return { go: false, green: true, why: [] };
  if (e.status === "in_tally") return no(["It is in Tally only as an optional voucher, which is not in the accounts yet."]);
  if (job && ["queued", "posting"].includes(job.status)) return no(["It is on its way to Tally. It turns green after it is read back."]);
  if (job && ["unknown", "review"].includes(job.status)) return no([job.error || "Tally gave no clear answer.", ...(job.status === "unknown" ? ["Tally is asked again by itself. It is not sent a second time before that is clear."] : ["Correct this voucher in Tally. It is looked at again every hour and turns green when both are the same. It is never sent a second time."])], job.status === "unknown" ? "look" : undefined);
  if (e.status !== "ready") return no(e.issues.map((x) => x.message), e.issues.length && e.issues.every((x) => ["posted", "existing", "final"].includes(x.code)) ? "list" : undefined);
  const later = e.verify?.length ? [`It goes in as an Optional voucher. To be verified by Accounts: ${e.verify.join(" | ")}`] : [];
  if (!a.enabled) return no(["All checks passed. Automatic posting is switched off."]);
  if (inv.date < a.since) return no([`All checks passed, but it is dated before ${dmy(a.since)}, when automatic posting started. Older invoices are never posted by themselves.`]);
  if (a.edu && !EDU_DAYS.includes(inv.date.slice(8))) return no(["All checks passed, but this Tally has no licence (Educational mode). It accepts only entries dated the 1st, 2nd or 31st of a month.", ...later]);
  if (inv.branch !== "TEST" && inv.register === "sales" && posted && Date.parse(posted.syncedAt) < Date.parse(inv.receivedAt)) return no(["All checks passed. Waiting for PACT's own posted list to be read again, to confirm that this invoice is posted in PACT."], "list");
  if (job?.status === "failed" && job.tally_master_id) return no([`It was in Tally as voucher ${job.tally_voucher_no || "-"} and is not there now. A person must decide. It is not sent again by itself.`]);
  if (job?.status === "failed") {
    if (job.attempts >= MAX_TRIES) return no([`Tally refused it ${job.attempts} times: ${job.error || "no reason given"}`]);
    if (now - Date.parse(job.updated_at || "") < WAIT_MIN[Math.min(job.attempts, 4)] * 60000) return no([`The last try did not work: ${job.error || "no reason given"} It is tried again by itself (try ${job.attempts + 1} of ${MAX_TRIES}).`], "retry");
  }
  if (stop) return no([`All checks passed. Waiting for Tally: ${stop}`]);
  return { go: true, green: false, why: ["All checks passed. It is posted within about a minute.", ...later] };
}

/** What the Review icon says. failed = PACT's own data is wrong or missing; review = something is still open (mapping, a choice, a confirmation). */
export type Review = { status: "ok" | "review" | "failed"; issues: string[] };
const DATA = ["source", "date", "lines", "amount", "hsn", "gstin", "tax", "balance"];
export function review(e: Pick<Checked, "status" | "issues">): Review {
  if (e.status === "in_tally" || !e.issues.length) return { status: "ok", issues: [] };
  const wrong = e.issues.some((x) => DATA.includes(x.code) && !/^Tally item|state is not known/.test(x.message));
  return { status: wrong ? "failed" : "review", issues: e.issues.map((x) => x.message) };
}

export const OLD_WHY = "PACT started sending prices and GST on 27 October 2026. This invoice is older, so its amounts cannot be checked and it is not posted.";
export const outOld = (since: string) => `This dispatch is dated before ${dmy(since)}, when automatic posting started. Older dispatches are not posted by themselves.`;
/** Older documents go in only while the Tally company is a TEST company: a real company always keeps the day automatic posting started. */
export const historyFrom = (a: Auto, company: string | null | undefined): string => (a.history_from && a.history_from < a.since && /\btest\b/i.test(company || "") ? a.history_from : "");
/** When an older document is looked at again: soon while it is moving, daily for a transfer that only waits for a link or the calendar, weekly when PACT itself did not send what is needed. */
export function againIn(n: Pick<Next, "go" | "green" | "why">): number {
  const H = 3600000; if (n.go) return 60000; if (n.green) return 24 * H;
  return n.why.every((x) => /^Tally has not been checked|on its way to Tally|tried again by itself|Waiting for Tally/.test(x)) ? 5 * 60000 : n.why.some((x) => /^PACT |no price in PACT|sale with IGST|not complete|no product code|cannot be right/.test(x)) ? 7 * 24 * H : 24 * H;
}
/** The checks as a person reads them: which part of the document each reason belongs to. */
export const CHECKS: [string, string[]][] = [["Dispatch finished in PACT", ["final"]], ["PACT's own posted list", ["source", "posted"]], ["Invoice number and date", ["date"]], ["Party name and Tally ledger", ["party"]], ["Party GSTIN", ["gstin"]], ["Product, quantity and UOM", ["lines"]], ["HSN code", ["hsn"]], ["Rate and taxable amount", ["amount", "zero"]], ["CGST, SGST and IGST", ["tax"]], ["Tally stock items", ["item"]], ["Tally ledgers and voucher type", ["ledger", "masters", "choice", "reference", "company"]], ["Invoice total", ["balance"]], ["Not in Tally already", ["existing", "books"]]];
