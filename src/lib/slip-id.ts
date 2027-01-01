/**
 * Unique Slip ID on WIP and FG slips (owner 1 Jan 2027). Pure parts, no runtime imports (node runs the tests as is).
 *   WIP-20270101-000001 / FG-20270101-000001 = kind, India issue day, running number of that kind on that day.
 * The number is handed out by the database (sql/slip_ids.sql, slip_id_for); this file only names keys and checks IDs.
 * A slip without an ID prints exactly as before.
 */
export type SlipKind = "WIP" | "FG";
export const SLIP_ID_RE = /^(WIP|FG)-\d{8}-\d{6}$/;
export const isSlipId = (v: unknown): v is string => typeof v === "string" && SLIP_ID_RE.test(v);

/** The key of one slip = its print reference (print_requests ref), upper case: the same for every reprint / retry. */
export function slipKey(kind: SlipKind, printRef: string): string {
  return `${kind}:${String(printRef ?? "").replace(/\s+/g, " ").trim().toUpperCase()}`;
}
/** India day of a time, "20270101" (the same as the database's `at time zone 'Asia/Kolkata'`). */
export function istDay(iso: string | null | undefined, nowMs = Date.now()): string {
  const t = Date.parse(String(iso || ""));
  const d = new Date((Number.isFinite(t) ? t : nowMs) + 330 * 60000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}
/** The ID for a day and number, as the database writes it (tests keep the two the same). */
export const formatSlipId = (kind: SlipKind, day: string, seq: number) => `${kind}-${day}-${String(seq).padStart(6, "0")}`;

// The QR picture bytes (qrRowsOk / qrRaster) live in fg-print.ts beside slipEscPos, which prints them.
