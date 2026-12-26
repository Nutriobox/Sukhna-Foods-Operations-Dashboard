/**
 * Sukhna Production Tracking: who may open the page and its own APIs (owner 2026-12-26, "Device-Based Access and
 * Email Authentication - Sukhna Production Tracking Only"). Rules and the signed cookie, nothing else.
 *
 * Pure and edge-safe: no imports, Web Crypto only, so the middleware can use it and tests/production-gate.test.mjs
 * can run every rule. Nothing here touches PACT, printing, the robots or any other module.
 *
 * Three ways through:
 *   - a registered screen holds a screen pass (cookie made once with a one-time code from an admin);
 *   - a person signs in with an email code and gets the role written against the email;
 *   - the print programs' key and the screen apps' own token pass exactly as before.
 * The switch PRODUCTION_AUTH_MODE decides what a refusal does: off (default) = this code is not even asked,
 * watch = nothing is refused, it is only written down, admin = only admin-only actions are refused,
 * on = everything in scope is refused without a pass.
 */

export type Mode = "off" | "watch" | "admin" | "on";
export type Role = "viewer" | "operator" | "supervisor" | "admin";
export type Session = {
  k: "e" | "s";        // e = a person (email), s = a registered screen
  u: string;           // the email, or the screen's device id
  r: Role;             // a person's role (a screen carries "operator" here; see levelOf)
  p?: string;          // screen pass id
  n?: string;          // screen name, for the log
  iat: number;         // signed in at (seconds)
  chk: number;         // last checked against the lists (seconds)
  exp: number;         // not valid after (seconds)
};

export const COOKIE = "pt_session";
export const LOGIN_PAGE = "/production-login";
export const ROLES: Role[] = ["viewer", "operator", "supervisor", "admin"];
export const RECHECK_S = 10 * 60;                 // a removed person / screen is out within this time
export const SCREEN_S = 365 * 24 * 3600;          // a screen pass renews itself to this each time it is checked
export const MAX_BODY = 256 * 1024;               // larger bodies are not read by the gate (treated as admin-only)

const LEVEL: Record<Role, number> = { viewer: 1, operator: 2, supervisor: 3, admin: 4 };
export const roleOf = (v: unknown): Role | null => (ROLES.includes(v as Role) ? (v as Role) : null);
/** A screen keeps everything a screen can do on the page today (owner: "existing functionality unchanged"). */
export const levelOf = (s: Session | null): number => (!s ? 0 : s.k === "s" ? 4 : LEVEL[s.r] || 0);

export const secretOk = (s: unknown): s is string => typeof s === "string" && s.trim().length >= 32;

/** Label put in front of the Costing / Salary sign-in secret when this module has no secret of its own. */
export const SHARED_LABEL = "production-tracking:shared:v1:";
/**
 * The secret in use. PRODUCTION_AUTH_SECRET when it is set (32+ characters). Otherwise one made from
 * DASHBOARD_TOOLS_SECRET (the Costing / Salary sign-in secret, already on the server) with a fixed label in front:
 * a different key, so neither sign-in can read or make the other one's cookies or codes. Never a Supabase key.
 * "" = none: sign-in answers "not set up" and the switch can do no more than watch.
 * (Setting PRODUCTION_AUTH_SECRET later changes the key: every screen then needs a new screen code.)
 */
export function pickSecret(own: unknown, tools: unknown): string {
  if (secretOk(own)) return own.trim();
  return secretOk(tools) ? SHARED_LABEL + tools.trim() : "";
}

/** The switch. Anything unknown = off. "admin" / "on" without a usable secret can never lock anyone out: watch. */
export function modeOf(raw: unknown, secret: unknown): Mode {
  const m = String(raw || "").trim().toLowerCase();
  if (m !== "watch" && m !== "admin" && m !== "on") return "off";
  return secretOk(secret) ? m : "watch";
}

