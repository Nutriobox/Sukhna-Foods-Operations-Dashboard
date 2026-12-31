/**
 * FG batch-by-batch unlock (owner 31 Dec 2026). Pure rule; the server reads the facts in fg-batch-gate-server.ts.
 *
 * Batch N takes a quantity only when the batch before it has a REAL production quantity confirmed in PACT:
 *  - a challan of ours the robot posted (status done) that is not the 1-unit test label, or
 *  - PACT's own FG receipts for that batch above the test unit (receipts entered in PACT by hand).
 * The test label alone, a typed number, or a challan still waiting / failed does not count.
 * Batches with nothing at all (not issued) are passed over, as on the page: the nearest lower batch that has
 * anything decides. No lower batch with anything = refused: Batch 1 has to come first (strict, owner 31 Dec).
 */

export type BatchFacts = {
  batch: number;
  pactQty: number;          // PACT FG receipts of this batch (pact_fg_receipts)
  doneQty: number;          // our challans the robot posted, the test label left out
  anyChallan: boolean;      // any challan of ours on this batch (any status, the test label included)
  testPosted: boolean;      // the 1-unit test label of this batch is posted (Batch 1 only)
};

export const confirmedOf = (f: BatchFacts): number => Math.max(f.doneQty, f.pactQty - (f.testPosted ? 1 : 0));
export const activeOf = (f: BatchFacts): boolean => f.anyChallan || f.pactQty > 0;

/** ok, or the batch that has to come first. */
export function batchGate(batch: number, lower: BatchFacts[]): { ok: true } | { ok: false; wait: number } {
  if (batch <= 1) return { ok: true };
  const prev = lower.filter((f) => f.batch < batch && activeOf(f)).sort((a, b) => b.batch - a.batch)[0];
  if (!prev) return { ok: false, wait: 1 };
  return confirmedOf(prev) > 0 ? { ok: true } : { ok: false, wait: prev.batch };
}
