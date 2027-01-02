// node --test tests/production-gate.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as G from "../src/lib/production-gate.ts";
import * as A from "../src/lib/production-auth.ts";

const SECRET = "test-secret-test-secret-test-secret-0123";
const NOW = 1_800_000_000;
const q = (s = "") => new URLSearchParams(s);
const person = (r) => ({ k: "e", u: "a@b.co", r, iat: NOW, chk: NOW, exp: NOW + 3600 });
const screen = { k: "s", u: "9a5ae964-0000-4000-8000-000000000001", r: "operator", p: "11111111-2222-4333-8444-555555555555", n: "Cold Section", iat: NOW, chk: NOW, exp: NOW + 3600 };
const ask = (over) => G.decide({ path: "/api/fg-inbox", method: "GET", query: q(), action: null, session: null, agentKeyOk: false, deviceToken: false, ...over });

test("the switch: unknown = off; on without a secret can never lock anyone out", () => {
  assert.equal(G.modeOf(undefined, SECRET), "off");
  assert.equal(G.modeOf("", SECRET), "off");
  assert.equal(G.modeOf("yes", SECRET), "off");
  assert.equal(G.modeOf("true", SECRET), "off");
  assert.equal(G.modeOf(" Watch ", SECRET), "watch");
  assert.equal(G.modeOf("admin", SECRET), "admin");
  assert.equal(G.modeOf("ON", SECRET), "on");
  assert.equal(G.modeOf("on", ""), "watch");
  assert.equal(G.modeOf("admin", "short"), "watch");
  assert.equal(G.modeOf("on", undefined), "watch");
});

test("scope: only the Production Tracking page and its own APIs", () => {
  for (const p of ["/wip", "/wip/", "/wip/index.html", "/wip/fg-robot.js", "/wip/manifest.webmanifest", "/WIP/index.html", "//wip//index.html", "/%77ip/index.html"]) {
    assert.equal(G.scopeOf(p, "GET"), "page", p);
  }
  for (const p of G.PROTECTED_API) { assert.equal(G.scopeOf(p, "GET"), "api", p); assert.equal(G.scopeOf(p + "/", "POST"), "api", p); }
  assert.equal(G.PROTECTED_API.length, 24);   // + /api/production-tx (owner 2026-12-26), + /api/sp-fg-map (owner 2026-12-28), + /api/usage-monitor (owner 2027-01-02)
  assert.equal(G.scopeOf("/api/FG-Robot", "POST"), "api");
  assert.equal(G.scopeOf("/api/%66g-robot", "POST"), "api");
  // every other module is not looked at
  for (const p of ["/", "/pmr/index.html", "/pmr/logo.png", "/costing", "/salary", "/lab/index.html", "/api/wip-jobs", "/api/product-master",
    "/api/inventory", "/api/sync-config", "/api/client-log", "/api/pact-job", "/api/job-allocation", "/api/si-inbox", "/api/dispatch-inbox",
    "/api/sync-costing", "/api/tools-auth/login", "/api/production-auth/login", "/production-login", "/production-login/admin",
    "/wipx", "/wip-old/index.html", "/api/wip-inbox-old", "/api/fg-print/extra", "/_next/static/x.js"]) {
    assert.equal(G.scopeOf(p, "GET"), "none", p);
    assert.equal(G.scopeOf(p, "POST"), "none", p);
    assert.deepEqual(ask({ path: p, method: "POST" }), { scope: "none" });
  }
  // screen-printers: reading stays open (Stock Inward labels use it), naming a printer is in scope
  assert.equal(G.scopeOf("/api/screen-printers", "GET"), "none");
  assert.equal(G.scopeOf("/api/screen-printers", "POST"), "api");
});

test("nobody signed in: page and APIs are refused with 401", () => {
  const page = ask({ path: "/wip/index.html" });
  assert.equal(page.scope, "page"); assert.equal(page.allow, false); assert.equal(page.status, 401); assert.equal(page.reason, "no_sign_in");
  for (const p of G.PROTECTED_API) for (const m of ["GET", "POST"]) {
    const v = ask({ path: p, method: m, action: m === "POST" ? "" : null });
    assert.equal(v.allow, false, `${m} ${p}`); assert.equal(v.status, 401);
  }
});

