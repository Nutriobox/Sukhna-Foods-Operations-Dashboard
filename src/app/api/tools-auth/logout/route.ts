import { NextResponse } from "next/server";
import { clearToolsCookieHeader } from "@/lib/tools-session";

/** POST /api/tools-auth/logout: clears the tools_session cookie. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", clearToolsCookieHeader());
  return res;
}
