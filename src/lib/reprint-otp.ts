/**
 * Email code (OTP) before a STICKER reprint. Owner 2026-12-26, "Email OTP Verification for Sticker Reprinting":
 * a fresh 6-digit code goes to the MIS mailbox for every reprint request; the operator types it; only then the
 * stickers are reprinted. Valid 5 minutes, works once, and belongs to ONE request: the voucher, the product, the
 * batch, the quantity asked and the screen. Anything changed = another request = a new code.
 *
 * Only "Reprint stickers": an FG challan, an FG receipt entered in PACT, a Secondary voucher. Never slips, never
 * Submit & Print, never the first print, never WIP. The check sits in the reprint routes themselves (those routes
 * are open, so a box on the page alone would be no check).
 *
 * Off unless the Vercel setting STICKER_REPRINT_OTP is "on"; then STICKER_REPRINT_OTP_TO (the MIS mailbox) must be
 * set too, else every sticker reprint is refused. Table: sql/sticker_reprint_otp.sql (it is the audit log as well).
 * Only a keyed hash of a code is stored. Pure helpers here (tests/reprint-otp.test.mjs); the database and the
 * mail are in reprint-otp-server.ts.
 */
import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";

export const OTP_TABLE = "sticker_reprint_otps";
export const OTP_MINUTES = 5;        // a code lives this long
export const OTP_MAX_TRIES = 5;      // wrong codes before it is dead
export const OTP_GAP_S = 30;         // one mail per request in this time
export const OTP_BURST = 30;         // mails in OTP_BURST_MIN minutes, all screens together (the routes are open)
export const OTP_BURST_MIN = 10;

export type OtpKind = "fg_challan" | "fg_receipt" | "sp_voucher";
/** What one code is for. Worked out by the server from its own data, at "send" and again at "check". */
export type OtpFacts = { kind: OtpKind; ref: string; doc?: string; product: string; batch: string; qty: number; device_id: string };
/** ref = the challan / voucher as the page names it (DASH-FG-840, FGRN-26-27/9302, SSP-26-27/4591); doc = the PACT
 *  number of a challan (its FGRN); qty = stickers asked; device_id = the screen that prints ("" = the robot's own). */
export type OtpRow = { id: string; bind: string; code_hash: string; expires_at: string; attempts: number; used_at: string | null; created_at: string };

export const otpOn = (v: unknown) => /^(on|1|true|yes)$/i.test(String(v ?? "").trim());
/** The MIS mailbox from the setting: one plain address, else "" (= not set up). */
export const otpTo = (v: unknown) => { const e = String(v ?? "").trim().toLowerCase(); return e.length <= 200 && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(e) ? e : ""; };
/** The mailbox as the page may show it: "m**@nutriobox.com". */
/** owner 1 Jan 2027: the same code also goes to the quality mailbox; either inbox's copy works (one code per request). */
export const OTP_EXTRA_TO = ["quality@sukhnafoods.com"];
export const otpRecipients = (main: string): string[] => main ? [main, ...OTP_EXTRA_TO.filter((e) => e !== main)] : [];
export const otpMask = (e: string) => { const i = e.indexOf("@"); return i < 1 ? "" : e[0] + "*".repeat(Math.min(6, Math.max(2, i - 1))) + e.slice(i); };
export const newOtp = () => String(randomInt(0, 1000000)).padStart(6, "0");
export const otpShape = (v: unknown) => { const c = String(v ?? "").replace(/\s+/g, ""); return /^\d{6}$/.test(c) ? c : null; };
export const otpClean = (v: unknown, max = 200) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const qtyText = (n: number) => (Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : "?");

