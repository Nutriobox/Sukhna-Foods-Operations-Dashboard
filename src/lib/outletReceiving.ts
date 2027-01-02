/**
 * Stock Outward to Outlet documents for "Outlet Stock Receiving and Scanning" (owner 2 Jan 2027). Pure functions. Test: tests/outlet-receiving.test.mjs
 *
 * Two readings of the same PACT document are put together, both only read:
 *   report  PACT's "Stock Outlet Outward (Transfer Location)" report, read hourly into pact_stock_outlet_outward. Has the issue type and the
 *           narration, but its reader adds lines of the same product, batch and unit together, and keeps a line that was later taken out in PACT.
 *   posts   the document as PACT itself sent it within seconds of every save (pact_events). Has every line separately.
 * December 2026: 515 of 516 documents had the same quantities in both; the other one (SOT-AF/26-27/5056) had a line taken out in PACT.
 */
import { fold, type Fold } from "./pactTally/hits";

export type ReportLine = { product_name: string; unit: string | null; outlet_qty: number | string | null; batch_no: string | null; outlet_issue_type: string | null; narration: string | null };
export type Post = { id: number; received_at: string; raw: { voucher_date?: string; party?: { name?: string }; items?: Item[] } };
type Item = { code?: string; name?: string; unit_name?: string; qty?: number | string; batch_no?: string; mfg_date?: string; exp_date?: string };
export type Line = { code: string; name: string; unit: string; qty: number; batch: string; mfg: string; exp: string; type: string; narration: string };

const s = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}/.test(s(v)) ? s(v).slice(0, 10) : "");
const keyOf = (name: unknown, batch: unknown) => s(name).toLowerCase() + "|" + s(batch).toUpperCase();
const totals = (rows: [string, number][]) => { const m = new Map<string, number>(); for (const [k, q] of rows) m.set(k, Math.round(((m.get(k) || 0) + q) * 1000) / 1000); return m; };
const same = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...a].every(([k, q]) => Math.abs((b.get(k) ?? NaN) - q) < 0.0005);
const itemsOf = (raw: Post["raw"] | null | undefined) => (Array.isArray(raw?.items) ? (raw!.items as Item[]) : []);

