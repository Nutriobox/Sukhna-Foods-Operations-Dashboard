/**
 * The PACT product, unit and quantity of a bill line from what PACT itself holds, never from a guess (owner 2026-12-30). In this order:
 * the bill's own voucher; an earlier bill of the same supplier with the same wording, as PACT saved it; what this supplier sells us at
 * exactly this price. Pure functions only. Test: tests/known-units.test.mjs
 */
import { hsnKey, otherKind, shareWord } from "./historyMatch";
import { nameKey, sameSupplier, type PastBill } from "./confirmedPicks";

type Level = { u: string; s: number | null };
export type Prod = { name: string; code?: string; levels: Record<string, Level> };
type VLine = { code: string; unit?: string; uom?: string; qty?: number; base?: number; baseQty?: number };
export type Known = { code: string; unit: string; qty: number };
const std = (u: string) => /^(mg|g|gms?|grams?|kgs?|ml|l|lt|lts|ltrs?|litres?|liters?)\.?$/i.test(u.trim());
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Product, unit and quantity of a bill line as its own voucher has them. Lines in several units: in the base unit. null: not one product. */
export function fromLines(lines: VLine[], prod: (code: string) => Prod | undefined): Known | null {
  const p = lines.length ? prod(lines[0].code) : undefined, unit = (l: VLine) => l.unit || l.uom || "", base = (l: VLine) => Number(l.base ?? l.baseQty) || 0;
  if (!p || lines.some((l) => l.code.toUpperCase() !== lines[0].code.toUpperCase())) return null;
  const lv = Object.values(p.levels).find((x) => x.u.toLowerCase() === unit(lines[0]).toLowerCase());
  if (lv && lines.every((l) => unit(l) === unit(lines[0]))) return { code: lines[0].code, unit: lv.u, qty: r6(lines.reduce((a, l) => a + (Number(l.qty) || 0), 0)) };
  const sum = lines.reduce((a, l) => a + base(l), 0);
  return p.levels.L1 && sum > 0 ? { code: lines[0].code, unit: p.levels.L1.u, qty: r6(sum) } : null;
}

type Item = { name: string; uom: string; qty: number; pactCode?: string; pactLines?: VLine[]; uploaded?: boolean; qtyManual?: boolean; qtyWas?: number };
type Past = Omit<PastBill, "items"> & { dateFull?: string; items: Item[] };
const DAY = 864e5, unitKey = (u: string) => u.toLowerCase().replace(/[^a-z]/g, "").replace(/s$/, "");
/**
 * The same wording of the same supplier, posted within 120 days: its product, and how much of it one unit of the bill was. All such
 * bills must agree; a size that changed ("SUPREME MILK A2" was 450 ml in June and 468 ml in December) gives the product only.
 */
export function fromEarlier(bills: Past[], me: { id: number; vendor: string; vendorGst?: string; dateFull?: string }, it: Item, prod: (code: string) => Prod | undefined, supplierOf: (b: PastBill) => string): { code: string; unit?: string; qty?: number } | null {
  const k = nameKey(it.name), day = Date.parse(me.dateFull || "");
  if (!k || !(it.qty > 0)) return null;
  const hits: { code: string; unit: string; per: number }[] = [];
  for (const b of bills) {
    if (b.id === me.id || !sameSupplier(b as PastBill, me, supplierOf)) continue;
    const d = Date.parse(b.dateFull || "");
    if (!Number.isFinite(day) || !Number.isFinite(d) || Math.abs(d - day) > 120 * DAY) continue;
    for (const x of b.items) {
      if (x.qtyManual && x.qtyWas) continue;   // a corrected quantity says nothing about the size of a pack
      if (!x.uploaded || !x.pactLines?.length || nameKey(x.name) !== k || unitKey(x.uom) !== unitKey(it.uom) || !(x.qty > 0)) continue;
      const v = fromLines(x.pactLines, prod), p = v && prod(v.code), lv = p && Object.values(p.levels).find((l) => l.u === v!.unit);
      if (!v || !p) continue;
      const per = ((lv?.s ?? 1) * v.qty) / x.qty;
      // "2 Count" booked as 2 Gms was a slip of the unit (Melon Seeds, STI-26-27/3029): not to be learned from.
      if (std(p.levels.L1?.u || "") && !std(x.uom) && per <= 1) continue;
      hits.push({ code: v.code.toUpperCase(), unit: v.unit, per });
    }
  }
  if (!hits.length || hits.some((h) => h.code !== hits[0].code)) return null;
  const first = hits[0], size = Object.values(prod(first.code)!.levels).find((l) => l.u === first.unit)?.s ?? 1;
  if (hits.some((h) => Math.abs(h.per / first.per - 1) > 0.01)) return { code: first.code };
  return { code: first.code, unit: first.unit, qty: r6((first.per * it.qty) / size) };
}

