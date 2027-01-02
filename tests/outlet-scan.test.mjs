// Outlet Stock Receiving & Scanning is an independent copy of Factory + Outlet Scanning (owner 2 Jan 2027).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const page = read("src/components/OutletStockScan.tsx"), api = read("src/app/api/outlet-scan/route.ts"), sync = read("src/app/api/outlet-scan/sync/route.ts"), code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "");
test("the copy uses only its own address and table", () => {
  assert.deepEqual([...new Set([...page.matchAll(/fetch\("([^"]+)"/g)].map((m) => m[1]))].sort(), ["/api/outlet-scan", "/api/outlet-scan/sync"]);
  assert.deepEqual([...new Set([...page.matchAll(/\.from\("([^"]+)"/g)].map((m) => m[1]))], ["inventory_snapshots"]); assert.ok(!/\.(insert|update|upsert|delete)\(/.test(page));
  assert.ok(!/localStorage|sessionStorage|indexedDB/.test(page)); assert.match(code(api), /rest\/v1\/outlet_scan_lines/); assert.ok(!/sales_order_lines|pact_jobs/.test(code(api)));
});
test("nothing posts to PACT, and a read already waiting is joined", () => { assert.ok(!/push-|sendPact|__sync/.test(code(page) + code(api) + code(sync))); assert.match(sync, /status=in\.\(queued,processing\)/); });
test("the first module knows nothing of the copy", () => {
  const d = read("src/components/Dashboard.tsx"), own = d.slice(d.indexOf("function SalesOrderScan("), d.indexOf("const TileSvg")); assert.ok(own.includes('fetch("/api/order"') && !/outlet-scan|outlet_scan/.test(own)); assert.ok(!/outlet_scan_lines/.test(read("src/app/api/order/route.ts")));
});
