/**
 * A bill that is in PACT: its label rows come from the PACT voucher, never again from the words on the bill.
 * Before this (owner 2026-12-30, bill ZBSUP27-00337424) the print window worked the purchase unit out from the bill's text
 * every time: "15 Count" of "Ginger, 950 gm - 1050 gm" cannot be converted, so a posted bill showed "unit in review".
 * Pure functions only. Test: node --experimental-strip-types --test tests/posted-lines.test.mjs
 */
import { keyOf } from "./historyMatch";
import { pairLines } from "./billDates";
import { packLabels, type Pack } from "./packing";

/** One line of the voucher as PACT has it (dates yyyy-mm-dd). */
export type VoucherLine = { code: string; name: string; uom?: string; qty?: number; baseQty: number; batch?: string; mfg?: string; exp?: string };
export type PactVoucher = { docNo: string; date: string; supplier: string; billNo: string; lines: VoucherLine[]; gone?: boolean /* not in PACT's own list any more */ };
/** What is kept on the bill item for good once it is in PACT. */
export type PostedLine = { code: string; name: string; unit: string; qty: number; base: number; batch: string; mfg: string; exp: string };
type ItemRef = { pactWith?: string; name: string; qty?: number; skip?: boolean; uploaded?: boolean; pactCode?: string; pactProduct?: string; pactBatch?: string; pactMfg?: string; pactExp?: string; pactDocNo?: string; pactLines?: PostedLine[] };
type Prod = { units: string[]; levels: Record<string, { u: string; s: number | null }>; printLevel?: string | null };

const up = (s: unknown) => String(s ?? "").trim().toUpperCase();
const dmy = (d?: string) => (/^\d{4}-\d{2}-\d{2}/.test(d || "") ? `${d!.slice(8, 10)}/${d!.slice(5, 7)}/${d!.slice(0, 4)}` : "");
const keep = (l: VoucherLine): PostedLine => ({ code: l.code, name: l.name, unit: l.uom || "", qty: Number(l.qty) || 0, base: Number(l.baseQty) || 0, batch: l.batch || "", mfg: l.mfg || "", exp: l.exp || "" });

/**
 * The voucher's lines on the bill's items: by batch number, then by product code, then (only what is left on both sides, equally
 * many) in their order, which is the order they were posted in. `extra` are voucher lines no bill item stands for.
 */
export function linesOnItems(items: ItemRef[], lines: VoucherLine[], codeOf: (it: ItemRef) => string): { of: (PostedLine[] | null)[]; extra: PostedLine[] } {
  const left = lines.map(keep), of: PostedLine[][] = items.map(() => []);
  const take = (i: number, l: PostedLine) => { of[i].push(l); left.splice(left.indexOf(l), 1); };
  const live = items.map((_, i) => i).filter((i) => !items[i].skip);
  if (!live.some((i) => items[i].pactBatch)) {
    const p = pairLines(items.map((it) => ({ qty: Number(it.qty) || 0, skip: it.skip, code: codeOf(it) })), left);
    if (!p.left.length && live.every((i) => p.of[i])) return { of: p.of, extra: [] };
  }
  for (const i of live) {
    const mine = (items[i].pactBatch || "").split(",").map(up).filter(Boolean);
    for (const l of left.filter((x) => x.batch && mine.includes(up(x.batch)))) take(i, l);
  }
  const codes = new Map(live.map((i) => [i, up(codeOf(items[i]))]));
  for (const code of new Set(codes.values())) {
    if (!code) continue;
    const who = live.filter((i) => codes.get(i) === code), open = who.filter((i) => !of[i].length);
    const l = left.filter((x) => up(x.code) === code);
    // One item with this product has all its batches; several items take one line each, the last one what is over.
    l.forEach((x, k) => { const i = open.length ? open[Math.min(k, open.length - 1)] : who[who.length - 1]; take(i, x); });
  }
  const bare = live.filter((i) => !of[i].length);
  if (bare.length && bare.length === left.length) bare.forEach((i) => take(i, left[0]));
  return { of: items.map((_, i) => (of[i].length ? of[i] : null)), extra: left };
}