export type Bought = { code: string; rate: number; rates?: number[]; hsn?: string[]; unit?: string };   // rate: of one base unit, on the supplier's latest voucher
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^\d+$/.test(w)));
// Pack names that say nothing about the product. "Matka" does: only curd comes in one.
const PLAIN = /^(box|bag|tin|can|jar|tub|tray|roll|set|pair|ream|nos?|pcs|pkts?|packets?|packs?|pouch|bottles?|cartons?|containers?|cont|crates?|bundles?|bunch|units?)$/;
/** Does a word of the bill name the pack itself, also cut short ("skm mat" for a Matka of curd)? */
const namesPack = (bill: Set<string>, unit: string) => Array.from(words(unit)).some((u) => u.length > 3 && !std(u) && !PLAIN.test(u) && Array.from(bill).some((x) => u.startsWith(x)));
/** The one product of this supplier that shares a word with the line (its name, or its pack) and whose latest PACT rate for a whole pack is exactly the bill's price. */
export function byPrice(it: { name: string; price: number | null }, bought: Bought[], prod: (code: string) => Prod | undefined): { code: string; unit: string } | null {
  if (!it.price || it.price <= 0) return null;
  const w = words(it.name), hits: { code: string; unit: string }[] = [];
  for (const b of bought) {
    const p = prod(b.code);
    if (!p || !(b.rate > 0)) continue;
    const lv = Object.values(p.levels).filter((l) => l.s && Math.abs((b.rate * l.s) / it.price! - 1) <= 0.003).sort((x, y) => x.s! - y.s!)[0];
    if (lv && (Array.from(words(p.name)).some((x) => w.has(x)) || namesPack(w, lv.u))) hits.push({ code: b.code, unit: lv.u });
  }
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Bought from this supplier under the same HSN at exactly this price before, and nothing else was: the product, whatever PACT calls it
 * ("PAPER POUCH (SEALED)", HSN 4811, 1.90 = "Cutlery Pouches"). It is offered; a person says yes once.
 */
export function byHsnPrice(it: { price: number | null; hsn?: string; uom: string }, bought: Bought[], prod: (code: string) => Prod | undefined): { code: string; unit: string } | null {
  const h = hsnKey(it.hsn);
  if (h.length < 4 || !it.price || it.price <= 0) return null;
  const hits = bought.flatMap((b) => {
    const p = prod(b.code), one = p?.levels.L1;
    if (!p || !one || !(b.hsn || []).map(hsnKey).some((x) => x.startsWith(h) || h.startsWith(x))) return [];
    const lv = Object.values(p.levels).find((l) => l.s && (unitKey(l.u) === unitKey(it.uom) || (l === one && PIECE.test(it.uom) && PIECE.test(l.u))));
    return lv && (b.rates || []).some((r) => Math.abs((r * lv.s!) / it.price! - 1) <= 0.003) ? [{ code: b.code, unit: lv.u }] : [];
  });
  return hits.length === 1 ? hits[0] : null;
}
/**
 * The only product this supplier ever sold us under this full HSN code (8 digits), with a word of its name on the bill, at a price inside
 * the range PACT has for it: "Anandam - Diced Pizza Cheese" of Hyperpure, 04062000, 365 a kilo = "Mozzarella Cheese" (350 to 415). That
 * is the product; no question is asked. Anything less is left to a person.
 */
export function byHsnAlone(it: { name: string; price: number | null; hsn?: string; uom: string; qty: number }, bought: Bought[], prod: (code: string) => Prod | undefined, unitOf: (p: Prod) => string | undefined): { code: string; unit: string } | null {
  const h = hsnKey(it.hsn);
  if (h.length !== 8 || !it.price || it.price <= 0) return null;
  const same = bought.filter((b) => (b.hsn || []).map(hsnKey).includes(h) && prod(b.code));
  if (same.length !== 1) return null;
  const b = same[0], p = prod(b.code)!, unit = unitOf(p), lv = Object.values(p.levels).find((l) => l.u === unit), rates = (b.rates || []).filter((r) => r > 0);
  if (!lv?.s || rates.length < 2 || !shareWord(it.name, p.name)) return null;
  const per = it.price / lv.s;
  return per >= Math.min(...rates) * 0.95 && per <= Math.max(...rates) * 1.05 ? { code: b.code, unit: lv.u } : null;
}
/** Bought from this supplier as another kind of thing altogether (food for a steel scale)? */
export const wrongKind = (hsn: string | undefined, code: string, bought: Bought[]) => otherKind(hsn, bought.find((b) => b.code.toUpperCase() === code.toUpperCase())?.hsn || []);

const PIECE = /^(pcs?|pieces?|nos?|units?|each|ea)\.?$/i;
/** The pack PACT always buys it in ("Carton"), when the line stands in single pieces and comes to whole packs. The stock is the same either way. */
export function usualPack(p: Prod, qty: number, unit: string, usual?: string): string | null {
  const one = p.levels.L1, lv = Object.values(p.levels).find((l) => l.u === usual);
  return one && lv && lv !== one && lv.s && lv.s > 1 && unit === one.u && !std(one.u) && qty >= lv.s && Number.isInteger(r6(qty / lv.s)) ? lv.u : null;
}
