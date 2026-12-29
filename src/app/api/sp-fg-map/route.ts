/**
 * Secondary Packing: choose the FG receipt of a carton job by hand (owner 2026-12-28), for carton jobs whose FG
 * receipt is not found by the job names. Rules: src/lib/sp-fg-map.ts. Only the Secondary page uses this.
 *
 *   GET  ?job=<carton job name>&batch=<n> -> { ok, current, candidates: [{ fg_job, fg_batch, product_code, fgrn, qty, .. }] }
 *   POST { job, batch, fg_job, fg_batch, by? } -> saves the pick (the receipt must be in PACT's FG receipts)
 *   POST { job, batch, clear: true }          -> removes the pick (back to the automatic match)
 * Nothing here touches PACT; the Batch No is still read from PACT for the chosen receipt.
 */
import { candidates, mapKey, pickFor, rowOf, type FgRow } from "@/lib/sp-fg-map";
import { readFgMap, saveFgMap } from "@/lib/sp-fg-map-store";
import { configured, json, restAll } from "@/lib/sp-store";

export const dynamic = "force-dynamic";

const CARTON = /CARTON|SECOND/i;
const fgRows = () => restAll<FgRow>("pact_fg_receipts?select=job_name,batch_no,product_code,product_name,entries", "job_name.asc,batch_no.asc,product_code.asc");

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const job = String(q.get("job") || "").trim(), batch = Math.trunc(Number(q.get("batch")));
  if (!job || !(batch >= 1) || !CARTON.test(job)) return json({ ok: false, error: "bad_input" }, 400);
  if (!configured()) return json({ ok: false, error: "not_connected" });
  try {
    const [rows, map] = await Promise.all([fgRows(), readFgMap()]);
    if (!rows || map === null) return json({ ok: false, error: "unavailable" });
    return json({ ok: true, current: pickFor(map, job, batch), candidates: candidates(job, batch, rows) });
  } catch { return json({ ok: false, error: "unavailable" }); }
}

export async function POST(req: Request) {
  let b: { job?: unknown; batch?: unknown; fg_job?: unknown; fg_batch?: unknown; clear?: unknown; by?: unknown };
  try { b = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const job = String(b?.job || "").trim(), batch = Math.trunc(Number(b?.batch));
  if (!job || !(batch >= 1) || !CARTON.test(job)) return json({ ok: false, error: "bad_input" }, 400);
  if (!configured()) return json({ ok: false, error: "not_connected" });
  try {
    const map = await readFgMap();
    if (map === null) return json({ ok: false, error: "unavailable" });   // never overwrite a list that was not read
    const key = mapKey(job, batch);
    if (b.clear === true) {
      if (!map[key]) return json({ ok: true, cleared: false });
      delete map[key];
      return (await saveFgMap(map)) ? json({ ok: true, cleared: true }) : json({ ok: false, error: "not_saved" });
    }
    const fgJob = String(b?.fg_job || "").trim().replace(/\s+/g, " "), fgBatch = Math.trunc(Number(b?.fg_batch));
    if (!fgJob || !(fgBatch >= 1) || CARTON.test(fgJob)) return json({ ok: false, error: "bad_input" }, 400);
    const rows = await fgRows();
    if (!rows) return json({ ok: false, error: "unavailable" });
    const hit = rowOf(rows, fgJob, fgBatch);
    const codes = Array.from(new Set(hit.map((r) => String(r.product_code || "").trim().toUpperCase()).filter(Boolean)));
    if (codes.length === 0) return json({ ok: false, error: "not_found" });          // not one of PACT's FG receipts
    if (codes.length > 1) return json({ ok: false, error: "many_products", codes });  // one FG product only
    map[key] = { fg_job: fgJob, fg_batch: fgBatch, at: new Date().toISOString(), ...(b.by ? { by: String(b.by).slice(0, 80) } : {}) };
    return (await saveFgMap(map)) ? json({ ok: true, saved: true, product_code: codes[0] }) : json({ ok: false, error: "not_saved" });
  } catch { return json({ ok: false, error: "unavailable" }); }
}