/** What to write on each item so that it says what PACT says. Only what differs; {} = the bill is up to date already. */
export function patchesFrom(items: ItemRef[], v: PactVoucher, codeOf: (it: ItemRef) => string): Record<number, Partial<ItemRef>> {
  const { of } = linesOnItems(items, v.lines, codeOf), out: Record<number, Partial<ItemRef>> = {};
  items.forEach((it, i) => {
    const l = of[i];
    const now: Partial<ItemRef> = { uploaded: true, ...(it.skip ? {} : { pactDocNo: v.docNo }),
      ...(l ? { pactLines: l, ...(l.some((x) => x.batch) ? { pactBatch: l.map((x) => x.batch).filter(Boolean).join(", ") } : {}), ...(l[0].mfg ? { pactMfg: dmy(l[0].mfg) } : {}), ...(l[0].exp ? { pactExp: dmy(l[0].exp) } : {}) } : {}) };
    const d = Object.fromEntries(Object.entries(now).filter(([k, x]) => !same((it as Record<string, unknown>)[k], x)));
    if (Object.keys(d).length) out[i] = d;
  });
  return out;
}
// The database gives an object's keys back in another order.
const flat = (v: unknown): string => (Array.isArray(v) ? `[${v.map(flat).join()}]` : v && typeof v === "object" ? `{${Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => k + ":" + flat(x)).join()}}` : JSON.stringify(v ?? null));
const same = (a: unknown, b: unknown) => flat(a) === flat(b);

/**
 * The one voucher that surely is this bill although the bill does not say so: the same bill number letter for letter, exactly the
 * same products (or, before they are picked, line for line), still in PACT, and no other bill of the dashboard was posted as it. Otherwise null: a person decides.
 */
export function surelyThis(invoice: string, items: ItemRef[], vouchers: PactVoucher[], codeOf: (it: ItemRef) => string, taken: string[]): PactVoucher | null {
  const live = items.filter((it) => !it.skip);
  if (!keyOf(invoice) || !live.length) return null;
  const want = live.every((it) => codeOf(it)) ? [...new Set(live.flatMap((it) => [codeOf(it), it.pactWith || ""]).map(up).filter(Boolean))].sort().join() : "";
  // A product not picked yet: then every line of the voucher must be one item of the bill, and every item a line.
  const whole = (v: PactVoucher) => { const p = pairLines(live.map((it) => ({ qty: Number(it.qty) || 0, code: codeOf(it) })), v.lines); return !p.left.length && p.of.every((l) => l?.length === 1); };
  const fit = vouchers.filter((v) => !v.gone && v.lines.some((l) => Number(l.baseQty) > 0) && !taken.includes(v.docNo) && keyOf(v.billNo) === keyOf(invoice) && (want ? [...new Set(v.lines.map((l) => up(l.code)))].sort().join() === want : whole(v)));
  return fit.length === 1 ? fit[0] : null;
}

export type LabelRow = { product: string; ok: boolean; purchaseUnit: string; purchaseQty: number | null; pkgUom: string; pkgSize: string; l1: string; labels: number | null };
/** The label row of voucher lines. No. of labels is worked out as before: all material in L1 / the packing size, rounded up. */
export function postedRow(l: PostedLine[], prod?: Prod, packs?: (Pack | null)[]): LabelRow {
  const sum = (f: (x: PostedLine) => number) => Math.round(l.reduce((a, x) => a + f(x), 0) * 1000) / 1000;
  const keys = Object.keys(prod?.levels || {}), lvl = prod?.levels[prod.printLevel && prod.levels[prod.printLevel] ? prod.printLevel : keys[0] || ""];
  const l1 = prod?.levels.L1?.u || prod?.units[0] || "", oneUnit = l.every((x) => x.unit === l[0].unit) && l[0].unit;
  const base = sum((x) => x.base), qty = oneUnit ? sum((x) => x.qty) : base;
  const own = packLabels(l.map((x) => x.base), packs, lvl, prod?.levels || {});
  if (own) return { product: l[0].name, ok: true, purchaseUnit: oneUnit || l1, purchaseQty: qty, pkgUom: own.uom, pkgSize: own.size, l1, labels: own.labels };
  return { product: l[0].name, ok: true, purchaseUnit: oneUnit || l1, purchaseQty: qty, pkgUom: lvl?.u || "", pkgSize: lvl?.s != null ? String(lvl.s) : "", l1, labels: Math.ceil(base > 0 && lvl?.s ? base / lvl.s : qty) };
}
