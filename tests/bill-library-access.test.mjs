import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, n) => { try { return n(s, c); } catch (e) { if (s.startsWith(".") && !/\.\w+$/.test(s)) return n(s + ".ts", c); throw e; } } });
const rows = [];
const srv = http.createServer((q, r) => { const h = /token_hash=eq\.(\w+)/.exec(q.url)?.[1]; r.end(JSON.stringify(rows.filter((x) => x.token_hash === h))); });
await new Promise((z) => srv.listen(0, z));
Object.assign(process.env, { SUPABASE_URL: `http://localhost:${srv.address().port}`, SUPABASE_SERVICE_KEY: "k".repeat(20), DASHBOARD_TOOLS_SECRET: "s".repeat(20) });
const { whoIs, hashOf, newKey, ownPage, deviceCookie } = await import("../src/lib/billLibraryAccess.ts");
const { signToolsSession } = await import("../src/lib/tools-session.ts");
const req = (cookie = "", h = {}) => new Request("https://ops.test/api/bill-library", { headers: { ...(cookie ? { cookie } : {}), ...h } });

test("only an approved device or an admin gets in", async () => {
  const k = newKey(), c = `a=1; bl_device=${k.token}`, row = { id: "1", name: "Ravi", token_hash: hashOf(k.token), approved_at: null, removed_at: null };
  assert.equal(await whoIs(req()), null);
  assert.equal(await whoIs(req(c)), null);                       // never asked
  rows.push(row);
  assert.equal(await whoIs(req(c)), null);                       // asked, not approved
  row.approved_at = "2026-12-28";
  assert.deepEqual(await whoIs(req(c)), { role: "staff", name: "Ravi", id: "1" });
  assert.equal(await whoIs(req(`bl_device=${newKey().token}`)), null);   // another key
  assert.equal(await whoIs(req(`bl_device=${hashOf(k.token).slice(0, 43)}`)), null);
  row.removed_at = "2026-12-29";
  assert.equal(await whoIs(req(c)), null);                       // removed: out at once
  assert.deepEqual(await whoIs(req(`tools_session=${await signToolsSession("mis@x")}`)), { role: "admin", name: "mis@x" });
  assert.equal(await whoIs(req("tools_session=eyJ1IjoieCIsImV4cCI6OTk5OTk5OTk5OX0.AAAA")), null);
  assert.match(deviceCookie("t"), /HttpOnly; Secure; SameSite=Strict/);
});
test("when the list cannot be read the answer is no", async () => {
  srv.close(); srv.closeAllConnections();
  assert.equal(await whoIs(req(`bl_device=${newKey().token}`)), null);
});
test("changes only from the dashboard's own page", () => {
  const h = { host: "ops.test" };
  assert.equal(ownPage(req("", { ...h, origin: "https://ops.test" })), true);
  assert.equal(ownPage(req("", { ...h, origin: "https://evil.test" })), false);
  assert.equal(ownPage(req("", h)), false);
});
