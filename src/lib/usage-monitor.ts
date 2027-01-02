/**
 * Live Usage Monitor on the Production Tracking Overview page (owner 2 Jan 2027). READ-ONLY: pure functions that
 * turn records the system already keeps into the monitor's summary, comparison and activity rows. No network here,
 * nothing written anywhere (the route /api/usage-monitor does the reading).
 *
 * Counting rules (the same idea as the daily usage report, without PACT's narration, which is not copied live):
 *   Dashboard   = a voucher the Dashboard's own robot posted: queue row done, pact_doc set, not "entered by hand".
 *   Direct PACT = a voucher in PACT's receipt copy (WIP / FG) or Process Flow (Secondary) that no queue row claims,
 *                 or that a queue row only linked ("entered by hand in PACT as ...").
 *   Each voucher is counted once, by its number (prefix and case ignored). Processing / failed rows are shown in the
 *   activity table but never counted as transactions. Missing sources are "unavailable", never 0.
 */

export type Module = "wip" | "fg" | "sp";
export const MODULES: { key: Module; label: string }[] = [
  { key: "wip", label: "WIP" }, { key: "fg", label: "FG" }, { key: "sp", label: "Secondary" },
];
export const IST_MIN = 330;

/** "FGRN-26-27/9371", "26-27/9371", "fgrn-26-27/9371" -> "26-27/9371" (voucher number without its prefix). */
export function docKey(doc: unknown): string {
  const m = /(\d{2}-\d{2}\/\d+)\s*$/.exec(String(doc ?? "").trim());
  return m ? m[1] : "";
}
/** IST calendar day of an instant. */
export const istDay = (iso: unknown): string => {
  const t = Date.parse(String(iso ?? ""));
  return Number.isFinite(t) ? new Date(t + IST_MIN * 60000).toISOString().slice(0, 10) : "";
};
export const inDays = (day: string, from: string, to: string) => !!day && day >= from && day <= to;
/** [start, end) of IST days from..to as ISO instants. */
export function windowIso(from: string, to: string): { a: string; b: string } {
  const a = Date.parse(`${from}T00:00:00Z`) - IST_MIN * 60000;
  const b = Date.parse(`${to}T00:00:00Z`) + 86400000 - IST_MIN * 60000;
  return { a: new Date(a).toISOString(), b: new Date(b).toISOString() };
}
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** from / to as asked, today when missing, never more than maxDays long, never reversed. */
export function cleanRange(from: unknown, to: unknown, nowMs: number, maxDays = 31): { from: string; to: string } | null {
  const today = istDay(new Date(nowMs).toISOString());
  const f = DAY_RE.test(String(from ?? "")) ? String(from) : today;
  const t = DAY_RE.test(String(to ?? "")) ? String(to) : f;
  if (t < f) return null;
  if ((Date.parse(t) - Date.parse(f)) / 86400000 > maxDays - 1) return null;
  return { from: f, to: t };
}

/** The product part of a job name: "Created by AI - VADA PAO (70 GMS/8 PCS PACK) 02-01-2027 10BATCH" -> "VADA PAO (70 GMS/8 PCS PACK)". */
export function productOf(job: unknown): string {
  return String(job ?? "").replace(/^\s*created by ai\s*-\s*/i, "")
    .replace(/\s+\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b.*$/i, "").replace(/\s+/g, " ").trim();
}

/** Screen area from a print device name (names as on the Devices window). */
export function areaOf(deviceName: unknown): string {
  const n = String(deviceName ?? "").toLowerCase();
  if (/momo/.test(n)) return "Momo Area";
  if (/cold/.test(n)) return "Cold Section";
  if (/mis/.test(n)) return "MIS";
  return n ? String(deviceName) : "";
}
/** Robot server -> screen (owner 23 Dec: MIS Screen is served by dev-1, Cold Section by dev-2). */
export const SERVER_AREA: Record<string, string> = { "sukhna-dev-1-ls": "MIS", "sukhna-dev-2-ls": "Cold Section" };

