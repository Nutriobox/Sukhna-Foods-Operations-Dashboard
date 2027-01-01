/**
 * Print devices: our own app on every screen / laptop (owner 2026-12-18, phase 1). See src/lib/print-devices.ts.
 * Tables: sql/print_devices.sql. Files: private Storage bucket fg-robot, under _print/jobs/<device_id>/.
 * Nothing here touches PACT or posts anything.
 *
 * Admin (dashboard sign-in):
 *   POST { action:"code", name }            -> { ok, code, expires_at }   one-time 6-digit pairing code, 15 min
 *   POST { action:"remove", device_id }     -> { ok }                      device can no longer get jobs
 * The app (no key; the code is the proof):
 *   POST { action:"pair", code, kind, app_version } -> { ok, device_id, name, token }  (the token is shown only here)
 * The app (header x-device-token):
 *   GET  ?me=1                               -> { ok, device: { id, name, kind } }
 *   POST { action:"heartbeat", printers, app_version } -> { ok }
 *   GET  ?jobs=1                             -> { ok, jobs: [{ id, kind, ref, size, copies, bytes, url }] }  (own jobs only)
 *   POST { action:"result", id, ok, error }  -> { ok }                      printed | failed
 * Anyone with the page:
 *   GET  ?devices=1                          -> { ok, devices: [{ id, name, kind, online, last_seen, printers }] }
 *   GET  ?app=windows                        -> { ok, version, file, size, sha256, urls }  the app in parts (storage
 *                                               takes at most 50 MB a file); the Devices window joins and checks them
 */
import { requireAdmin } from "@/lib/dashboard-auth";
import {
  CODE_MINUTES, CODES, DEVICES, ONLINE_S, REQUESTS, cleanPrinters, codeUsable, deviceIdOf, deviceNameOf, hashToken,
  jobsToSend, newCode, newToken,
} from "@/lib/print-devices";
import { USE_FILE, canChoose, choiceFits, cleanUse, isStickerRef, printerForJob, printerInPath, screenTells, type Choice, type Use } from "@/lib/printer-calibrate";
import { readChoice } from "@/lib/printer-choice";
import { doubleLabels, doubleOn, doubledPath, isSpCartonSticker } from "@/lib/sp-sticker-double";
import { isSingle } from "@/lib/sp-one-sample-server";
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
import { heldIdOf as fgSampleHeldId, inScope as fgSampleInScope } from "@/lib/fg-sample-check";
import { firstJob as fgSampleFirst, holdForSample, txOn as fgSampleTxOn, type SJob } from "@/lib/fg-sample-check-server";

export const dynamic = "force-dynamic";
const BUCKET = "fg-robot";

type Device = { id: string; name: string; kind: string; active: boolean; last_seen: string | null; printers: unknown; app_version: string | null };
type Job = { id: number; device_id: string; kind: string; ref: string | null; size: string; file_path: string; bytes: number | null; copies: number; status: string; updated_at: string; attempts: number; created_at: string; note?: string | null; entry_id?: number | null };