test("a registered screen keeps everything it can do today", () => {
  assert.equal(ask({ path: "/wip/index.html", session: screen }).allow, true);
  const posts = [["/api/wip-inbox", ""], ["/api/fg-inbox", "retry"], ["/api/sp-inbox", ""], ["/api/wip-entries", ""], ["/api/sp-reprint", ""],
    ["/api/fg-print", "reprint"], ["/api/fg-print", "settings"], ["/api/wip-print", "reprint"], ["/api/wip-print", "settings"],
    ["/api/fg-robot", "restart"], ["/api/fg-robot", "update"], ["/api/fg-robot", "pause"], ["/api/fg-robot", "clear_queue"], ["/api/wip-robot", null],
    ["/api/print-devices", "code"], ["/api/print-devices", "remove"], ["/api/printer-calibrate", "calibrate"], ["/api/printer-calibrate", "use"],
    ["/api/screen-printers", null], ["/api/pact-sync", null], ["/api/sp-sync", null]];
  for (const [p, a] of posts) {
    const v = ask({ path: p, method: "POST", action: a, session: screen });
    assert.equal(v.allow, true, `${p} ${a}`); assert.equal(v.reason, "screen_pass");
  }
  for (const p of G.PROTECTED_API) assert.equal(ask({ path: p, session: screen }).allow, true, p);
});

test("roles of a signed-in person", () => {
  const can = (role, path, action, method = "POST") => ask({ path, method, action, session: person(role) });
  // viewer: reads only
  assert.equal(can("viewer", "/wip/index.html", null, "GET").allow, true);
  for (const p of G.PROTECTED_API) assert.equal(can("viewer", p, null, "GET").allow, true, p);
  for (const [p, a] of [["/api/wip-inbox", ""], ["/api/fg-inbox", ""], ["/api/sp-inbox", ""], ["/api/fg-print", "reprint"], ["/api/pact-sync", null]]) {
    const v = can("viewer", p, a);
    assert.equal(v.allow, false, p); assert.equal(v.status, 403); assert.equal(v.reason, "role");
  }
  // operator: entry, submit, reprint; not supervisor or admin actions
  for (const [p, a] of [["/api/wip-inbox", ""], ["/api/wip-inbox", "retry"], ["/api/fg-inbox", "update"], ["/api/sp-inbox", ""], ["/api/wip-entries", ""],
    ["/api/sp-reprint", ""], ["/api/fg-print", "reprint"], ["/api/fg-print", "reprint_slip"], ["/api/fg-print", "reprint_receipt"], ["/api/fg-print", "stickers"],
    ["/api/wip-print", "reprint"], ["/api/wip-print", "reprint_receipt"], ["/api/pact-sync", null], ["/api/sp-sync", null]]) {
    assert.equal(can("operator", p, a).allow, true, `${p} ${a}`);
  }
  for (const [p, a] of [["/api/printer-calibrate", "calibrate"],
    ["/api/fg-robot", "clear_queue"], ["/api/fg-robot", "restart"], ["/api/fg-print", "settings"], ["/api/print-devices", "code"]]) {
    assert.equal(can("operator", p, a).allow, false, `${p} ${a}`);
  }
  // supervisor: also calibrate, clear queue
  for (const [p, a] of [["/api/printer-calibrate", "calibrate"], ["/api/fg-robot", "clear_queue"]]) {
    assert.equal(can("supervisor", p, a).allow, true, `${p} ${a}`);
  }
  // admin only
  const adminOnly = [["/api/fg-robot", "restart"], ["/api/fg-robot", "update"], ["/api/fg-robot", "rollback"], ["/api/fg-robot", "pause"], ["/api/fg-robot", "resume"],
    ["/api/fg-robot", "handover"], ["/api/fg-robot", "explore"], ["/api/fg-robot", "dry"], ["/api/fg-robot", ""], ["/api/fg-robot", undefined], ["/api/wip-robot", null],
    ["/api/print-devices", "code"], ["/api/print-devices", "remove"], ["/api/print-devices", undefined], ["/api/fg-print", "settings"], ["/api/fg-print", undefined],
    ["/api/wip-print", "settings"], ["/api/printer-calibrate", "name"], ["/api/printer-calibrate", "use"], ["/api/screen-printers", "name"]];
  for (const [p, a] of adminOnly) {
    assert.equal(can("supervisor", p, a).allow, false, `supervisor ${p} ${a}`);
    assert.equal(can("supervisor", p, a).need, 4);
    assert.equal(can("admin", p, a).allow, true, `admin ${p} ${a}`);
  }
});