/** How many stickers one TSPL file prints: the sum of its PRINT commands ("PRINT 3" / "PRINT 1,2"). */
export function countLabels(text: string): number | null {
  let labels = 0, cmds = 0, m: RegExpExecArray | null;
  const re = /(?:^|[\r\n])[ \t]*PRINT[ \t]+(-?\d+)[ \t]*(?:,[ \t]*(\d+))?/g;
  while ((m = re.exec(text))) { cmds++; labels += (Math.abs(+m[1]) || 1) * (m[2] ? +m[2] || 1 : 1); }
  return cmds ? labels : null;
}

export type QueueRow = {
  ref: string; entry_id: number; job_key?: string | null; job_name: string; batch?: number | null; qty?: number | null;
  pact_qty?: number | null; status: string; pact_doc?: string | null; note?: string | null;
  created_at: string; finished_at?: string | null; server?: string | null;
};
export type Receipt = { module: Module; doc: string; qty: number; date: string; seen?: string | null; units?: string | null; code?: string | null; product?: string | null; job?: string | null };
export type PrintReq = { id: number; ref: string; size?: string | null; status: string; device_id?: string | null; created_at: string; printed_at?: string | null; note?: string | null; copies?: number | null; labels?: number | null };
export type Device = { id: string; name: string };
export type Otp = { ref?: string | null; doc?: string | null; operator?: string | null; created_at: string };

export type Row = {
  key: string; at: string; time_known: boolean; module: Module; kind: "transaction" | "job_slip";
  product: string; code: string; batch: number | null; qty: number | null; uom: string;
  stickers: number | null; stickers_pending: boolean; slips: number; slip_qty: number | null;
  screen: string; operator: string; source: "Dashboard" | "Direct PACT"; status: "Processing" | "Successful" | "Failed";
  doc: string; ref: string; note: string;
};

const handEntered = (note: unknown) => /entered by hand|skipped/i.test(String(note ?? ""));
const statusOf = (s: string): Row["status"] => (s === "done" ? "Successful" : s === "failed" || s === "cancelled" ? "Failed" : "Processing");
const issued = (p: PrintReq) => p.status === "printed";
const PREFIX: Record<Module, string> = { wip: "RFP", fg: "FGRN", sp: "SSP" };

/** The print jobs that belong to one entry or voucher: stickers by entry / voucher number, slips by entry / voucher. */
export function printsFor(m: Module, entryId: number | null, doc: string, prints: PrintReq[]) {
  const no = docKey(doc).split("/")[1] || "";
  const dk = docKey(doc);
  const tag = m === "wip" ? "WIP" : m === "fg" ? "FG" : "SP";
  const isSticker = (r: string) => (entryId != null && r === `DASH-${tag}-${entryId}`) || (!!no && r === `${PREFIX[m]}-${no}`);
  const isSlip = (r: string) => (entryId != null && r === `DASH-${tag}-${entryId}-SLIP`) || (!!dk && /-SLIP$/i.test(r) && docKey(r.replace(/-SLIP$/i, "")) === dk && r.toUpperCase().startsWith(PREFIX[m]));
  return {
    stickers: prints.filter((p) => m !== "wip" && isSticker(p.ref) && issued(p)),
    slips: prints.filter((p) => isSlip(p.ref) && issued(p)),
    any: prints.filter((p) => isSticker(p.ref) || isSlip(p.ref)),
  };
}
const sumStickers = (ps: PrintReq[]) => {
  let n = 0, pending = false;
  for (const p of ps) { if (p.labels == null) { pending = true; continue; } n += p.labels * (p.size === "small" ? 2 : 1) * Math.max(1, Number(p.copies) || 1); }
  return { n, pending };
};

export type Inputs = {
  from: string; to: string;
  queues: Partial<Record<Module, QueueRow[] | null>>;      // rows created in the window (null = not readable)
  claimed: Partial<Record<Module, Map<string, QueueRow> | null>>;   // every queue row with a voucher, by docKey
  receipts: Partial<Record<Module, Receipt[] | null>>;    // PACT copies (null = not readable)
  prints: PrintReq[] | null;
  devices: Device[] | null;
  fgDevice: Map<number, string>;                          // fg_print_jobs: entry_id -> device_id
  otps: Otp[] | null;
  jobSlips?: Map<string, { qty: number; uom: string; operator: string; job: string }>;   // FG job slip files, by print ref
};

