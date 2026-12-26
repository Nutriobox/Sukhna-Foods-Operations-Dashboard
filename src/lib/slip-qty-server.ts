/** Keeps and reads the edited slip quantity of a WIP challan (rules in slip-qty.ts). Storage only; PACT is not touched. */
import { SERVICE_KEY, SUPABASE_URL } from "@/lib/wip-entries";
import { slipQty, slipQtyPath } from "@/lib/slip-qty";

const BUCKET = "fg-robot";
const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

/** Written on every Reprint: the edited quantity, or null = the voucher's own (an older edit is forgotten).
 *  Tried twice, 4 s each at most. false = it could not be kept. */
export async function noteSlipQty(entryId: number, qty: number | null): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${slipQtyPath(entryId)}`, { method: "POST",
        headers: h({ "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }),
        body: JSON.stringify({ qty, at: new Date().toISOString() }), cache: "no-store", signal: AbortSignal.timeout(4000) });
      if (r.ok) return true;
    } catch { /* once more */ }
  }
  return false;
}
/** The edited quantity; null = none; undefined = could not be read now (ask again, never print on a guess). */
export async function readSlipQty(entryId: number): Promise<number | null | undefined> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${slipQtyPath(entryId)}?t=${Date.now()}`,
      { headers: h(), cache: "no-store", signal: AbortSignal.timeout(6000) });
    if (!r.ok) return r.status === 404 || /not.?found/i.test(await r.text()) ? null : undefined;
    const q = slipQty(((await r.json()) as { qty?: unknown })?.qty);
    return typeof q === "number" ? q : null;
  } catch { return undefined; }
}
