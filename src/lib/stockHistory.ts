/**
 * Purchase history for the bill reader (server only). Rows come from the PACT Excel loaded by
 * scripts/import-stock-history.js: Supabase when SUPABASE_SERVICE_KEY is set, else the local
 * data/stock-history.db. Without either, bills are read exactly as before, just without matching.
 */
import { join } from "node:path";
import { existsSync } from "node:fs";
import { SERVICE_KEY, SUPABASE_URL, sb } from "./wip-entries";
import { askDeepseek, deepseekKey, reviewLines } from "./autoReview";
import { matchSupplier } from "./suppliers";
import { nearInvoice } from "./purchaseInvoice";
import { CATALOG, activeByCode, isInactive, productByCode } from "./pact";
import { confirmedCode, exactProduct, type PastBill } from "./confirmedPicks";
import { shelfLife, type PastLine, type ShelfLife } from "./shelfLife";
import { BILL_NAMES, otherKind, aliasOf, keyOf, knownVendor, matchLines, sameBillNo, tokens, type Alias, type BillLine, type HistoryRow, type LineMatch } from "./historyMatch";

// Wording confirmed against PACT voucher STI-26-27/1440 (delivery order 212932). These papers carry no vendor
// name, and print PCS / KG for what PACT buys in packets.
const QUARIA = "Quaria's Home Baker's Pvt. Ltd";
const ALIASES: Alias[] = [
  ...BILL_NAMES,
  { vendor: QUARIA, words: "multigrain bun slicer", code: "RM0094", unit: "Pkt" },      // Slider Buns (9 Pcs)
  { vendor: QUARIA, words: "multigrain burger", code: "RM0097", unit: "Pkt" },          // Brown Burger (4 Pcs)
  { vendor: QUARIA, words: "multigrain charcoal burger", code: "RM0096", unit: "Pkt" }, // Black Burger (4 Pcs)
  { vendor: QUARIA, words: "multigrain bread loaf", code: "RM0093", unit: "Pkt" },      // Whole Wheat Panini Bread (2 Pcs)
  // STI-26-27/519 (ZHPUP27-00066253): "Refined" in its name made it look like Refined Oil.
  { vendor: "Hyperpure", words: "raag gold palmolein", code: "RM0480" },              // Palm Oil (Raag Gold)
];
// Fresh chicken is in PACT's stock but in no purchase voucher, so past purchases cannot match it. Confirmed by the
// rates in stock against bill PFPJIN27/3193. Only for a line with exactly these words. Two codes = the operator picks:
// PACT has two thigh products, both at 0.32 a gram.
const SUGUNA = "Suguna Foods Pvt Ltd";
const NEVER_BOUGHT: (Alias & { or?: string })[] = [
  { vendor: SUGUNA, words: "poultry meat chilled boneless breast", code: "RM0077" }, // Raw Chicken Breast
  { vendor: SUGUNA, words: "poultry meat chilled thigh boneless", code: "RM0081", or: "RM0486" }, // Raw Chicken Thigh / Chicken Thigh Boneless
  { vendor: SUGUNA, words: "poultry meat chilled skin", code: "RM0079" },            // Chicken Skin
];

type Voucher = { doc_no: string; doc_date: string | null };
type VoucherLine = Voucher & { bill_no: string | null; product_code: string; qty: number };
type FullLine = Voucher & { vendor: string | null; bill_no: string | null; product_code: string; product_name: string | null; unit: string | null; qty: number; base_qty: number | null; value: number | null; batch_no: string | null; mfg_date: string | null; exp_date: string | null };
type Source = { products: () => Promise<HistoryRow[]>; vouchers: (vendorKey: string, billKey: string) => Promise<Voucher[]>; linesBetween: (vendorKey: string, from: string, to: string) => Promise<VoucherLine[]>; dates: (code: string) => Promise<PastLine[]>; full: (docNos: string[]) => Promise<FullLine[]> };

async function get<T>(path: string): Promise<T[]> {
  const r = await sb(path);
  if (!r.ok) throw new Error("history HTTP " + r.status);
  return r.json();
}
const supabaseSource: Source = {
  async products() {
    const out: HistoryRow[] = [];
    for (;;) { // Supabase returns at most 1000 rows a time
      const part = await get<HistoryRow>(`stock_inward_products?select=*&order=vendor_key,product_code,hsn&limit=1000&offset=${out.length}`);
      out.push(...part);
      if (part.length < 1000) return out;
    }
  },
  vouchers: (v, b) => get<Voucher>(`stock_inward_history?select=doc_no,doc_date&vendor_key=eq.${v}&bill_key=eq.${b}`),
  linesBetween: (v, from, to) => get<VoucherLine>(`stock_inward_history?select=doc_no,doc_date,bill_no,product_code,qty&vendor_key=eq.${v}&doc_date=gte.${from}&doc_date=lte.${to}`),
  dates: (code) => get<PastLine>(`stock_inward_history?select=doc_date,mfg_date,exp_date&product_code=eq.${code}&exp_date=not.is.null&order=doc_date.desc,doc_no.desc&limit=60`),
  full: (nos) => get<FullLine>(`stock_inward_history?select=doc_no,doc_date,vendor,bill_no,product_code,product_name,unit,qty,base_qty,value,batch_no,mfg_date,exp_date&doc_no=in.(${encodeURIComponent(nos.map((n) => `"${n}"`).join(","))})&order=doc_no,line_no`),
};

