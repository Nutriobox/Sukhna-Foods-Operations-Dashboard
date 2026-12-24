/**
 * Where the printer names and the popup's choices are kept (owner 2026-12-24): small files in the private bucket
 * fg-robot, so no database change. The rules are in printer-calibrate.ts. Nothing here touches PACT, the robots or WIP.
 */
import { choicePath, cleanChoice, cleanLabels, LABELS_FILE, type Choice, type Labels, type Pick } from "@/lib/printer-calibrate";
import { SERVICE_KEY, SUPABASE_URL } from "@/lib/wip-entries";

const BUCKET = "fg-robot";
const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

/** {} = not there yet; null = could not be read. */
async function readStored(path: string): Promise<unknown | null> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: h(), cache: "no-store" });
    if (r.ok) return await r.json();
    const t = await r.text();
    return r.status === 404 || /not.?found/i.test(t) ? {} : null;
  } catch { return null; }
}
async function saveStored(path: string, doc: unknown): Promise<boolean> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST",
      headers: h({ "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }), body: JSON.stringify(doc), cache: "no-store" });
    return r.ok;
  } catch { return false; }
}

export async function readLabels(): Promise<Labels | null> { const v = await readStored(LABELS_FILE); return v === null ? null : cleanLabels(v); }
export const saveLabels = (labels: Labels) => saveStored(LABELS_FILE, labels);

/** Notes which printer the stickers of `ref` are for; null clears an earlier note. Tried twice; a note that could not
 *  be stored is not guessed: a screen with several printers then prints nothing and says so. */
export async function noteChoice(ref: string, pick: Pick | null): Promise<boolean> {
  const doc = { device_id: pick?.device_id || "", serial: pick?.serial || "", at: new Date().toISOString() };
  return (await saveStored(choicePath(ref), doc)) || saveStored(choicePath(ref), doc);
}
/** null = none noted; undefined = could not be read (try again, never print on a guess). */
export async function readChoice(ref: string): Promise<Choice | null | undefined> {
  const v = await readStored(choicePath(ref));
  return v === null ? undefined : cleanChoice(v);
}