async function rows<T>(path: string): Promise<T[] | null> {
  const r = await sb(path);
  if (!r.ok) return null;
  return (await r.json()) as T[];
}
async function deviceOf(req: Request): Promise<Device | null> {
  const t = (req.headers.get("x-device-token") || "").trim();
  if (t.length < 32) return null;
  const [d] = (await rows<Device>(`${DEVICES}?select=id,name,kind,active,last_seen,printers,app_version&token_hash=eq.${hashToken(t)}`)) || [];
  return d && d.active ? d : null;
}
/* Owner 2026-12-24 (printer popup): the printer chosen for a sticker decides which screen prints it and on which printer. */
/** null = nothing chosen; undefined = could not be read now. */
async function choiceFor(j: Job): Promise<Choice | null | undefined> {
  if (!isStickerRef(j.ref)) return null;
  const c = await readChoice(String(j.ref));
  return c === undefined ? undefined : c && choiceFits(c, j) ? c : null;
}
/** Moves a job still waiting to the screen whose printer was chosen; true when this call moved it. */
async function moveJob(j: Job, to: string): Promise<boolean> {
  const r = await sb(`${REQUESTS}?id=eq.${j.id}&device_id=eq.${j.device_id}&status=eq.queued`, { method: "PATCH",
    headers: { Prefer: "return=representation" }, body: JSON.stringify({ device_id: to, updated_at: new Date().toISOString() }) });
  return r.ok && ((await r.json()) as unknown[]).length > 0;
}
async function signedUrl(path: string): Promise<string | null> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${path}`, {
    method: "POST", headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ expiresIn: 600 }), cache: "no-store",
  });
  if (!r.ok) return null;
  const j = (await r.json()) as { signedURL?: string };
  return j.signedURL ? `${SUPABASE_URL}/storage/v1${j.signedURL}` : null;
}

/** Secondary: two identical stickers per carton (owner 2026-12-28). The link of a copy of the job in which every
 *  sticker prints twice; null = not readable this time (asked again, never printed single on a guess);
 *  "" = this job is not doubled (sent as it is). */
async function doubledUrl(j: Job): Promise<string | null> {
  if (!doubleOn(process.env.SP_STICKER_DOUBLE) || !isSpCartonSticker(j)) return "";
  // owner 1 Jan 2027: the one-time test carton's sticker prints once (src/lib/sp-one-sample.ts); not readable = asked again
  if (/^DASH-SP-\d{1,9}$/.test(String(j.ref || ""))) { const one = await isSingle(String(j.ref)); if (one === undefined) return null; if (one) return ""; }
  const h = { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` };
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${j.file_path}`, { headers: h, cache: "no-store" });
  if (!r.ok) return null;
  const d = doubleLabels(new Uint8Array(await r.arrayBuffer()));
  if (!d) return "";
  const path = doubledPath(j.file_path);
  const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST",
    headers: { ...h, "content-type": "application/octet-stream", "x-upsert": "true" }, body: d.out as unknown as BodyInit });
  if (!up.ok) return null;
  return signedUrl(path);
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get("app") === "windows") {
      const m = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/_apps/windows.json?t=${Date.now()}`, {
        headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` }, cache: "no-store" });
      if (!m.ok) return json({ ok: false, error: "no_app" }, 404);
      const meta = (await m.json()) as { version: string; file: string; size: number; sha256: string; parts: string[] };
      const urls = [];
      for (const p of meta.parts || []) {
        if (!/^_apps\/[\w.-]+$/.test(p)) return json({ ok: false, error: "no_app" }, 404);
        const u = await signedUrl(p);
        if (!u) return json({ ok: false, error: "no_app" }, 404);
        urls.push(u);
      }
      return json({ ok: true, version: meta.version, file: meta.file, size: meta.size, sha256: meta.sha256, urls });
    }
    if (sp.get("devices")) {
      const list = await rows<Device>(`${DEVICES}?select=id,name,kind,active,last_seen,printers,app_version&active=eq.true&order=name.asc`);
      if (!list) return json({ ok: true, enabled: false, devices: [], why: "run sql/print_devices.sql" });
      const now = Date.now();
      return json({ ok: true, enabled: true, devices: list.map((d) => ({
        id: d.id, name: d.name, kind: d.kind, last_seen: d.last_seen, app_version: d.app_version, printers: d.printers,
        online: !!d.last_seen && now - Date.parse(d.last_seen) < ONLINE_S * 1000,
      })) });
    }
    const dev = await deviceOf(req);
    if (!dev) return json({ ok: false, error: "not_paired" }, 401);
    if (sp.get("me")) return json({ ok: true, device: { id: dev.id, name: dev.name, kind: dev.kind } });
    if (sp.get("jobs")) {
      const mine = (await rows<Job>(`${REQUESTS}?select=*&device_id=eq.${dev.id}&status=in.(queued,sending)&order=id.asc&limit=20`)) || [];
      const out = [];
      const now = new Date().toISOString();
      const send = jobsToSend(mine, Date.now());
      if (canChoose(dev)) {
        // Secondary stickers are queued for the Secondary screen; one chosen for a printer here comes here
        const others = (await rows<Job>(`${REQUESTS}?select=*&device_id=neq.${dev.id}&status=eq.queued&or=(ref.like.DASH-SP-*,ref.like.SSP-*)&order=id.asc&limit=10`)) || [];
        for (const o of others) {
          const c = await choiceFor(o);
          if (c && c.device_id === dev.id && (await moveJob(o, dev.id))) send.push({ ...o, device_id: dev.id });
        }
      }
      // Owner 2026-12-24 (several identical label printers on one screen): only for a screen whose app tells each
      // printer's own serial, a job also says which printer it is for. Every other screen: exactly as before.
      let use: Use | null = {};
      if (send.length && screenTells(dev.printers)) {
        const u = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${USE_FILE}?t=${Date.now()}`, {
          headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` }, cache: "no-store" });
        use = u.ok ? cleanUse(await u.json()) : u.status === 404 || /not.?found/i.test(await u.text()) ? {} : null;
        if (!use) return json({ ok: true, jobs: [] });   // not readable this time: the app asks again in 5 s
      }
      for (const j of send) {
        // owner 2026-12-30 (FG sample stickers): a sample / full print of a held FG job uses the printer chosen for the job
        const hid = fgSampleHeldId(j.note);
        const [orig] = hid ? (await rows<Job>(`${REQUESTS}?select=created_at&id=eq.${hid}`)) || [] : [];
        const choice = await choiceFor(orig ? { ...j, created_at: orig.created_at } : j);
        if (choice === undefined) continue;   // not readable this time: asked again, never printed on a guess
        if (choice && choice.device_id !== dev.id) { await moveJob(j, choice.device_id); continue; }
        // owner 2026-12-30: an FG challan submitted with Sample stickers ON prints 2 samples of its new receipt first;
        // the whole job prints after approval (src/lib/fg-sample-check.ts). OFF / no record = exactly as before.
        if (fgSampleInScope(j)) {
          const on = await fgSampleTxOn(String(j.ref));
          const first = on ? await fgSampleFirst(j) : false;   // a reprint of the challan prints as it is
          if (on === undefined || first === undefined) continue;   // not readable now: asked again in 5 s, never printed on a guess
          if (on && first) { await holdForSample(j as unknown as SJob); continue; }
        }
        const twice = await doubledUrl(j);
        if (twice === null) continue;   // not readable this time: asked again in 5 s
        const url = twice || (await signedUrl(j.file_path));
        if (!url) continue;
        await sb(`${REQUESTS}?id=eq.${j.id}&device_id=eq.${dev.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ status: "sending", attempts: j.attempts + 1, updated_at: now }) });
        const printer = (canChoose(dev) && printerInPath(j.file_path)) || (choice ? choice.serial : screenTells(dev.printers) ? printerForJob(j, use) : "");
        out.push({ id: j.id, kind: j.kind, ref: j.ref, size: j.size, copies: j.copies, bytes: j.bytes, url, ...(printer ? { printer } : {}) });
      }
      return json({ ok: true, jobs: out });
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const now = new Date().toISOString();
  try {
    if (body.action === "code") {
      const g = await requireAdmin(req);
      if (g.ok === false) return json({ ok: false, error: g.error }, g.status);
      const name = deviceNameOf(body.name);
      if (!name) return json({ ok: false, error: "bad_name" }, 400);
      const code = newCode(), expires_at = new Date(Date.now() + CODE_MINUTES * 60000).toISOString();
      const r = await sb(CODES, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ code, name, expires_at }) });
      return r.ok ? json({ ok: true, code, name, expires_at }) : json({ ok: false, error: "no_table" });
    }
    if (body.action === "remove") {
      const g = await requireAdmin(req);
      if (g.ok === false) return json({ ok: false, error: g.error }, g.status);
      const id = deviceIdOf(body.device_id);
      if (!id || id === "bad") return json({ ok: false, error: "bad_input" }, 400);
      const r = await sb(`${DEVICES}?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ active: false }) });
      return json({ ok: r.ok });
    }
    if (body.action === "pair") {
      const code = String(body.code || "").trim();
      if (!/^\d{6}$/.test(code)) return json({ ok: false, error: "bad_code" }, 400);
      const [c] = (await rows<{ code: string; name: string; expires_at: string; used_at: string | null }>(`${CODES}?select=*&code=eq.${code}`)) || [];
      if (!codeUsable(c, Date.now())) return json({ ok: false, error: "code_not_valid" }, 400);
      // the code is used up first (only if still unused), so two apps can never pair with one code
      const u = await sb(`${CODES}?code=eq.${code}&used_at=is.null`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ used_at: now }) });
      if (!u.ok || !((await u.json()) as unknown[]).length) return json({ ok: false, error: "code_not_valid" }, 400);
      const token = newToken();
      const kind = body.kind === "android" ? "android" : "windows";
      const ins = await sb(DEVICES, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({
        name: c.name, kind, token_hash: hashToken(token), app_version: String(body.app_version || "").slice(0, 40) || null, last_seen: now,
      }) });
      if (!ins.ok) return json({ ok: false, error: "unavailable" });
      const [d] = (await ins.json()) as { id: string; name: string }[];
      return json({ ok: true, device_id: d.id, name: d.name, token });
    }
    const dev = await deviceOf(req);
    if (!dev) return json({ ok: false, error: "not_paired" }, 401);
    if (body.action === "heartbeat") {
      const r = await sb(`${DEVICES}?id=eq.${dev.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
        printers: cleanPrinters(body.printers), app_version: String(body.app_version || "").slice(0, 40) || dev.app_version, last_seen: now,
      }) });
      return json({ ok: r.ok, name: dev.name });
    }
    if (body.action === "result") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "bad_input" }, 400);
      const ok = body.ok === true;
      const r = await sb(`${REQUESTS}?id=eq.${id}&device_id=eq.${dev.id}&status=in.(queued,sending)`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify(ok ? { status: "printed", note: null, printed_at: now, updated_at: now }
          : { status: "failed", note: String(body.error || "print failed").slice(0, 300), updated_at: now }),
      });
      return json({ ok: r.ok });
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
