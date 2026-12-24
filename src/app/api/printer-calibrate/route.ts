/**
 * "Calibrate Printer" of the FG and Secondary Packing pages (owner 2026-12-24): one sticker printer finds its label
 * length and gap again by itself. See src/lib/printer-calibrate.ts.
 *
 *   GET                                       -> { ok, printers: [{ serial, name, model, key, screen, can, why, told }], unnamed,
 *                                                  screens: [{ device_id, name, serials, big, small }] }
 *   GET  ?id=<n>                              -> { ok, status: waiting|done|failed, note }
 *   POST { action:"calibrate", serial, key }  -> { ok, id }    key = where the page saw it
 *   POST { action:"name", key, serial }       -> { ok }        which printer is plugged in there; "" = not known
 *   POST { action:"use", device_id, size, serial } -> { ok }   which printer of that screen prints big / small stickers; "" = none
 *
 * Only the screen of the chosen printer gets the command, as one job in its own print queue. No PACT, no robot, no WIP.
 */
import { requireAdmin } from "@/lib/dashboard-auth";
import { DEVICES, ONLINE_S, REQUESTS } from "@/lib/print-devices";
import {
  CALIBRATE_TSPL, NAMES_FILE, REF_PREFIX, SIZES, USE_FILE, WAIT_S, answerFor, calPrinters, calScreens, cleanNames, cleanUse, setName, setUse,
  labelFor, type Names, type Screen, type Use,
} from "@/lib/printer-calibrate";
import { readLabels } from "@/lib/printer-choice";
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
const BUCKET = "fg-robot";
const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });
type Row = { id: number; status: string; note: string | null; created_at: string };

