/** POST /api/production-auth/logout -> the pt_session cookie of this browser is removed. A device MIS allowed is
 *  also taken off the allowed list, so the list on the admin page stays true. */
import { clearCookie, whoOf } from "@/lib/production-gate";
import { DEVICES } from "@/lib/production-auth";
import { logEvent, sessionOf } from "@/lib/production-server";
import { json, sb } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const s = await sessionOf(req).catch(() => null);
  if (s) await logEvent(req, "sign_out", whoOf(s));
  if (s && s.k === "d") {
    await sb(`${DEVICES}?id=eq.${encodeURIComponent(s.u)}&revoked_at=is.null`, { method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ revoked_at: new Date().toISOString(), revoked_by: "signed out on the device" }) }).catch(() => undefined);
  }
  const res = json({ ok: true });
  res.headers.set("Set-Cookie", clearCookie());
  return res;
}
