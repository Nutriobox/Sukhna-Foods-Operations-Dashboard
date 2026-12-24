/**
 * A bill line split into manufacturing batches goes to PACT as one line per batch (owner 2026-12-24: "split 1 item,
 * 2 mfg and 2 expiry dates, it is not posted"). PACT's own batch box cannot be used for this: given two batches on one
 * line it makes two lines that EACH carry the line's full quantity (seen live 24 Dec 2026: 10 Kg split 4 + 6 became
 * two lines of 10 Kg). Separate lines of the same product give the same voucher with the right quantities.
 * Test: tests/si-batches.test.mjs
 */
export type BatchIn = { qty: number | ""; mfg: string; exp: string };
export type BatchPart = { qty: number; mfg: string; exp: string };

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The parts of one line, in the line's purchase unit; or a sentence saying what is missing. */
export function batchParts(purchaseQty: number, batches: BatchIn[]): BatchPart[] | string {
  if (!(purchaseQty > 0)) return "quantity must be more than 0.";
  if (batches.length <= 1) return batches[0]?.mfg ? [{ qty: r3(purchaseQty), mfg: batches[0].mfg, exp: batches[0].exp || "" }] : "manufactured date missing.";
  const parts: BatchPart[] = [];
  for (let k = 0; k < batches.length; k++) {
    const x = batches[k], q = typeof x.qty === "number" ? x.qty : 0;
    if (!(q > 0)) return `batch ${k + 1} has no quantity. Enter it, or remove that batch row.`;
    if (!x.mfg) return `batch ${k + 1} has no manufactured date.`;
    parts.push({ qty: r3(q), mfg: x.mfg, exp: x.exp || "" });
  }
  const sum = parts.reduce((a, x) => a + x.qty, 0);
  if (Math.abs(sum - purchaseQty) > 0.0005) return `the batches add up to ${r3(sum)}, but the line is ${r3(purchaseQty)}.`;
  return parts;
}

/** Bill item of each PACT line, and PACT's batches back on their bill items ("B1, B2" for a split line). */
export function batchesByItem<T extends { line: number; batch: string; mfg: string; exp: string }>(lineOf: number[], made: T[] | null | undefined): Map<number, { batch: string; mfg: string; exp: string }> {
  const out = new Map<number, { batch: string; mfg: string; exp: string }>();
  for (const x of [...(made || [])].sort((a, b) => a.line - b.line)) {
    const item = lineOf[Number(x.line) - 1];
    if (item == null) continue;
    const have = out.get(item);
    out.set(item, have ? { ...have, batch: `${have.batch}, ${x.batch}` } : { batch: x.batch, mfg: x.mfg, exp: x.exp });
  }
  return out;
}
