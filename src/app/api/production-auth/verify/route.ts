/**
 * POST /api/production-auth/verify   body: { email, code }
 *
 * Step 2 of the sign-in: the emailed 6-digit code (not expired, under five tries, right). On success the code is
 * deleted (single use), the login time is noted and the pt_session cookie is set for this module only, with the
 * role written against the email. How long it lasts: PRODUCTION_SESSION_HOURS (default 7 days).
 */
import { LOGIN_CODES, PEOPLE, authSecret, codeLive, codeShape, emailCodeHash, emailOk, normEmail, sameHash } from "@/lib/production-auth";
import { emailSessionSeconds, setCookie, signSession, type Session } from "@/lib/production-gate";
import { logEvent, notReady, nowS, personNow, ready, rows } from "@/lib/production-server";
import { json, sb } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!ready()) return notReady();
  let body: { email?: unknown; code?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const email = normEmail(body?.email), code = codeShape(body?.code);
  if (!emailOk(email) || !code) return json({ ok: false, error: "bad_code", message: "Enter the 6-digit code from the email." }, 400);
  const filter = `email=eq.${encodeURIComponent(email)}`;

  const list = await rows<{ code_hash: string; expires_at: string; attempts: number }>(`${LOGIN_CODES}?select=code_hash,expires_at,attempts&${filter}`);
  if (!list) return json({ ok: false, error: "unavailable", message: "Could not check the code. Try again." }, 503);
  const c = list[0];
  if (!codeLive(c, Date.now())) return json({ ok: false, error: "code_not_valid", message: "That code has expired or was tried too often. Ask for a new one." }, 401);
  if (!sameHash(emailCodeHash(authSecret(), email, code), c.code_hash)) {
    await sb(`${LOGIN_CODES}?${filter}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ attempts: c.attempts + 1 }) }).catch(() => undefined);
    return json({ ok: false, error: "code_not_valid", message: "That code is not right." }, 401);
  }
  // the right code: used up first, then the person is read again (removed in the meantime = no sign-in)
  await sb(`${LOGIN_CODES}?${filter}`, { method: "DELETE" }).catch(() => undefined);
  const person = await personNow(email);
  if (person === undefined) return json({ ok: false, error: "unavailable", message: "Could not finish the sign-in. Ask for a new code." }, 503);
  if (!person) return json({ ok: false, error: "not_allowed", message: "This email is not allowed any more." }, 403);

  const now = nowS(), life = emailSessionSeconds(process.env.PRODUCTION_SESSION_HOURS);
  const s: Session = { k: "e", u: person.email, r: person.role, iat: now, chk: now, exp: now + life };
  await sb(`${PEOPLE}?${filter}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ last_login_at: new Date().toISOString() }) }).catch(() => undefined);
  await logEvent(req, "sign_in", person.email, person.role);
  const res = json({ ok: true, email: person.email, role: person.role });
  res.headers.set("Set-Cookie", setCookie(await signSession(s, authSecret()), life));
  return res;
}
