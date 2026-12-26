/**
 * Sukhna Production Tracking: the admin page's API. Always needs a signed-in admin (whatever the mode switch says);
 * the admin is read from the list again on every call.
 *
 *   GET  -> { ok, me, mode, people, screens: [{ id, name, kind, online, last_seen, passes }], log }
 *   POST { action:"person", email, name, role, is_active } -> add or change one person (never the last active admin away)
 *   POST { action:"screen_code", device_id }               -> { ok, code, name, expires_at }  one-time, 15 minutes
 *   POST { action:"cancel_pass", pass_id }                 -> that screen's pass stops within 10 minutes
 * Nothing here touches PACT, printing or the Devices list itself (print_devices is only read).
 */
import { LOG, PASSES, PEOPLE, SCREEN_CODES, SCREEN_CODE_MINUTES, authSecret, cleanName, emailOk, leavesNoAdmin, newCode, normEmail, screenCodeHash } from "@/lib/production-auth";
import { modeOf, roleOf } from "@/lib/production-gate";
import { adminOf, logEvent, notReady, ready, rows, type Person } from "@/lib/production-server";
import { ONLINE_S, deviceIdOf } from "@/lib/print-devices";
import { json, sb } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Dev = { id: string; name: string; kind: string; last_seen: string | null };
type Pass = { id: string; device_id: string; made_by: string; created_at: string; last_seen: string | null; revoked_at: string | null };

export async function GET(req: Request) {
  if (!ready()) return notReady();
  const a = await adminOf(req);
  if (a.ok === false) return a.res;
  const [people, devs, passes, log] = await Promise.all([
    rows<Person>(`${PEOPLE}?select=*&order=email.asc`),
    rows<Dev>(`print_devices?select=id,name,kind,last_seen&active=eq.true&order=name.asc`),
    rows<Pass>(`${PASSES}?select=*&revoked_at=is.null&order=created_at.desc`),
    rows<Record<string, unknown>>(`${LOG}?select=at,mode,event,reason,path,method,action,who,ip,agent,device&order=id.desc&limit=200`),
  ]);
  if (!people || !devs || !passes) return json({ ok: false, error: "unavailable", message: "The lists could not be read. Has sql/production_auth.sql been run?" }, 503);
  const now = Date.now();
  return json({
    ok: true, me: a.email, mode: modeOf(process.env.PRODUCTION_AUTH_MODE, authSecret()), people,
    screens: devs.map((d) => ({ id: d.id, name: d.name, kind: d.kind, last_seen: d.last_seen,
      online: !!d.last_seen && now - Date.parse(d.last_seen) < ONLINE_S * 1000, passes: passes.filter((p) => p.device_id === d.id) })),
    log: log || [],
  });
}

export async function POST(req: Request) {
  if (!ready()) return notReady();
  const a = await adminOf(req);
  if (a.ok === false) return a.res;
  let b: Record<string, unknown> = {};
  try { b = (await req.json()) as Record<string, unknown>; } catch { return json({ ok: false, error: "bad_json" }, 400); }

  if (b.action === "person") {
    const email = normEmail(b.email), role = roleOf(b.role), is_active = b.is_active !== false;
    if (!emailOk(email) || !role) return json({ ok: false, error: "bad_input", message: "Give an email and a role." }, 400);
    const people = await rows<Person>(`${PEOPLE}?select=email,role,is_active`);
    if (!people) return json({ ok: false, error: "unavailable" }, 503);
    if (leavesNoAdmin(people, { email, role, is_active })) return json({ ok: false, error: "last_admin", message: "This would leave no active admin. Make another admin first." }, 400);
    const r = await sb(`${PEOPLE}?on_conflict=email`, { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ email, name: cleanName(b.name) || null, role, is_active, ...(people.some((p) => p.email === email) ? {} : { added_by: a.email }) }) });
    if (r.ok) await logEvent(req, is_active ? "person_saved" : "removed", a.email, `${email} ${role}${is_active ? "" : " (off)"}`);
    return json({ ok: r.ok });
  }
  if (b.action === "screen_code") {
    const id = deviceIdOf(b.device_id);
    if (!id || id === "bad") return json({ ok: false, error: "bad_input" }, 400);
    const [dev] = (await rows<Dev>(`print_devices?select=id,name&active=eq.true&id=eq.${id}`)) || [];
    if (!dev) return json({ ok: false, error: "no_screen", message: "That screen is not on the Devices list." }, 400);
    const code = newCode(), expires_at = new Date(Date.now() + SCREEN_CODE_MINUTES * 60000).toISOString();
    const r = await sb(SCREEN_CODES, { method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ code_hash: screenCodeHash(authSecret(), code), device_id: dev.id, made_by: a.email, expires_at }) });
    if (!r.ok) return json({ ok: false, error: "unavailable" }, 503);
    await logEvent(req, "screen_code", a.email, `for ${dev.name}`);
    return json({ ok: true, code, name: dev.name, expires_at });
  }
  if (b.action === "cancel_pass") {
    const id = deviceIdOf(b.pass_id);
    if (!id || id === "bad") return json({ ok: false, error: "bad_input" }, 400);
    const r = await sb(`${PASSES}?id=eq.${id}&revoked_at=is.null`, { method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ revoked_at: new Date().toISOString(), revoked_by: a.email }) });
    if (r.ok) await logEvent(req, "pass_cancelled", a.email, id);
    return json({ ok: r.ok });
  }
  return json({ ok: false, error: "bad_input" }, 400);
}
