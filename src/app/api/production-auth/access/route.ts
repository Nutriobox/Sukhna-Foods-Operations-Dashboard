/**
 * POST /api/production-auth/access
 *
 * A laptop or phone that is not a registered factory screen asks MIS for access to Sukhna Production Tracking
 * (owner 2026-12-26, "Restricted Access"). Nothing here touches PACT, printing, the robots or any WIP / FG table.
 *
 *   { action: "ask", who, label }                      -> a 6-digit code is emailed to the MIS mailbox; { ok, request, expires_at }
 *   { action: "verify", request, code, remember }      -> the right code: this device holds a device pass (pt_session cookie)
 *
 * The code: 10 minutes, five tries, works once, and only for the request it was made for. Only a keyed hash of it is
 * stored. Sending is limited (per internet address and in total) so the MIS mailbox cannot be flooded.
 * "Remember this device": ticked = PRODUCTION_REMEMBER_DAYS (default 30 days), not ticked = PRODUCTION_ACCESS_HOURS
 * (default 12 hours). MIS sees every allowed device on the admin page and can revoke it.
 *
 * Needs: SUPABASE_URL + SUPABASE_SERVICE_KEY, PRODUCTION_AUTH_SECRET, RESEND_API_KEY, RESEND_FROM, and the MIS
 * address in PRODUCTION_OTP_TO (or STICKER_REPRINT_OTP_TO, which the sticker-reprint codes already use).
 */
import { randomUUID } from "node:crypto";
import {
  ASK_GAP_S, CODE_MINUTES, DEVICES, accessCodeHash, askAllowed, authSecret, cleanName, codeLive, codeShape, emailOk, htmlText, newCode, otpTo, sameHash,
} from "@/lib/production-auth";
import { accessSeconds, rememberSeconds, roleOf, setCookie, signSession, type Session } from "@/lib/production-gate";
import { logEvent, notReady, nowS, ready, rows } from "@/lib/production-server";
import { deviceIdOf } from "@/lib/print-devices";
import { json, sb } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ipOf = (req: Request) => (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().slice(0, 60);
const agentOf = (req: Request) => (req.headers.get("user-agent") || "").slice(0, 160);
type Row = { id: string; who: string; label: string; role: string; code_hash: string | null; code_expires_at: string | null; attempts: number; authorized_at: string | null; revoked_at: string | null };

async function ask(req: Request, b: Record<string, unknown>) {
  const who = cleanName(b.who), label = cleanName(b.label);
  if (who.length < 2 || label.length < 2) return json({ ok: false, error: "bad_input", message: "Type your name and which device this is." }, 400);
  const resendKey = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM, to = otpTo();
  if (!resendKey || !from || !emailOk(to)) return json({ ok: false, error: "no_email", message: "Sending the code to MIS is not set up on the server." }, 503);

  const ip = ipOf(req), now = Date.now();
  const recent = await rows<{ ip: string | null; created_at: string }>(
    `${DEVICES}?select=ip,created_at&created_at=gt.${encodeURIComponent(new Date(now - 3600_000).toISOString())}&order=created_at.desc&limit=200`);
  if (!recent) return json({ ok: false, error: "unavailable", message: "Could not make a code. Try again." }, 503);
  const may = askAllowed(recent, ip, now);
  if (may === "wait") return json({ ok: false, error: "wait", message: `A code was just asked for. Wait ${ASK_GAP_S} seconds and try again.` }, 429);
  if (may !== "ok") return json({ ok: false, error: "too_many", message: "Too many codes were asked for in the last hour. Try again later, or ask MIS." }, 429);

  // open requests nobody finished: gone after a day (allowed and revoked devices stay, as the record)
  await sb(`${DEVICES}?authorized_at=is.null&revoked_at=is.null&created_at=lt.${encodeURIComponent(new Date(now - 86400_000).toISOString())}`, { method: "DELETE" }).catch(() => undefined);

  const id = randomUUID(), code = newCode();
  const expires_at = new Date(now + CODE_MINUTES * 60000).toISOString();
  const ins = await sb(DEVICES, { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ id, who, label, ip, agent: agentOf(req), code_hash: accessCodeHash(authSecret(), id, code), code_expires_at: expires_at, attempts: 0 }) });
  if (!ins.ok) return json({ ok: false, error: "unavailable", message: "Could not make a code. Try again." }, 503);

  const html =
    `<p><b>${htmlText(who)}</b> asks to open <b>Sukhna Production Tracking</b> on: <b>${htmlText(label)}</b>.</p>` +
    `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace">${code}</p>` +
    `<p>Give this code only if you know this person and want this device to have access. It works once and for ${CODE_MINUTES} minutes.</p>` +
    `<p style="color:#666;font-size:12px">Asked from internet address ${htmlText(ip || "unknown")}, browser: ${htmlText(agentOf(req) || "unknown")}.<br>` +
    `If nobody should be asking, do nothing: without the code the device gets no access.</p>`;
  const er = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject: `Production Tracking access code for ${who} (${label})`, html }),
  }).catch(() => null);
  if (!er || !er.ok) {
    await sb(`${DEVICES}?id=eq.${id}&authorized_at=is.null`, { method: "DELETE" }).catch(() => undefined);   // no mail went out: no open code is left
    return json({ ok: false, error: "no_email", message: "The code could not be sent to MIS. Try again." }, 502);
  }
  await logEvent(req, "access_asked", `${who}, ${label}`);
  return json({ ok: true, step: "code", request: id, expires_at, minutes: CODE_MINUTES });
}

