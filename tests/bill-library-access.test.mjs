import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, n) => { try { return n(s, c); } catch (e) { if (s.startsWith(".") && !/\.\w+$/.test(s)) return n(s + ".ts", c); throw e; } } });
const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
const seen = [{ device_id: "s1", ip: "203.0.113.7", at: ago(1) }, { device_id: "s2", ip: "203.0.113.8", at: ago(80) }, { device_id: "s3", ip: "203.0.113.9", at: ago(1) }];
const screens = [{ id: "s1", active: true }, { id: "s2", active: true }, { id: "s3", active: false }];
const srv = http.createServer((q, r) => { const u = new URL(q.url, "http://x"), g = (k) => u.searchParams.get(k) || "";
  r.end(JSON.stringify(u.pathname.endsWith("print_devices") ? screens.filter((x) => x.active && g("id").includes(x.id)) : seen.filter((x) => "eq." + x.ip === g("ip") && x.at > g("at").slice(3)))); });
await new Promise((z) => srv.listen(0, z));
Object.assign(process.env, { VERCEL: "1", SUPABASE_URL: `http://localhost:${srv.address().port}`, SUPABASE_SERVICE_KEY: "k".repeat(20), DASHBOARD_TOOLS_SECRET: "s".repeat(20), BILL_LIBRARY_NETWORKS: "" });
const { mayOpenBills } = await import("../src/lib/billLibraryAccess.ts");
const { signToolsSession } = await import("../src/lib/tools-session.ts");
const ask = (ip, h = {}) => mayOpenBills(new Request("https://ops.test/api/bill-library", { headers: { ...(ip ? { "x-forwarded-for": ip } : {}), ...h } }));

test("any device on the factory's connection, nobody else", async () => {
  assert.equal(await ask("203.0.113.7"), true);
  assert.equal(await ask("203.0.113.7, 10.0.0.1"), true);
  assert.equal(await ask("198.51.100.4"), false);
  assert.equal(await ask("198.51.100.4, 203.0.113.7"), false);   // a claimed address further back does not count
  assert.equal(await ask(""), false);
  assert.equal(await ask("' or 1=1"), false);
  assert.equal(await ask("198.51.100.4", { "x-real-ip": "203.0.113.7", "client-ip": "203.0.113.7" }), false);
});
test("an address no screen used for three days, or only a removed screen used, opens nothing", async () => {
  assert.equal(await ask("203.0.113.8"), false);
  assert.equal(await ask("203.0.113.9"), false);
});
test("a new address counts as soon as a screen is there", async () => {
  assert.equal(await ask("192.0.2.55"), false);
  seen.push({ device_id: "s1", ip: "192.0.2.55", at: ago(0) });
  assert.equal(await ask("192.0.2.55"), true);
});
test("a signed-in person of the dashboard tools, and the optional fixed list", async () => {
  assert.equal(await ask("198.51.100.4", { cookie: `tools_session=${await signToolsSession("mis@x")}` }), true);
  assert.equal(await ask("198.51.100.4", { cookie: "tools_session=eyJ1IjoieCIsImV4cCI6OTk5OTk5OTk5OX0.AAAA" }), false);
  process.env.BILL_LIBRARY_NETWORKS = "198.51.100.4"; assert.equal(await ask("198.51.100.4"), true); process.env.BILL_LIBRARY_NETWORKS = "";
});
test("the exception for one's own computer never opens the live address", async () => {
  delete process.env.VERCEL;
  assert.equal(await ask("198.51.100.4", { host: "localhost:3000" }), true);
  assert.equal(await ask("198.51.100.4", { host: "opsdashboard.sukhnafoods.com" }), false);
  process.env.VERCEL = "1";
  assert.equal(await ask("198.51.100.4", { host: "localhost:3000" }), false);
});
test("when the list cannot be read the answer is no", async () => {
  srv.close(); srv.closeAllConnections();
  assert.equal(await ask("203.0.113.7"), false);
});
