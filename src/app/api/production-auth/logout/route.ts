/** POST /api/production-auth/logout -> the pt_session cookie of this browser is removed. */
import { clearCookie } from "@/lib/production-gate";
import { logEvent, sessionOf } from "@/lib/production-server";
import { json } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const s = await sessionOf(req).catch(() => null);
  if (s) await logEvent(req, "sign_out", s.k === "s" ? `screen ${s.n || s.u}` : s.u);
  const res = json({ ok: true });
  res.headers.set("Set-Cookie", clearCookie());
  return res;
}