test("print programs: the right key passes on their two routes only", () => {
  for (const p of ["/api/fg-print", "/api/wip-print"]) for (const m of ["GET", "POST"]) {
    const v = ask({ path: p, method: m, agentKeyOk: true });
    assert.equal(v.allow, true); assert.equal(v.reason, "print_key");
  }
  assert.equal(ask({ path: "/api/fg-robot", method: "POST", action: "restart", agentKeyOk: true }).allow, false);
  assert.equal(ask({ path: "/api/print-devices", method: "POST", action: "code", agentKeyOk: true }).allow, false);
  assert.equal(ask({ path: "/wip/index.html", agentKeyOk: true }).allow, false);
});

test("screen apps: their token passes for their own calls, and for nothing else", () => {
  const dev = (over) => ask({ path: "/api/print-devices", deviceToken: true, ...over });
  assert.equal(dev({ query: q("me=1") }).reason, "device_token");
  assert.equal(dev({ query: q("jobs=1") }).allow, true);
  assert.equal(dev({ method: "POST", action: "heartbeat" }).allow, true);
  assert.equal(dev({ method: "POST", action: "result" }).allow, true);
  // pairing: the 6-digit code is the proof, no token yet
  assert.equal(ask({ path: "/api/print-devices", method: "POST", action: "pair" }).reason, "pairing_code");
  // 2026-12-29: the FG robot queues the slip of a receipt it has read (Reprint slip, receipt entered in PACT)
  assert.equal(ask({ path: "/api/fg-print", method: "POST", action: "receipt_slip" }).reason, "robot_request_id");
  assert.equal(ask({ path: "/api/fg-print", method: "POST", action: "reprint_receipt" }).allow, false);   // asking for one still needs a pass
  assert.equal(ask({ path: "/api/fg-print", method: "POST", action: "reprint" }).allow, false);
  assert.equal(ask({ path: "/api/fg-print", method: "POST", action: "settings" }).allow, false);
  assert.equal(ask({ path: "/api/fg-print", method: "POST", action: undefined }).allow, false);
  assert.equal(ask({ path: "/api/wip-print", method: "POST", action: "receipt_slip" }).allow, false);   // FG route only
  // a token header (the gate cannot tell a real one) never opens the list, the download or the admin actions
  assert.equal(dev({ query: q("devices=1") }).allow, false);
  assert.equal(dev({ query: q("app=windows") }).allow, false);
  assert.equal(dev({ query: q("jobs=1&devices=1") }).allow, false);
  assert.equal(dev({ query: q("me=1&app=windows") }).allow, false);
  assert.equal(dev({ query: q() }).allow, false);
  assert.equal(dev({ method: "POST", action: "code" }).allow, false);
  assert.equal(dev({ method: "POST", action: "remove" }).allow, false);
  assert.equal(dev({ method: "POST", action: "" }).allow, false);
  assert.equal(dev({ method: "POST", action: undefined }).allow, false);
  // without the token header the app calls are not let through by the gate
  assert.equal(ask({ path: "/api/print-devices", query: q("jobs=1") }).allow, false);
  assert.equal(ask({ path: "/api/print-devices", method: "POST", action: "heartbeat" }).allow, false);
  // and the token is of no use on any other route
  assert.equal(ask({ path: "/api/fg-inbox", method: "POST", action: "", deviceToken: true }).allow, false);
  assert.equal(ask({ path: "/wip/index.html", deviceToken: true }).allow, false);
});

