/**
 * Secondary Packing: how many cartons the passed FG entry allows (owner 2026-12-19: "the input is the FG primary
 * product and packing material and the output is the secondary carton ... check whether the FG entry is passed for
 * that product and, when it is, propose the secondary cartons in proportion ... fetch the BOM master, same as job
 * and PMR").
 *
 *   carton job  --(its inside FG lot, sp-fg-lot.ts)-->  FG product + stock left of the FG receipt's lot
 *   carton job  --(BOM master, the data the PMR page uses: costing_snapshots report "bom")-->  FG qty + packing
 *                                                                                              material per carton
 *   cartons possible = floor(FG stock of the lot / FG qty per carton);  proposed = min(possible, pending)
 *
 * Nothing is guessed: no FG entry, no BOM, several BOMs or different units -> a status that says so, no number.
 * Pure functions only. Used by /api/sp-jobs only (FG and WIP never read it).
 */
import type { SpFgLot } from "./sp-fg-lot";

export type CartonBomItem = { code: string; name: string; unit: string; qty: number };
/** One stage-1 BOM with an FG product as input. qty = per ONE unit of output (carton). */
export type CartonBom = { bom_code: string; bom_name: string; out_code: string; out_name: string; out_unit: string; inputs: CartonBomItem[] };

export type SpCartonPlan = {
  status: "ok" | "no_fg_entry" | "no_stock" | "many_lots" | "no_bom" | "many_boms" | "unit_differs" | "bom_check";
  note: string;
  bom_code: string | null;
  fg_per_carton: number | null;
  fg_unit: string | null;
  fg_stock: number | null;
  possible: number | null; // whole cartons the FG stock allows
  proposed: number | null; // possible, never more than the cartons still pending
  materials: { code: string; name: string; unit: string; per_carton: number; qty: number }[]; // qty for `proposed` cartons
};

const up = (v: unknown) => String(v ?? "").trim().toUpperCase();
const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** A carton with less FG than this (grams) is a BOM to check, not a carton. */
export const MIN_CARTON_G = 500;
const isFg = (code: string) => /^FG/.test(code);

/** "Gms" / "GM" / "gms" -> "g", "Container." -> "container", "Pkt" -> "pkt". */
export function unitKey(u: unknown): string {
  const s = String(u ?? "").toLowerCase().replace(/[^a-z]/g, "");
  return /^(g|gm|gms|gram|grams)$/.test(s) ? "g" : s;
}

