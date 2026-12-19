import { NextResponse } from "next/server";
import { emailCodeHash } from "@/lib/tools-auth";
import { signToolsSession, toolsCookieHeader } from "@/lib/tools-session";

/**
 * POST /api/tools-auth/verify
 *   body: { username, code }
 *
 * Step 2 of sign-in. Checks the emailed 6-digit code (not expired, under five
 * tries, matches). On success deletes the code, records last_login_at and sets
 * the tools_session cookie (12 h).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_ATTEMPTS = 5;

function sbEnv() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return { url, key: key as string | undefined };
}

export async function POST(req: Request) {
  let body: { username?: string; code?: string } = {};
  try { body = await req.json(); } catch { /* ignore */ }
  const username = String(body.username || "").trim().toLowerCase();
  const code = String(body.code || "").replace(/\s+/g, "");
  if (!username || !/^\d{6}$/.test(code)) {
    return NextResponse.json({ ok: false, error: "Enter the 6-digit code from the email." }, { status: 400 });
  }

  const { url, key } = sbEnv();
  if (!url || !key) return NextResponse.json({ ok: false, error: "Server database is not configured." }, { status: 500 });
  if (!process.env.DASHBOARD_TOOLS_SECRET) {
    return NextResponse.json({ ok: false, error: "Sign-in is not configured yet." }, { status: 500 });
  }
  const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" };

  const otpRes = await fetch(
    `${url}/rest/v1/dashboard_login_otps?select=code_hash,expires_at,attempts&username=eq.${encodeURIComponent(username)}`,
    { headers, cache: "no-store" }
  );
  if (!otpRes.ok) return NextResponse.json({ ok: false, error: "Could not check the code." }, { status: 502 });
  const otp = ((await otpRes.json()) as Array<{ code_hash: string; expires_at: string; attempts: number }>)[0];

  if (!otp || new Date(otp.expires_at).getTime() < Date.now()) {
    return NextResponse.json({ ok: false, error: "That code has expired. Sign in again to get a new one." }, { status: 401 });
  }
  if (otp.attempts >= MAX_ATTEMPTS) {
    return NextResponse.json({ ok: false, error: "Too many wrong codes. Sign in again to get a new one." }, { status: 429 });
  }

  if (emailCodeHash(username, code) !== otp.code_hash) {
    await fetch(`${url}/rest/v1/dashboard_login_otps?username=eq.${encodeURIComponent(username)}`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ attempts: otp.attempts + 1 }),
    }).catch(() => undefined);
    return NextResponse.json({ ok: false, error: "That code isn't right." }, { status: 401 });
  }

  // Code is good: make it single-use and record the login.
  await fetch(`${url}/rest/v1/dashboard_login_otps?username=eq.${encodeURIComponent(username)}`, {
    method: "DELETE", headers, cache: "no-store",
  }).catch(() => undefined);
  await fetch(`${url}/rest/v1/dashboard_users?username=eq.${encodeURIComponent(username)}`, {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({ last_login_at: new Date().toISOString() }),
  }).catch(() => undefined);

  const token = await signToolsSession(username);
  const res = NextResponse.json({ ok: true, username });
  res.headers.set("Set-Cookie", toolsCookieHeader(token));
  return res;
}
