/**
 * What people settled on earlier bills, so the same question is not asked again (owner 2026-12-26, bill 056: "Basa Fish
 * Full Clean" of Amal Arman Sea Food had never been bought in PACT, so nothing knew it, and nothing remembered the pick).
 * Kept where it always was: on the bill's own lines in the bills table. No other storage.
 *
 * A pick counts only when a person confirmed it (item.confirmed) or the line was posted to PACT with it. A product that
 * was merely filled in on a bill still waiting does not count: some of those are wrong.
 * Pure functions only. Test: node --test tests/confirmed-picks.test.mjs
 */
import { keyOf } from "./historyMatch";

export type PastItem = { name: string; pactCode?: string; pactDocNo?: string; uploaded?: boolean; autoPick?: boolean; confirmed?: boolean; pactSupplier?: string; skip?: boolean };
export type PastBill = { id?: number; vendor: string; vendorGst?: string; voided?: boolean; items: PastItem[] };

/** Capitals, spaces and punctuation do not matter; everything else does. "" for a name with hardly any letters. */
export const nameKey = (s: string) => { const k = keyOf(s); return (k.match(/[A-Z]/g) || []).length >= 3 ? k : ""; };
const gstKey = (s?: string) => { const g = keyOf(s); return g.length === 15 ? g : ""; };
const only = (list: string[]) => { const u = Array.from(new Set(list)); return u.length === 1 ? u[0] : undefined; };

/** Is it a bill of the same supplier? By GSTIN, by the name printed on the bill, or by the PACT supplier it stands for. */
export function sameSupplier(x: PastBill, me: { vendor: string; vendorGst?: string }, supplierOf: (b: PastBill) => string): boolean {
  const g = gstKey(me.vendorGst), v = nameKey(me.vendor), s = nameKey(supplierOf({ ...me, items: [] }));
  if (g && g === gstKey(x.vendorGst)) return true;
  const theirs = [nameKey(x.vendor), nameKey(supplierOf(x))].filter(Boolean);
  return [v, s].some((k) => !!k && theirs.includes(k));
}

/** The PACT product code confirmed before for this wording of this supplier. Undefined when none, or when picks differ. */
export function confirmedCode(bills: PastBill[], me: { id?: number; vendor: string; vendorGst?: string }, name: string, supplierOf: (b: PastBill) => string): string | undefined {
  const k = nameKey(name);
  if (!k) return undefined;
  const codes: string[] = [];
  for (const x of bills) {
    if ((me.id != null && x.id === me.id) || !Array.isArray(x.items)) continue;
    for (const it of x.items) {
      if (!it.pactCode || nameKey(it.name) !== k) continue;
      const posted = !!it.uploaded && !!it.pactDocNo;
      if (!(it.confirmed ? posted || !x.voided : posted && !it.autoPick)) continue;
      if (/^FG/i.test(it.pactCode) || !sameSupplier(x, me, supplierOf)) continue;   // finished goods are made here, not bought
      codes.push(it.pactCode.toUpperCase());
    }
  }
  return only(codes);
}

/** The bill number of a posted bill of this supplier on which a person left this very wording out of PACT, and no posted bill booked it. */
export function leftBefore(bills: (PastBill & { invoice?: string })[], me: { id?: number; vendor: string; vendorGst?: string }, name: string, supplierOf: (b: PastBill) => string): string | undefined {
  const k = nameKey(name);
  if (!k) return undefined;
  let left: string | undefined;
  for (const x of bills) {
    if ((me.id != null && x.id === me.id) || !Array.isArray(x.items) || !x.items.some((it) => it.uploaded && it.pactDocNo) || !sameSupplier(x, me, supplierOf)) continue;
    for (const it of x.items) if (nameKey(it.name) === k) { if (!it.skip) return undefined; left ||= x.invoice || "an earlier bill"; }
  }
  return left;
}

/** The PACT supplier a person picked before for a bill with this printed name (and GSTIN). Undefined when picks differ. */
export function confirmedSupplier(bills: PastBill[], me: { id?: number; vendor: string; vendorGst?: string }): string | undefined {
  const v = nameKey(me.vendor), g = gstKey(me.vendorGst);
  return only(bills.filter((x) => x.id !== me.id && Array.isArray(x.items) && !!x.items[0]?.pactSupplier && ((!!v && nameKey(x.vendor) === v) || (!!g && gstKey(x.vendorGst) === g)))
    .map((x) => x.items[0].pactSupplier as string));
}

/** The one PACT item with exactly this name (capitals, spaces and punctuation aside). Undefined when two have it. */
export function exactProduct<T extends { name: string; code?: string }>(catalog: T[], name: string): T | undefined {
  const k = nameKey(name);
  const hit = k ? catalog.filter((p) => p.code && !/^FG/i.test(p.code) && !/\binactiv/i.test(p.name) && keyOf(p.name) === k) : [];
  return hit.length === 1 ? hit[0] : undefined;
}
