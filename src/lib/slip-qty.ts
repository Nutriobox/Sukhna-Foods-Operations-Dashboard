/**
 * Slip quantity (owner 2026-12-26: "you need to specify the quantity, for example, a slip for 500 items or 1,000
 * items"; then: "Add an Edit Quantity option for the reprinted slip", no extra field at Submit). The Quantity line
 * of a REPRINTED WIP or FG slip can be edited in the Reprint slip box. Owner's choices that day: the slip shows only
 * the edited quantity, any quantity is allowed. Not edited = the quantity of the voucher, as before. Submit & Print
 * and the first slip are not changed. Only the slip's Quantity line changes: the challan, the queue, PACT, the
 * stickers and their count are never touched. Pure and tested (tests/slip-qty.test.mjs).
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
/** WIP only: one small file per challan in the private bucket fg-robot (no database change). The office print
 *  program draws a WIP slip a few seconds after Reprint is pressed, so the edited quantity waits here for it. */
export const slipQtyPath = (entryId: number) => `_print/slip-qty/wip-${entryId}.json`;
/** A receipt number as PACT's reports give it ("RFP-26-27/11778" or "26-27/11778"); "" when it is not one. */
export const rfpDoc = (v: unknown) => { const m = /^(?:RFP-)?(\d{2}-\d{2}\/\d{1,7})$/i.exec(String(v ?? "").trim()); return m ? "RFP-" + m[1] : ""; };
/** The unit shown on a slip, as the page has it from PACT ("Gms", "Kg", "Pcs"): letters only, short. */
export const slipUnit = (v: unknown) => { const t = String(v ?? "").trim(); return /^[A-Za-z][A-Za-z .]{0,11}$/.test(t) ? t : ""; };
