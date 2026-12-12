/**
 * Secondary Packing: Punched Packing from PACT (owner 2026-12-12: "Keep carton jobs, read PACT").
 *
 *   GET ?date=YYYY-MM-DD -> { ok, date, updated_at, rows: [{ job_name, batch, batch_no, qty, unit,
 *                             docs, entries: [{ doc: "SSP-26-27/4497", date, qty }] }] }
 *
 * Reads the Process Flow report the worker already saves for that production date (private
 * bucket "pact-reports", <date>/process-flow.csv) and returns the Stock Secondary Packing
 * vouchers PACT lists there (columns Secondary No / Secondary Unit / SecondryQty). Read-only:
 * nothing is written, PACT is not contacted. Only the Secondary Packing page calls this; the
 * WIP and FG pages and /api/wip-jobs are unchanged.
 *
 * { ok: false, error: "no_file" }    no saved report for that date yet
 * { ok: false, error: "no_columns" } the saved report has no Secondary columns (old format)
 */
import { secondaryByJobBatch } from "@/lib/sp-punched";

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const BUCKET = "pact-reports";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

export async function GET(req: Request) {
  const date = new URL(req.url).searchParams.get("date") || "";
  if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${date}/process-flow.csv`, {
      headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` },
      cache: "no-store",
    });
    if (r.status === 404 || r.status === 400) return json({ ok: false, error: "no_file", date });
    if (!r.ok) return json({ ok: false, error: "unavailable", date });
    const rows = secondaryByJobBatch(await r.text(), date);
    if (rows === null) return json({ ok: false, error: "no_columns", date });
    const lm = r.headers.get("last-modified");
    const at = lm ? new Date(lm) : null;
    return json({ ok: true, date, updated_at: at && !isNaN(at.getTime()) ? at.toISOString() : null, rows });
  } catch {
    return json({ ok: false, error: "unavailable", date });
  }
}
