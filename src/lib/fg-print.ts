/**
 * FG print files (owner 2026-12-11): after the FG robot posts a receipt in PACT, two print files are
 * made for that challan, in this order:
 *   (a) the product stickers, 4 x 4 in, on the pre-printed "PRIMARY STICKER" stock: Batch no,
 *       Date of Manufacturing, Date of Expiry (+364 days), Net Weight, QR code. Count = the "Stickers"
 *       box typed on the FG page before Submit & Print, or the challan qty when it was left empty.
 *   (b) the receipt slip, 80 mm roll, PACT voucher slip layout (FGRN, product, batch, lot, qty, UOM,
 *       MIS / Production sign-off), printed last.
 * Pure functions only (no network): used by /api/fg-print (PDF preview + data for the print program)
 * and by tests/fg-print.test.mjs. Every value is checked against what the robot posted; a problem
 * blocks printing and is shown on the dashboard. Nothing here touches PACT or posts anything.
 */

/** Owner 2026-12-17 ("add big and small sticker" next to the Challan FG qty): of a challan's packs, how many get
 *  PACT's small sticker (layout Sticker_Small, small roll); the rest get the big FG Label. Kept with the challan
 *  (fg_print_jobs.small_stickers) so Retry and Reprint use it. Big + Small = the challan qty. */
export const BIG_LAYOUT = "FG Label";
export const SMALL_LAYOUT = "Sticker_Small";
/** Owner 2026-12-19: sticker TYPE and SIZE are two choices. Type = PACT's Print Layout (Barcode > Print), picked by
 *  the robot in PACT (fg_print_jobs.sticker_layout, null = FG Label). Size = the roll only: 100 x 100 mm, or
 *  50 x 50 mm (small_stickers = the challan qty). The list is PACT's own, in PACT's order. */
export const STICKER_TYPES = ["AllSure Label", "FG Label", "Manufacture For", "Small Label", "Sticker_Small"] as const;
/** Pure, tested. Sticker type from the page -> null (FG Label, as before), PACT's layout name, or "bad". */
export function layoutOf(v: unknown): string | null | "bad" {
  if (v === null || v === undefined || v === "" || v === BIG_LAYOUT) return null;
  return (STICKER_TYPES as readonly unknown[]).includes(v) ? (v as string) : "bad";
}
/** Pure, tested. Small count from the page -> null (none: all big), the count, or "bad" (not whole / over qty). */
export function smallOf(v: unknown, qty: unknown): number | null | "bad" {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v), q = Number(qty);
  if (!Number.isInteger(n) || n < 0) return "bad";
  if (n === 0) return null;
  if (!Number.isInteger(q) || q < 1 || n > q) return "bad";
  return n;
}

export type PrintSettings = {
  sticker_printer: string;      // Windows printer name on the print PC (empty = use sticker_printer_ip)
  sticker_printer_ip: string;   // network label printer, raw port 9100 (TSPL)
  slip_printer: string;         // Windows printer name for the 80 mm slip (empty = use slip_printer_ip)
  slip_printer_ip: string;      // network receipt printer, raw port 9100 (ESC/POS)
  slip_format: "receipt" | "label";   // receipt = ESC/POS on an 80 mm roll; label = TSPL, the slip on one label
                                      // of the sticker printer (owner 2026-12-12: USB print bridge to the TSC printer)
  sticker_w_mm: number;
  sticker_h_mm: number;
  offset_x_mm: number;          // moves every sticker field, to line up with the pre-printed stock
  offset_y_mm: number;
  sticker_captions: boolean;    // print "Batch no", "Date of Manufacturing", ... before the values
  max_stickers: number;         // not used since 2026-12-29 (owner: no sticker limit); kept so old settings files still read
  net_weights: Record<string, string>;   // PACT product name or FG code (upper case) -> "750 Gms"
  qr_template: string;          // {fgrn} {batch_no} {mfg} {exp} {net_weight} {product} {qty} {uom}
};

export const DEFAULT_SETTINGS: PrintSettings = {
  sticker_printer: "",
  sticker_printer_ip: "",
  slip_printer: "",
  slip_printer_ip: "",
  slip_format: "receipt",
  sticker_w_mm: 101.6,
  sticker_h_mm: 101.6,
  offset_x_mm: 0,
  offset_y_mm: 0,
  sticker_captions: true,
  max_stickers: 500,
  net_weights: {},
  qr_template: "{batch_no}|{mfg}|{exp}|{net_weight}",
};

