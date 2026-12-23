/**
 * Sukhna Purchase Invoice is a tool of its own (owner 2026-12-23: "make a separate tool, remove it from opsdashboard, so
 * we can share it outside the office and not the whole tool"). It is served only on these addresses, and these addresses
 * serve nothing else; the dashboard's address does not serve it. Used by middleware.ts. Test: tests/invoice-host.test.mjs
 */
const HOSTS = ["sukhna-purchase-invoice.vercel.app", "purchaseinvoice.sukhnafoods.com"];
export const INVOICE_PAGE = "/purchase-invoice";
const API = /^\/api\/purchase-invoices(\/(login|verify|logout|people|drive))?$/;

export const isInvoiceHost = (host: string) => HOSTS.includes(host);
export const isInvoicePath = (path: string) => path === INVOICE_PAGE || path.startsWith(INVOICE_PAGE + "/") || path === "/api/purchase-invoices" || path.startsWith("/api/purchase-invoices/");
/** What to do with a request on the invoice tool's own address. */
export function invoiceRoute(path: string): "page" | "pass" | "block" {
  if (path === "/" || path === INVOICE_PAGE) return "page";
  return API.test(path) || path === "/icon.png" || path === "/icons/icon-192.png" ? "pass" : "block";
}
