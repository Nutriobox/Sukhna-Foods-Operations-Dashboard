import { createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Server-side helpers for the tools login (Node runtime only).
 *
 * Passwords: scrypt with a random 16-byte salt, stored hex in
 * dashboard_users.password_salt / password_hash.
 * Email codes: 6-digit code, stored as an HMAC keyed by DASHBOARD_TOOLS_SECRET,
 * so a leaked table row alone cannot be turned back into a code.
 */

const SCRYPT_KEYLEN = 64;

export function newPasswordSalt(): string {
  return randomBytes(16).toString("hex");
}

export function hashPassword(salt: string, password: string): string {
  return scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
}

export function passwordMatches(salt: string, hash: string, password: string): boolean {
  const expected = Buffer.from(hash, "hex");
  const got = scryptSync(password, salt, SCRYPT_KEYLEN);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export function newEmailCode(): string {
  return String(randomInt(0, 1000000)).padStart(6, "0");
}

export function emailCodeHash(username: string, code: string): string {
  const key = process.env.DASHBOARD_TOOLS_SECRET || "";
  if (key.length < 16) throw new Error("DASHBOARD_TOOLS_SECRET not configured");
  return createHmac("sha256", key).update(`${username}:${code}`).digest("hex");
}

export function maskEmail(email: string): string {
  const [name, domain] = email.split("@");
  if (!name || !domain) return "your email";
  return `${name.slice(0, 1)}${"*".repeat(Math.max(2, name.length - 1))}@${domain}`;
}
