/**
 * Packing Size and Packaging Size UOM changed by hand for one batch row of a bill line (owner 2027-01-01: 500 changed to 600 stayed 500 in
 * PACT). Kept on the bill, in the order of the rows, and typed by the robot into that voucher only; PACT's product master is never touched.
 * A row without one is left to PACT's own default. Test: tests/packing.test.mjs
 */
export type Pack = { l: string; s: number };            // level in PACT ("L2") and size in the product's base unit
export type PackText = { l: string; s: string };        // as it stands in the window while it is typed
type Levels = Record<string, { u: string; s: number | null } | undefined>;

export const packNumber = (s: string | undefined): number | null => { const n = Number(String(s ?? "").trim() || NaN); return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : null; };
/** What is saved on the bill; undefined when no row was changed. */
export function packsOf(rows: { pk?: PackText }[]): (Pack | null)[] | undefined {
  const out = rows.map((r) => { const s = r.pk && packNumber(r.pk.s); return r.pk && s ? { l: r.pk.l, s } : null; });
  return out.some(Boolean) ? out : undefined;
}
/** The rows with what the bill has saved for them. */
export const withPacks = <T extends object>(rows: T[], packs?: (Pack | null)[] | null): (T & { pk?: PackText })[] => rows.map((r, k) => { const p = packs?.[k]; return p ? { ...r, pk: { l: p.l, s: String(p.s) } } : r; });
/** For PACT: level, its unit and the size. null: not changed. A sentence when it cannot be posted. */
export function packForPact(pk: PackText | undefined, levels: Levels): { level: string; unit: string; size: number } | null | string {
  if (!pk) return null;
  const lv = levels[pk.l], size = packNumber(pk.s);
  if (!lv) return `this product has no packing level ${pk.l}. Choose the Packaging Size UOM again.`;
  return size ? { level: pk.l, unit: lv.u, size } : "Packing Size must be more than 0.";
}
/** Labels and sizes of a line with changed rows. `base`: each row's quantity in the base unit. Unchanged rows have the product's own pack. */
export function packLabels(base: number[], packs: (Pack | null)[] | undefined | null, own: { u: string; s: number | null } | undefined, levels: Levels): { uom: string; size: string; labels: number } | null {
  if (!packs?.some(Boolean)) return null;
  const at = base.map((_, k) => packs[k] || (base.length !== packs.length && packs.length === 1 ? packs[0] : null)), each = at.map((p) => (p ? { u: levels[p.l]?.u || "", s: p.s } : { u: own?.u || "", s: own?.s || 0 }));
  const one = (v: string[]) => Array.from(new Set(v)).join(" / ");
  return { uom: one(each.map((x) => x.u)), size: one(each.map((x) => String(x.s))), labels: base.reduce((a, q, k) => a + (each[k].s ? Math.ceil(Math.round((q / each[k].s) * 1e6) / 1e6) : 0), 0) };
}
