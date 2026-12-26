/**
 * POST /api/production-auth/screen   body: { code }
 *
 * A registered factory screen gets its pass. An admin makes a one-time 6-digit code for ONE device that is already
 * on the Devices list (print_devices); someone types it once on that screen. The pass is tied to that device id,
 * lasts a year and renews itself; "Cancel pass" on the admin page or "Remove" of the device ends it.
 * A wrong code counts against every code that is still open, so guessing closes them (five tries).
 */
import { PASSES, SCREEN_CODES, SCREEN_CODE_MINUTES, authSecret, codeLive, codeShape, screenCodeHash } from "@/lib/production-auth";
import { SCREEN_S, setCookie, signSession, type Session } from "@/lib/production-gate";
import { logEvent, notReady, nowS, ready, rows } from "@/lib/production-server";
import { json, sb } from "@/lib/wip-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CodeRow = { id: number; code_hash: string; device_id: string; made_by: string; expires_at: string; attempts: number; used_at: string | null };
const bad = () => json({ ok: false, error: "code_not_valid", message: `This code is wrong, used or older than ${SCREEN_CODE_MINUTES} minutes. Ask an admin for a new one.` }, 400);

export async function POST(req: Request) {
  if (!ready()) return notReady();
  let body: { code?: unknown } = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const code = codeShape(body?.code);
  if (!code) return json({ ok: false, error: "bad_code", message: "Type the 6 digits." }, 400);

  const open = await rows<CodeRow>(`${SCREEN_CODES}?select=*&used_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}`);
  if (!open) return json({ ok: false, error: "unavailable", message: "Could not check the code. Try again." }, 503);
  const hash = screenCodeHash(authSecret(), code);
  const c = open.find((r) => r.code_hash === hash);
  if (!c || !codeLive(c, Date.now())) {
    for (const r of open) await sb(`${SCREEN_CODES}?id=eq.${r.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ attempts: r.attempts + 1 }) }).catch(() => undefined);
    return bad();
  }
  // used up first (only if still unused), so one code can never give two passes
  const u = await sb(`${SCREEN_CODES}?id=eq.${c.id}&used_at=is.null`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ used_at: new Date().toISOString() }) });
  if (!u.ok || !((await u.json()) as unknown[]).length) return bad();

  const [dev] = (await rows<{ id: string; name: string; active: boolean }>(`print_devices?select=id,name,active&id=eq.${c.device_id}`)) || [];
  if (!dev || !dev.active) return json({ ok: false, error: "no_screen", message: "That screen is not on the Devices list any more." }, 400);
  const ins = await sb(PASSES, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ device_id: dev.id, made_by: c.made_by, last_seen: new Date().toISOString() }) });
  if (!ins.ok) return json({ ok: false, error: "unavailable", message: "The pass could not be saved. Ask for a new code." }, 503);
  const [pass] = (await ins.json()) as { id: string }[];

  const now = nowS();
  const s: Session = { k: "s", u: dev.id, r: "operator", p: pass.id, n: String(dev.name || "").slice(0, 40), iat: now, chk: now, exp: now + SCREEN_S };
  await logEvent(req, "screen_pass", `screen ${dev.name}`, `code made by ${c.made_by}`);
  const res = json({ ok: true, screen: dev.name });
  res.headers.set("Set-Cookie", setCookie(await signSession(s, authSecret()), SCREEN_S));
  return res;
}
