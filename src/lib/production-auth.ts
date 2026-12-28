/**
 * Sukhna Production Tracking sign-in: the codes (Node only; pure, tested in tests/production-gate.test.mjs).
 *
 * A code is never stored: only an HMAC of it, keyed by PRODUCTION_AUTH_SECRET (this module's own secret; it never
 * falls back to a Supabase key), so a copied table row cannot be turned back into a code.
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export const PEOPLE = "production_people";
export const LOGIN_CODES = "production_login_codes";
export const SCREEN_CODES = "production_screen_codes";
export const PASSES = "production_screen_passes";
export const LOG = "production_access_log";
export const DEVICES = "production_devices";

export const CODE_MINUTES = 10;         // email code
export const SCREEN_CODE_MINUTES = 15;  // screen code
export const MAX_TRIES = 5;
export const RESEND_GAP_S = 30;

export const authSecret = () => (process.env.PRODUCTION_AUTH_SECRET || "").trim();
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

/* ---- A device asks MIS for access (owner 2026-12-26, "Restricted Access") ---- */
export const ASK_GAP_S = 30;          // one internet address: a new code at most this often
export const ASK_PER_IP_HOUR = 10;    // one internet address: codes per hour
export const ASK_ALL_HOUR = 30;       // everybody together: codes per hour (the MIS mailbox is never flooded)

/** Where the codes go: PRODUCTION_OTP_TO, else the MIS mailbox the sticker-reprint codes already use. Never in the code. */
export const otpTo = () => normEmail(process.env.PRODUCTION_OTP_TO || process.env.STICKER_REPRINT_OTP_TO);
/** Access code: tied to the one request it was made for, so it opens nothing else. */
export const accessCodeHash = (secret: string, requestId: string, code: string) => mac(secret, `access:${requestId}:${code}`);
export const htmlText = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** May one more code be sent now? `recent` = the requests of the last hour (any state). */
export function askAllowed(recent: { ip: string | null; created_at: string }[], ip: string, nowMs: number): "ok" | "wait" | "too_many" | "busy" {
  const hour = recent.filter((r) => { const t = Date.parse(r.created_at); return Number.isFinite(t) && nowMs - t < 3600_000; });
  const mine = hour.filter((r) => (r.ip || "") === ip);
  if (mine.some((r) => nowMs - Date.parse(r.created_at) < ASK_GAP_S * 1000)) return "wait";
  if (mine.length >= ASK_PER_IP_HOUR) return "too_many";
  if (hour.length >= ASK_ALL_HOUR) return "busy";
  return "ok";
}
