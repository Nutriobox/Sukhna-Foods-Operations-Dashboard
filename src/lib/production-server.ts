/**
 * Sukhna Production Tracking sign-in: what the /api/production-auth routes share (Node runtime).
 * Tables: sql/production_auth.sql. Nothing here touches PACT, printing or any WIP / FG / Secondary table.
 */
import { cookieIn, readSession, roleOf, secretOk, type Role, type Session } from "@/lib/production-gate";
import { LOG, PEOPLE, authSecret } from "@/lib/production-auth";
import { SERVICE_KEY, SUPABASE_URL, sb } from "@/lib/wip-entries";

export const ready = () => !!SUPABASE_URL && !!SERVICE_KEY && secretOk(authSecret());
export const notReady = () =>
  Response.json({ ok: false, error: "not_set_up", message: "Sign-in is not set up on the server yet." }, { status: 503 });
export const nowS = () => Math.floor(Date.now() / 1000);

export async function rows<T>(path: string): Promise<T[] | null> {
  try {
    const r = await sb(path);
    return r.ok ? ((await r.json()) as T[]) : null;
  } catch {
    return null;
  }
}

/** The valid cookie of this request, or null. (The middleware keeps it fresh; routes that matter look again.) */
export const sessionOf = (req: Request): Promise<Session | null> =>
  readSession(cookieIn(req.headers.get("cookie")), authSecret(), nowS());

export type Person = { email: string; name: string | null; role: Role; is_active: boolean; last_login_at: string | null; added_by: string | null; created_at: string };
/** The person on the list right now (not what the cookie says), or null. undefined = the list could not be read. */
export async function personNow(email: string): Promise<Person | null | undefined> {
  const list = await rows<Person>(`${PEOPLE}?select=*&email=eq.${encodeURIComponent(email)}`);
  if (!list) return undefined;
  const p = list[0];
  return p && p.is_active && roleOf(p.role) ? p : null;
}

/** For the admin page: a signed-in person who is an active admin on the list at this moment. */
export async function adminOf(req: Request): Promise<{ ok: true; email: string } | { ok: false; res: Response }> {
  const s = await sessionOf(req);
  if (!s || s.k !== "e") return { ok: false, res: Response.json({ ok: false, error: "sign_in", message: "Sign in with an admin email." }, { status: 401 }) };
  const p = await personNow(s.u);
  if (p === undefined) return { ok: false, res: Response.json({ ok: false, error: "unavailable", message: "The list could not be read. Try again." }, { status: 503 }) };
  if (!p || p.role !== "admin") return { ok: false, res: Response.json({ ok: false, error: "not_allowed", message: "Only an admin can open this." }, { status: 403 }) };
  return { ok: true, email: p.email };
}

export async function logEvent(req: Request, event: string, who: string, reason = ""): Promise<void> {
  try {
    await sb(LOG, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      event, reason: reason.slice(0, 200), who: who.slice(0, 200), path: new URL(req.url).pathname, method: req.method,
      ip: (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().slice(0, 60),
      agent: (req.headers.get("user-agent") || "").slice(0, 160),
    }) });
  } catch { /* the log never stops a sign-in */ }
}
