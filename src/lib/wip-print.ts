/**
 * WIP print (owner 2026-12-12): after the WIP robot posts "Receipts From Production - WIP" in PACT,
 * the print program prints ONE slip for the challan through the printer named in the WIP Print
 * settings (the owner's USB print bridge = a raw port-9100 address, or a Windows printer name).
 * Pure helpers, tested in tests/wip-print.test.mjs. Printing never posts and never changes
 * wip_pact_queue. Same pattern as src/lib/fg-print.ts.
 */
// (no imports: node --test runs this file directly)
export const COMPANY = ["Allsure Services Pvt. Ltd.", "Plot A-181, Sector 63, Gautam Buddha", "Nagar, Noida, Uttar Pradesh - 201301"];
export const SLIP_COLS = 48;   // 80 mm roll Font A; also fits a 4 in label at 16 dots a letter
export type SlipLine = { text: string; bold?: boolean; center?: boolean; big?: boolean };
const pad2 = (n: number) => String(n).padStart(2, "0");
/** India time "12/12/2026 12:26:45". */
export function slipDateTime(iso: string | null | undefined): string {
  const t = Date.parse(String(iso || ""));
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + 330 * 60000);
  return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

export type WipPrintSettings = {
  enabled: boolean;            // off = nothing is printed by the print program (the page prints as before)
  enabled_at: string | null;   // challans posted before this are never printed by themselves
  printer: string;             // Windows printer name (empty = use printer_ip)
  printer_ip: string;          // raw port 9100 (the USB print bridge, or a network printer)
  format: "label" | "receipt"; // label = TSPL (TSC label printers), receipt = ESC/POS (80 mm roll)
  label_w_mm: number;
  label_h_mm: number;
  // Owner 2026-12-12 ("print the WIP sticker in 1 minute"): "submit" = the slip prints as soon as the
  // challan is submitted, from the challan itself (no PACT number / lot on it yet); PACT posting goes
  // on by itself. "posted" (default, as before) = only after the robot posted, checked against PACT.
  when: "posted" | "submit";
  fast_at: string | null;      // challans submitted before this are never fast-printed by themselves
};
export const WIP_DEFAULT_SETTINGS: WipPrintSettings = {
  enabled: false, enabled_at: null, printer: "", printer_ip: "", format: "label", label_w_mm: 101.6, label_h_mm: 101.6,
  when: "posted", fast_at: null,
};
export const WIP_EXPIRY_DAYS = 6;   // owner 2026-12-04: WIP lot Expiry = production date + 6 days (same as the robot)
const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Saved or typed settings -> clean settings + what is wrong. Turning it on stamps enabled_at once. */
export function cleanWipSettings(raw: unknown, prev: WipPrintSettings | null, nowIso: string): { settings: WipPrintSettings; errors: string[] } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const str = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 120) : "");
  const mm = (v: unknown, d: number, name: string) => {
    if (v === undefined || v === null || v === "") return d;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 30 || n > 300) { errors.push(`${name} must be 30 to 300 mm`); return d; }
    return n;
  };
  const ip = str(r.printer_ip);
  if (ip && !(IP_RE.test(ip) && ip.split(".").every((p) => Number(p) <= 255))) errors.push("printer address must look like 192.168.1.119");
  const enabled = r.enabled === true;
  const printer = str(r.printer);
  if (enabled && !printer && !ip) errors.push("set a printer name or a printer address before turning WIP print on");
  const wasOn = !!(prev && prev.enabled && prev.enabled_at);
  const at = typeof r.enabled_at === "string" && Number.isFinite(Date.parse(r.enabled_at)) ? r.enabled_at : null;
  // a page that does not know "when" yet (an old copy in a browser) keeps what was saved
  const when: "posted" | "submit" = r.when === "submit" ? "submit" : r.when === "posted" ? "posted" : prev ? prev.when : "posted";
  const fastWasOn = !!(prev && prev.enabled && prev.when === "submit" && prev.fast_at);
  const fat = typeof r.fast_at === "string" && Number.isFinite(Date.parse(r.fast_at)) ? r.fast_at : null;
  return {
    settings: {
      enabled, enabled_at: !enabled ? null : wasOn ? prev!.enabled_at : prev === null && at ? at : nowIso,
      printer, printer_ip: ip, format: r.format === "receipt" ? "receipt" : "label",
      label_w_mm: mm(r.label_w_mm, WIP_DEFAULT_SETTINGS.label_w_mm, "label width"),
      label_h_mm: mm(r.label_h_mm, WIP_DEFAULT_SETTINGS.label_h_mm, "label height"),
      when, fast_at: !enabled || when !== "submit" ? null : fastWasOn ? prev!.fast_at : prev === null && fat ? fat : nowIso,
    },
    errors,
  };
}