/** Product part of a carton job or BOM name, letters and digits only: date, "45 Carton Secondary", "(FP: ...)" dropped. */
export function bomKey(name: unknown): string {
  return String(name ?? "")
    .replace(/^\s*created\s+by\s+ai\s*-\s*/i, "")
    .replace(/\(\s*FP\s*:.*$/i, "")
    .replace(/\d{1,2}-\d{1,2}-\d{4}/g, " ")
    .replace(/\d+(?:\.\d+)?\s*-?\s*carton\s*\.?\s*-?\s*sec\w*/gi, " ")
    .replace(/carton\s*-?\s*sec\w*/gi, " ")
    .toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** BOM master report (array of arrays, header row first) -> active BOMs that use an FG product as input. */
export function cartonBoms(data: unknown): CartonBom[] {
  if (!Array.isArray(data) || !Array.isArray(data[0])) return [];
  const h = (data[0] as unknown[]).map((x) => String(x ?? "").trim().toLowerCase());
  const c = (n: string) => h.indexOf(n);
  const ix = { sec: c("section"), bom: c("bomcode"), name: c("bom"), code: c("product code"), pn: c("product name"), unit: c("unit"), qty: c("usage qty"), out: c("opqty"), st: c("bomstatus") };
  if (ix.sec < 0 || ix.bom < 0 || ix.name < 0 || ix.code < 0 || ix.qty < 0) return [];
  const by = new Map<string, { name: string; outs: CartonBomItem[]; ins: CartonBomItem[] }>();
  for (const r of data.slice(1) as unknown[][]) {
    if (!Array.isArray(r)) continue;
    if (ix.st >= 0 && String(r[ix.st] ?? "").trim() && !/^active$/i.test(String(r[ix.st]).trim())) continue;
    const key = up(r[ix.bom]);
    if (!key) continue;
    if (!by.has(key)) by.set(key, { name: String(r[ix.name] ?? ""), outs: [], ins: [] });
    const g = by.get(key)!;
    const item = { code: up(r[ix.code]), name: String(r[ix.pn] ?? "").trim(), unit: String(r[ix.unit] ?? "").trim() };
    if (up(r[ix.sec]) === "OUTPUT") g.outs.push({ ...item, qty: Number(r[ix.out]) || 0 });
    else if (up(r[ix.sec]) === "INPUT") g.ins.push({ ...item, qty: Number(r[ix.qty]) || 0 });
  }
  const list: CartonBom[] = [];
  for (const [code, g] of Array.from(by.entries())) {
    // a pack BOM: one FG output, made from FG product(s)
    if (g.outs.length !== 1 || !isFg(g.outs[0].code) || !(g.outs[0].qty > 0) || !g.ins.some((i) => isFg(i.code))) continue;
    const o = g.outs[0];
    list.push({
      bom_code: code, bom_name: g.name.replace(/\s*\(\s*FP\s*:.*$/i, "").trim(), out_code: o.code, out_name: o.name, out_unit: o.unit,
      inputs: g.ins.map((i) => ({ ...i, qty: r4(i.qty / o.qty) })),
    });
  }
  return list;
}

/** Carton job -> cartons its passed FG entry allows. `pending` = cartons still to pack (null = not known). */
export function cartonPlan(cartonJob: string, lot: SpFgLot | null | undefined, boms: CartonBom[], pending: number | null): SpCartonPlan {
  const none = (status: SpCartonPlan["status"], note: string, more: Partial<SpCartonPlan> = {}): SpCartonPlan =>
    ({ status, note, bom_code: null, fg_per_carton: null, fg_unit: null, fg_stock: null, possible: null, proposed: null, materials: [], ...more });
  if (!lot || !lot.fg_code) return none("no_fg_entry", (lot && lot.note) || "FG entry not found in PACT");
  const fg = up(lot.fg_code);
  const using = boms.filter((b) => b.inputs.some((i) => i.code === fg));
  if (!using.length) return none("no_bom", `no carton BOM in PACT uses ${fg}`);
  // several pack sizes can use the same FG: the BOM with the job's own name; one BOM only -> that one
  const key = bomKey(cartonJob);
  const named = using.filter((b) => bomKey(b.bom_name) === key);
  const pick = named.length === 1 ? named[0] : !named.length && using.length === 1 ? using[0] : null;
  if (!pick) return none("many_boms", `${(named.length ? named : using).length} carton BOMs use ${fg}: ${(named.length ? named : using).slice(0, 4).map((b) => b.bom_code).join(", ")}; nothing is guessed`);
  const need = pick.inputs.filter((i) => i.code === fg);
  const per = r4(need.reduce((s, i) => s + i.qty, 0));
  const base = { bom_code: pick.bom_code, fg_per_carton: per, fg_unit: need[0].unit };
  if (!(per > 0)) return none("no_bom", `${pick.bom_code} has no quantity for ${fg}`, { bom_code: pick.bom_code });
  // PACT's BOM of Hara Bhara Kabab (12 box/carton) says 42 Gms per carton: a typing slip there, never a proposal here
  if (unitKey(need[0].unit) === "g" && per < MIN_CARTON_G) return none("bom_check", `${pick.bom_code} says ${per} ${need[0].unit} per carton: check the BOM in PACT`, base);
  if (lot.status === "many") return none("many_lots", "more than one FG lot: pick the lot first", base);
  if (!lot.lots.length) return none("no_stock", lot.note || "no FG stock left in PACT", { ...base, fg_stock: 0, possible: 0, proposed: 0 });
  const l = lot.lots[0];
  if (unitKey(l.units) !== unitKey(need[0].unit)) return none("unit_differs", `stock is in ${l.units || "?"}, the BOM in ${need[0].unit || "?"}`, base);
  const possible = Math.max(0, Math.floor(l.qty / per + 1e-9));
  const proposed = pending === null || pending === undefined ? possible : Math.max(0, Math.min(possible, Math.floor(Number(pending) + 1e-9)));
  return {
    status: "ok", note: possible ? "" : `FG stock is less than one carton (${per} ${need[0].unit})`, ...base, fg_stock: l.qty, possible, proposed,
    materials: pick.inputs.filter((i) => i.code !== fg).map((i) => ({ code: i.code, name: i.name, unit: i.unit, per_carton: i.qty, qty: r4(i.qty * proposed) })),
  };
}