/** One request as one line; two requests are the same request only when every part is the same. */
export const otpLine = (f: OtpFacts) => [f.kind, otpClean(f.ref).toUpperCase(), otpClean(f.doc).toUpperCase(), otpClean(f.product), otpClean(f.batch), qtyText(f.qty), String(f.device_id || "").toLowerCase()].join("|");
/** That line as a short key for the table (product names carry brackets, stars and slashes). */
export const otpBind = (f: OtpFacts) => createHash("sha256").update(otpLine(f)).digest("hex");
/** What is stored instead of the code: keyed, and tied to this row and this request. */
export const otpHash = (secret: string, id: string, bind: string, code: string) => createHmac("sha256", secret).update(`sticker-reprint:${id}:${bind}:${code}`).digest("hex");
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(String(a || ""), "utf8"), y = Buffer.from(String(b || ""), "utf8");
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

export type OtpVerdict = "ok" | "mismatch" | "used" | "blocked" | "expired" | "wrong";
/** Pure. May this code print this request now? The order matters: a used or dead code never says "wrong". */
export function otpVerdict(row: OtpRow | null | undefined, bind: string, hash: string, now: number): OtpVerdict {
  if (!row || row.bind !== bind) return "mismatch";       // no such code, or the request changed (quantity, screen ...)
  if (row.used_at) return "used";
  if (row.attempts >= OTP_MAX_TRIES) return "blocked";
  if (!(Date.parse(row.expires_at) > now)) return "expired";
  return sameHash(row.code_hash, hash) ? "ok" : "wrong";
}
/** Pure. A code that could still be typed. */
export const otpLive = (row: OtpRow | null | undefined, now: number) => !!row && !row.used_at && row.attempts < OTP_MAX_TRIES && Date.parse(row.expires_at) > now;
/** Pure. Seconds to wait before another mail for the same request (0 = now). */
export const otpWaitS = (lastCreatedAt: string | null | undefined, now: number) => {
  const t = Date.parse(String(lastCreatedAt || "")); if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.ceil((t + OTP_GAP_S * 1000 - now) / 1000));
};

const KIND_TEXT: Record<OtpKind, string> = { fg_challan: "FG stickers", fg_receipt: "FG stickers", sp_voucher: "Secondary carton stickers" };
const esc = (t: unknown) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
export const otpVoucher = (f: OtpFacts) => { const r = otpClean(f.ref), d = otpClean(f.doc); return d && d.toUpperCase() !== r.toUpperCase() ? `${r} (${d})` : r; };
/** One line the page shows in the code box: "FGRN-26-27/9302 · 10 stickers · MIS Section". */
export const otpWhat = (f: OtpFacts, screen: string) => `${otpVoucher(f)} · ${qtyText(f.qty)} ${f.kind === "sp_voucher" ? "carton stickers" : "stickers"} · ${otpClean(screen, 60) || "screen"}`;
/** The mail to MIS: the code, and exactly what it lets print. */
export function otpMail(f: OtpFacts, screen: string, operator: string, code: string, at: Date): { subject: string; html: string } {
  const when = at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
  const row = (k: string, v: string) => `<tr><td style="padding:2px 14px 2px 0;color:#555">${k}</td><td style="padding:2px 0"><b>${esc(v)}</b></td></tr>`;
  return {
    subject: `Sticker reprint code: ${otpVoucher(f)} (${qtyText(f.qty)} stickers, ${otpClean(screen, 60) || "screen"})`,
    html:
      `<p>A <b>sticker reprint</b> was asked on <b>Sukhna Production Tracking</b>. Give this code to the operator only if the reprint is right:</p>` +
      `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace">${code}</p>` +
      `<table style="border-collapse:collapse;font-size:14px">` +
      row("Reprint", KIND_TEXT[f.kind]) + row("Voucher", otpVoucher(f)) + row("Product", otpClean(f.product)) + row("Batch", otpClean(f.batch)) +
      row("Stickers to reprint", qtyText(f.qty)) + row("Screen", otpClean(screen, 60) || "-") + row("Operator", otpClean(operator, 40) || "-") + row("Asked at", when) +
      `</table>` +
      `<p>The code works once, for ${OTP_MINUTES} minutes, and only for this reprint. If nobody asked you, do not share it.</p>`,
  };
}