/** A saved settings file; null = could not be read (never saved over then). A file that does not exist yet = {}. */
async function readFile(path: string): Promise<unknown | null> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: h(), cache: "no-store" });
  if (r.ok) return await r.json();
  const t = await r.text();
  return r.status === 404 || /not.?found/i.test(t) ? {} : null;
}
const saveFile = (path: string, doc: unknown) => fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST",
  headers: h({ "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }), body: JSON.stringify(doc) });
async function readNames(): Promise<Names | null> { const v = await readFile(NAMES_FILE); return v === null ? null : cleanNames(v); }
async function readUse(): Promise<Use | null> { const v = await readFile(USE_FILE); return v === null ? null : cleanUse(v); }
async function printersNow(names: Names): Promise<ReturnType<typeof calPrinters> | null> {
  const r = await sb(`${DEVICES}?select=id,name,kind,last_seen,printers&active=eq.true&order=name.asc`);
  return r.ok ? calPrinters((await r.json()) as Screen[], names, Date.now(), ONLINE_S) : null;
}
const withdraw = (id: number, note: string) => sb(`${REQUESTS}?id=eq.${id}&status=in.(queued,sending)`, {
  method: "PATCH", headers: { Prefer: "return=representation" },
  body: JSON.stringify({ status: "cancelled", note: note.slice(0, 300), updated_at: new Date().toISOString() }) });

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const q = new URL(req.url).searchParams.get("id");
    if (q === null) {
      const [names, use, labels] = await Promise.all([readNames(), readUse(), readLabels()]);
      const now = await printersNow(names || {});
      if (!now) return json({ ok: false, error: "unavailable" });
      // owner 2026-12-24: a printer the owner renamed on its screen is shown by that name here too
      for (const p of now.printers) {
        if (!p.key) continue;
        const given = labelFor(labels || {}, p.device_id, { name: p.name, connected: true, detail: p.key.split("|")[2] || (p.told ? "serial " + p.serial : "") }, []);
        if (given) p.name = given;
      }
      return json({ ok: true, ...now, screens: calScreens(now.printers, use || {}) });
    }
    const id = Number(q);
    if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "bad_input" }, 400);
    const find = `${REQUESTS}?select=id,status,note,created_at&id=eq.${id}&ref=like.${REF_PREFIX}*`;
    const read = async () => { const r = await sb(find); return r.ok ? ((await r.json()) as Row[])[0] || null : null; };
    const row = await read();
    if (!row) return json({ ok: false, error: "not_found" }, 404);
    let a = answerFor(row, Date.now());
    if (a.withdraw) {
      const w = await withdraw(id, a.note);
      // answered in the very same moment: the screen's own answer counts
      if (w.ok && !((await w.json()) as unknown[]).length) { const again = await read(); if (again) a = answerFor(again, Date.now()); }
    }
    return json({ ok: true, status: a.status, note: a.note });
  } catch { return json({ ok: false, error: "unavailable" }); }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let b: Record<string, unknown>;
  try { b = (await req.json()) as Record<string, unknown>; } catch { return json({ ok: false, error: "bad_json" }, 400); }
  try {
    const names = await readNames(), now = await printersNow(names || {});
    if (!now) return json({ ok: false, error: "unavailable" });
    const key = String(b?.key || ""), serial = String(b?.serial || "");

    if (b.action === "name") {
      const g = await requireAdmin(req);
      if (g.ok === false) return json({ ok: false, error: g.error }, g.status);
      if (now.printers.some((p) => p.key === key && p.told)) return json({ ok: false, error: "not_connected_now" }, 409);   // the printer itself said who it is
      const there = serial ? now.unnamed.some((u) => u.key === key && u.fits.includes(serial)) : now.printers.some((p) => p.key && p.key === key);
      if (!there) return json({ ok: false, error: "not_connected_now" }, 409);
      if (!names) return json({ ok: false, error: "unavailable" });
      const r = await saveFile(NAMES_FILE, setName(names, key, serial));
      return json(r.ok ? { ok: true } : { ok: false, error: "not_stored" });
    }

    if (b.action === "use") {
      const g = await requireAdmin(req);
      if (g.ok === false) return json({ ok: false, error: g.error }, g.status);
      const device = String(b.device_id || ""), size = SIZES.find((z) => z === b.size);
      const scr = calScreens(now.printers, {}).find((x) => x.device_id === device);
      if (!scr || !size || (serial && !scr.serials.includes(serial))) return json({ ok: false, error: "not_connected_now" }, 409);
      const use = await readUse();
      if (!use) return json({ ok: false, error: "unavailable" });
      const r = await saveFile(USE_FILE, setUse(use, device, size, serial));
      return json(r.ok ? { ok: true } : { ok: false, error: "not_stored" });
    }

    if (b.action === "calibrate") {
      const p = now.printers.find((x) => x.serial === serial && x.key && x.key === key);
      if (!p) return json({ ok: false, error: "not_connected_now" }, 409);
      if (!p.can) return json({ ok: false, error: "cannot", why: p.why }, 409);
      // one at a time per screen; one left behind (page closed, screen switched off) is withdrawn first
      const o = await sb(`${REQUESTS}?select=id,status,note,created_at&device_id=eq.${p.device_id}&ref=like.${REF_PREFIX}*&status=in.(queued,sending)`);
      if (!o.ok) return json({ ok: false, error: "unavailable" });
      for (const r of (await o.json()) as Row[]) {
        if (Date.now() - Date.parse(r.created_at) <= WAIT_S * 1000) return json({ ok: false, error: "busy" }, 409);
        await withdraw(r.id, "withdrawn: a new calibration was asked");
      }
      const bytes = Buffer.from(CALIBRATE_TSPL, "ascii"), stamp = Date.now();
      const file = `_print/jobs/${p.device_id}/calibrate-${stamp}-${Math.random().toString(36).slice(2, 8)}.prn`;
      const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${file}`, { method: "POST", headers: h({ "content-type": "application/octet-stream" }), body: bytes });
      if (!up.ok) return json({ ok: false, error: "not_stored" });
      // kind "fg" = the kind every screen app prints; the ref keeps it apart from challans. size only tells the
      // Windows app which of its printer settings to use; it is not sent to the printer. On a screen that tells its
      // printers' serials the ref also names the printer ("@serial"), and that screen's app sends to it alone.
      const ins = await sb(REQUESTS, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({
        device_id: p.device_id, kind: "fg", ref: REF_PREFIX + stamp + (p.told ? "@" + p.serial : ""), size: "big", file_path: file, bytes: bytes.length }) });
      if (!ins.ok) return json({ ok: false, error: "no_queue" });
      return json({ ok: true, id: ((await ins.json()) as Row[])[0].id });
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch { return json({ ok: false, error: "unavailable" }); }
}
