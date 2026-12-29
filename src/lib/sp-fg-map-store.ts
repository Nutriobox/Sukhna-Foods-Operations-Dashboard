/**
 * Where the hand-picked FG receipts of carton jobs are kept (owner 2026-12-28): one small file in the private bucket
 * fg-robot, read by the Secondary page and by the Secondary robot. The rules are in sp-fg-map.ts.
 * Nothing here touches PACT, WIP or FG.
 */
import { FG_MAP_FILE, cleanMap, type FgMap } from "@/lib/sp-fg-map";
import { SERVICE_KEY, SUPABASE_URL } from "@/lib/wip-entries";

const BUCKET = "fg-robot";
const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

/** {} = none chosen yet; null = could not be read (nothing is guessed, nothing is overwritten). */
export async function readFgMap(): Promise<FgMap | null> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${FG_MAP_FILE}?t=${Date.now()}`, { headers: h(), cache: "no-store" });
    if (r.ok) return cleanMap(await r.json());
    const t = await r.text();
    return r.status === 404 || /not.?found/i.test(t) ? {} : null;
  } catch { return null; }
}
export async function saveFgMap(map: FgMap): Promise<boolean> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${FG_MAP_FILE}`, { method: "POST",
      headers: h({ "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }), body: JSON.stringify(map), cache: "no-store" });
    return r.ok;
  } catch { return false; }
}
