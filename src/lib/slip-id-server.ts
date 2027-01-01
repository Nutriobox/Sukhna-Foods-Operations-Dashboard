/**
 * Slip ID from the database (sql/slip_ids.sql) + the QR code of it (owner 1 Jan 2027).
 * slip_id_for gives the slip's existing ID (reprint, retry, another screen) or a new one, in one transaction.
 * When the database has no slip_id_for yet, or it cannot be reached, the slip prints without an ID, as before:
 * a Slip ID never stops a slip.
 */
import QRCode from "qrcode";
import { sb } from "@/lib/wip-entries";
import { isSlipId, type SlipKind } from "@/lib/slip-id";

export type SlipDetails = { product?: string; job?: string; batch?: string; qty?: string; uom?: string; receipt?: string; lots?: string; entry_id?: number | string | null };

/** The QR code of exactly this text, as rows of "0" / "1". Error correction M (about 15 % of the code may be dirty). */
export function qrRowsFor(text: string): string[] {
  const q = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = q.modules.size, rows: string[] = [];
  for (let y = 0; y < n; y++) { let r = ""; for (let x = 0; x < n; x++) r += q.modules.get(y, x) ? "1" : "0"; rows.push(r); }
  return rows;
}

const clean = (d: SlipDetails) => {
  const o: Record<string, string> = {};
  for (const [k, v] of Object.entries(d)) { const s = String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 300); if (s) o[k] = s; }
  return o;
};

/** The ID of one slip (its print reference) or null (no table yet / not reachable now). */
export async function slipIdFor(kind: SlipKind, printRef: string, issuedAt: string | null | undefined, details: SlipDetails = {}): Promise<string | null> {
  if (!printRef) return null;
  try {
    const r = await sb("rpc/slip_id_for", { method: "POST", signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ p_kind: kind, p_ref: printRef, p_issued_at: issuedAt || null, p_details: clean(details), p_backfill: false }) });
    if (!r.ok) return null;
    const id = await r.json();
    return isSlipId(id) ? id : null;
  } catch { return null; }
}

/** When a slip with this print reference was first sent to a screen (old slips keep their own issue day); null = never. */
export async function firstPrintAt(printRef: string): Promise<string | null> {
  try {
    const r = await sb(`print_requests?select=created_at&ref=eq.${encodeURIComponent(printRef)}&status=not.in.(failed,cancelled)&order=id.asc&limit=1`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const [x] = (await r.json()) as { created_at: string }[];
    return x ? x.created_at : null;
  } catch { return null; }
}

/** The slip values with slip_id + slip_qr added (both or neither). */
export async function withSlipId<V extends object>(values: V, kind: SlipKind, printRef: string, issuedAt: string | null | undefined, details: SlipDetails = {}): Promise<V & { slip_id?: string; slip_qr?: string[] }> {
  const id = await slipIdFor(kind, printRef, issuedAt, details);
  if (!id) return values;
  try { return { ...values, slip_id: id, slip_qr: qrRowsFor(id) }; } catch { return values; }
}

/** IDs of many slips at once (FG Slip History), by print reference. Missing = no ID now. */
export async function slipIdsFor(kind: SlipKind, items: { ref: string; at: string | null; details?: SlipDetails }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < items.length; i += 8) {
    await Promise.all(items.slice(i, i + 8).map(async (it) => {
      const id = await slipIdFor(kind, it.ref, it.at, it.details || {});
      if (id) out.set(it.ref.toUpperCase(), id);
    }));
  }
  return out;
}