export type WipQueueRow = {
  ref: string; entry_id: number; production_date: string; job_name: string | null;
  batch: number; qty: number; status: string; pact_doc: string | null; finished_at: string | null; note?: string | null;
  created_at?: string | null;
};
/** What the robot read on PACT's own form before Post (result.json "slip" of the run). */
export type WipRobotSlip = {
  product?: string; code?: string; uom?: string; qty?: number | string; batch_alloc?: string;
  lot?: string; mfg?: string; exp?: string; narration?: string;
} | null;
export type WipValues = {
  rfp: string; product: string; code: string; batch_alloc: string; lot: string; mfg: string; exp: string;
  qty: string; uom: string; date_time: string; ref: string;
};
export type WipPrintData = { ref: string; entry_id: number; posted: boolean; ready: boolean; problems: string[]; values: WipValues; fast?: boolean };

export const WIP_VOUCHER_TYPE = "Receipts From Production - WIP";
export const rfpOf = (doc: string | null | undefined) => (!doc ? "" : /^RFP-/i.test(doc) ? doc : "RFP-" + doc);
const numOf = (v: unknown) => { const n = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : NaN; };
const qty3 = (v: unknown) => { const n = numOf(v); return Number.isFinite(n) ? n.toFixed(3) : String(v ?? ""); };
const batchNo = (t: unknown) => { const m = String(t ?? "").match(/batch\s*[-:]?\s*(\d+)/i); return m ? Number(m[1]) : null; };

/** One posted WIP challan + the robot's read-back -> slip values, and why it may not print. */
export function buildWipPrintData(q: WipQueueRow, slip: WipRobotSlip): WipPrintData {
  const problems: string[] = [];
  const posted = q.status === "done" && !!q.pact_doc && !/entered by hand|skipped/i.test(q.note || "");
  if (!posted) problems.push(q.status === "done" ? (q.pact_doc ? "not posted by the robot" : "PACT number not confirmed yet") : "not posted in PACT yet");
  if (posted && !slip) problems.push("the robot's read-back of this receipt is missing (posted before WIP print, or by another robot)");
  if (slip) {
    if (!String(slip.product || "").trim()) problems.push("product name was not read in PACT");
    const pq = numOf(slip.qty);
    if (!Number.isFinite(pq)) problems.push("quantity was not read in PACT");
    else if (Math.abs(pq - Number(q.qty)) > 1e-6) problems.push(`quantity differs: PACT ${pq}, challan ${Number(q.qty)}`);
    const pb = batchNo(slip.batch_alloc);
    if (slip.batch_alloc && pb !== null && pb !== Number(q.batch)) problems.push(`batch differs: PACT ${slip.batch_alloc}, challan Batch ${q.batch}`);
    if (slip.narration && !String(slip.narration).includes(q.ref)) problems.push(`narration in PACT does not name ${q.ref}`);
  }
  const values: WipValues = {
    rfp: rfpOf(q.pact_doc), product: String(slip?.product || "").trim(), code: String(slip?.code || "").trim(),
    batch_alloc: "Batch " + q.batch, lot: String(slip?.lot || "").trim(), mfg: String(slip?.mfg || "").trim(), exp: String(slip?.exp || "").trim(),
    qty: qty3(q.qty), uom: String(slip?.uom || "").trim(), date_time: slipDateTime(q.finished_at), ref: q.ref,
  };
  return { ref: q.ref, entry_id: q.entry_id, posted, ready: posted && problems.length === 0, problems, values };
}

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
/** The WIP slip as 48-column lines (same layout as the FG slip; lot lines only for lot-tracked items). */
export function wipSlipLines(v: WipValues): SlipLine[] {
  const L: SlipLine[] = [];
  const rule = () => L.push({ text: "-".repeat(SLIP_COLS) });
  const field = (label: string, value: string, bold = false) => {
    const lab = label.padEnd(16) + ": ";
    wrap(value, SLIP_COLS - lab.length).forEach((l, i) => L.push({ text: (i ? " ".repeat(lab.length) : lab) + l, bold }));
  };
  wrap(COMPANY[0], 32).forEach((t) => L.push({ text: t, bold: true, center: true, big: true }));
  COMPANY.slice(1).forEach((c) => wrap(c, SLIP_COLS).forEach((t) => L.push({ text: t, center: true })));
  rule();
  field("Voucher No", v.rfp);
  field("Voucher Type", WIP_VOUCHER_TYPE);
  field("Date & Time", v.date_time);
  field("Challan", v.ref);
  rule();
  field("Product Name", v.product, true);
  if (v.code) field("Product Code", v.code);
  field("Batch Allocation", v.batch_alloc);
  field("Lot No", v.lot || "-");
  if (v.lot && (v.mfg || v.exp)) { field("Mfg Date", v.mfg || "-"); field("Expiry Date", v.exp || "-"); }
  field("Quantity", v.qty, true);
  field("UOM", v.uom);
  rule();
  L.push({ text: "" }, { text: "" });
  L.push({ text: "  " + "-".repeat(16) + "        " + "-".repeat(16) });
  L.push({ text: "  " + "MIS".padStart(9).padEnd(16) + "        " + "Production".padStart(13).padEnd(16) });
  return L;
}

