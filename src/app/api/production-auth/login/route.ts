/**
 * POST /api/production-auth/login   body: { email }
 *
 * Step 1 of the Sukhna Production Tracking sign-in (laptops, phones, any device that is not a registered screen).
 * An active email on production_people gets a 6-digit code by email (Resend): 10 minutes, five tries, a new code
 * at most every 30 seconds. Step 2 is POST /api/production-auth/verify. Nothing here touches PACT or printing.
 *
 * Needs: SUPABASE_URL + SUPABASE_SERVICE_KEY, PRODUCTION_AUTH_SECRET (or DASHBOARD_TOOLS_SECRET), RESEND_API_KEY, RESEND_FROM.
 */
import { CODE_MINUTES, LOGIN_CODES, RESEND_GAP_S, authSecret, emailCodeHash, emailOk, newCode, normEmail } from "@/lib/production-auth";
import { notReady, personNow, ready, rows } from "@/lib/production-server";
import { json, sb } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!ready()) return notReady();
  let body: { email?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const email = normEmail(body?.email);
  if (!emailOk(email)) return json({ ok: false, error: "bad_email", message: "Enter your email address." }, 400);
  const resendKey = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM;
  if (!resendKey || !from) return json({ ok: false, error: "no_email", message: "Email sending is not set up on the server." }, 503);

  const person = await personNow(email);
  if (person === undefined) return json({ ok: false, error: "unavailable", message: "Could not check the email. Try again." }, 503);
  if (!person) return json({ ok: false, error: "not_allowed", message: "This email is not allowed to open Sukhna Production Tracking. Ask an admin to add it." }, 403);

  const prev = (await rows<{ updated_at: string }>(`${LOGIN_CODES}?select=updated_at&email=eq.${encodeURIComponent(email)}`)) || [];
  if (prev[0] && Date.now() - Date.parse(prev[0].updated_at) < RESEND_GAP_S * 1000) {
    return json({ ok: false, error: "wait", message: "A code was just sent. Wait 30 seconds before asking for another." }, 429);
  }

  const code = newCode();
  const expires_at = new Date(Date.now() + CODE_MINUTES * 60000).toISOString();
  const up = await sb(`${LOGIN_CODES}?on_conflict=email`, {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ email, code_hash: emailCodeHash(authSecret(), email, code), expires_at, attempts: 0, updated_at: new Date().toISOString() }),
  });
  if (!up.ok) return json({ ok: false, error: "unavailable", message: "Could not make a code. Try again." }, 503);

  const html =
    `<p>Your code to open <b>Sukhna Production Tracking</b>:</p>` +
    `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace">${code}</p>` +
    `<p>It works once and for ${CODE_MINUTES} minutes. If you did not ask for it, ignore this email.</p>`;
  const er = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [email], subject: "Sukhna Production Tracking sign-in code", html }),
  }).catch(() => null);
  if (!er || !er.ok) return json({ ok: false, error: "no_email", message: "The email could not be sent. Try again." }, 502);
  return json({ ok: true, step: "code", expires_at });
}
