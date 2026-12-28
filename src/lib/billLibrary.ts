/**
 * The Online Bill Library (owner 2026-12-28): the files of the Google Drive bills folder and the dashboard's own bills as
 * one list, with a status that comes only from the dashboard's records. Pure. Test: tests/bill-library.test.mjs
 */
import type { Bill, Item } from "./types";

export type LibFile = { id: string; name: string; path: string; mime: string; size: number; created: string; modified: string };
export const STATUSES = ["Pending", "Under Review", "Posted to PACT", "Rejected", "Failed", "Unknown"] as const;
export type LibStatus = (typeof STATUSES)[number];
export type LibEntry = {
  key: string; fileId?: string; scanUrl?: string; test?: boolean; name: string; path: string; ext: "PDF" | "JPG" | "PNG" | "WEBP";
  vendor: string; invoice: string; date: string; amount: number | null; added: string; status: LibStatus; why: string;
  billId?: number; voucher?: string; open?: boolean; // open: a bill of it waits in the dashboard
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const TEST_FOLDER = "QA_TESTING_DATA";
const norm = (s: string) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
export const plainName = (n: string) => n.replace(/^[\u2705\u274C]\s*/, "");
export const driveId = (url?: string) => /\/d\/([\w-]{10,})/.exec(url || "")?.[1] || /[?&]id=([\w-]{10,})/.exec(url || "")?.[1] || "";
const EXT: Record<string, LibEntry["ext"]> = { "application/pdf": "PDF", "image/jpeg": "JPG", "image/png": "PNG", "image/webp": "WEBP" };
const extOf = (name: string): LibEntry["ext"] => { const e = (/\.(\w+)(?:$|[#?])/.exec(name.split("/").pop() || "")?.[1] || "").toLowerCase(); return e === "pdf" ? "PDF" : e === "png" ? "PNG" : e === "webp" ? "WEBP" : "JPG"; };

/** yyyy-mm-dd of a bill's "26-Dec-2026"; "" when it has no date. */
export function billDay(full?: string): string {
  const m = /^(\d{2})-(\w{3})-(\d{4})$/.exec(full || ""), i = m ? MONTHS.findIndex((x) => x.slice(0, 3) === m[2]) : -1;
  return m && i >= 0 ? `${m[3]}-${String(i + 1).padStart(2, "0")}-${m[1]}` : "";
}
/** "2026-27" for a day (April to March). */
export const fyOf = (day: string) => { const m = /^(\d{4})-(\d{2})/.exec(day); if (!m) return ""; const s = +m[2] >= 4 ? +m[1] : +m[1] - 1; return `${s}-${String((s + 1) % 100).padStart(2, "0")}`; };

/** What the folders and the name say: FY 2026-27 / Vendor / December / ❌ 18-12-2026_363.jpg (or vendor first, the old order). */
export function readPath(path: string, name: string): { test: boolean; vendor: string; day: string; invoice: string } {
  const all = path.split("/").map((s) => s.trim()).filter(Boolean), test = all[0] === TEST_FOLDER;
  const vendor = all.filter((s) => s !== TEST_FOLDER && !/^FY \d{4}-\d{2}$/.test(s) && !MONTHS.includes(s))[0] || "";
  const m = /^(\d{2})-(\d{2})-(\d{4})_(.+?)(?: \(\d+\))?\.\w+$/.exec(plainName(name));
  return { test, vendor, day: m ? `${m[3]}-${m[2]}-${m[1]}` : "", invoice: m ? m[4] : "" };
}

/** Where a bill stands. Posted only with a PACT voucher number; what is not known for sure is said to be unknown. */
export function statusOf(b: Bill, passes: (b: Bill) => boolean): { status: LibStatus; why: string } {
  const lines = b.items.filter((i) => !i.skip), first = b.items[0] as Item | undefined;
  const voucher = b.items.find((i) => i.pactDocNo)?.pactDocNo;
  if (lines.length > 0 && lines.every((i) => i.uploaded)) return voucher ? { status: "Posted to PACT", why: `PACT voucher ${voucher}` } : { status: "Unknown", why: "Marked as posted, but it has no PACT voucher number" };
  if (b.voided) return { status: "Rejected", why: "Voided in the dashboard" };
  if (first?.pactSaving) return { status: "Unknown", why: "PACT did not answer the last posting. Look in PACT first" };
  if (first?.pactFailed) return { status: "Failed", why: first.pactFailed };
  if (lines.some((i) => i.uploaded)) return { status: "Under Review", why: "Only some lines are marked as posted" };
  if (!passes(b)) return { status: "Under Review", why: "A check of this bill does not match" };
  if (lines.some((i) => i.review && !i.confirmed)) return { status: "Under Review", why: "A product is still to be confirmed" };
  return { status: "Pending", why: "In the dashboard, not posted yet" };
}

const keyOf = (vendor: string, day: string, invoice: string) => (norm(vendor) && day && norm(invoice) ? `${norm(vendor)}|${day}|${norm(invoice)}` : "");

/** One entry per file. A bill whose file is not in Drive (yet) is shown from the dashboard's own scan. Latest first. */
export function buildLibrary(files: LibFile[], bills: Bill[], passes: (b: Bill) => boolean): LibEntry[] {
  const byId = new Map<string, Bill[]>(), byKey = new Map<string, Bill[]>();
  const push = (m: Map<string, Bill[]>, k: string, b: Bill) => { if (k) m.set(k, [...(m.get(k) || []), b]); };
  for (const b of bills) { push(byId, driveId(b.items[0]?.driveUrl), b); push(byKey, keyOf(b.vendor, billDay(b.dateFull), b.invoice), b); }

  // The test folder holds copies of real bills: shown only while the real folder has no copy of the same file.
  const tail = (f: LibFile) => `${f.path.replace(TEST_FOLDER, "").replace(/^\/+|\/+$/g, "")}|${plainName(f.name)}|${f.size}`;
  const real = new Set(files.filter((f) => !f.path.startsWith(TEST_FOLDER)).map(tail));
  const used = new Set<number>(), out: LibEntry[] = [];
  for (const f of files) {
    if (!EXT[f.mime]) continue;
    const p = readPath(f.path, f.name);
    if (p.test && real.has(tail(f))) continue;
    const mine = byId.get(f.id) || byKey.get(keyOf(p.vendor, p.day, p.invoice)) || [];
    mine.forEach((b) => used.add(b.id));
    // The same bill entered twice has one file: the posted one counts, then one still open, then the newest.
    const ranked = mine.map((b) => ({ b, s: statusOf(b, passes) })).sort((x, y) => rank(y) - rank(x) || y.b.id - x.b.id)[0];
    out.push({ key: "f" + f.id, fileId: f.id, test: p.test || undefined, name: plainName(f.name), path: f.path, ext: EXT[f.mime], added: f.created || f.modified,
      ...(ranked ? fromBill(ranked.b, ranked.s) : { vendor: p.vendor, invoice: p.invoice, date: p.day, amount: null, status: "Unknown" as const, why: "In Google Drive, not entered in the dashboard" }),
      ...(ranked ? { added: ranked.b.addedAt || f.created } : {}) });
  }
  for (const b of bills) {
    if (used.has(b.id) || !b.scanUrl) continue;
    const name = decodeURIComponent((b.scanUrl.split("#")[0].split("/").pop() || "").replace(/%(?![0-9a-f]{2})/gi, "%25")).replace(/^\d{10,}_/, "");
    out.push({ key: "b" + b.id, name, path: "", ext: extOf(b.scanUrl), added: b.addedAt || "", ...fromBill(b, statusOf(b, passes)) });
  }
  return out.sort((x, y) => (y.added || "").localeCompare(x.added || "") || (y.billId || 0) - (x.billId || 0));
}
const rank = (x: { b: Bill; s: { status: LibStatus } }) => (x.s.status === "Posted to PACT" ? 3 : x.b.items.every((i) => i.uploaded) ? 2 : x.b.voided ? 0 : 1);
const fromBill = (b: Bill, s: { status: LibStatus; why: string }) => ({ vendor: b.vendor, invoice: b.invoice, date: billDay(b.dateFull), amount: b.grandTotal, billId: b.id, scanUrl: b.scanUrl,
  voucher: b.items.find((i) => i.pactDocNo)?.pactDocNo, open: !b.voided && !b.items.some((i) => i.uploaded), ...s });

export type LibFilter = { q: string; from: string; to: string; fy: string; month: string; type: string; status: string };
export const NO_FILTER: LibFilter = { q: "", from: "", to: "", fy: "", month: "", type: "", status: "" };
/** Dates are the bill's own; a file not read yet goes by the day it was added. */
export function filterLibrary(list: LibEntry[], f: LibFilter): LibEntry[] {
  const q = f.q.trim().toLowerCase(), qn = norm(q);
  return list.filter((e) => {
    const day = e.date || dayIST(e.added);
    if (q && ![e.vendor, e.invoice, e.name].some((s) => s.toLowerCase().includes(q) || (qn.length > 1 && norm(s).includes(qn)))) return false;
    return !(f.from && !(day >= f.from)) && !(f.to && !(day && day <= f.to)) && (!f.fy || fyOf(day) === f.fy) && (!f.month || day.slice(5, 7) === f.month) && (!f.type || e.ext === f.type) && (!f.status || e.status === f.status);
  });
}
export const dayIST = (iso: string) => { const t = Date.parse(iso); return isFinite(t) ? new Date(t + 330 * 60000).toISOString().slice(0, 10) : ""; };

// ---- the one date field (owner 2026-12-28): a range picked in one calendar, both days included
export type Range = { from: string; to: string };
export const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const plus = (day: string, n: number) => { const [y, m, d] = day.split("-").map(Number); return isoOf(new Date(y, m - 1, d + n)); };
/** today = yyyy-mm-dd. This month: from the 1st up to today. */
export const QUICK: [string, (today: string) => Range][] = [
  ["Today", (t) => ({ from: t, to: t })],
  ["Yesterday", (t) => ({ from: plus(t, -1), to: plus(t, -1) })],
  ["Last 7 Days", (t) => ({ from: plus(t, -6), to: t })],
  ["This Month", (t) => ({ from: t.slice(0, 8) + "01", to: t })],
];
/** The next range after a click on a day: the first click starts it, the second ends it (in either order). */
export const clickDay = (r: Range, day: string): Range => (!r.from || r.to ? { from: day, to: "" } : day < r.from ? { from: day, to: r.from } : { from: r.from, to: day });
/** The days of a month in weeks from Monday; "" outside the month. */
export function monthGrid(y: number, m: number): string[] {
  const lead = (new Date(y, m, 1).getDay() + 6) % 7, n = new Date(y, m + 1, 0).getDate(), out = [...Array(lead).fill(""), ...Array.from({ length: n }, (_, i) => isoOf(new Date(y, m, i + 1)))];
  while (out.length % 7) out.push("");
  return out;
}
