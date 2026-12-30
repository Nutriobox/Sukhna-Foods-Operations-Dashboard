/**
 * WIP posted on the screen that entered it (owner 2026-12-30: "build stage 2, post only on Momo"). A challan entered on a
 * screen listed in SCREEN_POSTERS is taken for that screen as soon as it is queued (status 'processing', claimed_by
 * 'screen:<name>'), so the office robot (pact-worker/wip_agent.py, unchanged) never takes it: it only takes 'pending'
 * rows. The screen then posts it in its own PACT (/extension/pact-wip.js) and reports back here:
 *   done  -> the robot-style read-back is written (the WIP slip printer builds the slip from it) and the row is 'done'
 *   back  -> nothing was saved: the row goes back to 'pending' and the office robot posts it as before
 *   unsure-> Post was pressed but no RFP number came back: 'failed' with "POSTED? check PACT" (never retried by itself)
 * A screen that never reports leaves the row 'processing'; the office robot's own stale rule (15 min) makes it 'failed'.
 * Every step is conditional on the row still being this screen's, so one challan can never be posted twice.
 */
import { QUEUE, SERVICE_KEY, SUPABASE_URL, sb } from "@/lib/wip-entries";
import { screenTag, type Readback } from "@/lib/wip-screen-post-rules";
export { SCREEN_POSTERS, screenOf, screenTag, cleanReadback, docOk } from "@/lib/wip-screen-post-rules";

const now = () => new Date().toISOString();

/** Take freshly queued challans for the screen. Only rows still 'pending' (not yet taken by the office robot). */
export async function claimForScreen(entryIds: number[], name: string): Promise<Set<number>> {
  const got = new Set<number>();
  for (const id of entryIds) {
    if (!Number.isInteger(id) || id < 1) continue;
    try {
      const r = await sb(`${QUEUE}?entry_id=eq.${id}&status=eq.pending`, {
        method: "PATCH", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ status: "processing", claimed_by: screenTag(name), started_at: now(), updated_at: now(), note: `posting on screen ${name}` }),
      });
      if (r.ok && ((await r.json()) as unknown[]).length === 1) got.add(id);
    } catch { /* not taken: the office robot posts it */ }
  }
  return got;
}

export type ScreenRow = { entry_id: number; ref: string; job_name: string; batch: number; qty: number; production_date: string; status: string; claimed_by: string | null };
export async function screenRow(entryId: number): Promise<ScreenRow | null> {
  const r = await sb(`${QUEUE}?select=entry_id,ref,job_name,batch,qty,production_date,status,claimed_by&entry_id=eq.${entryId}`);
  if (!r.ok) throw new Error("queue " + r.status);
  return ((await r.json()) as ScreenRow[])[0] || null;
}

/** The read-back the slip printer reads (fg-robot/_robot/wip/runs/<ref>-<stamp>/result.json), as the office robot writes it. */
export async function writeReadback(ref: string, doc: string, rb: Readback, name: string): Promise<boolean> {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  const body = { ok: true, mode: "save", saved: true, ref, status: "done", doc, note: `saved as ${doc} on screen ${name}`, writes: rb.writes, log: rb.log, slip: rb.slip, poster: screenTag(name) };
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/fg-robot/_robot/wip/runs/${ref}-${stamp}/result.json`, {
        method: "POST", cache: "no-store", signal: AbortSignal.timeout(6000),
        headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json", "x-upsert": "true" },
        body: JSON.stringify(body),
      });
      if (r.ok) return true;
    } catch { /* once more */ }
  }
  return false;
}

/** Change the row only while it is still this screen's processing row. true = changed. */
export async function finishScreenRow(entryId: number, name: string, patch: Record<string, unknown>): Promise<boolean> {
  const r = await sb(`${QUEUE}?entry_id=eq.${entryId}&status=eq.processing&claimed_by=eq.${encodeURIComponent(screenTag(name))}`, {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...patch, updated_at: now() }),
  });
  return r.ok && ((await r.json()) as unknown[]).length === 1;
}