async function verify(req: Request, b: Record<string, unknown>) {
  const id = deviceIdOf(b.request), code = codeShape(b.code);
  if (!id || id === "bad" || !code) return json({ ok: false, error: "bad_code", message: "Type the 6-digit code MIS gave you." }, 400);
  const list = await rows<Row>(`${DEVICES}?select=id,who,label,role,code_hash,code_expires_at,attempts,authorized_at,revoked_at&id=eq.${id}`);
  if (!list) return json({ ok: false, error: "unavailable", message: "Could not check the code. Try again." }, 503);
  const r = list[0];
  const live = !!r && !r.authorized_at && !r.revoked_at && !!r.code_hash && !!r.code_expires_at && codeLive({ expires_at: r.code_expires_at, attempts: r.attempts }, Date.now());
  if (!live) return json({ ok: false, error: "code_not_valid", message: "That code has expired or was tried too often. Ask for a new one." }, 401);
  if (!sameHash(accessCodeHash(authSecret(), id, code), r.code_hash as string)) {
    await sb(`${DEVICES}?id=eq.${id}&authorized_at=is.null`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ attempts: r.attempts + 1 }) }).catch(() => undefined);
    return json({ ok: false, error: "code_not_valid", message: "That code is not right." }, 401);
  }

  const remember = b.remember === true, now = nowS();
  const life = remember ? rememberSeconds(process.env.PRODUCTION_REMEMBER_DAYS) : accessSeconds(process.env.PRODUCTION_ACCESS_HOURS);
  const stamp = new Date(now * 1000).toISOString();
  // the code is used up in the same write that allows the device: a second use of the same code finds nothing to change
  const up = await sb(`${DEVICES}?id=eq.${id}&authorized_at=is.null&revoked_at=is.null`, { method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ authorized_at: stamp, last_seen: stamp, expires_at: new Date((now + life) * 1000).toISOString(), remember, code_hash: null, code_expires_at: null,
      ip: ipOf(req), agent: agentOf(req) }) });
  const done = up.ok ? ((await up.json().catch(() => [])) as Row[]) : [];
  if (!done.length) return json({ ok: false, error: "code_not_valid", message: "That code was already used. Ask for a new one." }, 401);

  const role = roleOf(r.role) || "operator";
  const s: Session = { k: "d", u: id, r: role, n: `${r.who}, ${r.label}`.slice(0, 80), iat: now, chk: now, exp: now + life };
  await logEvent(req, "device_allowed", `${r.who}, ${r.label}`, remember ? "remembered" : "this visit only");
  const res = json({ ok: true, who: r.who, label: r.label, remember, until: new Date((now + life) * 1000).toISOString() });
  res.headers.set("Set-Cookie", setCookie(await signSession(s, authSecret()), life));
  return res;
}

export async function POST(req: Request) {
  if (!ready()) return notReady();
  let b: Record<string, unknown> = {};
  try { b = (await req.json()) as Record<string, unknown>; } catch { return json({ ok: false, error: "bad_json" }, 400); }
  if (b && b.action === "ask") return ask(req, b);
  if (b && b.action === "verify") return verify(req, b);
  return json({ ok: false, error: "bad_input" }, 400);
}

/** GET: how long a device is kept, for the text of the box (no secrets). */
export async function GET() {
  return json({
    ok: true, ready: ready() && !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM && emailOk(otpTo()),
    remember_days: Math.round(rememberSeconds(process.env.PRODUCTION_REMEMBER_DAYS) / 86400),
    visit_hours: Math.round(accessSeconds(process.env.PRODUCTION_ACCESS_HOURS) / 3600),
  });
}
