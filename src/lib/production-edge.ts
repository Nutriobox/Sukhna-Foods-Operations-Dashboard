/**
 * Sukhna Production Tracking gate, the part that runs in the middleware (see production-gate.ts for the rules).
 *
 * productionGate() answers null = "not mine, or allowed with nothing to add": the middleware carries on exactly as
 * before. With PRODUCTION_AUTH_MODE unset (off) it returns null on its first line, before anything else is looked at.
 *
 * Safety choices (owner: protect the live factory screens first):
 *   - the lists are checked again every 10 minutes per browser; if the database cannot be reached then, a pass that
 *     was good at its last check stays good (a screen is never stopped by a network fault);
 *   - anything unexpected in here lets the request through and writes the error to the server log.
 */
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import {
  COOKIE, LOGIN_PAGE, MAX_BODY, RECHECK_S, SCREEN_S, clearCookie, cookieIn, decide, deviceHint, enforced, modeOf,
  needsBody, normPath, pickSecret, readSession, roleOf, scopeOf, setCookie, signSession, type Mode, type Session, type Verdict,
} from "./production-gate";

const env = () => ({
  mode: process.env.PRODUCTION_AUTH_MODE,
  secret: pickSecret(process.env.PRODUCTION_AUTH_SECRET, process.env.DASHBOARD_TOOLS_SECRET),
  url: (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, ""),
  key: process.env.SUPABASE_SERVICE_KEY || "",
  agentKey: (process.env.FG_PRINT_AGENT_KEY || "").trim(),
});

async function rest(e: ReturnType<typeof env>, path: string, init: RequestInit = {}): Promise<Response | null> {
  if (!e.url || !e.key) return null;
  try {
    return await fetch(`${e.url}/rest/v1/${path}`, {
      ...init, cache: "no-store", signal: AbortSignal.timeout(2500),
      headers: { apikey: e.key, Authorization: `Bearer ${e.key}`, "Content-Type": "application/json", Accept: "application/json", ...(init.headers || {}) },
    });
  } catch {
    return null;
  }
}

type Checked = { session: Session | null; cookie?: string };   // cookie = a Set-Cookie value to send back

