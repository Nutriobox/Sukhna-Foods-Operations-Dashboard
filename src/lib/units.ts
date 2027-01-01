// Bill units to PACT units, using each product's pack sizes (levels L1 / L2 / L3) from the product master.
import { canonUnit } from "./pact";

// Exact unit conversion (not ML) within a single measurement family.
const WEIGHT_G: Record<string, number> = { mg: 0.001, g: 1, gm: 1, gms: 1, gram: 1, grams: 1, kg: 1000, kgs: 1000, kilogram: 1000, kilograms: 1000, kilo: 1000, kilos: 1000, qtl: 100000, qntl: 100000, quintal: 100000, quintals: 100000, ton: 1000000, tonne: 1000000, tonnes: 1000000, mt: 1000000 };
const VOLUME_ML: Record<string, number> = { ml: 1, l: 1000, ltr: 1000, ltrs: 1000, litre: 1000, liter: 1000, litres: 1000, liters: 1000, kl: 1000000 };
function normU(u: string): string {
  const k = (u || "").toLowerCase().trim().replace(/\.$/, "");
  return /^(dozens?|dozn|doz|dzn|dz)$/.test(k) ? "dozen" : k === "k.g" ? "kg" : k;   // as people write them by hand
}
function stdGrams(u: string): { g: number; fam: string } | null {
  const n = normU(u);
  if (WEIGHT_G[n] != null) return { g: WEIGHT_G[n], fam: "w" };
  if (VOLUME_ML[n] != null) return { g: VOLUME_ML[n], fam: "v" };
  return null;
}
export type LevelMap = Record<string, { u: string; s: number | null }>;
// Size of one `unit` in the product's base measure (grams/ml). Standard units resolve
// directly; product-specific packaging units (e.g. "Bags") resolve via the master's
// packaging level size — e.g. L3 Bags = 30000 base units.
function unitGrams(prod: { levels: LevelMap }, u: string): { g: number; fam: string } | null {
  const std = stdGrams(u);
  if (std) return std;
  const l1 = prod.levels?.L1;
  const baseStd = l1 ? stdGrams(l1.u) : null;
  if (!baseStd) return null;
  const n = normU(u);
  for (const k of ["L1", "L2", "L3"]) {
    const lv = prod.levels?.[k];
    if (lv && normU(lv.u) === n && lv.s != null) return { g: lv.s * baseStd.g, fam: baseStd.fam };
  }
  return null;
}
// Generic count-unit synonyms (a single countable item). Used to bridge a bill's
// count UOM (e.g. "Pcs.", "Nos") to a count-based product's base packaging level.
// Multipack names (Carton/Box/Bag/Roll) are deliberately excluded — those must come
// from a named packaging level so their pack size is respected.
const COUNT_UNITS = new Set(["pc", "pcs", "piece", "pieces", "no", "nos", "number", "numbers", "unit", "units", "ea", "each", "count", "counts", "pkt", "pkts", "packet", "packets", "qty", "quantity"]);
// One pack a customer would hold: its size is the one printed in the name. And packs of packs, by canonUnit.
const PIECES = new Set([...Array.from(COUNT_UNITS), "pack", "packs", "pac", "bottle", "bottles", "btl", "btls", "tin", "tins", "can", "cans", "jar", "jars", "pouch", "pouches", "pk"]);
const BIG = new Set(["carton", "box", "bag", "crate", "bundle", "bunch", "case"]);
// Size of `u` in the product's L1 base units, via the master's packaging levels
// (L1/L2/L3). Works for count-based products (no weight/volume). A generic count unit
// maps to the L1 base only when the product itself is count-based (its L1 is not a
// weight/volume unit), so pieces never get misread on a Kg/Gms product.
function levelInBase(prod: { levels: LevelMap }, u: string): number | null {
  const n = normU(u);
  const lv = prod.levels || {};
  for (const k of ["L1", "L2", "L3"]) {
    const L = lv[k];
    if (L && normU(L.u) === n) return L.s != null ? L.s : 1;
  }
  const L1 = lv.L1;
  if (L1 && COUNT_UNITS.has(n) && COUNT_UNITS.has(normU(L1.u)) && !stdGrams(L1.u)) return L1.s != null ? L1.s : 1;
  return null;
}
// Multiply an invoice quantity in `from` units by this to get `to` units (rate divides).
export function convFactor(prod: { levels: LevelMap }, from: string, to: string): number | null {
  const nf = normU(from);
  const nt = normU(to);
  if (!nf || !nt) return null;
  if (nf === nt) return 1;
  // Weight / volume conversion (standard units) — unchanged.
  const a = unitGrams(prod, from);
  const b = unitGrams(prod, to);
  if (a && b && a.fam === b.fam && b.g) return a.g / b.g;
  // Count / packaging-level conversion via the product's own pack sizes
  // (e.g. Pcs. -> Carton where 1 Carton = 1000 Pkt).
  const la = levelInBase(prod, from);
  const lb = levelInBase(prod, to);
  if (la != null && lb != null && lb) return la / lb;
  // PACT has no Dozen for this product but counts it in pieces: a dozen is 12 of them.
  if (nf === "dozen" && la == null && unitGrams(prod, from) == null) { const one = convFactor(prod, "pcs", to); return one == null ? null : 12 * one; }
  return null;
}