test("which refusals are carried out in which mode", () => {
  const noSign = ask({ path: "/wip/index.html" });
  const robot = ask({ path: "/api/fg-robot", method: "POST", action: "restart" });
  const submit = ask({ path: "/api/fg-inbox", method: "POST", action: "" });
  const okScreen = ask({ path: "/api/fg-robot", method: "POST", action: "restart", session: screen });
  for (const v of [noSign, robot, submit, okScreen, { scope: "none" }]) { assert.equal(G.enforced("off", v), false); assert.equal(G.enforced("watch", v), false); }
  assert.equal(G.enforced("admin", robot), true);
  assert.equal(G.enforced("admin", submit), false);
  assert.equal(G.enforced("admin", noSign), false);
  assert.equal(G.enforced("on", robot), true);
  assert.equal(G.enforced("on", submit), true);
  assert.equal(G.enforced("on", noSign), true);
  assert.equal(G.enforced("on", okScreen), false);
  assert.equal(G.enforced("on", { scope: "none" }), false);
});

test("which requests have their body read", () => {
  assert.equal(G.needsBody("/api/fg-robot", "POST"), true);
  assert.equal(G.needsBody("/api/print-devices/", "POST"), true);
  assert.equal(G.needsBody("/api/fg-robot", "GET"), false);
  assert.equal(G.needsBody("/api/fg-inbox", "POST"), false);   // challans are never read by the gate
  assert.equal(G.needsBody("/api/wip-inbox", "POST"), false);
  assert.equal(G.needsBody("/api/sp-inbox", "POST"), false);
});

test("signed cookie: round trip, tampering, wrong secret, expiry", async () => {
  const t = await G.signSession(person("operator"), SECRET);
  assert.deepEqual(await G.readSession(t, SECRET, NOW), person("operator"));
  assert.equal(await G.readSession(t, SECRET, NOW + 3601), null);                      // past its time
  assert.equal(await G.readSession(t, SECRET + "x", NOW), null);                       // another secret
  assert.equal(await G.readSession(t, "", NOW), null);
  const [body, sig] = t.split(".");
  const admin = Buffer.from(JSON.stringify(person("admin"))).toString("base64url");
  assert.equal(await G.readSession(`${admin}.${sig}`, SECRET, NOW), null);             // role changed by hand
  assert.equal(await G.readSession(`${body}.${sig.slice(0, -2)}AA`, SECRET, NOW), null);
  assert.equal(await G.readSession(body, SECRET, NOW), null);
  for (const junk of [null, undefined, "", ".", "a.b", "a.b.c", "%%%.%%%", "x".repeat(3000)]) assert.equal(await G.readSession(junk, SECRET, NOW), null);
  // a cookie of another tool (signed with the same text but another purpose) is not accepted
  const other = await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), new TextEncoder().encode(body));
  assert.equal(await G.readSession(`${body}.${Buffer.from(other).toString("base64url")}`, SECRET, NOW), null);
  // wrong shapes, correctly signed, are still refused
  for (const bad of [{ ...person("operator"), r: "owner" }, { ...person("operator"), k: "x" }, { ...person("operator"), u: "" }, { ...screen, p: undefined }, { ...person("operator"), exp: "never" }]) {
    assert.equal(await G.readSession(await G.signSession(bad, SECRET), SECRET, NOW), null);
  }
  assert.deepEqual(await G.readSession(await G.signSession(screen, SECRET), SECRET, NOW), screen);
  await assert.rejects(() => G.signSession(person("admin"), "short"));
});

test("cookie text", () => {
  assert.equal(G.cookieIn("a=1; pt_session=abc.def; b=2"), "abc.def");
  assert.equal(G.cookieIn("tools_session=zzz"), null);
  assert.equal(G.cookieIn("xpt_session=zzz"), null);
  assert.equal(G.cookieIn(null), null);
  const c = G.setCookie("abc.def", 100.7);
  for (const part of ["pt_session=abc.def", "Path=/", "HttpOnly", "Secure", "SameSite=Lax", "Max-Age=100"]) assert.ok(c.includes(part), part);
  assert.ok(G.clearCookie().includes("Max-Age=0"));
});