/** Summary, comparison and activity rows. */
export function build(inp: Inputs) {
  const devName = new Map((inp.devices || []).map((d) => [d.id, d.name]));
  const screenOf = (id: string | null | undefined) => (id ? areaOf(devName.get(id) || "") : "");
  const prints = inp.prints || [];
  const opByRef = new Map<string, string>();
  for (const o of inp.otps || []) { const who = String(o.operator || "").trim(); if (!who) continue; if (o.ref) opByRef.set(o.ref, who); if (o.doc) opByRef.set(docKey(o.doc), who); }
  const rows: Row[] = [];
  const counts: Record<Module, { dashboard: number | null; direct: number | null }> = { wip: { dashboard: 0, direct: 0 }, fg: { dashboard: 0, direct: 0 }, sp: { dashboard: 0, direct: 0 } };
  const counted = new Set<string>();                        // module|docKey: each voucher once

  for (const { key: m } of MODULES) {
    const q = inp.queues[m], rc = inp.receipts[m], claimed = inp.claimed[m];
    if (!q) counts[m].dashboard = null;
    if (!rc || !claimed) counts[m].direct = null;
    const uomByDoc = new Map((rc || []).map((r) => [docKey(r.doc), r.units || ""]));
    const recByDoc = new Map((rc || []).map((r) => [docKey(r.doc), r]));

    for (const r of q || []) {
      const dk = docKey(r.pact_doc);
      const p = printsFor(m, r.entry_id, r.pact_doc || "", prints);
      const st = sumStickers(p.stickers);
      const shown = p.any.find((x) => x.device_id)?.device_id || (m === "fg" ? inp.fgDevice.get(r.entry_id) : null);
      const linked = r.status === "done" && handEntered(r.note);
      const rec = recByDoc.get(dk);
      const qty = r.status === "done" ? (r.pact_qty ?? rec?.qty ?? r.qty ?? null) : (r.qty ?? null);
      rows.push({
        key: r.ref, at: r.finished_at && r.status === "done" ? r.finished_at : r.created_at, time_known: true, module: m, kind: "transaction",
        product: rec?.product || productOf(r.job_name), code: rec?.code || String(r.job_key || ""), batch: r.batch ?? null,
        qty, uom: (dk && uomByDoc.get(dk)) || (m === "sp" ? "Carton" : ""),
        stickers: m === "wip" ? null : st.n, stickers_pending: st.pending, slips: p.slips.length, slip_qty: p.slips.length ? qty : null,
        screen: screenOf(shown) || (r.server ? SERVER_AREA[r.server] || "" : ""), operator: opByRef.get(r.ref) || (dk ? opByRef.get(dk) : "") || "—",
        source: linked ? "Direct PACT" : "Dashboard", status: statusOf(r.status), doc: r.pact_doc || "", ref: r.ref,
        note: linked ? "made in PACT, linked by the Dashboard" : r.status === "failed" ? String(r.note || "").slice(0, 160) : "",
      });
      if (r.status === "done" && dk && !counted.has(`${m}|${dk}`)) {
        const day = istDay(r.finished_at || r.created_at);
        if (inDays(day, inp.from, inp.to)) {
          counted.add(`${m}|${dk}`);
          if (linked) { if (counts[m].direct != null) counts[m].direct!++; } else if (counts[m].dashboard != null) counts[m].dashboard!++;
        }
      }
    }

    // PACT vouchers no Dashboard row claims = Direct PACT
    for (const v of rc || []) {
      const dk = docKey(v.doc);
      if (!dk || counted.has(`${m}|${dk}`)) continue;
      const day = v.seen ? istDay(v.seen) : v.date;
      if (!inDays(day, inp.from, inp.to)) continue;
      const c = claimed?.get(dk);
      if (c && !handEntered(c.note)) { counted.add(`${m}|${dk}`); continue; }   // a Dashboard voucher made before this window's queue rows
      if (c) continue;                                                          // linked: its queue row was counted above (or is outside the window)
      counted.add(`${m}|${dk}`);
      if (counts[m].direct != null) counts[m].direct!++;
      const p = printsFor(m, null, v.doc, prints);
      const st = sumStickers(p.stickers);
      rows.push({
        key: `${PREFIX[m]}-${dk}`, at: v.seen || `${v.date}T00:00:00+05:30`, time_known: !!v.seen, module: m, kind: "transaction",
        product: v.product || productOf(v.job), code: v.code || "", batch: null, qty: v.qty, uom: v.units || (m === "sp" ? "Carton" : ""),
        stickers: m === "wip" ? null : st.n, stickers_pending: st.pending, slips: p.slips.length, slip_qty: p.slips.length ? v.qty : null,
        screen: screenOf(p.any.find((x) => x.device_id)?.device_id) || "PACT", operator: opByRef.get(dk) || "—",
        source: "Direct PACT", status: "Successful", doc: v.doc, ref: "", note: "",
      });
    }
  }

  // FG job slips (slip per job, not a transaction): "FG job slip 3 (120 Container) asked on the FG page by Rahul"
  for (const p of prints) {
    if (!/^FGJS-/i.test(p.ref) || !inDays(istDay(p.created_at), inp.from, inp.to)) continue;
    const m = /FG job slip (\d+) \((\d+(?:\.\d+)?) ([^)]*)\) asked on the FG page by (.*)$/i.exec(String(p.note || ""));
    const f = inp.jobSlips?.get(p.ref);
    const no = /-(\d+)-SLIP$/i.exec(p.ref)?.[1] || (m ? m[1] : "");
    const qty = f ? f.qty : m ? Number(m[2]) : null;
    const who = (f ? f.operator : m ? m[4] : "").trim();
    rows.push({
      key: `js-${p.id}`, at: p.created_at, time_known: true, module: "fg", kind: "job_slip",
      product: f ? productOf(f.job) : "FG job slip", code: no ? `job slip ${no}` : "", batch: null, qty, uom: f ? f.uom : m ? m[3] : "",
      stickers: null, stickers_pending: false, slips: issued(p) ? 1 : 0, slip_qty: issued(p) ? qty : null, screen: screenOf(p.device_id),
      operator: who && who !== "operator" ? who : "—", source: "Dashboard",
      status: issued(p) ? "Successful" : p.status === "failed" || p.status === "cancelled" ? "Failed" : "Processing", doc: "", ref: p.ref, note: "",
    });
  }

  for (const r of rows) { const t = Date.parse(r.at); if (Number.isFinite(t)) r.at = new Date(t).toISOString(); }
  rows.sort((a, b) => b.at.localeCompare(a.at));
  const mod = (m: Module) => {
    const c = counts[m];
    const total = c.dashboard != null && c.direct != null ? c.dashboard + c.direct : null;
    return { ...c, total, usage: total ? Math.round((1000 * c.dashboard!) / total) / 10 : null };
  };
  const by = { wip: mod("wip"), fg: mod("fg"), sp: mod("sp") };
  const all = MODULES.every(({ key }) => by[key].total != null);
  const dash = all ? MODULES.reduce((a, { key }) => a + by[key].dashboard!, 0) : null;
  const direct = all ? MODULES.reduce((a, { key }) => a + by[key].direct!, 0) : null;
  const tx = rows.filter((r) => r.kind === "transaction");
  return {
    comparison: by,
    summary: {
      dashboard: dash, direct, usage: dash != null && direct != null && dash + direct ? Math.round((1000 * dash) / (dash + direct)) / 10 : null,
      processing: tx.filter((r) => r.status === "Processing").length, failed: tx.filter((r) => r.status === "Failed").length,
      stickers: inp.prints ? rows.reduce((a, r) => a + (r.stickers || 0), 0) : null,
      slips: inp.prints ? rows.reduce((a, r) => a + r.slips, 0) : null,
    },
    rows,
  };
}
