/**
 * Secondary Packing: the FG lot (Batch No) of the packs INSIDE each carton job, with what PACT has in stock
 * (owner 2026-12-18: "use the same API as the Closing Stock Batch-wise page, show the FG lot and the available
 * quantity for each job's product; if more than one lot exists show all and do not guess; never a lot of
 * another product").
 *
 *   carton job name + batch  --(pact_fg_receipts: same date in the name, same batch, same first three words,
 *                               not a carton job)-->  the inside FG product + its FGRN vouchers
 *   FG product + FGRN vouchers --(PACT Batch-wise stock, the data /api/costing/bs serves: costing_snapshots
 *                               report "bs")-->  the Batch No(s) of those receipts
 *   each Batch No               --(same stock, same product)-->  quantity on hand per warehouse
 *
 * The same rule the Secondary robot uses (sp_desktop.inside_lot). Pure functions only. Used by /api/sp-jobs
 * only (FG and WIP never read it).
 */

export type FgReceiptRow = {
  job_name: string | null;
  batch_no: number | null;
  product_code: string | null;
  product_name?: string | null;
  entries?: { doc?: string | null }[] | null;
};

/** One line of PACT's Batch-wise stock, as /api/costing/bs serves it (header row first). */
export type BsLine = { batch: string; doc: string; warehouse: string; code: string; name: string; units: string; qty: number; mfg: string; exp: string };

export type SpFgLot = {
  status: "one" | "many" | "none" | "no_fg" | "many_fg" | "no_date";
  note: string;
  fg_code: string | null;
  fg_name: string | null;
  fgrn: string[];
  lots: { batch: string; qty: number; units: string; mfg: string; exp: string; warehouses: { name: string; qty: number }[] }[];
  /** the FG receipt was chosen by hand on the Secondary page (owner 2026-12-28); the lot is still PACT's own */
  manual?: { fg_job: string; fg_batch: number };
};

const DATE_IN_NAME = /(\d{2})-(\d{2})-(\d{4})/;
const CARTON_OR_SECOND = /CARTON|SECOND/i;
const AI_PREFIX = /^\s*created\s+by\s+ai\s*-\s*/i; // FG jobs the dashboard made: "Created by AI - TOMATO ..."

export const words = (t: unknown) => String(t ?? "").replace(AI_PREFIX, "").toUpperCase().split(/[^A-Z]+/).filter(Boolean);
const up = (v: unknown) => String(v ?? "").trim().toUpperCase();
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const day = (v: unknown) => String(v ?? "").slice(0, 10); // "2026-12-07T00:00:00" -> "2026-12-07"

/** /api/costing/bs data (array of arrays, header row first) -> lines; unknown header -> []. */
export function bsLines(data: unknown): BsLine[] {
  if (!Array.isArray(data) || !Array.isArray(data[0])) return [];
  const h = (data[0] as unknown[]).map((x) => String(x ?? "").trim().toLowerCase());
  const c = (name: string) => h.indexOf(name);
  const ix = {
    batch: c("batch number"), doc: c("doc no"), wh: c("warehouse"), code: c("product code"), name: c("product name"),
    units: c("units"), qty: c("quantity"), exp: c("exp. date"), mfg: c("mfg. date"),
  };
  if (ix.batch < 0 || ix.code < 0 || ix.qty < 0) return [];
  const out: BsLine[] = [];
  for (const r of data.slice(1) as unknown[][]) {
    if (!Array.isArray(r)) continue;
    const g = (i: number) => (i >= 0 ? r[i] : "");
    out.push({
      batch: String(g(ix.batch) ?? "").trim(), doc: String(g(ix.doc) ?? "").trim(), warehouse: String(g(ix.wh) ?? "").trim(),
      code: up(g(ix.code)), name: String(g(ix.name) ?? "").trim(), units: String(g(ix.units) ?? "").trim(),
      qty: Number(g(ix.qty)) || 0, mfg: day(g(ix.mfg)), exp: day(g(ix.exp)),
    });
  }
  return out;
}

