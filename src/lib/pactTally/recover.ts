/**
 * Automatic recovery of what PACT left out of a dispatch, only from PACT's own other records. Pure, tested in tests/pact-tally-recover.test.mjs.
 *   cost   a line PACT sent without a price: the cost in PACT's purchase entry (Stock Inward) of the SAME product code and the SAME batch number.
 *   unit   PACT and Tally count the same item in different units: the pack sizes of PACT's Product Master, for the same product code.
 * Never another batch, another date or a similar name. PACT's message is not changed; what was filled in is written on the record.
 */
import type { Invoice, Line } from "./validate";
export type Recovery = { /** "code|batch" -> [cost per base unit, purchase entry] */ costs: Record<string, [number, string]>; /** code -> [name, [unit 1, unit 2, size, unit 3, size]] */ units: Record<string, [string, (string | number | null)[]]> };
const norm = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase(), r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** The dispatch with each missing cost filled in, when every batch of that line has one; and a note for each. */
export function fillCosts(inv: Invoice, R: Recovery | null | undefined): { inv: Invoice; notes: string[] } {
  if (!R || inv.register !== "outward") return { inv, notes: [] };
  const notes: string[] = [], lines = inv.lines.map((l) => {
    if (l.amount || !l.code || !(l.qty > 0) || !(l.baseQty > 0) || !l.split?.length) return l;
    const got = l.split.map((s) => (s.batch ? R.costs[`${l.code}|${norm(s.batch)}`] : undefined)); if (got.some((c) => !c)) return l;
    const per = l.baseQty / l.qty, amounts = l.split.map((s, i) => r2(s.qty * per * got[i]![0])), amount = r2(amounts.reduce((a, b) => a + b, 0)); if (!(amount > 0)) return l;
    notes.push(`${l.name}: PACT sent no cost with the dispatch. Filled from PACT's purchase entry ${[...new Set(got.map((c) => c![1]))].join(", ")} of the same batch ${l.split.map((s) => s.batch).join(", ")}.`);
    return { ...l, amount, rate: amount / l.baseQty, split: l.split.map((s, i) => ({ ...s, amount: amounts[i] })) };
  });
  if (!notes.length) return { inv, notes };
  const taxable = r2(lines.reduce((a, l) => a + l.amount, 0));
  return { inv: { ...inv, lines, taxable, total: r2(taxable + inv.cgst + inv.sgst + inv.igst) }, notes };
}

/** How many base units one of PACT's units holds for this product; 0 when the Product Master does not say it exactly once. */
export function packSize(u: (string | number | null)[] | undefined, unit: string): number {
  if (!u) return 0; const l = [[u[0], 1], [u[1], u[2]], [u[3], u[4]]].filter((x) => norm(x[0]) && norm(x[0]) === norm(unit)).map((x) => Number(x[1])), s = [...new Set(l)];
  return s.length === 1 && s[0] > 0 ? s[0] : 0;
}
/** The link for an item that has the same name in Tally but another unit. Every line must come out as a whole number of Tally's units, and PACT's message must agree with its own master. */
export function unitLink(lines: Line[], item: { name: string; unit: string } | null, R: Recovery | null | undefined) {
  const l = lines[0], m = l?.code ? R?.units[l.code] : undefined; if (!item || !m || norm(m[0]) !== norm(l.name)) return null;
  const size = packSize(m[1], item.unit); if (!size) return null;
  for (const x of lines) {
    const own = packSize(m[1], x.unit), q = x.baseQty / size; if (norm(x.unit) !== norm(l.unit) || !own || !(x.qty > 0) || Math.abs(x.baseQty / x.qty - own) > 1e-6 || q < 1 || Math.abs(q - Math.round(q)) > 1e-6) return null;
  }
  return { tally: item.name, factor: 1 / size, basis: "base" as const, pactUnit: l.unit, auto: `same name; PACT's Product Master: 1 ${item.unit} = ${size} ${String(m[1][0]).trim()}` };
}
