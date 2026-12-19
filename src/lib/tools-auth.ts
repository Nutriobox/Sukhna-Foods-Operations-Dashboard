import { createHmac, randomInt } from "node:crypto";

/**
 * Server-side helpers for the tools sign-in (Node runtime only).
 *
 * Sign-in is by email code only: the person enters an email that is on the
 * dashboard_tool_emails allow-list and gets a 6-digit code. The code is stored
 * as an HMAC keyed by the tools secret, so a leaked table row alone cannot be
 * turned back into a code.
 */

export function toolsSecret(): string {
  const s = process.env.DASHBOARD_TOOLS_SECRET || process.env.SUPABASE_SERVICE_KEY || "";
  if (s.length < 16) throw new Error("Tools secret not configured");
  return s;
}

export function normaliseEmail(raw: unknown): string {
  return String(raw || "").trim().toLowerCase();
}

export function newEmailCode(): string {
  return String(randomInt(0, 1000000)).padStart(6, "0");
}

export function emailCodeHash(email: string, code: string): string {
  return createHmac("sha256", toolsSecret()).update(`${email}:${code}`).digest("hex");
}