/** How long a person stays signed in on one browser: PRODUCTION_SESSION_HOURS, 1 hour to 30 days, default 7 days. */
export function emailSessionSeconds(raw: unknown): number {
  const h = Number(raw);
  return Math.round((Number.isFinite(h) && h >= 1 && h <= 720 ? h : 168) * 3600);
}

// ---- the signed cookie ------------------------------------------------------------------------------------

const enc = new TextEncoder();
const b64u = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64u = (s: string) => {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad), (c) => c.charCodeAt(0));
};
const key = (secret: string) =>
  crypto.subtle.importKey("raw", enc.encode(secret.trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const signed = (body: string) => enc.encode("production-tracking:v1:" + body);

export async function signSession(s: Session, secret: string): Promise<string> {
  if (!secretOk(secret)) throw new Error("PRODUCTION_AUTH_SECRET is not set");
  const body = b64u(enc.encode(JSON.stringify(s)));
  return `${body}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), signed(body))))}`;
}

/** The session in a cookie value, or null: wrong signature, wrong shape, or past its time. Never throws. */
export async function readSession(token: string | null | undefined, secret: unknown, nowS: number): Promise<Session | null> {
  try {
    if (!token || token.length > 2000 || !secretOk(secret)) return null;
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    if (!(await crypto.subtle.verify("HMAC", await key(secret), unb64u(parts[1]), signed(parts[0])))) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64u(parts[0]))) as Session;
    if (!p || (p.k !== "e" && p.k !== "s") || typeof p.u !== "string" || !p.u || !roleOf(p.r)) return null;
    if (![p.iat, p.chk, p.exp].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    if (p.k === "s" && (typeof p.p !== "string" || !p.p)) return null;
    return p.exp > nowS ? p : null;
  } catch {
    return null;
  }
}

export function cookieIn(header: string | null | undefined): string | null {
  const c = (header || "").split(/;\s*/).find((p) => p.startsWith(COOKIE + "="));
  return c ? c.slice(COOKIE.length + 1) : null;
}
export const setCookie = (token: string, maxAgeS: number) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeS))}`;
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

// ---- what is in scope -------------------------------------------------------------------------------------

/** APIs used only by the Production Tracking page. Shared ones (wip-jobs, product-master, inventory, sync-config,
 *  client-log, reading screen-printers) are NOT here: other modules use them and they stay as they are. */
export const PROTECTED_API = [
  "/api/wip-inbox", "/api/wip-entries", "/api/wip-sheet", "/api/wip-changes", "/api/wip-robot", "/api/wip-print",
  "/api/fg-inbox", "/api/fg-pm", "/api/fg-print", "/api/fg-robot", "/api/fg-robot-report",
  "/api/sp-inbox", "/api/sp-jobs", "/api/sp-punched", "/api/sp-reprint", "/api/sp-sync",
  "/api/print-devices", "/api/printer-calibrate",
  "/api/pact-sync", "/api/pact-reports", "/api/pact-dry-store",
];
const API_SET = new Set(PROTECTED_API);
/** Routes where the body says what is asked (action / cmd), so the gate reads it. */
const BODY_ROUTES = new Set(["/api/fg-robot", "/api/printer-calibrate", "/api/print-devices", "/api/fg-print", "/api/wip-print"]);

/** One spelling of a path: decoded, single slashes, small letters, no slash at the end. */
export function normPath(raw: string): string {
  let p = String(raw || "/");
  try { p = decodeURIComponent(p); } catch { /* keep as sent */ }
  p = p.replace(/\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase();
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : p;
}
const isRead = (method: string) => { const m = method.toUpperCase(); return m === "GET" || m === "HEAD" || m === "OPTIONS"; };

export type Scope = "none" | "page" | "api";
export function scopeOf(path: string, method: string): Scope {
  const p = normPath(path);
  if (p === "/wip" || p.startsWith("/wip/")) return "page";
  if (API_SET.has(p)) return "api";
  if (p === "/api/screen-printers" && !isRead(method)) return "api";   // naming a printer; reading stays open
  return "none";
}
export const needsBody = (path: string, method: string) => !isRead(method) && BODY_ROUTES.has(normPath(path));

/** The level an API request needs: 1 viewer, 2 operator, 3 supervisor, 4 admin. `action` is the body's action / cmd
 *  on the BODY_ROUTES; undefined = the gate could not read it, which counts as the strictest rule of that route. */
export function needFor(path: string, method: string, action: string | null | undefined): number {
  const p = normPath(path);
  if (isRead(method)) return 1;
  const a = action === undefined || action === null ? undefined : String(action);
  switch (p) {
    case "/api/wip-robot": case "/api/screen-printers": return 4;
    case "/api/fg-robot": return a === "clear_queue" ? 3 : 4;
    case "/api/printer-calibrate": return a === "calibrate" ? 3 : 4;
    case "/api/print-devices": return a === undefined || a === "code" || a === "remove" ? 4 : 2;
    case "/api/fg-print": case "/api/wip-print": return a === undefined || a === "settings" ? 4 : 2;
    default: return 2;
  }
}

export type Facts = {
  path: string;
  method: string;
  query: { has(k: string): boolean };
  action?: string | null;      // see needFor
  session: Session | null;
  agentKeyOk: boolean;         // the request carries the print programs' key, and it is the right one
  deviceToken: boolean;        // the request carries a screen app's token (the route itself checks it, as before)
};
export type Verdict =
  | { scope: "none" }
  | { scope: "page" | "api"; allow: boolean; need: number; reason: string; status: 200 | 401 | 403 };

/** The one decision. Says what SHOULD happen; the mode decides whether a refusal is carried out. */
export function decide(f: Facts): Verdict {
  const scope = scopeOf(f.path, f.method);
  if (scope === "none") return { scope };
  const p = normPath(f.path);
  const ok = (reason: string, need = 0): Verdict => ({ scope, allow: true, need, reason, status: 200 });

  if (scope === "api") {
    // the programs that already prove themselves keep working exactly as before
    if (f.agentKeyOk && (p === "/api/fg-print" || p === "/api/wip-print")) return ok("print_key");
    if (p === "/api/print-devices") {
      if (isRead(f.method)) {
        if (f.deviceToken && (f.query.has("me") || f.query.has("jobs")) && !f.query.has("devices") && !f.query.has("app")) return ok("device_token");
      } else {
        if (f.action === "pair") return ok("pairing_code");
        if (f.deviceToken && (f.action === "heartbeat" || f.action === "result")) return ok("device_token");
      }
    }
  }

  const need = scope === "page" ? 1 : needFor(p, f.method, f.action);
  const have = levelOf(f.session);
  if (have >= need) return ok(f.session!.k === "s" ? "screen_pass" : "signed_in", need);
  return { scope, allow: false, need, reason: have === 0 ? "no_sign_in" : "role", status: have === 0 ? 401 : 403 };
}

/** Is a refusal carried out in this mode? */
export function enforced(mode: Mode, v: Verdict): boolean {
  if (v.scope === "none" || v.allow) return false;
  return mode === "on" || (mode === "admin" && v.need >= 4);
}

/** Where to go after sign-in: only ever a path inside the Production Tracking page. */
export function safeNext(raw: string | null | undefined): string {
  const fallback = "/wip/index.html";
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return fallback;
  const path = normPath(raw.split(/[?#]/)[0]);
  return path === "/wip" || path.startsWith("/wip/") ? raw : fallback;
}

/** The screen id a page was opened with (…/wip/index.html?device=<id>), from the address or the Referer, for the log only. */
export function deviceHint(referer: string | null | undefined): string {
  const m = /[?&]device=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(referer || "");
  return m ? m[1].toLowerCase() : "";
}
