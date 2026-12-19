import { NextResponse } from "next/server";
import { emailCodeHash, newEmailCode, normaliseEmail } from "@/lib/tools-auth";

/**
 * POST /api/tools-auth/login
 *   body: { email }
 *
 * Step 1 of the Factory Costing / Salary Structure sign-in. If the email is on
 * the dashboard_tool_emails allow-list, emails it a 6-digit code via Resend.
 * The code is valid for 10 minutes and five wrong tries. A new code can be
 * requested once every 30 seconds. Step 2 is POST /api/tools-auth/verify.
 *
 * Requires: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) + SUPABASE_SERVICE_KEY,
 * RESEND_API_KEY, RESEND_FROM. DASHBOARD_TOOLS_SECRET is optional.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_GAP_MS = 30 * 1000;

function sbEnv() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY;
  return { url, key: key as string | undefined };
}

export async function POST(req: Request) {
  let body: { email?: string } = {};
  try { body = await req.json(); } catch { /* ignore */ }
  const email = normaliseEmail(body.email);
  if (!email || !email.includes("@")) {
    return NextResponse.json({ ok: false, error: "Enter your email address." }, { status: 400 });
  }

  const { url, key } = sbEnv();
  const resendKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM;
  if (!url || !key) return NextResponse.json({ ok: false, error: "Server database is not configured." }, { status: 500 });
  if (!resendKey || !from) {
    return NextResponse.json({ ok: false, error: "Email isn't configured yet (RESEND_API_KEY / RESEND_FROM)." }, { status: 500 });
  }
  const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" };

  const ur = await fetch(
    `${url}/rest/v1/dashboard_tool_emails?select=email,is_active&email=eq.${encodeURIComponent(email)}`,
    { headers, cache: "no-store" }
  );
  if (!ur.ok) return NextResponse.json({ ok: false, error: "Could not check the email." }, { status: 502 });
  const row = ((await ur.json()) as Array<{ email: string; is_active: boolean }>)[0];
  if (!row || !row.is_active) {
    return NextResponse.json({ ok: false, error: "This email is not allowed to open this tool. Ask the admin to add it." }, { status: 403 });
  }

  // Don't send a new code more than once every 30 seconds.
  const prev = await fetch(
    `${url}/rest/v1/dashboard_login_otps?select=updated_at&email=eq.${encodeURIComponent(email)}`,
    { headers, cache: "no-store" }
  ).then((r) => (r.ok ? r.json() : [])).catch(() => []) as Array<{ updated_at: string }>;
  if (prev[0] && Date.now() - new Date(prev[0].updated_at).getTime() < RESEND_GAP_MS) {
    return NextResponse.json({ ok: false, error: "A code was just sent. Wait 30 seconds before asking for another." }, { status: 429 });
  }

  const code = newEmailCode();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
  const up = await fetch(`${url}/rest/v1/dashboard_login_otps?on_conflict=email`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      email,
      code_hash: emailCodeHash(email, code),
      expires_at: expiresAt,
      attempts: 0,
      updated_at: new Date().toISOString(),
    }),
  });
  if (!up.ok) {
    const t = await up.text().catch(() => "");
    return NextResponse.json({ ok: false, error: `Could not store the code: ${up.status} ${t}`.slice(0, 200) }, { status: 502 });
  }

  const html =
    `<p>Your code to open Factory Costing / Salary Structure on the Sukhna dashboard:</p>` +
    `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace">${code}</p>` +
    `<p>It expires in 10 minutes and works once. If you didn't ask for it, ignore this email.</p>`;
  const er = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [email], subject: "Your sign-in code", html }),
  });
  if (!er.ok) {
    const t = await er.text().catch(() => "");
    return NextResponse.json({ ok: false, error: `Email send failed: ${er.status} ${t}`.slice(0, 200) }, { status: 502 });
  }

  return NextResponse.json({ ok: true, step: "code", expires_at: expiresAt });
}
