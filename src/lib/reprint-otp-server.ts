/**
 * Email code (OTP) before a sticker reprint: the database and the mail. Rules and wording: reprint-otp.ts.
 *
 * One call from each sticker reprint route, once the route knows from ITS OWN data what would be printed:
 *
 *     const step = await otpStep(facts, body);
 *     if ("stop" in step) return step.stop;      // a code was mailed, a code was refused, or it is not set up
 *     ... queue the reprint ...                  // step.pass = the code's row (null while the switch is off)
 *     await otpDone(step.pass, queuedOk);
 *
 * The request body says which step it is:  otp: "send"  -> mail a fresh code, print nothing
 *                                          otp: "check" -> is the typed code right? print nothing, keep the code
 *                                          (neither)    -> the reprint itself: the code is used up, then it prints
 * with otp_id + otp_code on the last two. While STICKER_REPRINT_OTP is not "on", "send" answers { otp: "off" } and
 * everything else passes straight through, exactly as before this file existed.
 */
import { createHash } from "node:crypto";
import { SERVICE_KEY, json, rest } from "@/lib/sp-store";
import {
  OTP_BURST, OTP_BURST_MIN, OTP_MAX_TRIES, OTP_MINUTES, OTP_TABLE, newOtp, otpBind, otpClean, otpHash, otpLive, otpMail, otpMask, otpOn, otpShape,
  otpRecipients, otpTo, otpVerdict, otpVoucher, otpWaitS, otpWhat, type OtpFacts, type OtpRow,
} from "@/lib/reprint-otp";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROW = "id,bind,code_hash,expires_at,attempts,used_at,created_at";
type Body = Record<string, unknown>;
export type OtpStep = { stop: Response } | { pass: string | null };

/** The key the stored hashes are made with: its own setting, else one made from the server's database key. */
const secret = () => (process.env.STICKER_REPRINT_OTP_SECRET || "").trim()
  || (SERVICE_KEY ? createHash("sha256").update(`sticker-reprint-otp:${SERVICE_KEY}`).digest("hex") : "");
const refuse = (error: string, extra: Record<string, unknown> = {}, status = 403): OtpStep => ({ stop: json({ ok: false, error, ...extra }, status) });
const patch = (filter: string, doc: Record<string, unknown>, prefer = "return=minimal") =>
  rest(`${OTP_TABLE}?${filter}`, { method: "PATCH", headers: { Prefer: prefer }, body: JSON.stringify({ ...doc, updated_at: new Date().toISOString() }) }).catch(() => null);
async function list<T>(query: string): Promise<T[] | null> {
  const r = await rest(`${OTP_TABLE}?${query}`).catch(() => null);
  return r && r.ok ? ((await r.json().catch(() => null)) as T[] | null) : null;
}
/** Names of the screen that asks and the screen that prints, for the mail and the log. */
async function screenNames(ids: string[]): Promise<Map<string, string>> {
  const want = Array.from(new Set(ids.filter((x) => UUID_RE.test(x)).map((x) => x.toLowerCase())));
  if (!want.length) return new Map();
  const r = await rest(`print_devices?select=id,name&id=in.(${want.join(",")})`).catch(() => null);
  const got = r && r.ok ? ((await r.json().catch(() => [])) as { id: string; name: string }[]) : [];
  return new Map(got.map((d) => [String(d.id).toLowerCase(), otpClean(d.name, 60)]));
}

export async function otpStep(f: OtpFacts, b: Body): Promise<OtpStep> {
  const mode = b?.otp === "send" ? "send" : b?.otp === "check" ? "check" : "use";
  if (!otpOn(process.env.STICKER_REPRINT_OTP)) return mode === "send" ? { stop: json({ ok: true, otp: "off" }) } : { pass: null };
  const key = secret();
  if (!key) return refuse("otp_setup", {}, 503);
  return mode === "send" ? send(f, b, key) : check(f, b, key, mode === "use");
}

