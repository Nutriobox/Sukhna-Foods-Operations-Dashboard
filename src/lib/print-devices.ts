/**
 * Print devices (owner 2026-12-18, phase 1 of "our own app on every screen"). Pure helpers, used by
 * /api/print-devices and tests/print-devices.test.mjs. Nothing here touches PACT or posts anything.
 *
 * A screen / laptop runs our app. An admin makes a 6-digit pairing code on the dashboard; the app sends it once
 * and gets a secret token (only its SHA-256 is stored). From then on the app reports its printers, asks for its
 * own print jobs and says printed / failed. A job is only ever given to the device it was made for.
 */
import { createHash, randomBytes, randomInt } from "node:crypto";

export const DEVICES = "print_devices";
export const CODES = "print_device_codes";
export const REQUESTS = "print_requests";
export const CODE_MINUTES = 15;
export const ONLINE_S = 120;          // a device that reported within this many seconds is "online"
export const RESEND_S = 600;          // a job handed out but not reported within this time is handed out again

export const newToken = () => randomBytes(32).toString("hex");
export const hashToken = (t: string) => createHash("sha256").update(String(t)).digest("hex");
export const newCode = () => String(randomInt(0, 1000000)).padStart(6, "0");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Pure, tested. A device id from the page -> the id, null (none) or "bad". */
export function deviceIdOf(v: unknown): string | null | "bad" {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).trim();
  return UUID_RE.test(s) ? s.toLowerCase() : "bad";
}

const clean = (x: unknown, n: number) => String(x ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

/** Pure, tested. A device name typed by the admin: 2-40 printable characters. */
export function deviceNameOf(v: unknown): string | null {
  const s = clean(v, 40);
  return s.length >= 2 ? s : null;
}

export type DevicePrinter = { name: string; connected: boolean; detail: string; maker: string };
/** Pure, tested. Printers the app reports: known fields only, at most 20; connected only when true. */
export function cleanPrinters(v: unknown): DevicePrinter[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 20).map((p) => {
    const q = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
    return { name: clean(q.name, 80), connected: q.connected === true, detail: clean(q.detail, 160), maker: clean(q.maker, 40) };
  }).filter((p) => p.name);
}

/** Pure, tested. Is a code still usable at `now` (ms)? */
export function codeUsable(c: { expires_at: string; used_at: string | null } | null | undefined, now: number): boolean {
  return !!c && !c.used_at && Date.parse(c.expires_at) > now;
}

/** Pure, tested. Which of a device's jobs to hand out now: queued ones, and "sending" ones not reported for RESEND_S. */
export function jobsToSend<T extends { status: string; updated_at: string }>(rows: T[], now: number): T[] {
  return rows.filter((r) => r.status === "queued" || (r.status === "sending" && now - Date.parse(r.updated_at) > RESEND_S * 1000));
}
