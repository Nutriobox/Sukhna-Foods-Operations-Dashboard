import { billCore, keyOf } from "./historyMatch";

/** The e-invoice number (IRN) in a bill's note: 64 characters, different for every invoice. */
export const irnOf = (note?: string) => (/\bIRN:\s*([0-9a-f]{64})\b/i.exec(note || "")?.[1] || "").toLowerCase();

type Copy = { supplier: string; invoice: string; dateFull?: string; note?: string };
/**
 * The same paper bill entered twice, also when its number was changed a little ("003714." and "003714", "26-27k." and
 * "26-27"). Seen 2026-12-24: one Sedna bill went into PACT as 2966 and as 2967 that way.
 */
export function repeatBill(a: Copy, b: Copy): boolean {
  const irn = irnOf(a.note);
  if (irn && irn === irnOf(b.note)) return true;
  if (!keyOf(a.supplier) || keyOf(a.supplier) !== keyOf(b.supplier)) return false;
  const [s, l] = [keyOf(a.invoice), keyOf(b.invoice)].sort((x, y) => x.length - y.length);
  if (!s) return false;
  // A letter or two typed after the number counts only on the same date: "118A" can be a bill of its own.
  return s === l || (s.length >= 4 && !!a.dateFull && a.dateFull === b.dateFull && l.startsWith(s) && /^[A-Z]{1,2}$/.test(l.slice(s.length)));
}

type Read = { vendorGst?: string; invoice?: string; grandTotal?: number | string | null };
/** Is a newly read photo the bill already saved? The bill number must agree, or else both the vendor and the total. */
export function sameBill(saved: { vendorGst: string; invoice: string; grandTotal: number }, read: Read): boolean {
  const vendor = !!keyOf(read.vendorGst) && keyOf(read.vendorGst) === keyOf(saved.vendorGst);
  const otherVendor = keyOf(read.vendorGst).length === 15 && keyOf(saved.vendorGst).length === 15 && !vendor;
  const number = !!keyOf(read.invoice) && (keyOf(read.invoice) === keyOf(saved.invoice) || (!!billCore(saved.invoice) && billCore(read.invoice) === billCore(saved.invoice)));
  const total = Number(read.grandTotal) > 0 && Math.abs(Number(read.grandTotal) - saved.grandTotal) <= 1;
  return (number && (!otherVendor || total)) || (vendor && total);
}