/**
 * Carton job + batch -> its inside FG lot(s). Never guesses: no date / no or several FG products / no stock
 * line -> a status that says so and no lot. Several lots of the same product -> all are listed ("many").
 */
export function insideFgLot(cartonJob: string, batch: number, fgRows: FgReceiptRow[], stock: BsLine[], pick?: { fg_job: string; fg_batch: number } | null): SpFgLot {
  const lot = insideFgLotOf(cartonJob, batch, fgRows, stock, pick || null);
  return pick ? { ...lot, manual: { fg_job: pick.fg_job, fg_batch: pick.fg_batch } } : lot;
}
function insideFgLotOf(cartonJob: string, batch: number, fgRows: FgReceiptRow[], stock: BsLine[], pick: { fg_job: string; fg_batch: number } | null): SpFgLot {
  const empty = { fg_code: null, fg_name: null, fgrn: [] as string[], lots: [] as SpFgLot["lots"] };
  const m = String(cartonJob || "").match(DATE_IN_NAME);
  if (!m && !pick) return { status: "no_date", note: "no date (dd-mm-yyyy) in the job name", ...empty };
  const date = m ? m[0] : "";
  const key = words(cartonJob).slice(0, 3).join(" ");
  const one = (t: unknown) => String(t ?? "").trim().replace(/\s+/g, " ");
  // chosen by hand: exactly that FG receipt (job + batch), whatever its name looks like; never a carton job
  const hits = (fgRows || []).filter((r) => {
    const name = String(r.job_name || "");
    if (pick) return one(name) === one(pick.fg_job) && Number(r.batch_no || 0) === Number(pick.fg_batch) && !CARTON_OR_SECOND.test(name);
    return name.includes(date) && Number(r.batch_no || 0) === Number(batch) && !CARTON_OR_SECOND.test(name)
      && words(name).slice(0, 3).join(" ") === key;
  });
  const codes = Array.from(new Set(hits.map((h) => up(h.product_code)).filter(Boolean))).sort();
  if (codes.length === 0) return { status: "no_fg", note: pick ? `the FG receipt chosen by hand (${pick.fg_job}, batch ${pick.fg_batch}) is not in PACT's FG receipts` : `no FG receipt of ${date}, batch ${batch} for "${key}"`, ...empty };
  if (codes.length > 1) return { status: "many_fg", note: `more than one FG product: ${codes.join(", ")}`, ...empty };
  const code = codes[0];
  const fgrn = Array.from(new Set(hits.flatMap((h) => (h.entries || []).map((e) => up(e.doc))).filter(Boolean))).sort();
  const fgName = hits.find((h) => h.product_name)?.product_name || null;
  const mine = (stock || []).filter((x) => x.code === code);
  // the lots of THOSE receipts (same product + FGRN voucher), then everything PACT holds of each lot
  const lotNames = Array.from(new Set(mine.filter((x) => fgrn.includes(up(x.doc))).map((x) => x.batch))).filter((b) => b && b !== "-").sort();
  if (!lotNames.length) {
    return { status: "none", note: `${code}: no stock line in PACT for ${fgrn.join(", ") || "its FG receipt"} (none left, or not synced yet)`, fg_code: code, fg_name: fgName, fgrn, lots: [] };
  }
  const lots = lotNames.map((b) => {
    const ls = mine.filter((x) => x.batch === b);
    const byWh = new Map<string, number>();
    for (const x of ls) byWh.set(x.warehouse || "-", r3((byWh.get(x.warehouse || "-") || 0) + x.qty));
    const first = ls[0];
    return {
      batch: b, qty: r3(ls.reduce((s, x) => s + x.qty, 0)), units: first?.units || "", mfg: first?.mfg || "", exp: first?.exp || "",
      warehouses: Array.from(byWh.entries()).map(([name, qty]) => ({ name, qty })),
    };
  });
  return {
    status: lots.length === 1 ? "one" : "many",
    note: lots.length === 1 ? "" : `${lots.length} lots of ${code}: pick the right one, nothing is guessed`,
    fg_code: code, fg_name: fgName || mine[0]?.name || null, fgrn, lots,
  };
}
