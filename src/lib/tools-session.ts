/**
 * Session cookie for the Factory Costing and Salary Structure tools.
 *
 * Edge-safe (Web Crypto only) so middleware.ts can verify it before a tool
 * page or its data API is served. The cookie is HMAC-SHA256 signed with
 * DASHBOARD_TOOLS_SECRET if set, otherwise SUPABASE_SERVICE_KEY (the same
 * fallback the outlet portal session uses), and carries { u: email, exp }.
 * HttpOnly, Secure, SameSite=Lax, 12 hours.
 */

export const TOOLS_COOKIE = "tools_session";
const MAX_AGE_SECONDS = 60 * 60 * 12;

const enc = new TextEncoder();

function secret(): string {
  const s = process.env.DASHBOARD_TOOLS_SECRET || process.env.SUPABASE_SERVICE_KEY || "";
  if (s.length < 16) throw new Error("Tools secret not configured");
  return s;
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export type ToolsSession = { u: string; exp: number };

export async function signToolsSession(email: string): Promise<string> {
  const payload: ToolsSession = { u: email, exp: Math.floor(Date.now() / 1000) + MAX_AGE_SECONDS };
  const body = b64urlEncode(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(body)));
  return `${body}.${b64urlEncode(sig)}`;
}

export async function verifyToolsSession(token: string | null | undefined): Promise<ToolsSession | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(), b64urlDecode(sig), enc.encode(body));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as ToolsSession;
    if (!p || typeof p.u !== "string" || typeof p.exp !== "number") return null;
    if (p.exp < Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch {
    return null;
  }
}

export function readToolsCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.split(/;\s*/).find((p) => p.startsWith(`${TOOLS_COOKIE}=`));
  return match ? match.slice(TOOLS_COOKIE.length + 1) : null;
}

export function toolsCookieHeader(token: string): string {
  return [`${TOOLS_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${MAX_AGE_SECONDS}`, "Secure"].join("; ");
}

export function clearToolsCookieHeader(): string {
  return `${TOOLS_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`;
}

/**
 * Paths that need a valid tools session: the two tool pages and their data APIs.
 *
 * /api/costing/pm (the Product Master snapshot) stays open on purpose: the main
 * Stock Inward page syncs it for staff who never open Costing. Every other
 * costing report (pf, si, bom, bs) is cost data and is protected.
 * /api/sync-costing stays open because the Vercel crons call it.
 * /api/job-allocation (PMR > Production: the saved copy of PACT's Job Batch Allocation, Club RM and jobs lists)
 * is open since 2026-12-25, like the other PMR routes: the owner chose "Remove it" when asked, because the 12-hour
 * code stopped the Production tab, its hourly sync and the update after posting ("why it need sign in option again
 * and again"). The route itself still checks the columns, the size and the date of everything it is given.
 */
export function isToolsProtectedPath(path: string): boolean {
  if (path === "/costing" || path.startsWith("/costing/")) return true;
  if (path === "/salary" || path.startsWith("/salary/")) return true;
  const costingReport = path.match(/^\/api\/costing\/([^/?]+)$/);
  if (costingReport) return costingReport[1] !== "pm";
  // PACT to Tally shows sales invoices. Its connector route has its own secret (the Tally PC has no browser sign-in).
  if (path === "/pact-to-tally" || path.startsWith("/pact-to-tally/")) return true;
  if (path.startsWith("/api/pact-tally/")) return path !== "/api/pact-tally/connector";
  if (path === "/api/costing-overrides") return true;
  if (path === "/api/salary-data") return true;
  // /api/bill-library (the private bill files in Google Drive) is guarded in the route itself, by the factory network: src/lib/billLibraryAccess.ts
  if (path === "/api/email-inbox") return true; // reads the scanner mailbox: never open to the internet
  return false;
}