const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const num = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : d;
};
const str = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Settings from the store / a POST -> a clean settings object; bad values fall back to the defaults. */
export function cleanSettings(raw: unknown): { settings: PrintSettings; errors: string[] } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const ip = (k: string) => {
    const v = str(r[k], 40);
    if (v && !(IP_RE.test(v) && v.split(".").every((p) => Number(p) <= 255))) { errors.push(`${k}: not an IP address (like 192.168.1.17)`); return ""; }
    return v;
  };
  const nw: Record<string, string> = {};
  if (r.net_weights && typeof r.net_weights === "object") {
    for (const [k, v] of Object.entries(r.net_weights as Record<string, unknown>).slice(0, 2000)) {
      const key = str(k, 300).toUpperCase(), val = str(v, 40);
      if (key && val) nw[key] = val;
    }
  }
  const tpl = str(r.qr_template, 300) || DEFAULT_SETTINGS.qr_template;
  return {
    errors,
    settings: {
      sticker_printer: str(r.sticker_printer),
      sticker_printer_ip: ip("sticker_printer_ip"),
      slip_printer: str(r.slip_printer),
      slip_printer_ip: ip("slip_printer_ip"),
      slip_format: r.slip_format === "label" ? "label" : "receipt",
      sticker_w_mm: num(r.sticker_w_mm, 20, 200, DEFAULT_SETTINGS.sticker_w_mm),
      sticker_h_mm: num(r.sticker_h_mm, 20, 200, DEFAULT_SETTINGS.sticker_h_mm),
      offset_x_mm: num(r.offset_x_mm, -30, 30, 0),
      offset_y_mm: num(r.offset_y_mm, -30, 30, 0),
      sticker_captions: r.sticker_captions === undefined ? true : r.sticker_captions === true || r.sticker_captions === "true",
      max_stickers: Math.round(num(r.max_stickers, 1, 5000, DEFAULT_SETTINGS.max_stickers)),
      net_weights: nw,
      qr_template: tpl,
    },
  };
}

/* ---------------- values ---------------- */

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n: number) => String(n).padStart(2, "0");

/** "2026-12-10" -> "10-Dec-2026" (the sticker's date format). */
export function stickerDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return "";
  return `${m[3]}-${MON[Number(m[2]) - 1]}-${m[1]}`;
}