test("after sign-in: only ever back into the page", () => {
  assert.equal(G.safeNext("/wip/index.html?device=abc&device_name=Cold%20Section"), "/wip/index.html?device=abc&device_name=Cold%20Section");
  assert.equal(G.safeNext("/wip/"), "/wip/");
  for (const bad of [null, "", "https://evil.example/wip/", "//evil.example/wip/", "/costing", "/", "wip/index.html", "/wip\\..\\x", "/api/fg-robot"]) {
    assert.equal(G.safeNext(bad), "/wip/index.html", String(bad));
  }
});

test("small things: session length, levels, screen id from the page address", () => {
  assert.equal(G.emailSessionSeconds(undefined), 7 * 24 * 3600);
  assert.equal(G.emailSessionSeconds("12"), 12 * 3600);
  assert.equal(G.emailSessionSeconds("720"), 30 * 24 * 3600);
  assert.equal(G.emailSessionSeconds("100000"), 7 * 24 * 3600);
  assert.equal(G.emailSessionSeconds("0"), 7 * 24 * 3600);
  assert.equal(G.levelOf(null), 0);
  assert.equal(G.levelOf(person("viewer")), 1);
  assert.equal(G.levelOf(person("admin")), 4);
  assert.equal(G.levelOf(screen), 4);
  assert.equal(G.roleOf("admin"), "admin");
  assert.equal(G.roleOf("screen"), null);
  assert.equal(G.deviceHint("https://x/wip/index.html?device=9A5AE964-0000-4000-8000-000000000001&device_name=Cold"), "9a5ae964-0000-4000-8000-000000000001");
  assert.equal(G.deviceHint("https://x/wip/index.html"), "");
  assert.equal(G.deviceHint(null), "");
});

test("codes: shape, hashes, tries, never the last admin away", () => {
  for (let i = 0; i < 50; i++) assert.match(A.newCode(), /^\d{6}$/);
  assert.equal(A.codeShape(" 12 34 56 "), "123456");
  assert.equal(A.codeShape("12345"), null);
  assert.equal(A.codeShape("12345a"), null);
  assert.equal(A.normEmail("  Name@Example.COM "), "name@example.com");
  assert.equal(A.emailOk("name@example.com"), true);
  for (const bad of ["", "name", "name@", "@x.co", "a b@x.co", "a@x"]) assert.equal(A.emailOk(bad), false, bad);
  const h = A.emailCodeHash(SECRET, "a@b.co", "123456");
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, A.emailCodeHash(SECRET, "c@b.co", "123456"));          // a code is tied to its email
  assert.notEqual(h, A.emailCodeHash(SECRET + "x", "a@b.co", "123456"));    // and to the secret
  assert.notEqual(h, A.screenCodeHash(SECRET, "123456"));                    // an email code is not a screen code
  assert.equal(A.sameHash(h, h), true);
  assert.equal(A.sameHash(h, h.slice(1)), false);
  const soon = new Date(Date.now() + 60000).toISOString(), past = new Date(Date.now() - 1000).toISOString();
  assert.equal(A.codeLive({ expires_at: soon, attempts: 0 }, Date.now()), true);
  assert.equal(A.codeLive({ expires_at: soon, attempts: 4, used_at: null }, Date.now()), true);
  assert.equal(A.codeLive({ expires_at: soon, attempts: 5 }, Date.now()), false);
  assert.equal(A.codeLive({ expires_at: past, attempts: 0 }, Date.now()), false);
  assert.equal(A.codeLive({ expires_at: soon, attempts: 0, used_at: past }, Date.now()), false);
  assert.equal(A.codeLive(undefined, Date.now()), false);
  const people = [{ email: "a@x.co", role: "admin", is_active: true }, { email: "b@x.co", role: "operator", is_active: true }];
  assert.equal(A.leavesNoAdmin(people, { email: "a@x.co", role: "operator", is_active: true }), true);
  assert.equal(A.leavesNoAdmin(people, { email: "a@x.co", role: "admin", is_active: false }), true);
  assert.equal(A.leavesNoAdmin(people, { email: "b@x.co", role: "admin", is_active: true }), false);
  assert.equal(A.leavesNoAdmin(people, { email: "c@x.co", role: "viewer", is_active: true }), false);
  assert.equal(A.leavesNoAdmin([], { email: "c@x.co", role: "viewer", is_active: true }), true);
  assert.equal(A.cleanName("  <b>Ravi</b>\n "), "b Ravi /b");
});

