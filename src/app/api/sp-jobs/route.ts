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
import { bsLines, insideFgLot, type SpFgLot } from "@/lib/sp-fg-lot";
import { cartonBoms, cartonPlan } from "@/lib/sp-carton-bom";
import { postedFgFor, postedLot, type FgDone } from "@/lib/auto-sync";
import { configured, fgLotInputs, json, rest, serve, sinceIso } from "@/lib/sp-store";
import { pickFor } from "@/lib/sp-fg-map";
import { readFgMap } from "@/lib/sp-fg-map-store";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Each job + batch gets `sp_cartons`: how many cartons its passed FG entry allows, by the BOM (owner 2026-12-19). */
function withCartons(groups: ReturnType<typeof groupsFrom>, boms: ReturnType<typeof cartonBoms>) {
  if (!boms.length) return groups; // BOM master not readable: the page stays as it was
  return groups.map((g) => ({
    ...g,
    jobs: g.jobs.map((j) => ({ ...j, sp_cartons: cartonPlan(j.name, (j as { sp_fg_lot?: SpFgLot }).sp_fg_lot, boms, j.sp_pending) })),
  }));
}

/** FG challans the FG robot posted in PACT (owner 2026-12-25): not readable -> [] and the page is as before. */
async function postedFg(): Promise<FgDone[]> {
  try {
    const r = await rest(`fg_pact_queue?select=job_name,batch,status,pact_doc,pact_qty,finished_at,kind&status=eq.done&pact_doc=not.is.null&production_date=gte.${sinceIso()}&order=id.desc&limit=1000`);
    return r.ok ? ((await r.json()) as FgDone[]) : [];
  } catch { return []; }
}

export async function GET() {
  if (!configured()) return json({ ok: true, source: "error", error: "not_connected" });
  try {
    const [{ snaps, codes, report_synced_at, note }, lotIn, posted, fgMap] = await Promise.all([serve(), fgLotInputs(), postedFg(), readFgMap()]);
    if (!snaps.length) return json({ ok: true, source: "empty", last_synced: report_synced_at });
    // last_synced = when PACT's report was last saved (the last PACT read), like the shared list.
    const newestSnap = snaps.map((s) => String(s.synced_at || "")).sort().pop() || null;
    // FG lot column (owner 2026-12-18): the inside FG lot(s) of each carton job + PACT stock, never guessed
    const stock = lotIn ? bsLines(lotIn.stock) : [];
    // Owner 2026-12-25: a batch PACT's FG receipts report does not list yet, but whose FG challan the FG robot has
    // posted (PACT's document number and quantity saved, same date + batch + product words), is "FG passed" at
    // once. No lot and no product code are made up: both still come from PACT's own reports.
    const fgLotOf = lotIn ? (job: string, batch: number) => {
      // Owner 2026-12-28: an FG receipt chosen by hand for this carton job + batch comes first (the lot is still PACT's)
      const pick = pickFor(fgMap, job, batch);
      const lot = insideFgLot(job, batch, lotIn.fg, stock, pick);
      if (lot.status !== "no_fg" || pick) return lot;
      const p = postedFgFor(job, batch, posted);
      return p ? postedLot(p) : lot;
    } : undefined;
    return json({
      ok: true, source: "pact", report: "sp_packing_snapshots", last_synced: report_synced_at || newestSnap,
      jobs: lotIn ? withCartons(groupsFrom(snaps, codes, fgLotOf), cartonBoms(lotIn.bom)) : groupsFrom(snaps, codes, fgLotOf),
      fg_lot_stock: lotIn ? { synced_at: lotIn.stock_synced_at, lines: stock.length } : { error: "stock not read" },
      ...(note ? { note } : {}),
    });
  } catch (e) {
    const msg = String((e as Error).message || e);
    return json({ ok: true, source: "error", error: msg === "no_table" ? "no_table" : "unavailable" });
  }
}
