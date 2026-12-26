/**
 * Slip quantity (owner 2026-12-26: "you need to specify the quantity, for example, a slip for 500 items or 1,000
 * items"). The Quantity line of a WIP or FG slip can be typed by the person: at Submit & Print (field "Slip qty")
 * and on Reprint slip. Owner's choices that day: the slip shows only the typed quantity, any quantity is allowed.
 * Left empty = the quantity of the voucher, as before. Only the slip's Quantity line changes: the challan, the
 * queue, PACT, the stickers and their count are never touched. Pure and tested (tests/slip-qty.test.mjs).
 */
/** undefined = nothing typed; null = not a usable number; else the quantity (more than 0, 3 decimals at most). */
export function slipQty(v: unknown): number | null | undefined {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,8}(\.\d{1,3})?$/.test(v.trim()) ? Number(v.trim()) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n >= 1e8) return null;
  const r = Math.round(n * 1000) / 1000;
  return r > 0 && Math.abs(r - n) < 1e-9 ? r : null;
}
/** As the slip prints a quantity: three decimals, like PACT's own. */
export const slipQtyText = (n: number) => n.toFixed(3);
/** The slip values with the typed quantity in place of the voucher's; nothing typed = the same values. */
export function withSlipQty<T extends { qty: string }>(values: T, qty: number | null | undefined): T {
  return typeof qty === "number" && qty > 0 ? { ...values, qty: slipQtyText(qty) } : values;
}
/** One small file per challan in the private bucket fg-robot (no database change). */
export const slipQtyPath = (kind: "fg" | "wip", entryId: number) => `_print/slip-qty/${kind}-${entryId}.json`;
