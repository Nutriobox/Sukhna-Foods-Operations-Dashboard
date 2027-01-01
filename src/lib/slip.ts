/**
 * Handwritten slips and other papers with quantities only (owner 2027-01-01, SS Foods: 11 vegetables and fruits, no rate anywhere).
 * A rate that is not on the paper stays empty (null); 0 is only kept when 0 is written there. Pure functions. Test: tests/slip.test.mjs
 */
type Line = { name?: string; qty?: number; uom?: string; price: number | null; net: number | null };
type Totals = { taxable?: number | null; gstTotal?: number | null; grandTotal?: number | null };

/** As read from the paper: no amount anywhere on it, so the reader's zeros are "not written", not prices. Changes the lines; true when it did or had nothing to do. */
export function noMoney(bill: Totals & { items: Line[] }): boolean {
  if (!bill.items.length || bill.taxable || bill.gstTotal || bill.grandTotal || bill.items.some((i) => i.price || i.net)) return false;
  for (const i of bill.items) { i.price = null; i.net = null; }
  bill.taxable = bill.gstTotal = bill.grandTotal = null;
  return true;
}

/** A saved line without a rate on its bill. A lump sum has an amount, a free item has the rate 0. */
export const noRate = (i: { price: number | null; net?: number | null }) => i.price == null && !i.net;
/** A saved bill of quantities only. */
export const quantityOnly = (b: { items: { price: number | null; net?: number | null }[]; grandTotal?: number | null }) => b.items.length > 0 && !b.grandTotal && b.items.every(noRate);
