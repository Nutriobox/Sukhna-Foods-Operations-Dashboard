/**
 * GET /api/production-auth/me -> { ok, mode, signed_in, kind: "person" | "screen" | "device", who, role }
 * What this browser holds right now. Used by the sign-in page; says nothing about anybody else.
 */
import { modeOf } from "@/lib/production-gate";
import { authSecret } from "@/lib/production-auth";
import { sessionOf } from "@/lib/production-server";
import { json } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const mode = modeOf(process.env.PRODUCTION_AUTH_MODE, authSecret());
  const s = await sessionOf(req).catch(() => null);
  if (!s) return json({ ok: true, mode, signed_in: false });
  if (s.k === "d") return json({ ok: true, mode, signed_in: true, kind: "device", who: s.n || "this device", role: s.r, until: new Date(s.exp * 1000).toISOString() });
  return json({ ok: true, mode, signed_in: true, kind: s.k === "s" ? "screen" : "person", who: s.k === "s" ? s.n || "screen" : s.u, role: s.k === "s" ? "screen" : s.r });
}
