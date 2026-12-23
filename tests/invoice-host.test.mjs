import test from "node:test";
import assert from "node:assert/strict";
const { isInvoiceHost, isInvoicePath, invoiceRoute } = await import("../src/lib/invoice-host.ts");
test("the invoice address serves only the invoice tool", () => {
  assert.ok(isInvoiceHost("sukhna-purchase-invoice.vercel.app") && !isInvoiceHost("opsdashboard.sukhnafoods.com"));
  assert.equal(invoiceRoute("/"), "page");
  for (const p of ["/api/purchase-invoices", "/api/purchase-invoices/login", "/api/purchase-invoices/people"]) assert.equal(invoiceRoute(p), "pass");
  for (const p of ["/costing/index.html", "/salary/index.html", "/wip/index.html", "/api/inventory", "/api/salary-data", "/api/sync-config", "/api/verify-stamp", "/api/purchase-invoices/x", "/PACTALLUSUREWEB/index.html", "/js/sync-refresh.js", "/tools-login"]) assert.equal(invoiceRoute(p), "block", p);
  assert.ok(isInvoicePath("/purchase-invoice") && isInvoicePath("/api/purchase-invoices/login") && !isInvoicePath("/") && !isInvoicePath("/api/invoices"));
});
