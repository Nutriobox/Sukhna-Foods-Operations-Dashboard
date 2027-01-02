/**
 * Unique Slip ID on WIP and FG slips (owner 1 Jan 2027). Pure parts, no runtime imports (node runs the tests as is).
 *   WIP-WP0261-20270101-000047 / FG-FG0356-20270101-000048 = kind, PACT product code, India issue day, running
 *   number of that kind on that day (second request, 1 Jan 2027). Slips issued before that keep their ID without
 *   the product code (WIP-20270101-000001), and a slip whose product code is not known gets that older form too.
 *   The QR code of a new slip holds the ID and the slip's details as plain text (qrBody), readable by any phone.
 * The number is handed out by the database (sql/slip_ids.sql, slip_id_for); this file only names keys and checks IDs.
 * A slip without an ID prints exactly as before.
 */
export type SlipKind = "WIP" | "FG";
// owner 2 Jan 2027 (third form): DDMMYYYY-XXXXX, one running number shared by WIP and FG (sql/slip_ids_ddmmyyyy.sql);
// the two earlier forms stay valid for slips issued before it.
export const SLIP_ID_RE = /^(?:(WIP|FG)-(?:[A-Z0-9]{2,16}-)?\d{8}-\d{6}|\d{8}-\d{5})$/;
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
export const formatSlipId = (kind: SlipKind, day: string, seq: number, code = "") =>
  `${kind}-${cleanCode(code) ? cleanCode(code) + "-" : ""}${day}-${String(seq).padStart(6, "0")}`;
/** A PACT product code as it goes in the ID: letters and digits, upper case; "" when it is not usable. */
export function cleanCode(v: unknown): string {
  const c = String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length >= 2 && c.length <= 16 ? c : "";
}
/** "200.000" -> "200", "1.500" -> "1.5" (the quantity as a person reads it). */
export function plainQty(v: unknown): string {
  const t = String(v ?? "").replace(/,/g, "").trim();
  return /^\d+(\.\d+)?$/.test(t) ? t.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : t;
}
const line1 = (v: unknown, max: number) => String(v ?? "").replace(/[^\x20-\x7e]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
/** The lines of the QR code after its first line ("Slip ID: ..."), from the slip's own values. Plain text: a phone's
 *  scanner shows it as it is, with no website or lookup. "" when the product code or name is missing (then the QR
 *  code is the ID alone, as before). `date` = the slip's date, "01/01/2027" (a time after it is dropped). */
export function qrBody(a: { code?: unknown; product?: unknown; batch?: unknown; qty?: unknown; uom?: unknown; date?: unknown }): string {
  const code = cleanCode(a.code), product = line1(a.product, 90);
  if (!code || !product) return "";
  const qty = [plainQty(line1(a.qty, 20)), line1(a.uom, 14)].filter(Boolean).join(" ");
  const date = /^\d{2}\/\d{2}\/\d{4}/.exec(line1(a.date, 30))?.[0] || "";
  return [`Product Code: ${code}`, `Product Name: ${product}`, `Batch: ${line1(a.batch, 60)}`, `Quantity: ${qty}`, `Date: ${date}`].join("\n");
}
/** The whole QR text of a slip, as the database stores it. */
export const qrText = (id: string, body: string) => (body ? `Slip ID: ${id}\n${body}` : id);

// The QR picture bytes (qrRowsOk / qrRaster) live in fg-print.ts beside slipEscPos, which prints them.
