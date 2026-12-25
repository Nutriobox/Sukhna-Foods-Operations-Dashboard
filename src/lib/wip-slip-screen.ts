/**
 * Which screen a WIP challan was entered on (owner 2026-12-25: each slip prints on its own screen's slip printer). Kept
 * as one small file per challan in the private bucket fg-robot, so no database change. The rules are in wip-print.ts.
 * Nothing here touches PACT, the WIP robot or its queue.
 */
import { SERVICE_KEY, SUPABASE_URL } from "@/lib/wip-entries";
import { deviceIdOf } from "@/lib/print-devices";
import { slipScreenPath } from "@/lib/wip-print";

const BUCKET = "fg-robot";
const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

/** Tried twice, 4 s each at most; false when it could not be kept (the slip then says so, it never goes elsewhere). */
export async function noteSlipScreen(entryId: number, deviceId: string): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${slipScreenPath(entryId)}`, { method: "POST",
        headers: h({ "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }),
        body: JSON.stringify({ device_id: deviceId, at: new Date().toISOString() }), cache: "no-store", signal: AbortSignal.timeout(4000) });
      if (r.ok) return true;
    } catch { /* once more */ }
  }
  return false;
}
/** The screen's id; null = none noted; undefined = could not be read now (ask again, never print on a guess). */
export async function readSlipScreen(entryId: number): Promise<string | null | undefined> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${slipScreenPath(entryId)}?t=${Date.now()}`, { headers: h(), cache: "no-store" });
    if (!r.ok) return r.status === 404 || /not.?found/i.test(await r.text()) ? null : undefined;
    const id = deviceIdOf(((await r.json()) as { device_id?: unknown })?.device_id);
    return id && id !== "bad" ? id : null;
  } catch { return undefined; }
}
