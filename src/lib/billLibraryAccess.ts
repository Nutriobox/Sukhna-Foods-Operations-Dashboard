/**
 * Who may open the Google Drive files of the Online Bill Library (owner 2026-12-28: no email code for every employee).
 * A phone or PC asks once with a name; an admin (an email of the tools sign-in) approves it once. After that the device
 * itself is known by a random key in a cookie the page cannot read; only the key's hash is stored. Asked on every request,
 * so a removed device is out at once. Server only. Test: tests/bill-library-access.test.mjs
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import { readToolsCookie, verifyToolsSession } from "./tools-session";

export const DEVICE_COOKIE = "bl_device";
export type Device = { id: string; name: string; code: string; agent: string | null; requested_at: string; approved_at: string | null; approved_by: string | null; removed_at: string | null; last_seen: string | null };
export type Who = { role: "admin"; name: string } | { role: "staff"; name: string; id: string };

const env = () => ({ url: (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, ""), key: process.env.SUPABASE_SERVICE_KEY || "" });
export async function devices(query: string, init: RequestInit = {}): Promise<Device[]> {
  const { url, key } = env();
  if (!url || !key) throw new Error("The device list is not set up on the server.");
  const r = await fetch(`${url}/rest/v1/bill_library_devices?${query}`, { ...init, cache: "no-store", headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json", prefer: "return=representation" } });
  if (!r.ok) throw new Error("The device list could not be read (" + r.status + ").");
  return r.json();
}

export const hashOf = (token: string) => createHash("sha256").update("bill-library:" + token).digest("hex");
export const newKey = () => ({ token: randomBytes(32).toString("base64url"), code: String(randomInt(1000, 10000)) });
export function deviceToken(req: Request): string {
  const m = /(?:^|;\s*)bl_device=([\w-]{40,60})(?:;|$)/.exec(req.headers.get("cookie") || "");
  return m ? m[1] : "";
}
export const deviceCookie = (token: string) => `${DEVICE_COOKIE}=${token}; Path=/api/bill-library; HttpOnly; Secure; SameSite=Strict; Max-Age=${400 * 86400}`;

export async function deviceOf(req: Request): Promise<Device | null> {
  const t = deviceToken(req);
  return t ? (await devices(`token_hash=eq.${hashOf(t)}&select=*`))[0] || null : null;
}
export const approved = (d: Device | null) => !!d && !!d.approved_at && !d.removed_at;

/** The email of a signed-in admin. */
export async function adminOf(req: Request): Promise<string> { return (await verifyToolsSession(readToolsCookie(req.headers.get("cookie"))))?.u || ""; }

/** Who is asking, or null: then nothing is given out. When the list cannot be read the answer is no, never yes. */
export async function whoIs(req: Request): Promise<Who | null> {
  const admin = await adminOf(req);
  if (admin) return { role: "admin", name: admin };
  const d = await deviceOf(req).catch(() => null);
  return d && approved(d) ? { role: "staff", name: d.name, id: d.id } : null;
}
/** A change must come from the dashboard's own page. */
export function ownPage(req: Request): boolean {
  const o = req.headers.get("origin");
  try { return !!o && new URL(o).host === (req.headers.get("x-forwarded-host") || req.headers.get("host")); } catch { return false; }
}
