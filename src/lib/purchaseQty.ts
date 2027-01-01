/**
 * Purchase Quantity corrected by hand in "Upload to PACT" (owner 2027-01-01). Kept on the bill item:
 *   pactQty + pactUnit  the quantity a person gave, in the purchase unit      qtyManual  a person gave it: nothing automatic replaces it
 *   qtyWas              what the bill came to before                          qtyOk      the corrected quantity whose effect on the rate was confirmed
 * The quantity and the amount read from the bill are never changed. Test: tests/purchase-qty.test.mjs
 */
import { convFactor, lineFactor } from "./units";

type Levels = { levels: Parameters<typeof convFactor>[0]["levels"] };
export type QtyItem = { name?: string; qty: number; uom: string; net?: number | null; pactUnit?: string; pactQty?: number; qtyManual?: boolean; qtyWas?: number; qtyOk?: number };
export type QtyPatch = Pick<QtyItem, "pactUnit" | "pactQty" | "qtyManual" | "qtyWas" | "qtyOk">;
const r3 = (n: number) => Math.round(n * 1000) / 1000, near = (a: number, b: number) => Math.abs(a - b) < 0.0005;

export const isManual = (it: QtyItem, unit: string) => !!it.qtyManual && Number(it.pactQty) > 0 && it.pactUnit === unit;
/** Purchase units per unit of the bill for the batch quantities read from the bill: a corrected total never changes what each batch has. */
export const batchFactor = (prod: Levels, it: QtyItem, unit: string): number | null => (isManual(it, unit) && it.qtyWas && it.qty > 0 ? it.qtyWas / it.qty : lineFactor(prod, it, unit));

/** What to save when a person types `n`. `auto`: the quantity shown until now (null: none could be worked out). Empty, 0 or the bill's own quantity takes the correction back. */
export function setQty(prod: Levels, it: QtyItem, unit: string, n: number | null, auto: number | null): QtyPatch {
  const was = it.qtyManual ? it.qtyWas : auto != null && auto > 0 ? r3(auto) : undefined, none = { qtyManual: undefined, qtyWas: undefined, qtyOk: undefined };
  const v = n != null && Number.isFinite(n) && n > 0 ? r3(n) : 0;
  if (!v || (was != null && near(v, was))) {
    const own = lineFactor(prod, { name: it.name, qty: it.qty, uom: it.uom }, unit);   // without any counted quantity
    return { pactUnit: unit, pactQty: was != null && (own == null || !near(own * it.qty, was)) ? was : undefined, ...none };
  }
  return { pactUnit: unit, pactQty: v, qtyManual: true, qtyWas: was, qtyOk: undefined };
}
/** Another purchase unit chosen: the same goods in the new unit, when PACT knows both sizes. Otherwise the correction goes. */
export function qtyInUnit(prod: Levels, it: QtyItem, unit: string): QtyPatch {
  const f = it.qtyManual && it.pactUnit ? convFactor(prod, it.pactUnit, unit) : null, none = { pactUnit: unit, pactQty: undefined, qtyManual: undefined, qtyWas: undefined, qtyOk: undefined };
  return f && it.pactQty ? { pactUnit: unit, pactQty: r3(it.pactQty * f), qtyManual: true, qtyWas: it.qtyWas ? r3(it.qtyWas * f) : undefined, qtyOk: it.qtyOk === it.pactQty ? r3(it.pactQty * f) : undefined } : none;
}
/** The amount of the bill stays, so another quantity means another rate. null: nothing to confirm. */
export function qtyMoney(it: QtyItem, unit: string): { was: number; rateWas: number; rateNow: number; atOldRate: number; diff: number } | null {
  const net = Number(it.net) || 0;
  if (!isManual(it, unit) || !it.qtyWas || !(net > 0) || near(it.qtyWas, it.pactQty!)) return null;
  const rateWas = net / it.qtyWas, atOldRate = Math.round(rateWas * it.pactQty! * 100) / 100;
  return { was: it.qtyWas, rateWas, rateNow: net / it.pactQty!, atOldRate, diff: Math.round((atOldRate - net) * 100) / 100 };
}
export const qtyToConfirm = (it: QtyItem, unit: string) => !!qtyMoney(it, unit) && it.qtyOk !== it.pactQty;

/** The voucher as PACT saved it against what was sent, by product. "" = the same. */
export function savedDiffers(sent: { code: string; qty: number; baseQty: number }[], saved: { code: string; baseQty: number }[]): string {
  const sum = (l: { code: string; baseQty: number }[]) => l.reduce((m, x) => m.set(x.code.toUpperCase(), (m.get(x.code.toUpperCase()) || 0) + (Number(x.baseQty) || 0)), new Map<string, number>());
  const a = sum(sent), b = sum(saved);
  return Array.from(new Set([...a.keys(), ...b.keys()])).filter((c) => Math.abs((a.get(c) || 0) - (b.get(c) || 0)) > 0.01).map((c) => `${c}: ${r3(b.get(c) || 0)} in PACT instead of ${r3(a.get(c) || 0)} (base unit)`).join(", ");
}