test("screens recognised by themselves: how two requests of one screen are compared by address", () => {
  assert.equal(G.ipKey("203.0.113.7"), "203.0.113.7");
  assert.equal(G.ipKey(" 203.0.113.7 "), "203.0.113.7");
  assert.equal(G.ipKey("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(G.ipKey("203.0.113.007"), "203.0.113.7");
  // IPv6: the first four groups; the rest changes by itself on one device
  assert.equal(G.ipKey("2401:4900:1c2b:5d:aaaa:bbbb:cccc:dddd"), "2401:4900:1c2b:5d::");
  assert.equal(G.ipKey("2401:4900:1C2B:005D:1111:2222:3333:4444"), "2401:4900:1c2b:5d::");
  assert.equal(G.ipKey("2401:4900:1c2b:5d::1"), "2401:4900:1c2b:5d::");
  assert.equal(G.ipKey("2401:4900::1"), "2401:4900:0:0::");
  assert.equal(G.ipKey("::1"), "0:0:0:0::");
  assert.notEqual(G.ipKey("2401:4900:1c2b:5d::1"), G.ipKey("2401:4900:1c2b:5e::1"));
  for (const bad of ["", null, undefined, "abc", "1.2.3", "1.2.3.4.5", "256.1.1.1", "1:2", "1::2::3", "g::1", "1:2:3:4:5:6:7:8:9", "x".repeat(80), "203.0.113.7, 10.0.0.1"]) assert.equal(G.ipKey(bad), "", String(bad));
});

test("screens recognised by themselves: which requests can be given a pass, and how long a proof counts", () => {
  const UA = "Mozilla/5.0 (Linux; Android 11; iMin D4 Build/RP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Safari/537.36";
  const base = { hasSession: false, agentKeyOk: false, deviceToken: false, device: "9a5ae964-0000-4000-8000-000000000001", ip: "203.0.113.7", agent: UA };
  assert.equal(G.autoCandidate(base), true);
  assert.equal(G.autoCandidate({ ...base, hasSession: true }), false, "a request that already holds a pass is left alone");
  assert.equal(G.autoCandidate({ ...base, agentKeyOk: true }), false, "a print program is not a screen page");
  assert.equal(G.autoCandidate({ ...base, deviceToken: true }), false, "the screen app itself is not a screen page");
  assert.equal(G.autoCandidate({ ...base, device: "" }), false, "no screen id, no pass");
  assert.equal(G.autoCandidate({ ...base, ip: "" }), false, "no address, no pass");
  assert.equal(G.autoCandidate({ ...base, agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0" }), false, "a laptop browser is never a screen");
  assert.equal(G.autoCandidate({ ...base, agent: "" }), false);
  assert.equal(G.deviceHint("https://x/wip/index.html?device=9A5AE964-0000-4000-8000-000000000001&device_name=Cold"), base.device);
  assert.equal(G.deviceHint("?device=not-a-screen-id"), "");

  const now = Date.parse("2026-12-26T10:00:00Z");
  assert.equal(G.proofLive("2026-12-26T09:59:30Z", now), true);
  assert.equal(G.proofLive("2026-12-26T09:45:00Z", now), true, "15 minutes old still counts");
  assert.equal(G.proofLive("2026-12-26T09:44:59Z", now), false, "older than 15 minutes does not");
  assert.equal(G.proofLive("2026-12-26T10:00:30Z", now), true, "small clock difference is fine");
  assert.equal(G.proofLive("2026-12-26T10:02:00Z", now), false, "a time in the future never counts");
  for (const bad of [null, undefined, "", "soon", 1798279200000]) assert.equal(G.proofLive(bad, now), false, String(bad));
  assert.ok(G.SEEN_WRITE_S * 3 < G.SEEN_S, "the gate writes a proof down several times within the time it counts");

  assert.equal(G.autoOn(undefined), true); assert.equal(G.autoOn(""), true); assert.equal(G.autoOn("on"), true);
  assert.equal(G.autoOn("off"), false); assert.equal(G.autoOn(" OFF "), false);
});

const allowed = (over = {}) => ({ k: "d", u: "5b2d7c1e-0000-4000-8000-00000000000a", r: "operator", n: "Ravi, stores laptop", iat: NOW, chk: NOW, exp: NOW + 3600, ...over });

test("a device MIS allowed with a code: its pass, what it may do, how long it lasts", async () => {
  const t = await G.signSession(allowed(), SECRET);
  const back = await G.readSession(t, SECRET, NOW + 10);
  assert.equal(back.k, "d"); assert.equal(back.n, "Ravi, stores laptop");
  assert.equal(await G.readSession(t, SECRET, NOW + 3601), null, "past its time: no pass");
  assert.equal(await G.readSession(t, "another-secret-another-secret-another-0123", NOW), null, "signed with another secret: no pass");
  assert.equal(await G.readSession(await G.signSession({ ...allowed(), k: "x" }, SECRET), SECRET, NOW), null, "an unknown kind of pass is not accepted");

  assert.equal(G.levelOf(allowed()), 2, "a new device is an operator");
  assert.equal(G.levelOf(allowed({ r: "viewer" })), 1);
  assert.equal(G.levelOf(allowed({ r: "admin" })), 4);
  assert.equal(G.whoOf(allowed()), "device Ravi, stores laptop");
  assert.equal(G.whoOf(screen), "screen Cold Section");
  assert.equal(G.whoOf(person("viewer")), "a@b.co");

  // page and reads: yes. Submit: yes. Robot controls, Devices, settings: no (those stay with an admin or a role MIS gives)
  let v = G.decide({ path: "/wip/index.html", method: "GET", query: q(), action: null, session: allowed(), agentKeyOk: false, deviceToken: false });
  assert.equal(v.allow, true); assert.equal(v.reason, "device_pass");
  assert.equal(ask({ session: allowed() }).allow, true);
  assert.equal(ask({ path: "/api/wip-inbox", method: "POST", session: allowed() }).allow, true);
  v = ask({ path: "/api/fg-robot", method: "POST", action: "restart", session: allowed() });
  assert.equal(v.allow, false); assert.equal(v.status, 403);
  assert.equal(ask({ path: "/api/print-devices", method: "POST", action: "remove", session: allowed() }).allow, false);
  assert.equal(ask({ path: "/api/wip-inbox", method: "POST", session: allowed({ r: "viewer" }) }).allow, false, "MIS made it read-only");
  assert.equal(ask({ path: "/api/fg-robot", method: "POST", action: "restart", session: allowed({ r: "admin" }) }).allow, true, "MIS gave it the admin role");
  assert.equal(G.autoCandidate({ hasSession: true, agentKeyOk: false, deviceToken: false, device: screen.u, ip: "203.0.113.7", agent: "Android" }), false);

  assert.equal(G.rememberSeconds(undefined), 30 * 86400); assert.equal(G.rememberSeconds("7"), 7 * 86400);
  assert.equal(G.rememberSeconds("0"), 30 * 86400); assert.equal(G.rememberSeconds("9999"), 30 * 86400); assert.equal(G.rememberSeconds("x"), 30 * 86400);
  assert.equal(G.accessSeconds(undefined), 12 * 3600); assert.equal(G.accessSeconds("2"), 7200); assert.equal(G.accessSeconds("500"), 12 * 3600);
  assert.ok(G.accessSeconds(undefined) < G.rememberSeconds(undefined), "not remembered is the shorter one");

  const now = Date.parse("2026-12-26T10:00:00Z");
  const row = { authorized_at: "2026-12-26T09:00:00Z", revoked_at: null, expires_at: "2026-12-26T21:00:00Z" };
  assert.equal(G.deviceLive(row, now), true);
  assert.equal(G.deviceLive({ ...row, revoked_at: "2026-12-26T09:30:00Z" }, now), false, "revoked by MIS");
  assert.equal(G.deviceLive({ ...row, expires_at: "2026-12-26T09:59:59Z" }, now), false, "past its time");
  assert.equal(G.deviceLive({ ...row, authorized_at: null }, now), false, "the code was never typed");
  assert.equal(G.deviceLive({ ...row, expires_at: null }, now), false);
  assert.equal(G.deviceLive({ ...row, expires_at: "soon" }, now), false);
  assert.equal(G.deviceLive(null, now), false); assert.equal(G.deviceLive(undefined, now), false);
});

test("the code for MIS: tied to one request, never stored as it is, and the mailbox cannot be flooded", () => {
  const id = "5b2d7c1e-0000-4000-8000-00000000000a", other = "5b2d7c1e-0000-4000-8000-00000000000b";
  const h = A.accessCodeHash(SECRET, id, "123456");
  assert.match(h, /^[0-9a-f]{64}$/); assert.ok(!h.includes("123456"));
  assert.equal(A.sameHash(h, A.accessCodeHash(SECRET, id, "123456")), true);
  assert.equal(A.sameHash(h, A.accessCodeHash(SECRET, id, "123457")), false, "another code");
  assert.equal(A.sameHash(h, A.accessCodeHash(SECRET, other, "123456")), false, "the same digits for another request open nothing");
  assert.equal(A.sameHash(h, A.accessCodeHash("x".repeat(40), id, "123456")), false, "another secret");
  assert.notEqual(h, A.emailCodeHash(SECRET, id, "123456")); assert.notEqual(h, A.screenCodeHash(SECRET, "123456"));

  const now = Date.parse("2026-12-26T10:00:00Z"), ago = (s) => new Date(now - s * 1000).toISOString();
  const many = (n, ip, s = 600) => Array.from({ length: n }, () => ({ ip, created_at: ago(s) }));
  assert.equal(A.askAllowed([], "1.2.3.4", now), "ok");
  assert.equal(A.askAllowed([{ ip: "1.2.3.4", created_at: ago(10) }], "1.2.3.4", now), "wait", "a code was asked 10 seconds ago from here");
  assert.equal(A.askAllowed([{ ip: "1.2.3.4", created_at: ago(A.ASK_GAP_S + 1) }], "1.2.3.4", now), "ok");
  assert.equal(A.askAllowed([{ ip: "9.9.9.9", created_at: ago(5) }], "1.2.3.4", now), "ok", "somebody else's request does not make this one wait");
  assert.equal(A.askAllowed(many(A.ASK_PER_IP_HOUR, "1.2.3.4"), "1.2.3.4", now), "too_many");
  assert.equal(A.askAllowed(many(A.ASK_PER_IP_HOUR - 1, "1.2.3.4"), "1.2.3.4", now), "ok");
  assert.equal(A.askAllowed(many(A.ASK_PER_IP_HOUR, "1.2.3.4", 3700), "1.2.3.4", now), "ok", "older than an hour does not count");
  assert.equal(A.askAllowed(many(A.ASK_ALL_HOUR, "9.9.9.9"), "1.2.3.4", now), "busy", "everybody together");
  assert.equal(A.askAllowed([{ ip: null, created_at: ago(5) }], "", now), "wait", "no address known counts as one address");
  assert.equal(A.askAllowed([{ ip: "1.2.3.4", created_at: "nonsense" }], "1.2.3.4", now), "ok");

  assert.equal(A.htmlText('<b>"R&D"</b> o\'k'), "&lt;b&gt;&quot;R&amp;D&quot;&lt;/b&gt; o&#39;k");
  assert.equal(A.cleanName("  Ravi <script>  "), "Ravi  script");
  const keep = { a: process.env.PRODUCTION_OTP_TO, b: process.env.STICKER_REPRINT_OTP_TO };
  delete process.env.PRODUCTION_OTP_TO; delete process.env.STICKER_REPRINT_OTP_TO;
  assert.equal(A.otpTo(), "", "no address set: nothing is sent anywhere");
  process.env.STICKER_REPRINT_OTP_TO = " MIS@Example.test "; assert.equal(A.otpTo(), "mis@example.test");
  process.env.PRODUCTION_OTP_TO = "other@example.test"; assert.equal(A.otpTo(), "other@example.test", "its own setting wins");
  for (const [k, v] of [["PRODUCTION_OTP_TO", keep.a], ["STICKER_REPRINT_OTP_TO", keep.b]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