/** Which done queue rows get a print job by themselves: posted by the robot after WIP print was turned on. */
export function autoPrintable(q: WipQueueRow, s: WipPrintSettings): boolean {
  if (!s.enabled || !s.enabled_at) return false;
  if (q.status !== "done" || !q.pact_doc || /entered by hand|skipped/i.test(q.note || "")) return false;
  const t = Date.parse(String(q.finished_at || ""));
  return Number.isFinite(t) && t >= Date.parse(s.enabled_at);
}

/** "CHILLI PANEER MOMOS (32 GMS/500 GMS) 12-12-2026 Batch - 2" -> the product part (as on the WIP page). */
export const productOfJob = (jobName: string | null | undefined) =>
  String(jobName || "").replace(/\s+\d{2}-\d{2}-\d{4}.*$/, "").trim() || String(jobName || "");

const DATE_G = /\b\d{2}\/\d{2}\/\d{4}\b/g;
/**
 * The WIP desktop robot's result.json of the run that posted (pact-worker/fg-desktop/wip_desktop.py,
 * unchanged: ref, mode, writes, log) -> the values it typed / read on PACT's form, taken from its own
 * step log. null when that run did not post this challan.
 */
export function slipFromResult(res: unknown, q: WipQueueRow): WipRobotSlip {
  const r = (res && typeof res === "object" ? res : null) as Record<string, unknown> | null;
  if (!r || r.ref !== q.ref || r.mode !== "save") return null;
  const writes = Array.isArray(r.writes) ? r.writes.map(String) : [];
  if (!writes.includes("post")) return null;
  const log = (Array.isArray(r.log) ? r.log.map(String) : []).map((l) => l.replace(/^\d{2}:\d{2}:\d{2} /, ""));
  const last = (re: RegExp) => { for (let i = log.length - 1; i >= 0; i--) { const m = log[i].match(re); if (m) return m; } return null; };
  // Link Info row the robot ticked: ["WP0085", ..., "Pcs"]
  const row = last(/^rows by stage: .*?\[\["([A-Z]{1,4}\d{3,})"(?:.*?"([A-Za-z]{2,12})"\])?/);
  // lot the robot saved: its own "lot <no> qty <n>" write; none for items without lots
  const lw = writes.map((w) => w.match(/^lot\s+(\S+)\s+qty\s+([\d.,]+)/)).find(Boolean) || null;
  const lot = lw ? lw[1] : "";
  const pop = last(/^PACT pop-up after Qty: (.*)$/);
  const popText = pop ? pop[1] : "";
  let mfg = "", exp = "";
  if (lot) {
    const typed = last(/^lot dates: Mfg (\d{2}\/\d{2}\/\d{4}), Expiry (\d{2}\/\d{2}\/\d{4})/);
    const reused = log.some((l) => l.includes("already lists") && l.includes(lot));
    const i = popText.indexOf(lot);
    const listed = i >= 0 ? (popText.slice(i + lot.length, i + lot.length + 40).match(DATE_G) || []) : [];
    if (reused && listed.length >= 2) [mfg, exp] = listed;          // an existing PACT lot keeps its own dates
    else if (!reused && typed) [mfg, exp] = [typed[1], typed[2]];
  }
  // full PACT product name, only when the robot's log line was not cut (it keeps 600 characters)
  const added = popText.length < 600 ? popText.match(/Batch Numbers .* for (.+)$/) : null;
  const qtyTyped = last(/^Qty typed: ([\d.,]+)/);
  const ba = last(/^Batch Allocation = (.+)$/);
  const nar = last(/^Narration typed, box shows '(.*)'$/);
  return {
    product: (added ? added[1].trim() : "") || productOfJob(q.job_name), code: row ? row[1] : "", uom: row && row[2] ? row[2] : "",
    qty: lw ? lw[2] : qtyTyped ? qtyTyped[1] : undefined, lot, mfg, exp,
    batch_alloc: ba ? ba[1].trim() : "", narration: nar ? nar[1] : "",
  };
}


/* ---- Fast slip (owner 2026-12-12: "print the WIP sticker in 1 minute") ----
   The robot needs 3-4 minutes in PACT, most of it PACT's own time, so the slip cannot wait for the
   post. With Print settings "At Submit" the slip is made from the challan itself the moment it is
   queued: product, batch, quantity, production date, challan number. It carries NO PACT number and
   NO lot number (PACT has not made them yet) and says so. The challan number is the receipt's
   Narration in PACT ("Entered by AI - DASH-WIP-n"), so the slip can be traced. Once the robot has
   posted, Reprint gives the full slip checked against PACT, as before. */
const posted = (q: WipQueueRow) => q.status === "done" && !!q.pact_doc && !/entered by hand|skipped/i.test(q.note || "");
export const wipPosted = posted;

/** A challan the print program prints at Submit: fast print on, submitted after it was turned on. */
export function fastPrintable(q: WipQueueRow, s: WipPrintSettings): boolean {
  if (!s.enabled || s.when !== "submit" || !s.fast_at) return false;
  if (!/^DASH-WIP-\d+$/.test(String(q.ref || ""))) return false;
  if (/entered by hand|skipped/i.test(q.note || "")) return false;
  const t = Date.parse(String(q.created_at || ""));
  return Number.isFinite(t) && t >= Date.parse(s.fast_at);
}

/** "2026-12-12" -> ["12/12/2026", "18/12/2026"] (Mfg = production date, Expiry = + 6 days); null when not a date. */
export function wipLotDates(isoDate: string | null | undefined, days = WIP_EXPIRY_DAYS): [string, string] | null {
  const m = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(t);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  const f = (x: Date) => `${pad2(x.getUTCDate())}/${pad2(x.getUTCMonth() + 1)}/${x.getUTCFullYear()}`;
  return [f(d), f(new Date(t + days * 86400000))];
}

/** One submitted WIP challan -> the fast slip's values, from the challan only. Nothing is read from PACT. */
export function buildWipFastData(q: WipQueueRow): WipPrintData {
  const problems: string[] = [];
  const product = productOfJob(q.job_name).trim();
  if (!product) problems.push("the challan has no job name");
  const qn = Number(q.qty);
  if (!(Number.isFinite(qn) && qn > 0)) problems.push("the challan has no quantity");
  if (!(Number.isInteger(Number(q.batch)) && Number(q.batch) >= 1)) problems.push("the challan has no batch");
  const dates = wipLotDates(q.production_date);
  if (!dates) problems.push("the challan has no production date");
  const values: WipValues = {
    rfp: "", product, code: "", batch_alloc: "Batch " + q.batch, lot: "", mfg: dates ? dates[0] : "", exp: dates ? dates[1] : "",
    qty: qty3(q.qty), uom: "", date_time: slipDateTime(q.created_at), ref: q.ref,
  };
  return { ref: q.ref, entry_id: q.entry_id, posted: false, ready: problems.length === 0, problems, values, fast: true };
}

/** The fast slip as 48-column lines: same look as the full slip, without what only PACT knows. */
export function wipFastSlipLines(v: WipValues): SlipLine[] {
  const L: SlipLine[] = [];
  const rule = () => L.push({ text: "-".repeat(SLIP_COLS) });
  const field = (label: string, value: string, bold = false) => {
    const lab = label.padEnd(16) + ": ";
    wrap(value, SLIP_COLS - lab.length).forEach((l, i) => L.push({ text: (i ? " ".repeat(lab.length) : lab) + l, bold }));
  };
  wrap(COMPANY[0], 32).forEach((t) => L.push({ text: t, bold: true, center: true, big: true }));
  COMPANY.slice(1).forEach((c) => wrap(c, SLIP_COLS).forEach((t) => L.push({ text: t, center: true })));
  rule();
  field("Voucher Type", WIP_VOUCHER_TYPE);
  field("Voucher No", "PACT posting in progress");
  field("Date & Time", v.date_time);
  field("Challan", v.ref, true);
  rule();
  field("Product Name", v.product, true);
  field("Batch Allocation", v.batch_alloc);
  field("Mfg Date", v.mfg || "-");
  field("Expiry Date", v.exp || "-");
  field("Quantity", v.qty, true);
  rule();
  L.push({ text: "" }, { text: "" });
  L.push({ text: "  " + "-".repeat(16) + "        " + "-".repeat(16) });
  L.push({ text: "  " + "MIS".padStart(9).padEnd(16) + "        " + "Production".padStart(13).padEnd(16) });
  return L;
}

/** Which slip a challan gets right now: the checked one once the robot has posted, else the fast one
 *  (only with fast print on), else none. */
export function slipKind(q: WipQueueRow, s: WipPrintSettings): "posted" | "fast" | null {
  if (posted(q)) return "posted";
  return fastPrintable(q, s) ? "fast" : null;
}