/** "2026-12-10" + n days -> "YYYY-MM-DD" (calendar days, no time zone shift). */
export function addDays(iso: string, n: number): string {
  const t = Date.parse(iso + "T00:00:00Z");
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + n * 86400000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** FG expiry rule (owner 2026-12-09): Expiry = Mfg + 364 days, every item. */
export const SHELF_DAYS = 364;

/** Lot "FN0668/11122601" -> "2026-12-11" (the ddmmyy in it), or null. */
export function lotDate(lot: string): string | null {
  const m = /\/(\d{2})(\d{2})(\d{2})\d{2}$/.exec(String(lot || "").trim());
  return m ? `20${m[3]}-${m[2]}-${m[1]}` : null;
}

/** PACT product name "Aloo Samosa - Apni Mandi (125 Gms/500 Gms)" -> "500 Gms" (the pack weight =
 *  the last weight in the last bracket), or "" when the name has none. */
export function netWeightFromName(name: string): string {
  const groups = String(name || "").match(/\(([^()]*)\)/g);
  if (!groups) return "";
  const inner = groups[groups.length - 1];
  const ws = Array.from(inner.matchAll(/(\d+(?:\.\d+)?)\s*(kgs?|gms?|grams?|g|ml|ltrs?|l)\b/gi));
  if (!ws.length) return "";
  const [, n, u0] = ws[ws.length - 1];
  const u = u0.toLowerCase();
  const unit = /^k/.test(u) ? "Kg" : /^g/.test(u) ? "Gms" : u === "ml" ? "ml" : "Ltr";
  return `${n} ${unit}`;
}

export const fgrnOf = (doc: string | null | undefined) => (!doc ? "" : /^FGRN-/i.test(doc) ? doc : "FGRN-" + doc);

/** India time "10/12/2026 13:34:40" (as on PACT's slip). */
export function slipDateTime(iso: string | null | undefined): string {
  const t = Date.parse(String(iso || ""));
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + 330 * 60000);
  return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/* ---------------- one challan -> print data + checks ---------------- */

export type QueueRow = {
  ref: string; entry_id: number; production_date: string; job_name: string | null; job_key?: string;
  batch: number; qty: number; status: string; pact_doc: string | null; finished_at: string | null; note?: string | null;
};
/** What the robot read in PACT for the slip (fg-robot/<ref>/report.json "slip"). */
export type RobotSlip = { product?: string; uom?: string; batch_alloc?: string; batch_no?: string; qty?: number | string; mfg?: string | null } | null;

export type Values = {
  fgrn: string; product: string; batch_alloc: string; batch_no: string; mfg: string; exp: string;
  mfg_iso: string; exp_iso: string; net_weight: string; qty: string; uom: string; date_time: string; qr: string;
  /** Owner 1 Jan 2027: the slip's Unique Slip ID (sql/slip_ids.sql) and its QR code as rows of "0" / "1". Only the
   *  receipt SLIP shows them; stickers keep their own QR (qr above). Not set = the slip exactly as before. */
  slip_id?: string; slip_qr?: string[];
};
export type PrintData = {
  ref: string; entry_id: number;
  posted: boolean;            // the receipt is posted in PACT (only then is anything printed)
  ready: boolean;             // posted and no problems -> the print program may print it
  problems: string[];         // why it may not print (shown on the dashboard)
  count: number;              // stickers to print
  count_from: "box" | "qty";
  values: Values;
};

export const COMPANY = ["Allsure Services Pvt. Ltd.", "Plot A-181, Sector 63, Gautam Buddha", "Nagar, Noida, Uttar Pradesh - 201301"];
export const VOUCHER_TYPE = "FG Receipt from Production";

const qty3 = (q: unknown) => { const n = Number(String(q ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n.toFixed(3) : String(q ?? ""); };

export function buildPrintData(q: QueueRow, slip: RobotSlip, stickers: number | null, s: PrintSettings): PrintData {
  const problems: string[] = [];
  const posted = q.status === "done" && !!q.pact_doc && !/entered by hand|skipped/i.test(q.note || "");
  // Owner 2026-12-18 (DASH-FG-474): a receipt the robot SAVED whose number it is still confirming (another PACT user
  // saved one in the same minute) is not "entered by hand"; it prints as soon as its number is known.
  const confirming = q.status === "done" && !q.pact_doc && /receipt number to confirm/i.test(q.note || "");
  if (!posted) problems.push(confirming ? "saved in PACT by the robot; confirming its receipt number (another receipt was saved in the same minute): prints when it is known"
    : q.status === "done" ? "not posted by the robot (entered by hand / skipped): print it from PACT" : "waiting for the robot to post the receipt in PACT");
  const product = String(slip?.product || "").trim();
  const batchNo = String(slip?.batch_no || "").trim();
  const uom = String(slip?.uom || "").trim();
  const batchAlloc = String(slip?.batch_alloc || "").trim() || `Batch ${q.batch}`;
  // Owner 2026-12-30 "FG entry day (IST)": the robot now types Mfg = the day it enters the receipt (the day PACT puts
  // in the batch number) and reports it as slip.mfg; receipts posted before that keep the job date they were typed with.
  const robotMfg = /^\d{4}-\d{2}-\d{2}$/.test(String(slip?.mfg || "")) ? String(slip?.mfg) : "";
  const mfgIso = robotMfg || q.production_date;
  const expIso = addDays(mfgIso, SHELF_DAYS);
  if (posted && !slip) problems.push("the robot's PACT read-back (report.json) is missing, so the posted values cannot be checked");
  if (slip) {
    if (!product) problems.push("product name not read from PACT");
    if (!uom) problems.push("UOM not read from PACT");
    if (!batchNo) problems.push("batch no (lot) not read from PACT");
    const sq = Number(slip.qty);
    if (slip.qty !== undefined && slip.qty !== null && !(Math.abs(sq - Number(q.qty)) < 1e-6)) problems.push(`quantity differs: challan ${q.qty}, PACT ${slip.qty}`);
    if (slip.batch_alloc && slip.batch_alloc.replace(/\s+/g, " ").trim().toLowerCase() !== `batch ${q.batch}`) problems.push(`batch differs: challan Batch ${q.batch}, PACT ${slip.batch_alloc}`);
    const ld = lotDate(batchNo);
    if (batchNo && !ld) problems.push(`batch no ${batchNo} has no ddmmyy date in it`);
    // Next-day entries (challan 15 Dec, posted 16 Dec): PACT dates the lot by the posting day. Allowed from the
    // challan date up to the day it was posted (India time); any other lot date still blocks.
    const postedMs = Date.parse(String(q.finished_at || ""));
    const postedIso = Number.isFinite(postedMs) ? new Date(postedMs + 330 * 60000).toISOString().slice(0, 10) : mfgIso;
    if (ld && ld !== mfgIso && !(ld > mfgIso && ld <= postedIso)) problems.push(`batch no ${batchNo} is dated ${stickerDate(ld)}, but the manufacturing date is ${stickerDate(mfgIso)}`);
  }
  if (!stickerDate(mfgIso)) problems.push("manufacturing (challan) date missing");
  const nwKey = [product.toUpperCase(), String(q.job_key || "").toUpperCase()].find((k) => k && s.net_weights[k]);
  const netWeight = (nwKey && s.net_weights[nwKey]) || netWeightFromName(product)
    // the fast robot (15 Dec 2026) cut the name to "Aloo Samosa": the weight is in the job name it was cut from
    || (product && String(q.job_name || "").toUpperCase().startsWith(product.toUpperCase()) ? netWeightFromName(String(q.job_name)) : "");
  if (slip && !netWeight) problems.push("net weight not found in the product name: add it under Print settings > Net weights");
  // Owner 2026-12-12: no Stickers box; the sticker count is always the Challan FG qty
  // (an old stored Stickers value is ignored).
  void stickers;
  const count = Number(q.qty), countFrom = "qty" as const;
  // Owner 2026-12-29 ("remove the limit, I want not apply any limit"): no most-stickers check any more
  // (DASH-FG-1054, 600 stickers, was blocked by the old 500). max_stickers stays in the settings file, unused.
  if (!Number.isInteger(count) || count < 1) problems.push(`challan qty ${q.qty} is not a whole number of stickers`);
  const v: Values = {
    fgrn: fgrnOf(q.pact_doc), product, batch_alloc: batchAlloc, batch_no: batchNo,
    mfg: stickerDate(mfgIso), exp: stickerDate(expIso), mfg_iso: mfgIso, exp_iso: expIso,
    net_weight: netWeight, qty: qty3(q.qty), uom, date_time: slipDateTime(q.finished_at), qr: "",
  };
  v.qr = s.qr_template.replace(/\{(\w+)\}/g, (_, k) => (k in v ? String((v as unknown as Record<string, string>)[k]) : ""));
  if (!v.qr.replace(/\|/g, "").trim()) problems.push("QR code text is empty (Print settings > QR template)");
  return { ref: q.ref, entry_id: q.entry_id, posted, ready: posted && problems.length === 0, problems, count: Number.isInteger(count) && count > 0 ? count : 0, count_from: countFrom, values: v };
}

/* ---------------- layouts (shared by the PDF preview and the print program) ---------------- */

export type StickerItem =
  | { kind: "text"; x: number; y: number; pt: number; bold: boolean; text: string }   // y = baseline, mm
  | { kind: "qr"; x: number; y: number; size: number; value: string };             // y = top, mm
/** One sticker (all stickers of a challan are the same). Only the variable fields: the stock is
 *  pre-printed (green border, logo, ingredients, address). Positions in mm from the top-left. */
export function stickerLayout(v: Values, s: PrintSettings): StickerItem[] {
  const X = 56 + s.offset_x_mm, dy = s.offset_y_mm;
  const out: StickerItem[] = [];
  const pair = (y: number, cap: string, val: string) => {
    if (s.sticker_captions) out.push({ kind: "text", x: X, y: y + dy, pt: 7, bold: false, text: cap });
    out.push({ kind: "text", x: X, y: y + 4.2 + dy, pt: 9, bold: true, text: val });
  };
  pair(36, "Batch no", v.batch_no);
  pair(45, "Date of Manufacturing :", v.mfg);
  pair(54, "Date of Expiry", v.exp);
  pair(63, "Net Weight :", v.net_weight);
  // Right of the text column, beside Manufacturing / Expiry (owner's photo of the real sticker, 2026-12-11).
  // Captions print in the small printer font (1 mm a character, "Date of Manufacturing :" = 23 mm) and
  // values in the large one (2 mm a character), so the text column ends by 79 mm and the QR starts at 82.
  out.push({ kind: "qr", x: 82 + s.offset_x_mm, y: 44 + dy, size: 17, value: v.qr });
  return out;
}

export const SLIP_COLS = 48;   // 80 mm roll, Font A
export type SlipLine = { text: string; bold?: boolean; center?: boolean; big?: boolean; qr?: string[]; qrDot?: number; sign?: boolean };   // sign: the QR code on the left, MIS / Production lines on the right (one block)   // qrDot: printer dots a QR module (WIP slip 4; none = QR_DOT)
function wrap(text: string, width: number): string[] {
  const out: string[] = []; let line = "";
  for (const w0 of String(text ?? "").split(/\s+/).filter(Boolean)) {
    let w = w0;
    while (w.length > width) { if (line) { out.push(line); line = ""; } out.push(w.slice(0, width)); w = w.slice(width); }
    if (!line) line = w; else if (line.length + 1 + w.length <= width) line += " " + w; else { out.push(line); line = w; }
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}
/** The receipt slip as 48-column lines (same layout as the photo of PACT's slip, 2026-12-10). */
export function slipLines(v: Values): SlipLine[] {
  const L: SlipLine[] = [];
  const rule = () => L.push({ text: "-".repeat(SLIP_COLS) });
  const field = (label: string, value: string, bold = false) => {
    const lab = label.padEnd(16) + ": ";
    wrap(value, SLIP_COLS - lab.length).forEach((l, i) => L.push({ text: (i ? " ".repeat(lab.length) : lab) + l, bold }));
  };
  wrap(COMPANY[0], 32).forEach((t) => L.push({ text: t, bold: true, center: true, big: true }));
  COMPANY.slice(1).forEach((c) => wrap(c, SLIP_COLS).forEach((t) => L.push({ text: t, center: true })));
  rule();
  if (v.slip_id) field("Slip ID", v.slip_id, true);
  field("Voucher No", v.fgrn);
  field("Voucher Type", VOUCHER_TYPE);
  field("Date & Time", v.date_time);
  rule();
  field("Product Name", v.product, true);
  field("Batch Allocation", v.batch_alloc);
  field("Batch No", v.batch_no);
  field("Quantity", v.qty, true);
  field("UOM", v.uom);
  rule();
  if (!slipQrLines(L, v)) {   // a slip with no ID: the signature lines as before
    L.push({ text: "" }, { text: "" }, { text: "" });
    L.push({ text: "  " + "-".repeat(16) + "        " + "-".repeat(16) });
    L.push({ text: "  " + "MIS".padStart(9).padEnd(16) + "        " + "Production".padStart(13).padEnd(16) });
    L.push({ text: "" });
  }
  L.push({ text: "*** verify before sign-off ***", center: true });
  return L;
}

/** Owner 1 Jan 2027: the slip's QR code with the ID printed under it, after the quantity block. The QR code holds the
 *  ID and the slip's details as plain text (an older slip's: the ID alone); the rows come ready from slip-id-server.ts. Nothing when the slip has no ID. Shared by the WIP slip (wip-print.ts). */
/** Owner 2 Jan 2027 ("make the printed slips more compact"): ONE block, the QR code small on the left and the MIS and
 *  Production signature lines one under the other on the right (SLIP_QR_DOT dots a module). The Slip ID stays on the
 *  slip's "Slip ID" line. true = the block (with the signatures) was added. */
export const SLIP_QR_DOT = 3;
export function slipQrLines(L: SlipLine[], v: { slip_id?: string; slip_qr?: string[] }): boolean {
  if (!v.slip_id || !qrRowsOk(v.slip_qr)) return false;
  L.push({ text: "", qr: v.slip_qr, qrDot: SLIP_QR_DOT, sign: true });
  return true;
}

/** 5 x 7 letters for the two signature labels drawn in the block (the printer's own font cannot sit beside a picture). */
const GLYPH: Record<string, string[]> = {
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"], D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"], M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"], O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"], R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"], T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
};

/** The QR + signature block as one ESC/POS raster picture (GS v 0), 576 dots wide. Pure, tested.
 *  Left: the QR code (dot printer dots a module, 4 white modules around it) from dot 16. Right: two signature lines
 *  with MIS and PRODUCTION under them. Height = the QR code's (at least 150 dots). */
export function qrSignRaster(rows: string[], dot = SLIP_QR_DOT, width = 576): number[] {
  if (!qrRowsOk(rows)) return [];
  const n = rows.length, quiet = 4, side = (n + 2 * quiet) * dot, H = Math.max(side, 150);
  const stride = width / 8, px = new Uint8Array(stride * H);
  const set = (x: number, y: number) => { if (x >= 0 && x < width && y >= 0 && y < H) px[y * stride + (x >> 3)] |= 0x80 >> (x & 7); };
  const qx = 16, qy = Math.floor((H - side) / 2);
  for (let my = 0; my < n; my++) for (let mx = 0; mx < n; mx++) if (rows[my][mx] === "1")
    for (let dy = 0; dy < dot; dy++) for (let dx = 0; dx < dot; dx++) set(qx + (mx + quiet) * dot + dx, qy + (my + quiet) * dot + dy);
  const r0 = qx + side + 24, r1 = width - 16, s = 3;
  const label = (t: string, y: number) => {
    const w = t.length * 6 * s - s, x0 = Math.floor(r0 + (r1 - r0 - w) / 2);
    [...t].forEach((ch, i) => (GLYPH[ch] || []).forEach((g, gy) => [...g].forEach((b, gx) => {
      if (b === "1") for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) set(x0 + i * 6 * s + gx * s + dx, y + gy * s + dy);
    })));
  };
  for (const [frac, t] of [[0.3, "MIS"], [0.72, "PRODUCTION"]] as [number, string][]) {
    const y = Math.round(H * frac);
    for (let x = r0 + 8; x < r1 - 8; x++) { set(x, y); set(x, y + 1); }
    label(t, y + 8);
  }
  return [0x1d, 0x76, 0x30, 0, stride & 255, stride >> 8, H & 255, H >> 8, ...px];
}

/** QR modules as rows of "0" / "1" (1 = dark): square, 21..77 modules (77 at 6 dots + border = 510 of the 576 dots). */
export function qrRowsOk(rows: unknown): rows is string[] {
  return Array.isArray(rows) && rows.length >= 21 && rows.length <= 77
    && rows.every((r) => typeof r === "string" && r.length === rows.length && /^[01]+$/.test(r));
}
/** The QR code as an ESC/POS raster picture (GS v 0, the command the WIP picture slip already prints with on the
 *  TVS), centred on an 80 mm roll (576 dots), `dot` printer dots a module, 4-module quiet zone.
 *  Owner 2 Jan 2027: the QR code 20-25 % smaller: 5 dots a module (was 6) and fewer modules (slip-id-server.ts). */
export const QR_DOT = 5;
export function qrRaster(rows: string[], dot = QR_DOT, width = 576): number[] {
  if (!qrRowsOk(rows)) return [];
  const n = rows.length, quiet = 4, side = (n + 2 * quiet) * dot;
  const stride = width / 8, left = Math.max(0, Math.floor((width - side) / 2));
  const out: number[] = [0x1d, 0x76, 0x30, 0, stride & 255, stride >> 8, side & 255, side >> 8];
  for (let y = 0; y < side; y++) {
    const row = new Array<number>(stride).fill(0);
    const my = Math.floor(y / dot) - quiet;
    if (my >= 0 && my < n) {
      for (let x = 0; x < side; x++) {
        const mx = Math.floor(x / dot) - quiet;
        if (mx >= 0 && mx < n && rows[my][mx] === "1") { const px = left + x; row[px >> 3] |= 0x80 >> (px & 7); }
      }
    }
    for (const b of row) out.push(b);
  }
  return out;
}

/** Owner 2026-12-22 ("Reprint option slip and sticker both"): the slip lines as ESC/POS bytes for an 80 mm
 *  receipt printer (the screen's Print Bridge sends ESC/POS to the TVS). Same bytes the FG robot sends (fg_slip.py). */
export function slipEscPos(lines: SlipLine[]): Uint8Array {
  const out: number[] = [0x1b, 0x40];
  for (const ln of lines) {
    if (ln.qr) { const dot = ln.qrDot && ln.qrDot >= 3 && ln.qrDot <= 6 ? ln.qrDot : QR_DOT; for (const b of ln.sign ? qrSignRaster(ln.qr, dot) : qrRaster(ln.qr, dot)) out.push(b); continue; }   // the Slip ID's QR code (owner 1 Jan 2027)
    // Owner 2 Jan 2027: the company name on ONE line. A big line was Font A double size = 24 letters a line, so the
    // 26 letters of "Allsure Services Pvt. Ltd." wrapped ("d." alone on line 2). Now the printer's smaller Font B
    // (ESC M 1) in double size = 32 letters a line: a little smaller, still bold and centred. Font A again after it.
    out.push(0x1b, 0x61, ln.center ? 1 : 0, 0x1b, 0x45, ln.bold ? 1 : 0, 0x1b, 0x4d, ln.big ? 1 : 0, 0x1d, 0x21, ln.big ? 0x11 : 0);
    for (const ch of String(ln.text || "")) { const c = ch.charCodeAt(0); out.push(c >= 32 && c < 127 ? c : 63); }
    out.push(10);
  }
  // Owner 2 Jan 2027 (less blank paper): one line feed instead of four; GS V B 0 itself feeds the last line past the
  // cutter before it cuts.
  out.push(0x1b, 0x61, 0, 0x1b, 0x45, 0, 0x1b, 0x4d, 0, 0x1d, 0x21, 0, 10, 0x1d, 0x56, 0x42, 0);
  return Uint8Array.from(out);
}

/** Print status shown on the dashboard. */
export type PrintStatus = "pending" | "printed" | "failed";
export const PRINT_STATUSES: PrintStatus[] = ["pending", "printed", "failed"];

/** Owner 2026-12-12 (mini PC): only ONE print program prints (see /api/fg-print ?agent=jobs&pc=). */
export const LEASE_MS = 90 * 1000;
export type Lease = { pc: string; at: string } | null;
export function leaseDecision(lease: Lease, pc: string, now: number): { mine: boolean; active: string | null; ago_s: number | null } {
  if (!lease || !lease.pc || !lease.at) return { mine: true, active: null, ago_s: null };
  const ago = now - Date.parse(lease.at);
  if (lease.pc === pc || !(ago < LEASE_MS)) return { mine: true, active: lease.pc, ago_s: Math.round(ago / 1000) };
  return { mine: false, active: lease.pc, ago_s: Math.round(ago / 1000) };
}

/** Owner 2026-12-28 ("why no option to choose the label type?"): a receipt that belongs to a posted challan goes
 *  through the receipt reprint step (the robot opens it, PACT makes the chosen sticker type) only when that
 *  challan's own Reprint stickers box asks: it names its entry_id. Stickers only; the slip of a challan keeps its
 *  own button. `mine` = the posted challan rows that hold this receipt. Pure, tested. */
export function ownChallanReprint(what: string, entryId: unknown, mine: { entry_id?: unknown }[]): boolean {
  const id = typeof entryId === "number" ? entryId : NaN;
  return what === "stickers" && mine.length > 0 && Number.isInteger(id) && id > 0 && Number(mine[0].entry_id) === id;
}

/** Owner 2026-12-29 (FG live processing popup: "if printing fails ... allow a safe printing retry without posting the
 *  FG quantity again"): a challan's first stickers never printed. True when the print job is not "printed" and no
 *  screen ever reported a print of this challan. Then "Retry printing" in the popup needs no MIS email code: it is the
 *  first print, not a second set. Pure, tested. */
export function neverPrinted(jobStatus: string | null | undefined, screenStatuses: (string | null | undefined)[]): boolean {
  return jobStatus !== "printed" && !screenStatuses.some((s) => s === "printed" || s === "sending");
}

/** The robot's own word about the stickers of a posted challan (its report.json), for the popup. Pure, tested. */
export function robotStickerOf(st: { ok?: boolean; error?: string; print_qty?: number } | null | undefined):
  { ok: boolean; error: string | null; print_qty: number | null } | null {
  if (!st || typeof st !== "object") return null;
  const q = Number(st.print_qty);
  return { ok: st.ok === true, error: st.ok === true ? null : String(st.error || "no reason given").slice(0, 300), print_qty: Number.isFinite(q) && q > 0 ? q : null };
}