async function send(f: OtpFacts, b: Body, key: string): Promise<OtpStep> {
  const to = otpTo(process.env.STICKER_REPRINT_OTP_TO), mailKey = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM;
  if (!to || !mailKey || !from) return refuse("otp_setup", {}, 503);
  const now = Date.now(), bind = otpBind(f);
  const origin = String(b?.origin || "").toLowerCase();
  const names = await screenNames([origin, f.device_id]);
  const asking = names.get(origin) || "", printing = names.get(String(f.device_id || "").toLowerCase()) || "";
  const screen = asking || printing || "screen not named";
  const what = otpWhat(f, printing || asking);

  const prev = await list<OtpRow>(`select=${ROW}&bind=eq.${bind}&order=created_at.desc&limit=1`);
  if (!prev) return refuse("otp_setup", {}, 503);                       // the table is not there (SQL not run) or not readable
  const wait = otpWaitS(prev[0]?.created_at, now);
  if (wait > 0) {                                                       // asked again within the gap: no second mail
    if (otpLive(prev[0], now)) return { stop: json({ ok: true, otp_id: prev[0].id, valid_s: Math.max(0, Math.floor((Date.parse(prev[0].expires_at) - now) / 1000)), to: otpRecipients(to).map(otpMask).join(" and "), what, again_in: wait, same: true }) };
    return refuse("otp_wait", { wait_s: wait }, 429);
  }
  const recent = await list<{ id: string }>(`select=id&created_at=gte.${encodeURIComponent(new Date(now - OTP_BURST_MIN * 60000).toISOString())}&limit=${OTP_BURST + 1}`);
  if (!recent) return refuse("otp_setup", {}, 503);
  if (recent.length >= OTP_BURST) return refuse("otp_busy", {}, 429);

  const id = crypto.randomUUID(), code = newOtp(), at = new Date(now);
  const expires_at = new Date(now + OTP_MINUTES * 60000).toISOString();
  const ins = await rest(OTP_TABLE, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
    id, created_at: at.toISOString(), updated_at: at.toISOString(), kind: f.kind, ref: otpClean(f.ref), doc: otpClean(f.doc) || null, product: otpClean(f.product),
    batch: otpClean(f.batch), qty: f.qty, device_id: String(f.device_id || "") || null, print_screen: printing || null, screen,
    operator: otpClean(b?.operator, 40) || null, bind, code_hash: otpHash(key, id, bind, code), expires_at, attempts: 0, status: "sent",
  }) }).catch(() => null);
  if (!ins || !ins.ok) return refuse("otp_setup", {}, 503);
  // a newer code ends the older ones for the same reprint
  await patch(`bind=eq.${bind}&id=neq.${id}&used_at=is.null&status=eq.sent`, { status: "replaced", expires_at: at.toISOString() });

  const mail = otpMail(f, screen, otpClean(b?.operator, 40), code, at);
  const sent = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${mailKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: otpRecipients(to), subject: mail.subject, html: mail.html }),
  }).catch(() => null);
  if (!sent || !sent.ok) {
    await patch(`id=eq.${id}`, { status: "mail_failed", expires_at: at.toISOString() });
    return refuse("otp_mail", {}, 502);
  }
  return { stop: json({ ok: true, otp_id: id, valid_s: OTP_MINUTES * 60, to: otpRecipients(to).map(otpMask).join(" and "), what, again_in: otpWaitS(at.toISOString(), now) }) };
}

async function check(f: OtpFacts, b: Body, key: string, use: boolean): Promise<OtpStep> {
  const id = String(b?.otp_id || "").toLowerCase(), code = otpShape(b?.otp_code);
  if (!UUID_RE.test(id) || !code) return refuse("otp_needed");
  const got = await list<OtpRow>(`select=${ROW}&id=eq.${id}`);
  if (!got) return refuse("otp_setup", {}, 503);
  const row = got[0] || null, bind = otpBind(f), now = Date.now();
  const v = otpVerdict(row, bind, row ? otpHash(key, row.id, bind, code) : "", now);
  if (v === "mismatch") return refuse("otp_mismatch");                  // not this reprint (the quantity or the screen changed)
  if (v === "used") return refuse("otp_used");
  if (v === "blocked") return refuse("otp_blocked");
  if (v === "expired") { await patch(`id=eq.${id}&status=eq.sent`, { status: "expired" }); return refuse("otp_expired"); }
  if (v === "wrong") {
    const n = row!.attempts + 1, left = Math.max(0, OTP_MAX_TRIES - n);
    await patch(`id=eq.${id}&attempts=eq.${row!.attempts}`, { attempts: n, ...(left ? {} : { status: "blocked" }) });
    return left ? refuse("otp_wrong", { left }) : refuse("otp_blocked");
  }
  if (!use) return { stop: json({ ok: true, otp: "right" }) };          // typed right: the page now sends the reprint itself
  // used up in one step: of two requests with the same code only one gets a row back
  const r = await patch(`id=eq.${id}&used_at=is.null&attempts=lt.${OTP_MAX_TRIES}&expires_at=gt.${encodeURIComponent(new Date(now).toISOString())}`,
    { used_at: new Date(now).toISOString(), status: "approved" }, "return=representation");
  const mine = r && r.ok ? ((await r.json().catch(() => [])) as unknown[]) : null;
  if (!mine) return refuse("otp_setup", {}, 503);
  return mine.length === 1 ? { pass: id } : refuse("otp_used");
}

/** After the route tried to queue the reprint. Queued: the log says so. Not queued (the server's own write
 *  failed, nothing will print): the code is handed back, so the same code can be typed again in its 5 minutes. */
export async function otpDone(pass: string | null, queued: boolean, note = ""): Promise<void> {
  if (!pass) return;
  if (queued) await patch(`id=eq.${pass}`, { result: otpClean(note, 120) || "sent to print" });
  else await patch(`id=eq.${pass}&status=eq.approved`, { used_at: null, status: "sent", result: "not sent: the server could not queue it" });
}

export { otpVoucher };
