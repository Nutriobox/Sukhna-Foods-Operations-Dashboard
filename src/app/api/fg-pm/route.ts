/**
 * FG page only (owner 2026-12-15): was the packing material (PM) issued in PACT for a job's batch?
 * Read-only. Source: PACT's Process Flow Report as saved by the PACT box in Supabase Storage
 * "pact-reports/<yyyy-mm-dd>/process-flow.csv" (one file per production date), column "PMIssue No"
 * (ISP2-... vouchers) by JOB + "Batch Allocation". The FG robot no longer reads the packing window's
 * Var Qty in PACT: this check on the dashboard replaces it.
 *
 *   GET ?date=YYYY-MM-DD -> { ok, date, file_at, jobs: { "<JOB NAME, upper case>": { "<batch no>": ["ISP2-..."] } } }
 *   A job that is in the file with no PM row has {}. ok:false when the file is missing / unreadable.
 */

import { pmByJobBatch } from "@/lib/fg-pm";

export const dynamic = "force-dynamic";

const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";

const CACHE = new Map<string, { at: number; body: unknown }>();
const TTL_MS = 60 * 1000;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export async function GET(req: Request) {
  const date = new URL(req.url).searchParams.get("date") || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ ok: false, error: "date" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_configured" });
  const hit = CACHE.get(date);
  if (hit && Date.now() - hit.at < TTL_MS) return json(hit.body);
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/pact-reports/${date}/process-flow.csv`, {
      headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` },
      cache: "no-store",
    });
    if (!r.ok) return json({ ok: false, error: r.status === 404 || r.status === 400 ? "no_file" : "storage_" + r.status });
    const body = { ok: true, date, file_at: r.headers.get("last-modified"), jobs: pmByJobBatch(await r.text()) };
    CACHE.set(date, { at: Date.now(), body });
    return json(body);
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e).slice(0, 200) });
  }
}
