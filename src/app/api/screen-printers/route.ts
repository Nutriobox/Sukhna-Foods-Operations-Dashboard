/**
 * A screen's sticker printers: what the printer popup of FG / Secondary shows, and their names (owner 2026-12-24).
 *
 *   GET ?device=<screen id>   -> { ok, choose, online, device_id, screen, printers: [{ serial, name, model, why }] }
 *   GET ?ref=DASH-FG-n        -> the same for the screen that challan's stickers went to (reprint from a plain browser)
 *   GET ?all=1                -> { ok, screens: { <screen id>: [{ key, serial, model, name, custom, connected, can_name }] } }
 *   POST { action:"name", device_id, key, name } -> { ok }     name one printer of one screen; "" = no name
 *
 * choose = false: that screen's app cannot send to one named printer, so the page asks nothing and prints as before.
 * Only printers connected to that screen are listed. Nothing here prints or touches PACT, the robots or WIP.
 */
import { requireAdmin } from "@/lib/dashboard-auth";
import { DEVICES, ONLINE_S, REQUESTS, deviceIdOf } from "@/lib/print-devices";
import { canChoose, isStickerRef, labelName, screenPrinters, setLabel } from "@/lib/printer-calibrate";
import { readLabels, saveLabels } from "@/lib/printer-choice";
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
type Dev = { id: string; name: string; kind: string; app_version: string | null; last_seen: string | null; printers: unknown };

async function screens(filter = ""): Promise<Dev[] | null> {
  const r = await sb(`${DEVICES}?select=id,name,kind,app_version,last_seen,printers&active=eq.true${filter}&order=name.asc`);
  return r.ok ? ((await r.json()) as Dev[]) : null;
}
/** The screen a challan's stickers went to last, else the one it was submitted from; "" = none known. */
async function screenOfRef(ref: string): Promise<string> {
  const one = async (path: string) => { const r = await sb(path); return r.ok ? ((await r.json()) as { device_id: string | null }[])[0]?.device_id || "" : ""; };
  return (await one(`${REQUESTS}?select=device_id&ref=eq.${ref}&status=neq.cancelled&order=id.desc&limit=1`))
    || (/^DASH-FG-/.test(ref) ? await one(`fg_print_jobs?select=device_id&ref=eq.${ref}&limit=1`) : "");
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const q = new URL(req.url).searchParams;
  try {
    const labels = (await readLabels()) || {};
    if (q.get("all")) {
      const list = await screens();
      if (!list) return json({ ok: false, error: "unavailable" });
      return json({ ok: true, screens: Object.fromEntries(list.map((d) => [d.id, screenPrinters(d, labels)])) });
    }
    let id = deviceIdOf(q.get("device"));
    const ref = String(q.get("ref") || "");
    if (!id && isStickerRef(ref)) id = deviceIdOf(await screenOfRef(ref));
    if (id === "bad") return json({ ok: false, error: "bad_input" }, 400);
    if (!id) return json({ ok: true, choose: false, printers: [] });   // no screen known: as before
    const list = await screens(`&id=eq.${id}`);
    if (!list) return json({ ok: false, error: "unavailable" });
    const d = list[0];
    if (!d || !canChoose(d)) return json({ ok: true, choose: false, printers: [] });
    return json({ ok: true, choose: true, device_id: d.id, screen: d.name,
      online: !!d.last_seen && Date.now() - Date.parse(d.last_seen) < ONLINE_S * 1000,
      printers: screenPrinters(d, labels).filter((p) => p.connected).map((p) => ({ serial: p.serial, name: p.name, model: p.model, why: p.why })) });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let b: Record<string, unknown>;
  try { b = (await req.json()) as Record<string, unknown>; } catch { return json({ ok: false, error: "bad_json" }, 400); }
  try {
    const g = await requireAdmin(req);
    if (g.ok === false) return json({ ok: false, error: g.error }, g.status);
    const id = deviceIdOf(b.device_id), key = String(b.key || ""), name = labelName(b.name);
    if (b.action !== "name" || !id || id === "bad" || !key) return json({ ok: false, error: "bad_input" }, 400);
    const list = await screens(`&id=eq.${id}`);
    if (!list) return json({ ok: false, error: "unavailable" });
    const labels = await readLabels();
    if (!labels) return json({ ok: false, error: "unavailable" });   // never saved over names that could not be read
    const p = list[0] ? screenPrinters(list[0], labels).find((x) => x.key === key) : null;
    if (!p) return json({ ok: false, error: "not_connected_now" }, 409);
    if (!p.can_name) return json({ ok: false, error: "same_printers" }, 409);
    return json((await saveLabels(setLabel(labels, id, key, name))) ? { ok: true } : { ok: false, error: "not_stored" });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
