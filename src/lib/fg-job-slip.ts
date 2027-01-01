/**
 * FG job-wise slip (owner's final approval, 31 Dec 2026). One slip for a quantity the operator types on the FG job
 * card, instead of one slip per batch. The slip is the SAME FG slip as today (slipLines / slipEscPos in fg-print.ts:
 * same design, size, font, headings, company lines and signature part); only its values change:
 *   Voucher No       = the PACT FG receipts the slip covers ("FGRN-26-27/9447, FGRN-26-27/9448")
 *   Batch Allocation = their batches ("Batch 1, Batch 2")
 *   Batch No         = their lots, as PACT itself sent them (FG_RECEIPT events), never guessed
 *   Date & Time      = the newest covered receipt's (robot challan: when the robot posted it, as today's slip;
 *                      receipt entered in PACT by hand: when PACT first sent it)
 *   Quantity / UOM   = the typed quantity, in the receipts' unit
 * Rules:
 *   - receipts are used first in, first out (oldest receipt first);
 *   - a receipt already covered by an earlier slip (the old automatic batch slip of its challan, a slip of a receipt
 *     entered by hand, or an earlier job slip) is not covered again;
 *   - the total of all slips of a job never passes the job's Total Punched FG (the PACT FG receipts);
 *   - every covered receipt must be found in PACT's own FG_RECEIPT feed, for this job, with the same quantity and a
 *     lot; otherwise nothing prints and the reason is shown;
 *   - two screens cannot both take the same slip number: a slip number is a create-only file (the second screen's
 *     create fails, it reads again and checks the quantity again);
 *   - printing a slip never writes to PACT, the FG queue, a challan or a sticker job.
 * All I/O goes through `SlipIO` (fg-job-slip-server.ts for the live one; tests and the local mock use memory).
 */
import type { Values } from "./fg-print";   // type only: this file has no runtime imports (node runs its tests as is)

const pad2 = (n: number) => String(n).padStart(2, "0");
/** India time "31/12/2026 10:07:50", exactly as fg-print.ts slipDateTime (today's slip); a test keeps the two equal. */
export function slipTime(iso: string | null | undefined): string {
  const t = Date.parse(String(iso || ""));
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + 330 * 60000);
  return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}
export const SLIP_DIR = "_print/job-slips";
const EPS = 1e-6;
export const r3 = (n: number) => Math.round(n * 1000) / 1000;
export const qty3 = (n: number) => r3(n).toFixed(3);
const up = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim().toUpperCase();
const docUp = (d: unknown) => up(d).replace(/^FGRN-/, "");