const FILE = join(process.cwd(), "data", "stock-history.db");
function query<T>(sql: string, ...args: string[]): T[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { DatabaseSync } = (process as any).getBuiltinModule("node:sqlite"); // built into Node 22.13+; hidden from the bundler
  const db = new DatabaseSync(FILE, { readOnly: true });
  try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); }
}
const localSource: Source = {
  products: async () => query<HistoryRow>("select * from stock_inward_products"),
  vouchers: async (v, b) => query<Voucher>("select doc_no, doc_date from stock_inward_history where vendor_key = ? and bill_key = ?", v, b),
  linesBetween: async (v, from, to) => query<VoucherLine>("select doc_no, doc_date, bill_no, product_code, qty from stock_inward_history where vendor_key = ? and doc_date between ? and ?", v, from, to),
  dates: async (code) => query<PastLine>("select doc_date, mfg_date, exp_date from stock_inward_history where product_code = ? and exp_date is not null order by doc_date desc, doc_no desc limit 60", code),
  full: async (nos) => query<FullLine>(`select doc_no, doc_date, vendor, bill_no, product_code, product_name, unit, qty, base_qty, value, batch_no, mfg_date, exp_date from stock_inward_history where doc_no in (${nos.map(() => "?").join(",")}) order by doc_no, line_no`, ...nos),
};

