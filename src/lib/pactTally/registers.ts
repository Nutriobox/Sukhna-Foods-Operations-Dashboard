/**
 * PACT to Tally: which invoice types and registers can be shown, and where each one comes from (looked up in Dec 2026).
 * Pure (no network), so tests/pact-tally.test.mjs can run it. Only "sales" can ever be approved or posted; all others are view only.
 *
 *   sales            feed FACTORY_SALE(S)_INVOICE + PACT's posted list "Detail Factory Sales Invoices"
 *   purchase_return  feed GRN_RETURN        (goods receipt return, GRR-)
 *   sales_return     feed OUTLET_SALES_RETURN (asked from PACT on 19 Oct 2026; nothing received yet)
 *   purchase, credit_note, debit_note       PACT sends nothing: no webhook and no report. Never filled from stock movements.
 *   inward           PACT's own GetReport API "StockInwardAPI" (live list) + feed STOCK_INWARD + stock_inward_history for the item lines
 *   outward          PACT's outward report (pact_stock_outlet_outward) + feed STOCK_OUTWARD_OUTLET
 */
import type { Post } from "./validate";

export type Reg = "all" | "sales" | "purchase" | "sales_return" | "purchase_return" | "credit_note" | "debit_note" | "inward" | "outward" | "demo";
export type RegDef = { label: string; one: string; events: string[]; group: "invoice" | "stock" | "demo"; none?: string };
export const REGISTERS: Record<Reg, RegDef> = {
  all: { label: "All Invoices", one: "", events: [], group: "invoice" },
  sales: { label: "Sales Invoices", one: "Sales Invoice", events: ["FACTORY_SALE_INVOICE", "FACTORY_SALES_INVOICE"], group: "invoice" },
  purchase: { label: "Purchase Invoices", one: "Purchase Invoice", events: [], group: "invoice", none: "PACT does not send purchase invoices: there is no webhook and no report for them. Vendor deliveries are under Stock Inward, with the vendor's bill number. They are stock movements, so they are not shown as invoices." },
  sales_return: { label: "Sales Returns", one: "Sales Return", events: ["OUTLET_SALES_RETURN"], group: "invoice", none: "PACT has not sent any sales return yet. It was asked for on 19 Oct 2026. Returns will show here by themselves when PACT starts sending them." },
  purchase_return: { label: "Purchase Returns", one: "Purchase Return", events: ["GRN_RETURN"], group: "invoice" },
  credit_note: { label: "Credit Notes", one: "Credit Note", events: [], group: "invoice", none: "PACT does not send credit notes: there is no webhook and no report for them. Ask PACT to add one." },
  debit_note: { label: "Debit Notes", one: "Debit Note", events: [], group: "invoice", none: "PACT does not send debit notes: there is no webhook and no report for them. Ask PACT to add one." },
  inward: { label: "Stock Inward", one: "Stock Inward", events: ["STOCK_INWARD"], group: "stock" },
  outward: { label: "Stock Outward", one: "Stock Outward", events: ["STOCK_OUTWARD_OUTLET"], group: "stock" },
  demo: { label: "Demo invoices (made up)", one: "Demo Invoice", events: [], group: "demo" },
};
export const isReg = (x: string): x is Reg => Object.prototype.hasOwnProperty.call(REGISTERS, x);
/** The register of a document number that is not a sales invoice. Anything else is treated as a sales invoice number. */
export const regOf = (id: string): Reg | null => (/^STI-/i.test(id) ? "inward" : /^SOT-/i.test(id) ? "outward" : /^GRR-/i.test(id) ? "purchase_return" : null);

