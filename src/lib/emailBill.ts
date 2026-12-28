/**
 * Turns one page read by /api/extract-bill into a bill for the inbox, the way the "Add a bill" form does.
 * Used for bills that arrive by email (api/email-bills), where nobody has looked at the page yet: doubts go in the note.
 */
import type { Bill } from "./types";
import type { BillHistory } from "./stockHistory";
import { matchSupplier, PRINTED_NAME_BY_GST } from "./suppliers";
import { productByCode } from "./pact";
import { vendorGstin } from "./buyer";
import { pactPack } from "./units";
import { BUYER_GST, BUYER_NAME } from "./validate";

export const DUPLICATE_NOTE = "Possible duplicate:";
/** Scans saved by api/email-bills are named bills/email_<message>_<attachment>.pdf */
export const isEmailBill = (scanUrl?: string) => /\/bills\/email_/.test(scanUrl || "");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const r2 = (n: number) => Math.round(n * 100) / 100;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const looksLikeBill = (x: any): boolean => !!x?.items?.length && !!(x.vendor || x.invoice || x.grandTotal);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toBill(x: any, history: BillHistory | null, warnings: string[], duplicates: string[], scanUrl: string): Omit<Bill, "id"> {
  const sup = matchSupplier(x.vendorGst || "", x.vendor || "").supplier;
  const [y, m, d] = String(x.invoiceDate || "").split("-");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const items = x.items.map((it: any, i: number) => {
    const match = history?.items[i];
    const rate = it.rate ?? match?.gst ?? 0;
    const prod = match?.code ? productByCode(match.code) : undefined;
    const uom = match?.unit || it.uom || "Nos";
    const net = r2(it.price == null ? it.net || 0 : it.qty * it.price);
    const gst = r2((net * rate) / 100);
    return {
      name: it.name, hsn: it.hsn || match?.hsn || "", qty: it.qty, uom, price: it.price, net,
      taxRate: `${rate}%`, gst, gross: r2(net + gst), uploaded: false, ...(it.mfg ? { mfg: it.mfg } : {}), ...(it.exp ? { exp: it.exp } : {}), ...(it.mfgMonth ? { mfgMonth: true } : {}), ...(it.expMonth ? { expMonth: true } : {}), ...(it.mfgAsk ? { mfgAsk: it.mfgAsk } : {}), ...(it.expAsk ? { expAsk: it.expAsk } : {}), datesRead: true, ...(it.batches ? { batches: it.batches } : {}),
      ...(prod ? { pactCode: match!.code, pactProduct: prod.name, pactUnit: match!.pack || (pactPack(prod, it.qty, uom, it.name)?.unit ?? ""), ...(match!.auto ? { autoPick: true } : {}) } : match ? { review: true } : {}),
    };
  });
  const sum = (k: "net" | "gst") => r2(items.reduce((s: number, it: { net: number; gst: number }) => s + it[k], 0));
  const charges = r2((x.otherCharges || []).reduce((s: number, c: { amount: number }) => s + c.amount, 0));
  // The printed totals are kept, so the totals check fails when the lines were misread.
  const taxable = x.taxable != null && Math.abs(x.taxable - charges - sum("net")) > 1 ? x.taxable : sum("net");
  const gstTotal = x.gstTotal ?? sum("gst");
  const note = [
    duplicates.length ? `${DUPLICATE_NOTE} ${duplicates.join("; ")}` : "",
    x.invoiceDate ? "" : "Check: invoice date could not be read",
    warnings.length ? "Check: " + warnings.join("; ") : "",
    x.note || "",
  ].filter(Boolean).join(" · ");
  return {
    vendor: sup ? PRINTED_NAME_BY_GST[sup.gstin] || sup.name : x.vendor || "Vendor not read", vendorGst: vendorGstin(x.vendorGst || "", sup?.gstin || ""),
    invoice: x.invoice || "", date: d ? `${Number(d)} ${MONTHS[Number(m) - 1]}` : "", dateFull: d ? `${d}-${MONTHS[Number(m) - 1]}-${y}` : "",
    buyer: x.buyer || BUYER_NAME, buyerGst: x.buyerGst || BUYER_GST, taxable, gstTotal, roundOff: x.roundOff || 0,
    grandTotal: x.grandTotal ?? r2(taxable + gstTotal + charges + (x.roundOff || 0)), otherCharges: x.otherCharges || [],
    note: note || undefined, scanUrl, items, voided: false,
  };
}