const dayFrom = (date: string, n: number) => new Date(Date.parse(date + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// Vouchers of the vendor around the bill date whose bill number was typed another way ("4170" for "D4170-2026-27").
async function sameNumber(source: Source, vendorKey: string, date: string, invoice: string): Promise<Voucher[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  return (await source.linesBetween(vendorKey, dayFrom(date, -7), dayFrom(date, 45))).filter((l) => sameBillNo(l.bill_no, invoice));
}

// Vouchers of the vendor within 2 days of the bill holding exactly its products and quantities: catches a bill
// posted under a wrong or made-up bill number.
async function sameLines(source: Source, vendorKey: string, date: string, items: (BillLine & { code?: string })[]): Promise<Voucher[]> {
  if (items.length < 2 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || items.some((i) => !i.code || !i.qty)) return [];
  const byDoc = new Map<string, VoucherLine[]>();
  for (const l of await source.linesBetween(vendorKey, dayFrom(date, -2), dayFrom(date, 2))) byDoc.set(l.doc_no, [...(byDoc.get(l.doc_no) || []), l]);
  const sign = (x: { code?: string; qty?: number }[]) => x.map((l) => l.code + "x" + Number(l.qty)).sort().join();
  const want = sign(items);
  return Array.from(byDoc.values()).filter((ls) => sign(ls.map((l) => ({ code: l.product_code, qty: l.qty }))) === want).map((ls) => ls[0]);
}

/** Shelf life of products, from their last purchases. Empty without a purchase history. */
export async function shelfLives(codes: string[]): Promise<Record<string, ShelfLife>> {
  const source = SUPABASE_URL && SERVICE_KEY ? supabaseSource : existsSync(FILE) ? localSource : null;
  if (!source) return {};
  return Object.fromEntries(await Promise.all(codes.map(async (c) => [c, shelfLife(await source.dates(c))] as const)));
}

let cache: { at: number; rows: HistoryRow[] } | null = null;

/** The bills in the dashboard, for the products people confirmed on them. [] when they cannot be read. */
async function pastBills(): Promise<PastBill[]> {
  if (!SUPABASE_URL || !SERVICE_KEY) return [];
  try {
    const r = await sb("bills?select=id,vendor,vendor_gst,voided,items&order=id.desc&limit=1000");
    return r.ok ? ((await r.json()) as (PastBill & { vendor_gst?: string })[]).map((x) => ({ ...x, vendorGst: x.vendor_gst || "" })) : [];
  } catch { return []; }
}
const pactName = (x: PastBill) => x.items[0]?.pactSupplier || matchSupplier(x.vendorGst || "", x.vendor).supplier?.name || x.vendor;

/** Vouchers of this supplier with this bill number, however old; null without a purchase history. A short number ("495") is used again and again: only near the bill date. */
export async function postedBefore(bill: { vendor: string; vendorGst: string; invoice: string; date: string }) {
  const source = SUPABASE_URL && SERVICE_KEY ? supabaseSource : existsSync(FILE) ? localSource : null;
  if (!source) return null;
  if (!cache || Date.now() - cache.at > 5 * 60 * 1000) cache = { at: Date.now(), rows: await source.products() };
  const vendorKey = knownVendor(cache.rows, keyOf(matchSupplier(bill.vendorGst, bill.vendor).supplier?.name || bill.vendor)), billKey = keyOf(bill.invoice);
  if (!vendorKey || !billKey) return [];
  const [exact, near] = await Promise.all([source.vouchers(vendorKey, billKey), sameNumber(source, vendorKey, bill.date, bill.invoice)]);
  const nos = Array.from(new Set([...exact.filter((v) => billKey.length >= 8 || !bill.date || nearInvoice(bill.date, v.doc_date || "")), ...near].map((v) => v.doc_no))).slice(0, 10);
  return nos.length ? vouchersOf(source, nos) : [];
}

/** The products PACT has bought from this supplier, each with its latest rate per base unit (0 when never priced). */
export async function boughtFrom(bill: { vendor: string; vendorGst: string }): Promise<{ code: string; rate: number; rates: number[]; hsn: string[]; unit?: string }[]> {
  if (!SUPABASE_URL || !SERVICE_KEY) return [];
  if (!cache || Date.now() - cache.at > 5 * 60 * 1000) cache = { at: Date.now(), rows: await supabaseSource.products() };
  const key = knownVendor(cache.rows, keyOf(matchSupplier(bill.vendorGst, bill.vendor).supplier?.name || bill.vendor));
  if (!key) return [];
  const by = new Map<string, { rates: number[]; units: string[] }>();
  for (const l of await get<{ product_code: string; base_qty: number; value: number; unit: string | null }>(`stock_inward_history?select=product_code,base_qty,value,unit&vendor_key=eq.${key}&base_qty=gt.0&order=doc_date.desc,doc_no.desc&limit=1000`)) {
    const p = by.get(l.product_code) || { rates: [], units: [] }; by.set(l.product_code, p);
    if (Number(l.value) > 0) p.rates.push(Number(l.value) / Number(l.base_qty));
    if (l.unit) p.units.push(l.unit);
  }
  const mine = cache.rows.filter((r) => r.vendor_key === key);
  return Array.from(new Set(mine.map((r) => r.product_code))).map((code) => {
    const p = by.get(code) || { rates: [], units: [] }, last = p.units.slice(0, 5);
    // unit: the one PACT bought it in every time (the last five, at least three).
    return { code, rate: p.rates[0] || 0, rates: Array.from(new Set(p.rates.map((r) => Math.round(r * 1e5) / 1e5))).slice(0, 12), hsn: Array.from(new Set(mine.filter((r) => r.product_code === code && /\d{4}/.test(r.hsn || "")).map((r) => r.hsn as string))), ...(last.length >= 3 && last.every((u) => u === last[0]) ? { unit: last[0] } : {}) };
  });
}

/** One voucher of the purchase history by its number; null when it is not there. */
export async function voucherByNo(docNo: string) {
  const source = SUPABASE_URL && SERVICE_KEY ? supabaseSource : existsSync(FILE) ? localSource : null;
  return source ? (await vouchersOf(source, [docNo]))[0] || null : null;
}

async function vouchersOf(source: Source, nos: string[]) {
  const byDoc = new Map<string, FullLine[]>();
  for (const l of await source.full(nos)) byDoc.set(l.doc_no, [...(byDoc.get(l.doc_no) || []), l]);
  return Array.from(byDoc, ([docNo, ls]) => ({
    docNo, date: String(ls[0].doc_date || "").slice(0, 10), supplier: ls[0].vendor || "", billNo: ls[0].bill_no || "", value: ls.reduce((a, l) => a + (Number(l.value) || 0), 0),
    lines: ls.map((l) => ({ code: l.product_code, name: l.product_name || l.product_code, uom: l.unit || "", qty: Number(l.qty) || 0, baseQty: Number(l.base_qty) || 0, rate: 0, value: Number(l.value) || 0, batch: l.batch_no || "", mfg: String(l.mfg_date || "").slice(0, 10), exp: String(l.exp_date || "").slice(0, 10) })),
  }));
}

export type BillHistory = { items: LineMatch[]; vendorKnown: boolean; vendor?: string; sameLines?: boolean; posted: { docNo: string; date: string }[] };

/** null when there is no history to match against. Never throws. */
export async function billHistory(bill: { vendor: string; vendorGst: string; invoice: string; invoiceDate?: string; items: BillLine[] }): Promise<BillHistory | null> {
  const source = SUPABASE_URL && SERVICE_KEY ? supabaseSource : existsSync(FILE) ? localSource : null;
  if (!source) return null;
  try {
    if (!cache || Date.now() - cache.at > 5 * 60 * 1000) cache = { at: Date.now(), rows: await source.products() };
    const { rows } = cache;
    if (!rows.length) return null;
    // No vendor on the paper: at least two lines in one vendor's own wording, and none in another's, tell who it is.
    const hits = bill.vendor || bill.vendorGst ? [] : bill.items.map((i) => aliasOf(i.name, ALIASES)?.vendor).filter(Boolean) as string[];
    const vendor = hits.length >= 2 && new Set(hits).size === 1 ? hits[0] : undefined;
    const vendorKey = knownVendor(rows, keyOf(vendor || matchSupplier(bill.vendorGst, bill.vendor).supplier?.name || bill.vendor));
    const billKey = keyOf(bill.invoice);
    const items = matchLines(rows, vendorKey, bill.items, (code) => productByCode(code)?.levels, ALIASES);
    const twoFit = new Set<number>();
    items.forEach((m, i) => {
      const a = m.status === "review" ? aliasOf(bill.items[i].name, NEVER_BOUGHT.filter((x) => keyOf(x.vendor) === vendorKey)) as (typeof NEVER_BOUGHT)[number] | undefined : undefined;
      const p = a && tokens(a.words).length === tokens(bill.items[i].name).length ? productByCode(a.code) : undefined;
      const other = a?.or ? productByCode(a.or) : undefined;
      if (p && other) { items[i] = { ...m, suggestions: [p, other].map(({ code, name }) => ({ code, name })) }; twoFit.add(i); }
      else if (p) items[i] = { ...m, status: "matched", code: p.code, name: p.name };
    });
    // Confirmed by a person on an earlier bill of this supplier, or exactly the name of one PACT item.
    if (items.some((m, i) => m.status === "review" && bill.items[i].name)) {
      const past = await pastBills();
      items.forEach((m, i) => {
        if (m.status !== "review" || !bill.items[i].name) return;
        const p = activeByCode(confirmedCode(past, { vendor: vendor || bill.vendor, vendorGst: bill.vendorGst }, bill.items[i].name, pactName) || "") || exactProduct(CATALOG, bill.items[i].name);
        if (p?.code) { items[i] = { ...m, status: "matched", code: p.code, name: p.name }; twoFit.delete(i); }
      });
    }
    // What past purchases do not settle gets a second, automatic check. What that leaves open is for the operator.
    const key = deepseekKey();
    const open = items.map((m, i) => (m.status === "review" && bill.items[i].name && !twoFit.has(i) ? i : -1)).filter((i) => i >= 0);
    if (key && open.length) {
      const picks = await reviewLines(askDeepseek(key), rows, vendorKey, open.map((i) => bill.items[i]));
      picks.forEach((code, k) => {
        const p = code ? productByCode(code) : undefined;
        const hsns = code ? rows.filter((r) => r.product_code === code && r.hsn).map((r) => r.hsn) : [];
        if (p && !otherKind(bill.items[open[k]].hsn, hsns)) items[open[k]] = { ...items[open[k]], status: "matched", auto: true, code: p.code, name: p.name };
      });
    }
    // A product that is switched off in PACT is neither booked nor suggested, however often it was bought before (owner 2026-12-31).
    items.forEach((m, i) => {
      const suggestions = m.suggestions.filter((s) => !isInactive(productByCode(s.code) || s));
      const off = !!m.code && isInactive(productByCode(m.code) || m);
      if (off || suggestions.length !== m.suggestions.length) items[i] = { ...m, suggestions, ...(off ? { status: "review" as const, code: undefined, name: undefined, auto: undefined } : {}) };
    });
    let found = vendorKey && billKey ? await source.vouchers(vendorKey, billKey) : [];
    if (vendorKey) found = found.concat(await sameNumber(source, vendorKey, bill.invoiceDate || "", bill.invoice));
    const byNumber = found.length > 0;
    if (!byNumber && vendorKey) found = await sameLines(source, vendorKey, bill.invoiceDate || "", bill.items.map((it, i) => ({ ...it, code: items[i].code })));
    const posted = Array.from(new Map(found.map((v) => [v.doc_no, { docNo: v.doc_no, date: v.doc_date || "" }])).values());
    return {
      items, vendor, sameLines: !byNumber && found.length > 0,
      vendorKnown: rows.some((r) => r.vendor_key === vendorKey),
      posted,
    };
  } catch (e) {
    console.error("stock history:", String(e).slice(0, 200));
    return null;
  }
}
