import { adminOf, approved, deviceCookie, deviceOf, deviceToken, devices, hashOf, newKey, ownPage, type Device } from "@/lib/billLibraryAccess";

/**
 * Devices of the Online Bill Library (src/lib/billLibraryAccess.ts).
 *   GET                              -> { ok, state: approved | pending | none, name, code, admin, devices? (admins only) }
 *   POST { action: "request", name } -> this phone or PC asks to be approved
 *   POST { action: "approve" | "remove", id }  -> admins only
 */
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200, cookie = "") => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...(cookie ? { "set-cookie": cookie } : {}) } });
const UUID = /^[0-9a-f-]{36}$/;
const show = (d: Device) => ({ id: d.id, name: d.name, code: d.code, agent: d.agent, requested: d.requested_at, approved: d.approved_at, by: d.approved_by, seen: d.last_seen });

export async function GET(req: Request) {
  try {
    const [admin, d] = await Promise.all([adminOf(req), deviceOf(req)]);
    const live = d && !d.removed_at ? d : null;
    const list = admin ? await devices("removed_at=is.null&select=*&order=approved_at.desc.nullsfirst,requested_at.desc&limit=200") : undefined;
    // The cookie is renewed here, so a device in use never runs out.
    return json({ ok: true, state: !live ? "none" : approved(live) ? "approved" : "pending", name: live?.name, code: live?.code, admin, devices: list?.map(show) }, 200, live ? deviceCookie(deviceToken(req)) : "");
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e).slice(0, 200) }, 502); }
}

export async function POST(req: Request) {
  if (!ownPage(req)) return json({ ok: false, error: "bad request" }, 403);
  const b = await req.json().catch(() => null), now = new Date();
  try {
    if (b?.action === "request") {
      const name = String(b.name || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (name.length < 2) return json({ ok: false, error: "Enter your name." }, 400);
      const old = await deviceOf(req);
      if (old && !old.removed_at) return json({ ok: true });   // already asked
      const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().slice(0, 60);
      const waiting = await devices(`approved_at=is.null&removed_at=is.null&requested_at=gt.${new Date(+now - 86400000).toISOString()}&select=*`) as (Device & { ip?: string })[];
      if (waiting.length >= 60 || waiting.filter((x) => x.ip === ip).length >= 25) return json({ ok: false, error: "Too many devices are waiting. Ask the admin to approve or remove some first." }, 429);
      const k = newKey();
      await devices("select=id", { method: "POST", body: JSON.stringify({ token_hash: hashOf(k.token), name, code: k.code, agent: (req.headers.get("user-agent") || "").slice(0, 200), ip }) });
      return json({ ok: true }, 200, deviceCookie(k.token));
    }
    const admin = await adminOf(req);
    if (!admin) return json({ ok: false, error: "Only an admin can do this." }, 403);
    if ((b?.action !== "approve" && b?.action !== "remove") || !UUID.test(String(b.id))) return json({ ok: false, error: "bad request" }, 400);
    const at = now.toISOString();
    const done = await devices(`id=eq.${b.id}&removed_at=is.null&select=*`, { method: "PATCH", body: JSON.stringify(b.action === "approve" ? { approved_at: at, approved_by: admin } : { removed_at: at, removed_by: admin }) });
    return done.length ? json({ ok: true }) : json({ ok: false, error: "This device is not on the list any more." }, 404);
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e).slice(0, 200) }, 502); }
}