/** "12/29/2026 12:00:00 AM" (month first, as PACT's report API writes it) -> "2026-12-29". */
export function usDate(v: unknown): string {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(\s|$)/.exec(String(v ?? "").trim());
  if (!m) return "";
  const iso = `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`, t = new Date(iso + "T00:00:00Z");
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === iso ? iso : "";
}
export type LiveDoc = { id: string; date: string; billNo: string; billDate: string; gstin: string };
/** The answer of PACT's GetReport: JSON inside an XML <string>. "Data not found" is an empty list; every other failure is an error. */
export function readReport(text: string): LiveDoc[] {
  const m = /<string[^>]*>([\s\S]*)<\/string>/.exec(text);
  const body = m ? m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&") : text;
  let j: any; try { j = JSON.parse(body); } catch { throw new Error("PACT's answer could not be read."); }
  const d = j?.ReportData; if (!d) throw new Error("PACT's answer has no report.");
  if (typeof d.Message === "string") { if (/data not found/i.test(d.Message)) return []; throw new Error("PACT refused the report."); }
  // Message is { "<report name>": { Row: [vouchers] } }; a single voucher can come as one object instead of a list
  const rows: any[] = [], walk = (x: any) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === "object") { if ("DocNO" in x) rows.push(x); else Object.values(x).forEach(walk); } };
  walk(d.Message);
  if (!rows.length) throw new Error("PACT's answer has no rows.");
  const by = new Map<string, LiveDoc>(), t = (v: unknown) => { const s = String(v ?? "").trim(); return s === "-" ? "" : s; };
  for (const r of rows) { const id = t(r.DocNO); if (id) by.set(id, { id, date: usDate(r.DocDate), billNo: t(r.BillNo), billDate: usDate(r.BillDate), gstin: t(r.GSTNo).toUpperCase() }); }
  if (!by.size) throw new Error("PACT's answer has no document numbers.");
  return [...by.values()];
}
/** from..to cut at month ends: PACT needs about 1 second for a month and almost 30 for six months in one question. */
export function months(from: string, to: string): [string, string][] {
  const out: [string, string][] = [];
  for (let a = from; a <= to;) { const y = +a.slice(0, 4), m = +a.slice(5, 7), end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); out.push([a, end < to ? end : to]); a = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10); }
  return out;
}
/** Purchase history lines (stock_inward_history) of one voucher, in the shape of a feed post. */
export function historyPost(lines: any[]): Post {
  const h = lines[0], items = [...lines].sort((a, b) => a.line_no - b.line_no).map((x) => ({ code: x.product_code, name: x.product_name, hsn: x.hsn, qty: x.qty, unit_name: x.unit, base_qty: x.base_qty, rate: x.rate, amount: x.taxable ?? x.value, batch_no: x.batch_no, cgsttax_amount: x.cgst_amt, sgsttax_amount: x.sgst_amt, igsttax_amount: x.igst_amt }));
  return { voucher_no: h.doc_no, received_at: "", token_ok: true, raw: { voucher_no: h.doc_no, voucher_date: h.doc_date, invoice_no: h.bill_no, invoice_date: h.bill_date, warehouse: h.warehouse, party: { code: "", name: h.vendor, gstin: h.vendor_gstin }, items } };
}
/** Compare our invoices with PACT's posted list. An invoice PACT sent again after the list was read is "newer", not a mistake. */
export function compare(ours: { id: string; lines: number; receivedAt: string }[], theirs: [string, { items: number }][], syncedAt: string) {
  const list = new Map(theirs), mine = new Map(ours.map((x) => [x.id, x])), cut = Date.parse(syncedAt) || 0;
  const newer = ours.filter((x) => x.receivedAt && Date.parse(x.receivedAt) > cut && list.get(x.id)?.items !== x.lines).map((x) => ({ id: x.id, lines: x.lines, listed: list.get(x.id)?.items ?? null })), skip = new Set(newer.map((x) => x.id));
  const a = ours.filter((x) => !skip.has(x.id)), b = theirs.filter(([id]) => !skip.has(id));
  return { invoices: a.length, pactInvoices: b.length, lines: a.reduce((s, x) => s + x.lines, 0), pactLines: b.reduce((s, [, d]) => s + (d.items || 0), 0), newer,
    missing: b.filter(([id]) => !mine.has(id)).map(([id]) => id).slice(0, 50), extra: a.filter((x) => !list.has(x.id)).map((x) => x.id).slice(0, 50),
    differs: a.filter((x) => list.has(x.id) && list.get(x.id)!.items !== x.lines).map((x) => ({ id: x.id, lines: x.lines, listed: list.get(x.id)!.items })).slice(0, 50) };
}
