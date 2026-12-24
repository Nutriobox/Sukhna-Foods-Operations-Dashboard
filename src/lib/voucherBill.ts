/**
 * The dashboard bill behind a PACT Stock Inward voucher, for the Preview button in "See all bills".
 * Pure functions only. Test: node --test tests/voucher-bill.test.mjs
 */
import { keyOf, sameBillNo } from "./historyMatch";
import { isoDate, nearInvoice } from "./purchaseInvoice";

type VoucherRef = { docNo: string; date: string; supplier: string; billNo: string };
type BillRef = { id: number; vendor: string; invoice: string; dateFull: string; scanUrl?: string; items: { pactDocNo?: string; uploaded?: boolean }[] };
export type Found<B> = { bill: B; sure: boolean };   // sure = posted from this dashboard under this voucher number

/** PACT often has only the end of the bill number: "4355" for "ZHPUP27-00294355". Four digits at least. */
const endOf = (invoice: string, typed: string) => /^\d{4,}$/.test(typed.trim()) && (invoice.match(/\d+/g)?.pop() || "").endsWith(typed.trim());

/** The same supplier, also when one side has only the start of the name: "Calpro" and "Calpro Food Essentials". */
const sameSupplier = (a: string, b: string) => { const [s, l] = [keyOf(a), keyOf(b)].sort((x, y) => x.length - y.length); return s === l || (s.length >= 5 && l.startsWith(s)); };

/** `nameOf` gives the supplier's name in PACT. A bill with a scan wins, then one not posted under another voucher, then the newest. */
export function billOfVoucher<B extends BillRef>(v: VoucherRef, bills: B[], nameOf: (b: B) => string): Found<B> | null {
  const other = (b: B) => Number(b.items.some((i) => i.pactDocNo));
  const best = (l: B[]) => l.sort((a, b) => Number(!!b.scanUrl) - Number(!!a.scanUrl) || other(a) - other(b) || b.id - a.id)[0];
  const own = best(bills.filter((b) => b.items.some((i) => (i.pactDocNo || "").trim() === v.docNo)));
  if (own) return { bill: own, sure: true };
  if (!keyOf(v.billNo)) return null;
  const like = best(bills.filter((b) => (keyOf(b.invoice) === keyOf(v.billNo) || sameBillNo(b.invoice, v.billNo) || endOf(b.invoice, v.billNo))
    && nearInvoice(isoDate(b.dateFull), v.date) && sameSupplier(nameOf(b), v.supplier)));
  return like ? { bill: like, sure: false } : null;
}

/**
 * The bills added in this dashboard that no listed voucher stands for, so "See all bills" shows them on their own row.
 * A second copy of a bill whose voucher is listed is left out too. Voided bills are left out, unless posted to PACT.
 */
export function billsWithoutVoucher<B extends BillRef & { voided: boolean }>(vouchers: VoucherRef[], bills: B[], nameOf: (b: B) => string): B[] {
  return bills.filter((b) => (!b.voided || b.items.some((i) => i.uploaded)) && !vouchers.some((v) => billOfVoucher(v, [b], nameOf)));
}

/** A photo added in Preview is kept in the scans storage under this folder; its file name says which voucher it is of. */
export const PHOTO_DIR = "vouchers";
const fileKey = (docNo: string) => docNo.replace(/[^\w-]+/g, "-");
export const photoName = (docNo: string, file: string, now: number, page = 1) => `${fileKey(docNo)}__${now}_${page > 1 ? `page${page}-` : ""}${file.replace(/[^\w.-]+/g, "_").slice(-60)}`;
/** The page of the PDF that holds the bill. */
export const photoPage = (name: string) => Number(/__\d+_page(\d+)-/.exec(name)?.[1]) || 1;
/** The newest photo of a voucher among the file names of that folder. */
export function photoOf(docNo: string, names: string[]): string | null {
  const at = (n: string) => Number(n.split("__")[1]?.split("_")[0]) || 0;
  return names.filter((n) => n.startsWith(fileKey(docNo) + "__")).sort((a, b) => at(b) - at(a))[0] || null;
}

type ReadBill = { vendor: string; invoice: string; date: string; totals: number[] };   // date yyyy-mm-dd
/**
 * The vouchers a photographed bill can belong to. `sure`: same supplier, bill number and time. `likely`: same supplier
 * and time and nearly the same amount (PACT often has a made-up bill number), only to be offered to a person.
 */
export function vouchersOfBill<V extends VoucherRef & { value: number }>(b: ReadBill, vouchers: V[], supplier: string): { sure: V[]; likely: V[] } {
  const near = vouchers.filter((v) => sameSupplier(supplier, v.supplier) && nearInvoice(b.date, v.date));
  const sure = near.filter((v) => keyOf(v.billNo) && (keyOf(b.invoice) === keyOf(v.billNo) || sameBillNo(b.invoice, v.billNo) || endOf(b.invoice, v.billNo)));
  const likely = near.filter((v) => !sure.includes(v) && v.value > 0 && b.totals.some((t) => t > 0 && Math.abs(t - v.value) <= Math.max(1, t * 0.01)));
  return { sure, likely };
}