/** Every line of one document, and where it stands. `note` is for the person; "" = report and PACT's message agree. */
export function documentLines(report: ReportLine[], posts: Post[], reportReadAt: string | null): { lines: Line[]; exact: boolean; note: string } {
  const list = posts.filter((p) => itemsOf(p.raw).length).sort((a, b) => a.id - b.id);
  let f: Fold | null = null; for (const p of list) f = fold(f, p.raw);
  const types = [...new Set(report.map((r) => s(r.outlet_issue_type)).filter(Boolean))], narr = [...new Set(report.map((r) => s(r.narration)).filter(Boolean))];
  const typeOf = new Map(report.map((r) => [keyOf(r.product_name, r.batch_no), r]));
  const fromPost = (raw: Post["raw"]): Line[] => itemsOf(raw).map((i) => { const r = typeOf.get(keyOf(i.name, i.batch_no));
    return { code: s(i.code), name: s(i.name) || s(i.code), unit: s(i.unit_name) || s(r?.unit), qty: num(i.qty), batch: s(i.batch_no), mfg: day(i.mfg_date), exp: day(i.exp_date), type: s(r?.outlet_issue_type) || (types.length === 1 ? types[0] : ""), narration: s(r?.narration) || (narr.length === 1 ? narr[0] : "") }; });
  const fromReport = (): Line[] => report.map((r) => ({ code: "", name: s(r.product_name), unit: s(r.unit), qty: num(r.outlet_qty), batch: s(r.batch_no), mfg: "", exp: "", type: s(r.outlet_issue_type), narration: s(r.narration) }));
  if (!f) return { lines: fromReport(), exact: false, note: report.length ? "From PACT's report only: lines of the same product and batch are added together here." : "" };
  const newest = list[list.length - 1];
  if (!report.length) return { lines: fromPost(f.raw), exact: true, note: "PACT's hourly report has not listed this document yet. These are the lines PACT sent when it was saved." };
  const want = totals(report.map((r) => [keyOf(r.product_name, r.batch_no), num(r.outlet_qty)]));
  for (const raw of [newest.raw, f.raw, f.alt]) if (raw && same(want, totals(itemsOf(raw).map((i) => [keyOf(i.name, i.batch_no), num(i.qty)])))) return { lines: fromPost(raw), exact: true, note: "" };
  if (f.mode === "items") return { lines: fromReport(), exact: false, note: "From PACT's report: PACT sent this document only in parts." };
  const have = totals(itemsOf(f.raw).map((i) => [keyOf(i.name, i.batch_no), num(i.qty)]));
  if (!reportReadAt || Date.parse(newest.received_at) > Date.parse(reportReadAt)) return { lines: fromPost(f.raw), exact: true, note: "Changed in PACT after the last report. These are the newest lines." };
  const diff = [...new Set([...want.keys(), ...have.keys()])].filter((k) => Math.abs((want.get(k) || 0) - (have.get(k) || 0)) >= 0.0005);
  const name = (k: string) => { const r = typeOf.get(k), i = itemsOf(f!.raw).find((x) => keyOf(x.name, x.batch_no) === k); return `${s(r?.product_name ?? i?.name)} (${s(r?.batch_no ?? i?.batch_no) || "no batch"}): ${have.get(k) || 0} here, ${want.get(k) || 0} in the report`; };
  // In the report, in an earlier message of the document, and not in the last one: somebody took it out in PACT (the report's reader keeps it).
  const before = new Set(list.slice(0, -1).flatMap((p) => itemsOf(p.raw).map((i) => keyOf(i.name, i.batch_no))));
  if (diff.every((k) => !have.has(k) && before.has(k))) return { lines: fromPost(f.raw), exact: true, note: "Taken out of this document in PACT later, so not shown: " + diff.map((k) => `${s(typeOf.get(k)?.product_name)} (${s(typeOf.get(k)?.batch_no)})`).join("; ") + "." };
  return { lines: fromPost(f.raw), exact: true, note: "PACT's last message and its report differ, please check in PACT. " + diff.slice(0, 5).map(name).join("; ") + (diff.length > 5 ? ` and ${diff.length - 5} more` : "") };
}

export type Doc = { doc: string; date: string; time: string; outlet: string; type: string; products: number; fresh?: boolean };
/** One row per document number: the report's documents, and those PACT has sent that the report does not list yet. Newest first. */
export function documentList(report: { doc_no: string; doc_date: string; doc_time: string | null; transfer_location: string | null; category: string | null; line_count: number | string }[], posts: (Post & { voucher_no: string })[], from: string, to: string): Doc[] {
  const by = new Map<string, Doc>();
  for (const r of report) by.set(r.doc_no, { doc: r.doc_no, date: day(r.doc_date), time: s(r.doc_time).slice(0, 5), outlet: s(r.transfer_location), type: s(r.category), products: num(r.line_count) });
  for (const p of [...posts].sort((a, b) => a.id - b.id)) {
    const d = day(p.raw?.voucher_date), old = by.get(p.voucher_no);
    if ((old && !old.fresh) || !d || d < from || d > to || !itemsOf(p.raw).length) continue;
    const ist = new Date(Date.parse(p.received_at) + 5.5 * 3600e3).toISOString().slice(11, 16);
    by.set(p.voucher_no, { doc: p.voucher_no, date: d, time: old?.time || ist, outlet: s(p.raw.party?.name), type: "", products: totals(itemsOf(p.raw).map((i) => [keyOf(i.name, i.batch_no), 1])).size, fresh: true });
  }
  return [...by.values()].sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || b.doc.localeCompare(a.doc, "en", { numeric: true }));
}
