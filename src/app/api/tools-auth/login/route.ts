import { NextResponse } from "next/server";
import { emailCodeHash, hashPassword, maskEmail, newEmailCode, passwordMatches } from "@/lib/tools-auth";

/**
 * POST /api/tools-auth/login
 *   body: { username, password }
 *
 * Step 1 of the Factory Costing / Salary Structure sign-in. Checks the
 * password against dashboard_users, then emails a 6-digit code to that user's
 * address via Resend. The code is valid for 10 minutes and five wrong tries.
 * Step 2 is POST /api/tools-auth/verify.
 *
 * Requires: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) + SUPABASE_SERVICE_KEY,
 * RESEND_API_KEY, RESEND_FROM, DASHBOARD_TOOLS_SECRET.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CODE_TTL_MS = 10 * 60 * 1000;

function sbEnv() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return { url, key: key as string | undefined };
}

export async function POST(req: Request) {
  let body: { username?: string; password?: string } = {};
  try { body = await req.json(); } catch { /* ignore */ }
  const username = String(body.username || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!username || !password) {
    return NextResponse.json({ ok: false, error: "Enter your username and password." }, { status: 400 });
  }

  const { url, key } = sbEnv();
  const resendKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM;
  if (!url || !key) return NextResponse.json({ ok: false, error: "Server database is not configured." }, { status: 500 });
  if (!resendKey || !from || !process.env.DASHBOARD_TOOLS_SECRET) {
    return NextResponse.json({ ok: false, error: "Sign-in is not configured yet. Ask the admin to set the email and tools secret in Vercel." }, { status: 500 });
  }

  const ur = await fetch(
    `${url}/rest/v1/dashboard_users?select=username,display_name,email,password_salt,password_hash,is_active&username=eq.${encodeURIComponent(username)}`,
    { headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" }, cache: "no-store" }
  );
  if (!ur.ok) return NextResponse.json({ ok: false, error: "Could not check the login." }, { status: 502 });
  const rows = (await ur.json()) as Array<{ username: string; display_name: string; email: string; password_salt: string; password_hash: string; is_active: boolean }>;
  const user = rows[0];

  // Same message for unknown user, wrong password and disabled account.
  const generic = NextResponse.json({ ok: false, error: "Invalid username or password." }, { status: 401 });
  if (!user || !user.is_active) {
    // Spend the same time as a real check so the response doesn't reveal the username.
    hashPassword("0".repeat(32), password);
    return generic;
  }
  if (!passwordMatches(user.password_salt, user.password_hash, password)) return generic;

  const code = newEmailCode();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
  const up = await fetch(`${url}/rest/v1/dashboard_login_otps?on_conflict=username`, {
    method: "POST",
    headers: {
      apikey: key, Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({
      username: user.username,
      code_hash: emailCodeHash(user.username, code),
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
    `<p>Your sign-in code for the Sukhna dashboard tools:</p>` +
    `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace">${code}</p>` +
    `<p>It expires in 10 minutes and works once. If you didn't try to sign in, tell the admin and ignore this email.</p>`;
  const er = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [user.email], subject: "Your sign-in code", html }),
  });
  if (!er.ok) {
    const t = await er.text().catch(() => "");
    return NextResponse.json({ ok: false, error: `Email send failed: ${er.status} ${t}`.slice(0, 200) }, { status: 502 });
  }

  return NextResponse.json({ ok: true, step: "code", email_hint: maskEmail(user.email), expires_at: expiresAt });
}
