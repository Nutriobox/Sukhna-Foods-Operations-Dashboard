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
export type SlipLine = { text: string; bold?: boolean; center?: boolean; big?: boolean; qr?: string[]; qrDot?: number; sign?: boolean };
/** Owner 2 Jan 2027 ("reduce the QR Code size by approximately another 15%", WIP slip only): 4 printer dots a module
 *  (was 5) with the stronger level M (53 modules): 212 dots against 245 = 13.5 % smaller, 26.5 mm, 2 mm white around. */
export const WIP_QR_DOT = 3;   // owner 2 Jan 2027 (compact slip): 3 dots, the same as the FG slip (fg-print.ts SLIP_QR_DOT)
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
};
export const WIP_DEFAULT_SETTINGS: WipPrintSettings = {
  enabled: false, enabled_at: null, printer: "", printer_ip: "", format: "label", label_w_mm: 101.6, label_h_mm: 101.6,
};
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
  return {
    settings: {
      enabled, enabled_at: !enabled ? null : wasOn ? prev!.enabled_at : prev === null && at ? at : nowIso,
      printer, printer_ip: ip, format: r.format === "receipt" ? "receipt" : "label",
      label_w_mm: mm(r.label_w_mm, WIP_DEFAULT_SETTINGS.label_w_mm, "label width"),
      label_h_mm: mm(r.label_h_mm, WIP_DEFAULT_SETTINGS.label_h_mm, "label height"),
    },
    errors,
  };
}

export type WipQueueRow = {
  ref: string; entry_id: number; production_date: string; job_name: string | null;
  batch: number; qty: number; status: string; pact_doc: string | null; finished_at: string | null; note?: string | null;
};
/** What the robot read on PACT's own form before Post (result.json "slip" of the run). */
export type WipRobotSlip = {
  product?: string; code?: string; uom?: string; qty?: number | string; batch_alloc?: string;
  lot?: string; mfg?: string; exp?: string; narration?: string;
} | null;
export type WipValues = {
  rfp: string; product: string; code: string; batch_alloc: string; lot: string; mfg: string; exp: string;
  qty: string; uom: string; date_time: string; ref: string;
  /** Owner 1 Jan 2027: the slip's Unique Slip ID (sql/slip_ids.sql) and its QR code as rows of "0" / "1".
   *  Not set = the slip exactly as before. */
  slip_id?: string; slip_qr?: string[];
};
export type WipPrintData = { ref: string; entry_id: number; posted: boolean; ready: boolean; problems: string[]; values: WipValues };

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
  if (v.slip_id) field("Slip ID", v.slip_id, true);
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
  // Owner 2 Jan 2027 (compact slip): the QR code on the left, MIS / Production on the right, one block; the same block
  // as the FG slip (fg-print.ts slipQrLines). A slip with no ID: the signature lines as before.
  const qrOk = !!v.slip_id && Array.isArray(v.slip_qr) && v.slip_qr.length >= 21 && v.slip_qr.length <= 77;
  if (qrOk) L.push({ text: "", qr: v.slip_qr, qrDot: WIP_QR_DOT, sign: true });
  else {
    L.push({ text: "" }, { text: "" });
    L.push({ text: "  " + "-".repeat(16) + "        " + "-".repeat(16) });
    L.push({ text: "  " + "MIS".padStart(9).padEnd(16) + "        " + "Production".padStart(13).padEnd(16) });
  }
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

/* ---- Each slip prints on the screen it came from (owner 2026-12-25: "WIP submitted from MIS Screen must print only on
   the slip printer connected to MIS Screen ... do not use a common or global default printer"). The screen's id is noted
   when the challan is submitted (or Reprint is pressed); the print program draws the slip as before and the slip goes in
   that screen's own print queue (print_requests, size "slip"), which only that screen's Sukhna Print app reads. ---- */
export const SLIP_ONLINE_S = 180;          // a screen that reported within this many seconds is on
export const SLIP_WAIT_S = 180;            // a slip the screen has not taken by then is withdrawn, so it cannot print late
export const SLIP_REPORT_S = 900;          // taken, but the screen never said printed or failed
export type SlipScreen = { id: string; name: string; active: boolean; last_seen: string | null; printers: unknown };
export type SlipRequest = { id: number; status: string; note: string | null; created_at: string; updated_at: string };

/** Pure, tested. Where the screen of a challan is noted. */
export const slipScreenPath = (entryId: number) => `_print/wip-screens/${entryId}.json`;
export const slipRef = (ref: string) => `${ref}-SLIP`;
/** Pure, tested. The slip printer reported by a screen's app and connected now. */
export function hasSlipPrinter(printers: unknown): boolean {
  return Array.isArray(printers) && printers.some((p) => !!p && p.connected === true && /^TVS$/i.test(String(p.maker || "").trim()));
}
/** Pure, tested. Why the slip cannot print on its own screen now, or "" when it can. Never names another screen. */
export function slipScreenProblem(noted: string | null, d: SlipScreen | null, now: number): string {
  if (!noted) return "slip NOT printed: this challan was not entered on a registered screen. Press Reprint on the screen that should print it";
  if (!d || !d.active) return "slip NOT printed: the screen it was entered on is no longer registered. Press Reprint on the screen that should print it";
  const seen = Date.parse(String(d.last_seen || ""));
  if (!Number.isFinite(seen) || now - seen > SLIP_ONLINE_S * 1000) return `slip NOT printed: ${d.name} is offline. Open Sukhna Print on it, then press Reprint`;
  if (!hasSlipPrinter(d.printers)) return `slip NOT printed: no slip printer is connected to ${d.name}. Connect it, then press Reprint`;
  return "";
}
/** Pure, tested. A print job handed to a screen keeps the queue number in its note while it waits. */
export const sentNote = (id: number, screen: string) => `sent #${id} to ${screen}`.slice(0, 200);
export function sentId(note: string | null | undefined): number | null { const m = /^sent #(\d+) to /.exec(String(note || "")); return m ? Number(m[1]) : null; }
export const sentScreen = (note: string | null | undefined) => String(note || "").replace(/^sent #\d+ to /, "") || "the screen";
/** Pure, tested. What the screen's queue says about a slip: still waiting, printed, failed (with the reason), or
 *  "withdraw" = nobody took it in time. */
export function slipOutcome(r: SlipRequest | null, screen: string, now: number): { state: "wait" | "printed" | "failed" | "withdraw"; note: string } {
  if (!r) return { state: "failed", note: `slip NOT printed on ${screen}: its print job is gone. Press Reprint` };
  if (r.status === "printed") return { state: "printed", note: "" };
  if (r.status === "queued") return now - Date.parse(r.created_at) > SLIP_WAIT_S * 1000
    ? { state: "withdraw", note: `slip NOT printed: ${screen} did not take it (offline?). Open Sukhna Print on it, then press Reprint` } : { state: "wait", note: "" };
  if (r.status === "sending") return now - Date.parse(r.updated_at) > SLIP_REPORT_S * 1000
    ? { state: "failed", note: `${screen} took the slip but did not say if it printed. Check the paper before Reprint` } : { state: "wait", note: "" };
  if (r.status === "cancelled" && now - Date.parse(r.updated_at) < 30_000) return { state: "wait", note: "" };   // being handed over
  return { state: "failed", note: `slip NOT printed on ${screen}: ${r.note || "print failed"}`.slice(0, 400) };
}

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
