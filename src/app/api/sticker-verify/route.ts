/**
 * Sticker verification (owner 2026-12-25): the supervisor checks a 2-sticker sample before the rest prints.
 * States and rules: src/lib/sticker-verify.ts. Never touches PACT, the robots' queues or the posting.
 *
 *   GET  ?recent=fg|sp                       -> { ok, pin, checks }   held jobs of the last 2 days for that page
 *   GET  ?settings=1                         -> { ok, pin, devices }  screens where verification is on
 *   POST { action:"approve",  id, by, pin }       -> the rest prints on the same screen and printer (once only)
 *   POST { action:"reject",   id, by, why, pin }  -> the rest does not print
 *   POST { action:"resample", id }                -> the same 2-sticker sample again (after a reject or a failed sample)
 *   POST { action:"printall", id, by, pin }       -> a job that could not be split prints as the robot made it
 *   POST { action:"switch", device_id, on, pin }  -> verification on / off for one screen
 * The supervisor PIN is the Vercel setting STICKER_VERIFY_PIN; when it is not set, no PIN is asked.
 */
import { cleanWho, cleanWhy, isOn, pinOk, setOn } from "@/lib/sticker-verify";
import { approve, checksRecent, printAll, putVerifySettings, reject, resample, verifySettings } from "@/lib/sticker-verify-server";
import { SERVICE_KEY, SUPABASE_URL, json } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
const PIN = () => process.env.STICKER_VERIFY_PIN || "";

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const sp = new URL(req.url).searchParams;
  try {
    const kind = sp.get("recent");
    if (kind === "fg" || kind === "sp") return json({ ok: true, pin: !!PIN(), checks: await checksRecent(kind) });
    if (sp.get("settings")) {
      const s = await verifySettings();
      if (s === undefined) return json({ ok: false, error: "unavailable" });
      const d = (s as { devices?: Record<string, boolean> }).devices || {};
      return json({ ok: true, pin: !!PIN(), devices: Object.fromEntries(Object.keys(d).filter((k) => isOn(s, k)).map((k) => [k, true])) });
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  try {
    const id = Number(b.id), by = cleanWho(b.by) || "supervisor";
    const needPin = b.action === "approve" || b.action === "reject" || b.action === "printall" || b.action === "switch";
    if (needPin && !pinOk(b.pin, PIN())) return json({ ok: false, error: "bad_pin" }, 403);
    if (b.action === "switch") {
      const dev = String(b.device_id || "").toLowerCase();
      if (!/^[0-9a-f-]{36}$/.test(dev)) return json({ ok: false, error: "bad_input" }, 400);
      const s = await verifySettings();
      if (s === undefined) return json({ ok: false, error: "unavailable" });
      const next = setOn(s, dev, b.on === true);
      return json({ ok: await putVerifySettings(next), on: isOn(next, dev) });
    }
    if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "bad_input" }, 400);
    const r = b.action === "approve" ? await approve(id, by)
      : b.action === "reject" ? await reject(id, by, cleanWhy(b.why))
      : b.action === "resample" ? await resample(id)
      : b.action === "printall" ? await printAll(id, by)
      : null;
    if (!r) return json({ ok: false, error: "bad_input" }, 400);
    return json(r, r.ok === true ? 200 : r.error === "not_found" ? 404 : 409);
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