/**
 * Somebody has to count: the bill gives a weight or volume but PACT counts the product (60 Kgs of film, bought in rolls),
 * or it gives pieces of unknown size and PACT weighs them. Never take one piece for one Kg.
 */
export function needsCount(prod: { levels: LevelMap }, from: string, to: string, name?: string): boolean {
  if (!to || !from || canonUnit(from) === canonUnit(to) || convFactor(prod, from, to) != null) return false;
  if (stdGrams(from) || normU(from) === "dozen") return true;
  if (pieceFactor(prod, { name, uom: from }, to) != null) return false;
  // A pack is only taken as one of ours when nothing speaks against it: pieces are not cartons, and a box is not one packet of it
  // (owner 2026-12-30: "30 Nos" stood there as 30 Gms, "1 Box" would have been 1 Pkt).
  if (stdGrams(to)) return true;
  const packs = Object.values(prod.levels).filter((l) => l.u && !stdGrams(l.u)).sort((x, y) => (x.s ?? 0) - (y.s ?? 0)), at = packs.findIndex((l) => normU(l.u) === normU(to));
  return BIG.has(canonUnit(from)) ? at >= 0 && at < packs.length - 1 : PIECES.has(normU(from)) && (at > 0 || BIG.has(canonUnit(to)));
}

/**
 * "10 Count" of "Coconut Milk Powder, 1 Kg": one piece is the size printed in the name. Only when the bill counts
 * pieces and the name gives exactly one size this product can have: of "(16.66 L), 15 Kg Tin" a weighed oil takes the
 * 15 Kg ("12 x 100 g" and "100 ml / 1 L" stay unclear).
 */
function pieceSize(prod: { levels: LevelMap }, name: string | undefined, uom: string, to: string): { n: number; u: string } | null {
  if (!name || !PIECES.has(normU(uom)) || /\d\s*[x×*]\s*\d|[x×*]\s*\d+\s*$/i.test(name)) return null;
  const sizes = Array.from(name.matchAll(/(\d+(?:\.\d+)?)\s*(kgs?|gms?|grams?|g|ml|ltrs?|litres?|liters?|l)\b/gi)).filter((m) => convFactor(prod, m[2], to) != null);
  return sizes.length === 1 && Number(sizes[0][1]) > 0 ? { n: Number(sizes[0][1]), u: sizes[0][2] } : null;
}
// The pack in PACT and the pack on the bill are the same one when their sizes are this close (750 g and 765 g).
const samePack = (f: number) => Math.abs(f - 1) <= 0.05;
function pieceFactor(prod: { levels: LevelMap }, it: { name?: string; uom: string }, to: string): number | null {
  const size = pieceSize(prod, it.name, it.uom, to), f = size && convFactor(prod, size.u, to);
  return size && f != null ? (samePack(size.n * f) ? 1 : size.n * f) : null;
}

/** convFactor for one bill line, using the counted quantity when there is one. */
export function lineFactor(prod: { levels: LevelMap }, it: { name?: string; qty: number; uom: string; pactUnit?: string; pactQty?: number; qtyManual?: boolean }, to: string): number | null {
  if (it.qtyManual && Number(it.pactQty) > 0 && it.qty > 0 && it.pactUnit === to) return it.pactQty! / it.qty;   // corrected by a person (purchaseQty.ts)
  if (it.pactQty && it.pactQty > 0 && it.qty > 0 && it.pactUnit === to && convFactor(prod, it.uom, to) == null) return it.pactQty / it.qty;
  return convFactor(prod, it.uom, to) ?? pieceFactor(prod, it, to);
}

export type Pack = { unit: string; qty: number };
/**
 * A bill quantity in the PACT unit to buy it in. The bill's own unit when PACT has it; otherwise the largest pack
 * that gives a whole number, so 230 Kg is 23 cartons of 10 kg, but 100 Kg is 200 packets of 500 g and not 8.33
 * cartons of 12 kg. Pieces of a size printed in `name` count as that size. null when the bill's unit cannot be converted.
 */
export function pactPack(prod: { levels: LevelMap }, qty: number, uom: string, name?: string): Pack | null {
  const levels = Object.values(prod.levels).filter((l) => l.u).sort((x, y) => (y.s ?? 0) - (x.s ?? 0));
  const same = levels.find((l) => canonUnit(l.u) === canonUnit(uom));
  if (same) return { unit: same.u, qty };
  // "10 Crate" is PACT's "Crate (35Kg)", when it has one crate only and the bill does not give a size of its own.
  const k = canonUnit(uom), named = BIG.has(k) && !/\d\s*(kgs?|gms?|g|ltrs?|l|ml)\b/i.test(name || "") ? levels.filter((l) => /\(/.test(l.u) && canonUnit(l.u.replace(/\s*\(.*$/, "")) === k) : [];
  if (named.length === 1) return { unit: named[0].u, qty };
  const factor = (u: string) => convFactor(prod, uom, u) ?? pieceFactor(prod, { name, uom }, u);
  const piece = levels.find((l) => convFactor(prod, uom, l.u) == null && factor(l.u) === 1);
  if (piece) return { unit: piece.u, qty };
  const packs = levels.map((l) => ({ unit: l.u, factor: factor(l.u) }))
    .filter((p) => p.factor != null).map((p) => ({ unit: p.unit, qty: Math.round(qty * (p.factor as number) * 1e6) / 1e6 }));
  return packs.find((p) => p.qty >= 1 && Number.isInteger(p.qty)) || packs[packs.length - 1] || null;
}
