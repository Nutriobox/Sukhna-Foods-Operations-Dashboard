import { billCore, keyOf } from "./historyMatch";

type Read = { vendorGst?: string; invoice?: string; grandTotal?: number | string | null };
/** Is a newly read photo the bill already saved? The bill number must agree, or else both the vendor and the total. */
export function sameBill(saved: { vendorGst: string; invoice: string; grandTotal: number }, read: Read): boolean {
  const vendor = !!keyOf(read.vendorGst) && keyOf(read.vendorGst) === keyOf(saved.vendorGst);
  const otherVendor = keyOf(read.vendorGst).length === 15 && keyOf(saved.vendorGst).length === 15 && !vendor;
  const number = !!keyOf(read.invoice) && (keyOf(read.invoice) === keyOf(saved.invoice) || (!!billCore(saved.invoice) && billCore(read.invoice) === billCore(saved.invoice)));
  const total = Number(read.grandTotal) > 0 && Math.abs(Number(read.grandTotal) - saved.grandTotal) <= 1;
  return (number && (!otherVendor || total)) || (vendor && total);
}
