/**
 * Secondary Packing: reprint of PACT's carton stickers for a voucher already posted in PACT
 * (owner 2026-12-23: "add the reprint option same as fg"). Used by /api/sp-reprint only.
 * Pure functions: no network, nothing written.
 */
export const SP_LAYOUTS = ["Large Label", "Allsure Label", "Small Label"] as const; // PACT's carton sticker types
export const SSP_RE = /^SSP-(\d{2}-\d{2})\/(\d{1,6})$/i;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_COUNT = 500;

/** The financial year PACT numbers vouchers in (April to March, Indian time): "26-27". */
export function finYear(now: Date): string {
  const d = new Date(now.getTime() + 5.5 * 3600000);
  const y = d.getUTCFullYear() - (d.getUTCMonth() < 3 ? 1 : 0);
  return `${String(y % 100).padStart(2, "0")}-${String((y + 1) % 100).padStart(2, "0")}`;
}

/** Voucher number + count as the robot's command ref: ("4578", 2) -> DASH-SP-99004578030002 (sp_desktop.py reprint_ref). */
export function reprintRef(num: string, count: number): string {
  return `DASH-SP-99${num.padStart(6, "0")}03${String(count).padStart(4, "0")}`;
}

export type SspRow = { job_name: string; batch: string; ssp: { doc: string; qty: number }[] };
/** The voucher in PACT's own saved report (never what the page says). Quantity added up over its lines. */
export function findVoucher(rows: SspRow[], doc: string): { doc: string; qty: number; job: string; batch: string } | null {
  const want = doc.trim().toUpperCase();
  let hit: { doc: string; qty: number; job: string; batch: string } | null = null;
  for (const r of rows) for (const e of r.ssp || []) {
    if (String(e.doc || "").trim().toUpperCase() !== want || !(Number(e.qty) > 0)) continue;
    if (hit) hit.qty += Number(e.qty);
    else hit = { doc: String(e.doc).trim().toUpperCase(), qty: Number(e.qty), job: r.job_name, batch: r.batch };
  }
  return hit;
}

type Cmd = { id?: string; at?: string; ok?: boolean | null; result?: string } | null;
/** True while the Secondary robot still has a command to take or is running one: a new one would replace it. */
export function robotBusy(command: Cmd, last: Cmd, now: number): boolean {
  if (last && last.result === "running" && (last.ok === null || last.ok === undefined)) return now - Date.parse(String(last.at || "")) < 10 * 60000;
  if (!command?.id || command.id === last?.id) return false;
  return now - Date.parse(String(command.at || "")) < 3 * 60000; // sent a moment ago, not taken yet
}

/** Where a reprint is now, for the page's lock window: wait -> open -> make -> print -> printed | failed. */
export type ReprintStage = "wait" | "open" | "make" | "print" | "printed" | "failed";
export function reprintStage(status: string, step: unknown, screenStatus: unknown): ReprintStage {
  if (status === "failed") return "failed";
  if (status === "done") return screenStatus === "printed" ? "printed" : screenStatus === "failed" ? "failed" : "print";
  if (status === "running") return step === "make" ? "make" : "open";
  return "wait";
}
