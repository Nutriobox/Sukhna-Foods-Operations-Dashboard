/**
 * Slip ID from the database (sql/slip_ids.sql) + the QR code of it (owner 1 Jan 2027).
 * slip_id_for gives the slip's existing ID (reprint, retry, another screen) or a new one, in one transaction.
 * When the database has no slip_id_for yet, or it cannot be reached, the slip prints without an ID, as before:
 * a Slip ID never stops a slip.
 */
import QRCode from "qrcode";
import { sb } from "@/lib/wip-entries";
import { isSlipId, istDay, qrBody, type SlipKind } from "@/lib/slip-id";

/** `code` = the PACT product code (it goes in a new slip's ID); `date` = the slip's own date ("01/01/2027 18:26:29"). */
export type SlipDetails = { product?: string; job?: string; batch?: string; qty?: string; uom?: string; receipt?: string; lots?: string; entry_id?: number | string | null; code?: string; date?: string };
export type Issued = { id: string; qr: string };   // qr = the text inside the QR code

/** The QR code of exactly this text, as rows of "0" / "1". Error correction M (about 15 % of the code may be dirty). */
export function qrRowsFor(text: string, level: "L" | "M" = "L"): string[] {
  // Owner 2 Jan 2027 (QR code 20-25 % smaller): level L gives fewer modules for the same text (53 -> 49 on a WIP slip);
  // with 5 dots a module instead of 6 the code is about 23 % smaller. The text inside is not changed.
  // WIP slip (owner 2 Jan 2027, second change): level M at 4 dots a module, see WIP_QR_DOT in wip-print.ts.
  const q = QRCode.create(text, { errorCorrectionLevel: level });
  const n = q.modules.size, rows: string[] = [];
  for (let y = 0; y < n; y++) { let r = ""; for (let x = 0; x < n; x++) r += q.modules.get(y, x) ? "1" : "0"; rows.push(r); }
  return rows;
}

const clean = (d: SlipDetails) => {
  const o: Record<string, string> = {};
  for (const [k, v] of Object.entries(d)) { const s = String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 300); if (s) o[k] = s; }
  return o;
};

/** The ID and QR text of one slip (its print reference), or null (no table yet / not reachable now).
 *  A slip that has an ID keeps it and its QR text for ever. A new slip gets KIND-CODE-DAY-NUMBER and a QR text with its
 *  details (sql/slip_ids_product_code.sql, slip_issue). While the database has no slip_issue yet, the first function
 *  (slip_id_for) is used: the ID without the product code, the QR code = the ID. */
export async function slipIssue(kind: SlipKind, printRef: string, issuedAt: string | null | undefined, details: SlipDetails = {}): Promise<Issued | null> {
  if (!printRef) return null;
  const det = clean(details);
  // the slip's own date; a slip with none on it carries its India issue day
  const day = istDay(issuedAt), date = /^\d{2}\/\d{2}\/\d{4}/.test(det.date || "") ? det.date : `${day.slice(6)}/${day.slice(4, 6)}/${day.slice(0, 4)}`;
  try {
    const r = await sb("rpc/slip_issue", { method: "POST", signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ p_kind: kind, p_ref: printRef, p_issued_at: issuedAt || null, p_details: det, p_code: det.code || null,
        p_qr_body: qrBody({ ...det, date }) || null }) });
    if (r.ok) {
      const j = (await r.json()) as { slip_id?: unknown; qr_text?: unknown } | null;
      if (!j || !isSlipId(j.slip_id)) return null;
      const qr = typeof j.qr_text === "string" && j.qr_text.startsWith(`Slip ID: ${j.slip_id}\n`) ? j.qr_text : j.slip_id;
      return { id: j.slip_id, qr };
    }
    if (r.status !== 404) return null;                       // 404 = the database has no slip_issue yet
    const r0 = await sb("rpc/slip_id_for", { method: "POST", signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ p_kind: kind, p_ref: printRef, p_issued_at: issuedAt || null, p_details: det, p_backfill: false }) });
    if (!r0.ok) return null;
    const id = await r0.json();
    return isSlipId(id) ? { id, qr: id } : null;
  } catch { return null; }
}
export const slipIdFor = async (kind: SlipKind, printRef: string, issuedAt: string | null | undefined, details: SlipDetails = {}) =>
  (await slipIssue(kind, printRef, issuedAt, details))?.id ?? null;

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
  const x = await slipIssue(kind, printRef, issuedAt, details);
  if (!x) return values;
  try { return { ...values, slip_id: x.id, slip_qr: qrRowsFor(x.qr, kind === "WIP" ? "M" : "L") }; } catch { return values; }
}

/** IDs (and QR texts) of many slips at once (FG job slip, FG Slip History), by print reference. Missing = no ID now. */
export async function slipIdsFor(kind: SlipKind, items: { ref: string; at: string | null; details?: SlipDetails }[]): Promise<Map<string, Issued>> {
  const out = new Map<string, Issued>();
  for (let i = 0; i < items.length; i += 8) {
    await Promise.all(items.slice(i, i + 8).map(async (it) => {
      const x = await slipIssue(kind, it.ref, it.at, it.details || {});
      if (x) out.set(it.ref.toUpperCase(), x);
    }));
  }
  return out;
}