/** A pass older than RECHECK_S is looked up again: person still on the list / screen pass not cancelled. */
async function recheck(s: Session, e: ReturnType<typeof env>, nowS: number, event: NextFetchEvent): Promise<Checked> {
  if (nowS - s.chk < RECHECK_S) return { session: s };
  if (s.k === "e") {
    const r = await rest(e, `production_people?select=role,is_active&email=eq.${encodeURIComponent(s.u)}`);
    if (!r || !r.ok) return { session: s };                     // not readable now: stays as it was, asked again next time
    const [p] = (await r.json()) as { role: string; is_active: boolean }[];
    const role = p && p.is_active ? roleOf(p.role) : null;
    if (!role) return { session: null, cookie: clearCookie() };
    const next: Session = { ...s, r: role, chk: nowS };
    return { session: next, cookie: setCookie(await signSession(next, e.secret), next.exp - nowS) };
  }
  const [a, b] = await Promise.all([
    rest(e, `production_screen_passes?select=revoked_at&id=eq.${encodeURIComponent(s.p || "")}`),
    rest(e, `print_devices?select=active,name&id=eq.${encodeURIComponent(s.u)}`),
  ]);
  if (!a || !a.ok || !b || !b.ok) return { session: s };
  const [pass] = (await a.json()) as { revoked_at: string | null }[];
  const [dev] = (await b.json()) as { active: boolean; name: string }[];
  if (!pass || pass.revoked_at || !dev || !dev.active) return { session: null, cookie: clearCookie() };
  const next: Session = { ...s, n: String(dev.name || s.n || "").slice(0, 40), chk: nowS, exp: nowS + SCREEN_S };
  event.waitUntil(rest(e, `production_screen_passes?id=eq.${encodeURIComponent(s.p || "")}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ last_seen: new Date(nowS * 1000).toISOString() }),
  }).then(() => undefined));
  return { session: next, cookie: setCookie(await signSession(next, e.secret), SCREEN_S) };
}

// one line per caller + request kind every 10 minutes, so a page that asks every 5 seconds does not fill the log
// (two screens behind the same factory address are told apart by the screen id of their page and by their app)
const seen = new Map<string, number>();
function logOnce(e: ReturnType<typeof env>, event: NextFetchEvent, row: Record<string, string>) {
  const k = [row.event, row.reason, row.path, row.method, row.action, row.who, row.ip, row.device, row.agent].join("|");
  const now = Date.now();
  if (now - (seen.get(k) || 0) < 10 * 60 * 1000) return;
  if (seen.size > 500) seen.clear();
  seen.set(k, now);
  event.waitUntil(rest(e, "production_access_log", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(row) }).then(() => undefined));
}

async function actionOf(req: NextRequest): Promise<string | undefined> {
  const len = Number(req.headers.get("content-length") || "0");
  if (!Number.isFinite(len) || len > MAX_BODY) return undefined;
  try {
    const b = (await req.clone().json()) as Record<string, unknown> | null;
    const a = b && typeof b === "object" ? (b.action ?? b.cmd) : "";
    return typeof a === "string" ? a.slice(0, 40) : "";
  } catch {
    return "";   // not JSON: the route refuses it itself; no action name applies
  }
}

function refuse(req: NextRequest, v: Exclude<Verdict, { scope: "none" }>): NextResponse {
  if (v.scope === "page") {
    const to = req.nextUrl.clone();
    to.pathname = LOGIN_PAGE;
    to.search = `?next=${encodeURIComponent(req.nextUrl.pathname + req.nextUrl.search)}`;
    return NextResponse.redirect(to);
  }
  return v.status === 401
    ? NextResponse.json({ ok: false, error: "sign_in", message: "Sign in to use Sukhna Production Tracking." }, { status: 401 })
    : NextResponse.json({ ok: false, error: "not_allowed", message: "Your sign-in does not allow this action. Ask an admin." }, { status: 403 });
}

export async function productionGate(req: NextRequest, event: NextFetchEvent): Promise<NextResponse | null> {
  if (!process.env.PRODUCTION_AUTH_MODE) return null;            // off: nothing below is run
  let mode: Mode = "off";
  try {
    const e = env();
    mode = modeOf(e.mode, e.secret);
    if (mode === "off") return null;
    const path = req.nextUrl.pathname, method = req.method;
    if (scopeOf(path, method) === "none") return null;           // every other page and API: untouched

    const nowS = Math.floor(Date.now() / 1000);
    const raw = cookieIn(req.headers.get("cookie"));
    const first = await readSession(raw, e.secret, nowS);
    const checked: Checked = first ? await recheck(first, e, nowS, event) : { session: null, ...(raw ? { cookie: clearCookie() } : {}) };

    const key = (req.headers.get("x-print-agent-key") || "").trim();
    const agentKeyOk = e.agentKey.length >= 16 && key === e.agentKey;
    const deviceToken = (req.headers.get("x-device-token") || "").trim().length >= 32;
    const action = !agentKeyOk && needsBody(path, method) ? await actionOf(req) : null;

    const v = decide({ path, method, query: req.nextUrl.searchParams, action, session: checked.session, agentKeyOk, deviceToken });
    if (v.scope === "none") return null;
    if (v.allow) {
      if (!checked.cookie) return null;
      const res = NextResponse.next();
      res.headers.append("Set-Cookie", checked.cookie);
      return res;
    }
    const block = enforced(mode, v);
    const s = checked.session;
    logOnce(e, event, {
      mode, event: block ? "blocked" : "would_block", reason: v.reason, path: normPath(path), method,
      action: action || "", who: s ? (s.k === "s" ? `screen ${s.n || s.u}` : s.u) : "",
      ip: (req.ip || (req.headers.get("x-forwarded-for") || "").split(",")[0] || "").trim().slice(0, 60),
      agent: (req.headers.get("user-agent") || "").slice(0, 160), device: deviceHint(req.nextUrl.search) || deviceHint(req.headers.get("referer")),
    });
    if (!block) return null;
    const res = refuse(req, v);
    if (checked.cookie) res.headers.append("Set-Cookie", checked.cookie);
    return res;
  } catch (err) {
    console.error(`[production-gate] error in mode ${mode}, request let through:`, err);
    return null;
  }
}

export { COOKIE };
