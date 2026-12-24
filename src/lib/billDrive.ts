/**
 * Which bills go to the Drive folder "Sukhna Purchase", and under which name (owner 2026-12-23: a folder with the current
 * date, the PDF named with the invoice number). Pure functions. Test: tests/bill-drive.test.mjs
 */
import type { Bill } from "./types";

export const DRIVE_FROM = "2026-12-23"; // bills received before this day are not copied
export type DriveBill = { id: number; received: string; vendor: string; vendorKey: string; invoice: string; voided: boolean; hasScan: boolean };
export type Saved = { bill_id: number; file_id: string; name: string };
export type Job = { id: number; folder: string; name: string; fileId: string | null }; // fileId = only rename that file

const clean = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").replace(/\s+/g, " ").trim();
const plain = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** The day in India, as YYYY-MM-DD so that folders sort by date. */
export const dayIST = (iso: string) => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10);
export const fileName = (b: DriveBill) => `${clean(b.invoice) || "No invoice no - bill " + b.id} - ${clean(b.vendor).slice(0, 60) || "Unknown vendor"}.pdf`;

/** One bill per invoice, oldest first: the same invoice entered twice counts once. */
export function driveBills<B extends DriveBill>(bills: B[], saved: Saved[]): B[] {
  const files = new Set(saved.map((s) => Number(s.bill_id)));
  const groups = new Map<string, B[]>();
  for (const b of [...bills].sort((x, y) => x.id - y.id)) {
    if (!b.hasScan || dayIST(b.received) < DRIVE_FROM) continue;
    const no = plain(b.invoice), key = no ? `${b.vendorKey}|${no}` : `#${b.id}`;
    groups.set(key, [...(groups.get(key) || []), b]);
  }
  const picked: B[] = [];
  groups.forEach((g) => { const b = g.find((x) => files.has(x.id)) || g.find((x) => !x.voided); if (b) picked.push(b); });
  return picked.sort((a, b) => a.id - b.id);
}

/** The PDFs still to be copied or renamed. */
export function driveJobs(bills: DriveBill[], saved: Saved[]): Job[] {
  const files = new Map(saved.map((s) => [Number(s.bill_id), s]));
  const jobs: Job[] = [];
  driveBills(bills, saved).forEach((b) => {
    const has = files.get(b.id), name = fileName(b);
    if (!has || has.name !== name) jobs.push({ id: b.id, folder: dayIST(b.received), name, fileId: has?.file_id || null });
  });
  return jobs;
}

export const DATA_HEAD = ["Received", "Vendor", "GSTIN", "Invoice no", "Bill date", "Item", "HSN", "Qty", "Unit", "Rate", "Amount", "GST rate", "GST", "Total", "PACT product", "PACT voucher", "Bill PDF"];
/** The bills as rows for the Google Sheet "Sukhna Purchase data", one row per item, newest bill first. */
export function driveRows(bills: (DriveBill & { bill: Bill })[], saved: Saved[]): (string | number)[][] {
  const files = new Map(saved.map((s) => [Number(s.bill_id), s.file_id]));
  return driveBills(bills, saved).reverse().flatMap((b) => b.bill.items.map((i) => [dayIST(b.received), b.vendor, b.bill.vendorGst || "", b.invoice, b.bill.dateFull || "", i.name, i.hsn || "", i.qty, i.uom, i.price ?? "", i.net, i.taxRate || "", i.gst, i.gross,
    i.pactProduct || "", i.pactDocNo || "", files.has(b.id) ? `https://drive.google.com/file/d/${files.get(b.id)}/view` : ""]));
}

/** EXIF orientation of a JPEG (1 when none): phone photos are often stored sideways. */
export function jpegOrientation(b: Uint8Array): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let p = 2; p + 4 < b.length && b[p] === 0xff && b[p + 1] !== 0xda; p += 2 + v.getUint16(p + 2)) {
    if (b[p + 1] !== 0xe1 || p + 18 > b.length || v.getUint32(p + 4) !== 0x45786966) continue;
    const t = p + 10, le = v.getUint16(t) === 0x4949, d = t + v.getUint32(t + 4, le);
    if (d + 2 > b.length) return 1;
    for (let i = 0, n = v.getUint16(d, le); i < n && d + 14 + i * 12 <= b.length; i++) if (v.getUint16(d + 2 + i * 12, le) === 0x0112) return v.getUint16(d + 10 + i * 12, le);
    return 1;
  }
  return 1;
}
