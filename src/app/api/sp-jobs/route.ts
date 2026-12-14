/**
 * Secondary Packing: its own jobs list (owner 2026-12-14: "fetch from Supabase the same way as
 * PMR; new, separate tables, routes and code").
 *
 *   GET -> { ok, source: "pact", report: "sp_packing_snapshots", last_synced,
 *            jobs: [{ date, code, jobs: [{ code, name, batch, issue_to_production, ideal_fg,
 *                     ideal_fg_unit, punched_sp, punched_sp_docs, sp_challans, ... }] }] }
 *
 * Same idea as /api/costing/bom for the PMR page: serves the newest GOOD snapshot per production
 * date from table sp_packing_snapshots; a failed sync never hides the last good data. Before
 * serving, it brings the snapshots up to PACT's saved Process Flow reports (only dates whose
 * report changed are rebuilt; no PACT login). The list holds carton jobs only, in the shape the
 * Secondary Packing page already reads. Read by the Secondary Packing page only; the WIP and FG
 * pages keep /api/wip-jobs.
 *
 * { ok: true, source: "error" | "empty" } -> the page falls back to the shared jobs list.
 */
import { groupsFrom } from "@/lib/sp-data";
import { DAYS, configured, goodSnapshots, jobCodes, json, refresh } from "@/lib/sp-store";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

export async function GET() {
  if (!configured()) return json({ ok: true, source: "error", error: "not_connected" });
  let reportSyncedAt: string | null = null;
  let note = "";
  try {
    reportSyncedAt = (await refresh()).report_synced_at;
  } catch (e) {
    const msg = String((e as Error).message || e);
    if (msg === "no_table") return json({ ok: true, source: "error", error: "no_table" });
    note = "reports not checked: " + msg.slice(0, 120); // serve what the table already has
  }
  try {
    const snaps = await goodSnapshots(isoDaysAgo(DAYS + 2));
    if (!snaps.length) return json({ ok: true, source: "empty", last_synced: reportSyncedAt });
    const jobs = groupsFrom(snaps, await jobCodes(snaps.map((s) => s.production_date)));
    // last_synced = when PACT's report was last saved (the last PACT read), like the shared list.
    const newestSnap = snaps.map((s) => String(s.synced_at || "")).sort().pop() || null;
    return json({ ok: true, source: "pact", report: "sp_packing_snapshots", last_synced: reportSyncedAt || newestSnap, jobs, ...(note ? { note } : {}) });
  } catch (e) {
    const msg = String((e as Error).message || e);
    return json({ ok: true, source: "error", error: msg === "no_table" ? "no_table" : "unavailable" });
  }
}
