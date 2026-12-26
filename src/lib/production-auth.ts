/**
 * Sukhna Production Tracking sign-in: the codes (Node only; pure, tested in tests/production-gate.test.mjs).
 *
 * A code is never stored: only an HMAC of it, keyed by the secret in use (PRODUCTION_AUTH_SECRET, or when that is not
 * set a key made from DASHBOARD_TOOLS_SECRET; never a Supabase key), so a copied table row cannot be turned back
 * into a code.
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export const PEOPLE = "production_people";
export const LOGIN_CODES = "production_login_codes";
export const SCREEN_CODES = "production_screen_codes";
export const PASSES = "production_screen_passes";
export const LOG = "production_access_log";

export const CODE_MINUTES = 10;         // email code
export const SCREEN_CODE_MINUTES = 15;  // screen code
export const MAX_TRIES = 5;
export const RESEND_GAP_S = 30;

/** Same rule as pickSecret() in production-gate.ts (tests/production-gate.test.mjs checks they agree). */
export const authSecret = () => {
  const own = (process.env.PRODUCTION_AUTH_SECRET || "").trim(), tools = (process.env.DASHBOARD_TOOLS_SECRET || "").trim();
  return own.length >= 32 ? own : tools.length >= 32 ? "production-tracking:shared:v1:" + tools : "";
};
export const normEmail = (v: unknown) => String(v ?? "").trim().toLowerCase().slice(0, 200);
export const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
export const cleanName = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, 60);
export const newCode = () => String(randomInt(0, 1000000)).padStart(6, "0");
export const codeShape = (v: unknown) => { const c = String(v ?? "").replace(/\s+/g, ""); return /^\d{6}$/.test(c) ? c : null; };

const mac = (secret: string, what: string) => createHmac("sha256", secret).update("production-tracking:code:" + what).digest("hex");
/** Email code: tied to the email, so a code for one person is useless for another. */
export const emailCodeHash = (secret: string, email: string, code: string) => mac(secret, `email:${email}:${code}`);
/** Screen code: looked up by the code alone (the screen has nothing else to type). */
export const screenCodeHash = (secret: string, code: string) => mac(secret, `screen:${code}`);
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Is a stored code still usable at `now` (ms)? Not used, not past its time, under the tries limit. */
export function codeLive(c: { expires_at: string; attempts: number; used_at?: string | null } | null | undefined, now: number): boolean {
  return !!c && !c.used_at && Date.parse(c.expires_at) > now && c.attempts < MAX_TRIES;
}

type Person = { email: string; role: string; is_active: boolean };
/** Would this change leave the list without an active admin? (Never lock everybody out of the admin page.) */
export function leavesNoAdmin(people: Person[], change: Person): boolean {
  const after = people.filter((p) => p.email !== change.email).concat(change);
  return !after.some((p) => p.is_active && p.role === "admin");
}
