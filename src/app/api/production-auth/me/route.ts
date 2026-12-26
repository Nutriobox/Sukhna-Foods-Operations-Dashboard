/**
 * GET /api/production-auth/me -> { ok, mode, ready, signed_in, kind: "person" | "screen", who, role }
 * What this browser holds right now. Used by the sign-in page; says nothing about anybody else.
 */
import { modeOf } from "@/lib/production-gate";
import { authSecret } from "@/lib/production-auth";
import { ready, sessionOf } from "@/lib/production-server";
import { json } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const mode = modeOf(process.env.PRODUCTION_AUTH_MODE, authSecret());
  const s = await sessionOf(req).catch(() => null);
  if (!s) return json({ ok: true, mode, ready: ready(), signed_in: false });
  return json({ ok: true, mode, ready: true, signed_in: true, kind: s.k === "s" ? "screen" : "person", who: s.k === "s" ? s.n || "screen" : s.u, role: s.k === "s" ? "screen" : s.r });
}