/** A stable short key for a job name (folder of its slips). FNV-1a 64 bit, hex; same in the page tests. */
export function jobKey(job: string): string {
  let h = 0xcbf29ce484222325n;
  for (const ch of up(job)) { h ^= BigInt(ch.codePointAt(0) || 0); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  return h.toString(16).padStart(16, "0");
}
export const slipPath = (job: string, no: number) => `${SLIP_DIR}/${jobKey(job)}/${String(no).padStart(5, "0")}.json`;
export const slipRef = (job: string, no: number) => `FGJS-${jobKey(job).slice(0, 10).toUpperCase()}-${no}-SLIP`;

/** The quantity typed: more than 0, 3 decimals at most. null = not usable. */
export function typedQty(v: unknown): number | null {
  const t = typeof v === "number" ? String(v) : String(v ?? "").trim();
  if (!/^\d{1,8}(\.\d{1,3})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? r3(n) : null;
}
export const cleanOperator = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 60);

// ---------------------------------------------------------------- inputs

/** One PACT FG receipt of the job (pact_fg_receipts entries). */
export type Receipt = { doc: string; batch: number; qty: number; date: string; seen?: string | null; units?: string | null; product?: string | null; code?: string | null };
/** A posted robot challan of the job (fg_pact_queue). */
export type Challan = { ref: string; entry_id: number; batch: number; qty: number; pact_doc: string | null; finished_at: string | null };
/** PACT's own FG_RECEIPT post of a voucher (newest post = what PACT has; first = when PACT sent it). */
export type PactPost = { voucher_no: string; received_at: string; production_order: string; items: { batch: string; quantity: number; unit?: string; name?: string }[] };
/** A slip print request from before (print_requests): old automatic / reprinted batch slips. */
export type OldReq = { ref: string; status: string; created_at: string; device_id: string; note?: string | null };
/** One job slip record (create-only file). */
export type SlipRec = {
  no: number; job: string; qty: number; uom: string; at: string; operator: string; device_id: string; device: string;
  ref: string; parts: { doc: string; batch: number; qty: number; lots: string[] }[]; values: Values;
  void?: boolean; void_why?: string;
};

export type SlipIO = {
  receipts(job: string): Promise<Receipt[] | null>;
  challans(job: string): Promise<Challan[] | null>;
  pactPosts(docs: string[]): Promise<PactPost[][] | null>;     // per doc, oldest post first; null = feed not readable
  oldRequests(refs: string[]): Promise<OldReq[] | null>;
  robotProduct(ref: string): Promise<string>;                  // the product name the robot read in PACT ("" = none)
  listSlips(job: string): Promise<SlipRec[] | null>;
  createSlip(path: string, rec: SlipRec): Promise<"ok" | "taken" | "error">;   // create-only
  rewriteSlip(path: string, rec: SlipRec): Promise<boolean>;
  device(id: string): Promise<{ id: string; name: string } | null>;
  queuePrint(device: string, ref: string, values: Values, note: string, now: string): Promise<boolean>;   // today's slip (slipEscPos(slipLines(values)))
  printStatus(refs: string[]): Promise<Map<string, { status: string; device_id: string; at: string }> | null>;
  /** Owner 1 Jan 2027: the Unique Slip ID of slips, by print reference (sql/slip_ids.sql: the slip's own ID, or a new
   *  one the first time it is asked). A slip missing from the answer has no ID now. Not given = no IDs at all. */
  slipIds?(items: { ref: string; at: string; details: Record<string, string> }[]): Promise<Map<string, { id: string; qr: string[] }>>;
};

// ---------------------------------------------------------------- pure parts

/** Oldest receipt first: voucher date, then when our copy first saw it, then the voucher number. */
export function fifoOrder(rs: Receipt[]): Receipt[] {
  return [...rs].sort((a, b) => (a.date || "").localeCompare(b.date || "") || (a.seen || "").localeCompare(b.seen || "")
    || docUp(a.doc).localeCompare(docUp(b.doc), undefined, { numeric: true }));
}

/** "quantity edited to 120" in an old slip request's note = that slip was for 120. */
export function editedQty(note: unknown): number | null {
  const m = /quantity edited to (\d+(?:\.\d+)?)/i.exec(String(note ?? ""));
  return m ? r3(Number(m[1])) : null;
}
const issuedStatus = (s: string) => s !== "failed" && s !== "cancelled";

/** How much of each receipt older slips already cover. Each old slip request ref counts once (a reprint of the same
 *  challan's slip is the same paper again); failed / cancelled prints were never issued. */
export function oldCover(rs: Receipt[], ch: Challan[], reqs: OldReq[]): { byDoc: Map<string, number>; list: { ref: string; doc: string; batch: number; qty: number; at: string; device_id: string; status: string }[] } {
  const qtyOf = new Map(rs.map((r) => [docUp(r.doc), r]));
  const refDoc = new Map<string, { doc: string; qty: number; batch: number }>();
  for (const c of ch) if (c.pact_doc) refDoc.set(up(`${c.ref}-SLIP`), { doc: docUp(c.pact_doc), qty: Number(c.qty) || 0, batch: c.batch });
  const byRef = new Map<string, OldReq[]>();
  for (const q of reqs) (byRef.get(up(q.ref)) || byRef.set(up(q.ref), []).get(up(q.ref))!).push(q);
  const byDoc = new Map<string, number>(), list: ReturnType<typeof oldCover>["list"] = [];
  for (const [ref, qs] of byRef) {
    const live = qs.filter((q) => issuedStatus(q.status));
    const shown = (live.length ? live : qs).slice().sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
    let doc = "", qty = 0, batch = 0;
    const c = refDoc.get(ref);
    if (c) { doc = c.doc; qty = c.qty; batch = c.batch; }
    else { const m = /^(?:FGRN-)?(.+)-SLIP$/.exec(ref); const r = m ? qtyOf.get(docUp(m[1])) : undefined; if (r) { doc = docUp(r.doc); qty = r.qty; batch = r.batch; } }
    if (!doc) continue;
    const e = live.map((q) => editedQty(q.note)).find((n) => n !== null);
    if (e !== undefined && e !== null) qty = e;
    const cap = qtyOf.get(doc)?.qty ?? qty;   // a receipt is never covered more than once over
    if (live.length) byDoc.set(doc, r3(Math.min(Number(cap) || 0, (byDoc.get(doc) || 0) + qty)));
    list.push({ ref, doc, batch, qty, at: shown.created_at, device_id: shown.device_id, status: live.length ? shown.status : shown.status });
  }
  return { byDoc, list };
}

export type Totals = { punched: number; issued: number; available: number; left: Map<string, number> };
/** Punched = every PACT FG receipt of the job. Issued = old slips (issued ones) + job slips still counted.
 *  Available = what is left, and never more than the receipts not yet covered. */
export function totals(rs: Receipt[], cover: Map<string, number>, slips: SlipRec[], voided: Set<number>): Totals {
  const left = new Map<string, number>();
  for (const r of rs) left.set(docUp(r.doc), r3((left.get(docUp(r.doc)) || 0) + (Number(r.qty) || 0)));
  const punched = r3([...left.values()].reduce((a, b) => a + b, 0));
  let issued = 0;
  for (const [d, q] of cover) if (left.has(d)) { issued += q; left.set(d, r3(Math.max(0, left.get(d)! - q))); }
  for (const s of slips) {
    if (s.void || voided.has(s.no)) continue;
    issued += Number(s.qty) || 0;
    for (const p of s.parts) { const d = docUp(p.doc); if (left.has(d)) left.set(d, r3(Math.max(0, left.get(d)! - p.qty))); }
  }
  issued = r3(issued);
  const free = r3([...left.values()].reduce((a, b) => a + b, 0));
  return { punched, issued, available: r3(Math.max(0, Math.min(punched - issued, free))), left };
}

/** The receipts a new slip of `qty` covers, oldest first. null = not enough left. */
export function allocate(rs: Receipt[], left: Map<string, number>, qty: number): { doc: string; batch: number; qty: number }[] | null {
  let need = r3(qty);
  const out: { doc: string; batch: number; qty: number }[] = [];
  for (const r of fifoOrder(rs)) {
    if (need <= EPS) break;
    const l = left.get(docUp(r.doc)) || 0;
    if (l <= EPS) continue;
    const take = r3(Math.min(l, need));
    out.push({ doc: r.doc, batch: r.batch, qty: take });
    left.set(docUp(r.doc), r3(l - take));
    need = r3(need - take);
  }
  return need > EPS ? null : out;
}

/** Checks one receipt against PACT's own FG_RECEIPT posts. Lots, or the reason it cannot be verified. */
export function verifyReceipt(job: string, r: Receipt, posts: PactPost[] | undefined): { lots: string[]; first_at: string } | { why: string } {
  const doc = /^FGRN-/i.test(r.doc) ? r.doc : "FGRN-" + r.doc;
  if (!posts || !posts.length) return { why: `${doc}: PACT has not sent this receipt (no FG receipt post found)` };
  const last = posts[posts.length - 1];
  if (up(last.production_order) !== up(job)) return { why: `${doc}: PACT has it under another job (${String(last.production_order || "none").slice(0, 80)})` };
  const items = (last.items || []).filter((i) => i);
  const sum = r3(items.reduce((a, i) => a + (Number(i.quantity) || 0), 0));
  if (Math.abs(sum - r3(Number(r.qty) || 0)) > 0.0005) return { why: `${doc}: quantity differs (PACT report ${r.qty}, PACT receipt ${sum})` };
  const lots = [...new Set(items.map((i) => String(i.batch || "").trim()).filter(Boolean))];
  if (!lots.length || items.some((i) => !String(i.batch || "").trim())) return { why: `${doc}: PACT sent no lot (Batch No) for it` };
  return { lots, first_at: posts[0].received_at };
}

const listJoin = (xs: string[]) => [...new Set(xs.filter(Boolean))].join(", ");

/** The slip values: today's FG slip with the covered receipts' values. */
export function slipValues(a: {
  parts: { doc: string; batch: number; qty: number; lots: string[]; time: string }[]; qty: number; uom: string; product: string;
}): Values {
  const newest = a.parts.reduce((m, p) => (Date.parse(p.time) > Date.parse(m.time) ? p : m), a.parts[0]);
  return {
    fgrn: listJoin(a.parts.map((p) => (/^FGRN-/i.test(p.doc) ? p.doc : "FGRN-" + p.doc))),
    product: a.product, batch_alloc: listJoin(a.parts.map((p) => `Batch ${p.batch}`)), batch_no: listJoin(a.parts.flatMap((p) => p.lots)),
    mfg: "", exp: "", mfg_iso: "", exp_iso: "", net_weight: "", qty: qty3(a.qty), uom: a.uom, date_time: slipTime(newest.time), qr: "",
  };
}

// ---------------------------------------------------------------- the two calls

type Loaded = { rs: Receipt[]; ch: Challan[]; slips: SlipRec[]; old: ReturnType<typeof oldCover>; status: Map<string, { status: string; device_id: string; at: string }> };
async function load(io: SlipIO, job: string): Promise<Loaded | null> {
  const [rs, ch, slips] = await Promise.all([io.receipts(job), io.challans(job), io.listSlips(job)]);
  if (!rs || !ch || !slips) return null;
  const refs = [...ch.filter((c) => c.pact_doc).map((c) => `${c.ref}-SLIP`), ...rs.map((r) => `${/^FGRN-/i.test(r.doc) ? r.doc : "FGRN-" + r.doc}-SLIP`)];
  const reqs = refs.length ? await io.oldRequests(refs) : [];
  const status = slips.length ? await io.printStatus(slips.map((s) => s.ref)) : new Map();
  if (!reqs || !status) return null;
  return { rs, ch, slips: slips.sort((a, b) => a.no - b.no), old: oldCover(rs, ch, reqs), status };
}
/** A job slip whose print failed or was cancelled at the screen was never issued: not counted. */
const voidedOf = (L: Loaded) => new Set(L.slips.filter((s) => { const st = L.status.get(up(s.ref)); return st && !issuedStatus(st.status); }).map((s) => s.no));
const unitOf = (rs: Receipt[]) => { const u = [...new Set(rs.map((r) => String(r.units || "").trim()).filter(Boolean))]; return u.length === 1 ? u[0] : ""; };

export type HistoryRow = { no: number | null; kind: "job" | "batch"; ref: string; qty: number; uom: string; at: string; operator: string; device: string; device_id: string;
  status: string; counted: boolean; vouchers: string; batches: string; lots: string; slip_id: string };
export type View = { ok: true; job: string; punched: number; issued: number; available: number; uom: string; count: number; rows: HistoryRow[] };

/** `ids` (the Slip History only, not the Jobs List totals): each issued slip's Unique Slip ID; an older slip gets its
 *  stable ID here the first time it is shown (no slip, print or PACT entry is made for that). */
export async function jobSlipView(io: SlipIO, job: string, ids = false): Promise<View | { ok: false; error: string }> {
  if (!up(job)) return { ok: false, error: "bad_input" };
  const L = await load(io, job);
  if (!L) return { ok: false, error: "unavailable" };
  const voided = voidedOf(L), t = totals(L.rs, L.old.byDoc, L.slips, voided), uom = unitOf(L.rs);
  const rows: HistoryRow[] = [];
  for (const o of L.old.list) {
    const st = L.status.get(up(o.ref));
    rows.push({ no: null, kind: "batch", ref: o.ref, qty: o.qty, uom, at: o.at, operator: "", device: "", device_id: o.device_id, status: st ? st.status : o.status,
      counted: issuedStatus(o.status), vouchers: /^FGRN-/i.test(o.doc) ? o.doc : "FGRN-" + o.doc, batches: o.batch ? `Batch ${o.batch}` : "", lots: "", slip_id: "" });
  }
  for (const s of L.slips) {
    const st = L.status.get(up(s.ref));
    rows.push({ no: s.no, kind: "job", ref: s.ref, qty: s.qty, uom: s.uom, at: s.at, operator: s.operator, device: s.device, device_id: s.device_id,
      status: s.void ? "not sent" : st ? st.status : "unknown", counted: !s.void && !voided.has(s.no),
      vouchers: s.values.fgrn, batches: s.values.batch_alloc, lots: s.values.batch_no, slip_id: "" });
  }
  if (ids && io.slipIds) {
    // a challan's batch slip was issued when its receipt was posted; any other slip when it was first sent to print
    const postedAt = new Map(L.ch.filter((c) => c.finished_at).map((c) => [up(`${c.ref}-SLIP`), c.finished_at as string]));
    const product = new Map(L.slips.map((s) => [up(s.ref), s.values.product]));
    const ask = rows.filter((r) => r.counted || (r.kind === "job" && r.status !== "not sent"));
    const got = await io.slipIds(ask.map((r) => ({ ref: r.ref, at: postedAt.get(up(r.ref)) || r.at,
      details: { job, product: product.get(up(r.ref)) || "", batch: r.batches, qty: qty3(r.qty), uom: r.uom, receipt: r.vouchers, lots: r.lots } }))).catch(() => null);
    if (got) for (const r of rows) r.slip_id = got.get(up(r.ref))?.id || "";
  }
  rows.sort((a, b) => b.at.localeCompare(a.at));
  return { ok: true, job, punched: t.punched, issued: t.issued, available: t.available, uom, count: rows.length, rows };
}

/** Owner 31 Dec 2026 (FG Jobs List, "Slip Quantity vs Punched FG" column): the slip totals of many jobs at once.
 *  Same numbers as each job's Slip History (jobSlipView): quantities, never slip counts; reprints of one slip count
 *  once; failed prints are not counted. A job that cannot be read now is null (the list shows a dash). */
export type Totals1 = { punched: number; issued: number; available: number; uom: string; count: number };
export async function jobSlipTotals(io: SlipIO, jobs: unknown): Promise<{ ok: true; jobs: Record<string, Totals1 | null> } | { ok: false; error: string }> {
  if (!Array.isArray(jobs)) return { ok: false, error: "bad_input" };
  const names = [...new Set(jobs.map((j) => String(j ?? "").replace(/\s+/g, " ").trim().slice(0, 300)).filter(Boolean))];
  if (!names.length || names.length > 80) return { ok: false, error: "bad_input" };
  const out: Record<string, Totals1 | null> = {};
  for (let i = 0; i < names.length; i += 6) {   // six jobs at a time: a date has about 25
    await Promise.all(names.slice(i, i + 6).map(async (n) => {
      const v = await jobSlipView(io, n).catch(() => null);
      out[n] = v && v.ok ? { punched: v.punched, issued: v.issued, available: v.available, uom: v.uom, count: v.count } : null;
    }));
  }
  return { ok: true, jobs: out };
}

export type PrintResult = { ok: true; no: number; qty: number; uom: string; device: string; device_id: string; ref: string; values: Values; view: View }
  | { ok: false; error: string; why?: string[]; available?: number };

export async function jobSlipPrint(io: SlipIO, a: { job: unknown; qty: unknown; device_id: unknown; operator: unknown; now: string }): Promise<PrintResult> {
  const job = String(a.job ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!job) return { ok: false, error: "bad_input" };
  const qty = typedQty(a.qty);
  if (qty === null) return { ok: false, error: "bad_qty" };
  const devId = typeof a.device_id === "string" && /^[0-9a-f-]{36}$/i.test(a.device_id) ? a.device_id.toLowerCase() : "";
  if (!devId) return { ok: false, error: "no_screen" };
  const dev = await io.device(devId);
  if (!dev) return { ok: false, error: "no_screen" };
  const operator = cleanOperator(a.operator);
  for (let attempt = 0; attempt < 4; attempt++) {
    const L = await load(io, job);
    if (!L) return { ok: false, error: "unavailable" };
    if (!L.rs.length) return { ok: false, error: "no_receipts", available: 0 };
    const t = totals(L.rs, L.old.byDoc, L.slips, voidedOf(L));
    if (qty > t.available + EPS) return { ok: false, error: "over_available", available: t.available };
    const parts = allocate(L.rs, new Map(t.left), qty);
    if (!parts) return { ok: false, error: "over_available", available: t.available };
    // every covered receipt is checked against PACT's own post of it, and must have a lot
    const posts = await io.pactPosts(parts.map((p) => p.doc));
    if (!posts) return { ok: false, error: "pact_unavailable", why: ["PACT's receipt feed could not be read now, so the lots cannot be checked. Try again in a minute."] };
    const why: string[] = [];
    const byDoc = new Map(L.rs.map((r) => [docUp(r.doc), r]));
    const robotOf = new Map(L.ch.filter((c) => c.pact_doc && c.finished_at).map((c) => [docUp(c.pact_doc), c]));
    const full = parts.map((p, i) => {
      const r = byDoc.get(docUp(p.doc))!;
      const v = verifyReceipt(job, r, posts[i]);
      if ("why" in v) { why.push(v.why); return null; }
      const c = robotOf.get(docUp(p.doc));
      return { ...p, lots: v.lots, time: (c && c.finished_at) || v.first_at };
    });
    if (why.length) return { ok: false, error: "not_verified", why };
    const covered = parts.map((p) => byDoc.get(docUp(p.doc))!);
    const uom = unitOf(covered);
    if (!uom) return { ok: false, error: "not_verified", why: ["The unit (UOM) of the receipts is not known or not the same for all of them."] };
    // product name: as today's slip has it (what the robot read on the PACT line), else PACT's report name
    const newestRobot = L.ch.filter((c) => c.pact_doc && c.finished_at).sort((x, y) => (y.finished_at || "").localeCompare(x.finished_at || ""))[0];
    const product = (newestRobot ? await io.robotProduct(newestRobot.ref) : "") || String(covered.find((r) => r.product)?.product || "").trim();
    if (!product) return { ok: false, error: "not_verified", why: ["The product name of the receipts is not known."] };
    const values = slipValues({ parts: full as { doc: string; batch: number; qty: number; lots: string[]; time: string }[], qty, uom, product });
    const no = (L.slips.length ? Math.max(...L.slips.map((s) => s.no)) : 0) + 1;
    const rec: SlipRec = { no, job, qty, uom, at: a.now, operator, device_id: dev.id, device: dev.name, ref: slipRef(job, no),
      parts: (full as { doc: string; batch: number; qty: number; lots: string[] }[]).map((p) => ({ doc: p.doc, batch: p.batch, qty: p.qty, lots: p.lots })), values };
    const c = await io.createSlip(slipPath(job, no), rec);
    if (c === "error") return { ok: false, error: "unavailable" };
    if (c === "taken") continue;   // another screen took this number a moment ago: read again, check again
    // owner 1 Jan 2027: the slip's Unique Slip ID + QR code, taken only now that this screen holds the slip number
    // (the ID is kept by the slip's print reference, so it can never change or go to another slip). No ID = as before.
    // Second request, 1 Jan 2027: the PACT product code of the covered receipts goes in the ID (FG-FG0356-20270101-000048)
    // and the QR code holds the slip's details. Receipts with no code, or with different codes: the ID without a code.
    const codes = [...new Set(covered.map((r) => up(r.code)).filter(Boolean))];
    const sid = io.slipIds ? (await io.slipIds([{ ref: rec.ref, at: a.now, details: { job, product, batch: values.batch_alloc, qty: values.qty, uom, receipt: values.fgrn, lots: values.batch_no,
      date: values.date_time, ...(codes.length === 1 ? { code: codes[0] } : {}) } }]).catch(() => null))?.get(up(rec.ref)) : null;
    if (sid) { values.slip_id = sid.id; values.slip_qr = sid.qr; }
    const sent = await io.queuePrint(dev.id, rec.ref, values, `FG job slip ${no} (${qty3(qty)} ${uom}) asked on the FG page by ${operator || "operator"}`, a.now);
    if (!sent) {
      await io.rewriteSlip(slipPath(job, no), { ...rec, void: true, void_why: "could not be put in the print queue" });
      return { ok: false, error: "unavailable" };
    }
    const view = await jobSlipView(io, job, true);
    return { ok: true, no, qty, uom, device: dev.name, device_id: dev.id, ref: rec.ref, values, view: view.ok ? view : { ok: true, job, punched: t.punched, issued: r3(t.issued + qty), available: r3(t.available - qty), uom, count: 0, rows: [] } };
  }
  return { ok: false, error: "busy" };
}
