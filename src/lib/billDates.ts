/**
 * Manufactured and expiry dates read from a bill, and the batch rows "Upload to PACT" starts with.
 * A date that was not read stays "": today's or the bill's date is never put in its place (owner 2026-12-25).
 * Only month and year printed: saved as the first (made) or last (expiry) day with a mark, and shown blank, asking for the day.
 * Test: tests/bill-dates.test.mjs
 */
export type ReadBatch = { mfg: string; exp: string; qty?: number; mfgMonth?: boolean; expMonth?: boolean };
export type ReadDates = { mfg: string; exp: string; mfgMonth?: boolean /* only the month was printed */; expMonth?: boolean; batches?: ReadBatch[] };
/** `read`: quantity in the bill's own unit, turned into the purchase unit when shown. `qty` counts once a person typed it. */
export type BatchRow = { id: number; mfg: string; exp: string; expSet?: boolean; month?: string /* YYYY-MM printed without a day */; expMonth?: string; mfgAsk?: string /* read, but not surely: a person confirms it */; expAsk?: string; qty: number | ""; read?: number };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const two = (n: number) => String(n).padStart(2, "0");
const year = (y: string) => (y.length === 4 ? Number(y) : 2000 + Number(y));
const monthNo = (s: string) => (/^\d+$/.test(s) ? Number(s) : MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A printed date as { y, m, d }; d = 0 when only the month is printed. null: not a date (31/02, "NA"). */
function parts(raw: unknown): { y: number; m: number; d: number } | null {
  const s = String(raw ?? "").trim();
  let r: { y: number; m: number; d: number } | null = null, x: RegExpExecArray | null;
  if ((x = /^(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})(?!\d)/.exec(s))) r = { y: +x[1], m: +x[2], d: +x[3] };
  else if ((x = /^(\d{1,2})[-/. ]+(\d{1,2}|[A-Za-z]{3,9})[-/., ]+(\d{4}|\d{2})$/.exec(s))) r = { y: year(x[3]), m: monthNo(x[2]), d: +x[1] };
  else if ((x = /^(\d{4})[-/. ](\d{1,2})$/.exec(s))) r = { y: +x[1], m: +x[2], d: 0 };
  else if ((x = /^(\d{1,2}|[A-Za-z]{3,9})[-/., ]+(\d{4}|\d{2})$/.exec(s))) r = { y: year(x[2]), m: monthNo(x[1]), d: 0 };
  if (!r || r.m < 1 || r.m > 12 || r.y < 2015 || r.y > 2060) return null;
  return r.d <= lastDay(r.y, r.m) ? r : null;
}
/** Manufactured: month only = its first day. Expiry: month only = its last day, as printed packs mean it. */
const made = (raw: unknown) => { const p = parts(raw); return p ? { iso: `${p.y}-${two(p.m)}-${two(p.d || 1)}`, month: !p.d } : { iso: "", month: false }; };
const ends = (raw: unknown) => { const p = parts(raw); return p ? { iso: `${p.y}-${two(p.m)}-${two(p.d || lastDay(p.y, p.m))}`, month: !p.d } : { iso: "", month: false }; };
const marks = (m: boolean, e: boolean) => ({ ...(m ? { mfgMonth: true } : {}), ...(e ? { expMonth: true } : {}) });

/** The dates of one line as the AI returned them. Several batches only when their dates really differ. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function readDates(it: any): ReadDates {
  const list: ReadBatch[] = [];
  for (const x of Array.isArray(it?.batches) ? it.batches.slice(0, 20) : []) {
    const m = made(x?.mfg ?? x?.mfgDate), e = ends(x?.exp ?? x?.expDate), exp = e.iso, n = Number(String(x?.qty ?? "").replace(/,/g, ""));
    if (!m.iso && !exp) continue;
    const qty = n > 0 ? n : undefined, same = list.find((o) => o.mfg === m.iso && o.exp === exp);
    if (!same) list.push({ mfg: m.iso, exp, ...(qty ? { qty } : {}), ...marks(m.month, e.month) });
    else if (same.qty && qty) same.qty += qty; else delete same.qty;
  }
  const own = made(it?.mfg ?? it?.mfgDate), till = ends(it?.exp ?? it?.expDate), first = list[0];
  if (list.length > 1) return { mfg: first.mfg, exp: first.exp, ...marks(!!first.mfgMonth, !!first.expMonth), batches: list };
  return { mfg: own.iso || first?.mfg || "", exp: till.iso || first?.exp || "", ...marks(own.iso ? own.month : !!first?.mfgMonth, till.iso ? till.month : !!first?.expMonth) };
}

const dmy = (d?: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || ""); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
type Line = { pactLines?: { mfg: string; exp: string; qty: number }[]; qty: number; mfg?: string; exp?: string; mfgMonth?: boolean; expMonth?: boolean; batches?: ReadBatch[]; mfgAsk?: string; expAsk?: string; pactMfg?: string; pactExp?: string; pactBatches?: { mfg: string; exp: string; qty?: number }[] };

/** A date for the screen: a month without a day is blank, and the month is kept to ask for the day. */
const shown = (mfg: string, exp: string, m?: boolean, e?: boolean) => ({ mfg: m ? "" : mfg, exp: e ? "" : exp, ...(m && mfg ? { month: mfg.slice(0, 7) } : {}), ...(e && exp ? { expMonth: exp.slice(0, 7) } : {}) });

const asks = (it: { mfgAsk?: string; expAsk?: string }) => ({ ...(it.mfgAsk ? { mfgAsk: it.mfgAsk } : {}), ...(it.expAsk ? { expAsk: it.expAsk } : {}) });

/** The rows of one line: what PACT saved, else what was read. `noteExp`: expiry found in the note of an older bill. */
export function startBatches(it: Line, noteExp = ""): BatchRow[] {
  const pl = (it.pactLines || []).filter((x) => x.mfg);   // in PACT: its voucher's own dates
  if (pl.length) return pl.map((x, id) => ({ id, mfg: x.mfg, exp: x.exp, qty: pl.length > 1 ? x.qty : 0 }));
  if (it.pactBatches && it.pactBatches.length > 1) return it.pactBatches.map((x, id) => ({ id, mfg: dmy(x.mfg), exp: dmy(x.exp), qty: x.qty ?? "" }));
  if (dmy(it.pactMfg)) return [{ id: 0, mfg: dmy(it.pactMfg), exp: dmy(it.pactExp), qty: 0 }];
  const bs = it.batches || [];
  if (bs.length < 2) return [{ id: 0, ...shown(it.mfg || "", it.exp || noteExp, it.mfgMonth, it.expMonth), ...asks(it), qty: 0 }];
  // One quantity missing: it is what is left of the line. More than one: they are typed in.
  const known = bs.reduce((a, x) => a + (x.qty || 0), 0), blanks = bs.filter((x) => !x.qty).length, rest = Math.round((it.qty - known) * 1e6) / 1e6;
  return bs.map((x, id) => { const read = x.qty || (blanks === 1 && rest > 0 ? rest : undefined); return { id, ...shown(x.mfg, x.exp, x.mfgMonth ?? (it.mfgMonth && x.mfg.endsWith("-01")), x.expMonth), ...asks(it), qty: "" as const, ...(read ? { read } : {}) }; });
}

/** What is saved on the bill for the rows of a line as they stand now. `factor`: purchase units per unit of the bill. */
export function rowsToSave(rows: BatchRow[], factor: number | null) {
  const one = (x: BatchRow) => ({
    mfg: x.mfg || (x.month ? x.month + "-01" : ""), exp: x.exp || (x.expMonth ? `${x.expMonth}-${two(lastDay(+x.expMonth.slice(0, 4), +x.expMonth.slice(5)))}` : ""),
    mfgMonth: !x.mfg && !!x.month, expMonth: !x.exp && !!x.expMonth,
  });
  const qty = (x: BatchRow) => { const n = x.read ?? (factor && Number(x.qty) > 0 ? Math.round((Number(x.qty) / factor) * 1e6) / 1e6 : 0); return n > 0 ? { qty: n } : {}; };
  return { ...one(rows[0]), mfgAsk: rows.find((x) => x.mfgAsk)?.mfgAsk, expAsk: rows.find((x) => x.expAsk)?.expAsk, batches: rows.length > 1 ? rows.map((x) => ({ ...one(x), ...qty(x) })) : undefined };
}

const words = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
type Named = { name: string; qty: number; net?: number | null };
/**
 * Which line of a second reading of the bill is which line of ours: the same name, or else the same quantity and amount.
 * A line that could be two of them gets none, so a date never lands on another product. -1: not found.
 */
export function sameLine(ours: Named[], read: Named[]): number[] {
  const out = ours.map(() => -1), free = new Set(read.map((_, i) => i));
  const money = (a: Named, b: Named) => a.qty === b.qty && a.net != null && b.net != null && Math.abs(a.net - b.net) <= 1;
  const rules: ((a: Named, b: Named) => boolean)[] = [(a, b) => !!words(a.name) && words(a.name) === words(b.name) && money(a, b), (a, b) => !!words(a.name) && words(a.name) === words(b.name), (a, b) => a.qty > 0 && money(a, b)];
  for (const same of rules) {
    const hits = ours.map((a, i) => (out[i] >= 0 ? [] : Array.from(free).filter((k) => same(a, read[k]))));
    hits.forEach((h, i) => { if (h.length === 1 && hits.filter((o) => o.includes(h[0])).length === 1) { out[i] = h[0]; free.delete(h[0]); } });
  }
  return out;
}

type Kept = { mfg?: string; exp?: string; mfgMonth?: boolean; expMonth?: boolean; batches?: ReadBatch[]; mfgAsk?: string; expAsk?: string };
/** The dates to add to a line: only what it does not have. A person's or an earlier date is never replaced. null: nothing new. */
export function addDates(own: Kept, read: Kept): Kept | null {
  if (own.batches?.length) return null;
  if (!own.mfg && read.mfg) return { mfg: read.mfg, mfgMonth: !!read.mfgMonth, ...(read.mfgAsk ? { mfgAsk: read.mfgAsk } : {}), ...(own.exp ? {} : { exp: read.exp || "", expMonth: !!read.expMonth, ...(read.expAsk ? { expAsk: read.expAsk } : {}) }), ...(read.batches && read.batches.length > 1 && !own.exp ? { batches: read.batches } : {}) };
  const out: Kept = {};
  if (!own.exp && read.exp && (!read.mfg || !own.mfg || read.mfg === own.mfg)) { out.exp = read.exp; out.expMonth = !!read.expMonth; if (read.expAsk) out.expAsk = read.expAsk; }
  // Saved before months were marked: the 1st was filled in for "6/26".
  if (own.mfg && own.mfgMonth === undefined && read.mfgMonth && read.mfg === own.mfg) out.mfgMonth = true;
  return Object.keys(out).length ? out : null;
}

type Dated = Kept & { qty?: number; uploaded?: boolean; skip?: boolean; pactLines?: unknown[] };
/** Has this line the dates of a batch of another line? Then one of the two is wrong, and the photo is read again. */
const total = (x: Dated) => (x.batches || []).reduce((a, b) => a + (Number(b.qty) || 0), 0);
const sameBatches = (items: Dated[], i: number) => (items[i].batches?.length || 0) > 1 && total(items[i]) !== items[i].qty && items.some((o, k) => k !== i && total(o) === o.qty && JSON.stringify(o.batches) === JSON.stringify(items[i].batches));
export const borrowed = (items: Dated[], i: number) => sameBatches(items, i) || !!items[i].mfg && !!items[i].exp && !items[i].batches?.length && items.some((o, k) => k !== i && (o.batches?.length || 0) > 1 && o.batches!.some((x) => x.mfg === items[i].mfg && x.exp === items[i].exp));
/** Lines read before the product written beside a date counted more than its number (2027-01-01): worth one more look at the photo. */
export const reread = (items: Dated[]) => items.some((it, i) => !it.uploaded && !it.skip && ((!!it.batches?.length && it.mfgAsk === "compare the batches") || borrowed(items, i)));
/** What that look changes on a line. The same batches, now read alike every time: no question is left. Dates that belong to another line go. */
export function afterReread(items: Dated[], i: number, read: Dated | undefined): Kept | null {
  const own = items[i], list = (x?: Kept) => (x?.batches || []).map((b) => [b.mfg, b.exp, b.qty ?? ""].join(">")).sort().join("|");
  if (!read || own.uploaded || own.skip) return null;
  if (own.batches?.length && own.mfgAsk === "compare the batches" && list(own) === list(read) && !read.mfgAsk && !read.expAsk) return { mfgAsk: undefined, expAsk: undefined };
  if (borrowed(items, i) && !read.mfg && !read.exp && !read.batches?.length) return { mfg: "", exp: "", mfgAsk: undefined, expAsk: undefined, mfgMonth: undefined, expMonth: undefined, batches: undefined };
  return null;
}

const iso = (d: string, m: string, y: string) => made(`${d}/${m}/${y}`).iso;
/** Dates on the bill that say when it was written, gated in or checked, never when goods were made: its own, and those in our stamps. */
export function stampDates(note: unknown, billDate: string): Set<string> {
  const out = new Set<string>(billDate ? [billDate] : []);
  for (const m of String(note ?? "").replace(/\b(?:MFG|MFD|EXP|M-|E-)[^·;,]*/gi, " ").matchAll(/(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/g)) { const d = iso(m[1], m[2], m[3]); if (d) out.add(d); }
  return out;
}
type Stamped = { mfg?: string; exp?: string; expMonth?: boolean; batches?: unknown[] };
/** An expiry read alone that is a stamp's date, or not after the bill's own date, is no expiry (bill 125042: "STORE CHECKED 04/06/26"). */
export const isStamp = (it: Stamped, stamps: Set<string>, billDate: string) => !it.batches && !it.mfg && !!it.exp && !it.expMonth && (stamps.has(it.exp) || (!!billDate && it.exp <= billDate));

type PairItem = { qty: number; skip?: boolean; code: string };
/**
 * Which lines of the bill's own PACT voucher are which item: the same quantity when both have as many lines, the product code, or the
 * only one left on both sides. `left`: voucher lines no item stands for. An item with a product never gets a line of another product.
 */
export function pairLines<T extends { code: string; qty?: number }>(items: PairItem[], lines: T[]): { of: (T[] | null)[]; left: T[] } {
  const left = lines.slice(), out: (T[] | null)[] = items.map(() => null), live = items.map((_, i) => i).filter((i) => !items[i].skip), even = live.length === lines.length;
  const code = (i: number) => items[i].code.toUpperCase(), take = (i: number, ls: T[]) => { out[i] = ls; ls.forEach((l) => left.splice(left.indexOf(l), 1)); };
  if (even) for (const i of live) {
    const fit = left.filter((l) => Number(l.qty) === items[i].qty && (!code(i) || code(i) === l.code.toUpperCase()));
    if (fit.length === 1 && live.filter((k) => items[k].qty === items[i].qty).length === 1) take(i, fit);
  }
  for (const i of live) {
    if (out[i] || !code(i) || live.filter((k) => code(k) === code(i)).length > 1) continue;
    const mine = left.filter((l) => l.code.toUpperCase() === code(i)), open = live.some((k) => !out[k] && !code(k));
    if (mine.length === 1 || (mine.length > 1 && !(even && open))) take(i, mine);
  }
  const bare = live.filter((i) => !out[i] && !code(i));
  if (bare.length === 1 && left.length === 1) take(bare[0], left.slice());
  // A line whose quantity is exactly that of one item ended up on another: a product saved on the bill is wrong, so nothing is sure.
  const only = (q: number) => live.filter((k) => items[k].qty === q).length === 1 && lines.filter((l) => Number(l.qty) === q).length === 1;
  if (even && live.some((i) => only(items[i].qty) && out[i] && !out[i]!.some((l) => Number(l.qty) === items[i].qty))) return { of: items.map(() => null), left: lines.slice() };
  return { of: out, left };
}
/** The dates of those lines. When every line of the voucher has the same ones, it does not matter which line an item is. */
export function voucherDates(items: PairItem[], lines: { code: string; qty?: number; mfg?: string; exp?: string }[]): ({ mfg: string; exp: string; qty: number }[] | null)[] {
  const all = lines.map((l) => ({ code: l.code.toUpperCase(), qty: Number(l.qty) || 0, mfg: l.mfg || "", exp: l.exp || "" })), out = pairLines(items, all).of;
  if (all.length && all.every((l) => l.mfg === all[0].mfg && l.exp === all[0].exp)) items.forEach((it, i) => { if (!out[i] && !it.skip && (!it.code || all.some((l) => l.code === it.code.toUpperCase()))) out[i] = [all[0]]; });
  return out.map((ls) => (ls && ls.every((l) => l.mfg) ? ls.map(({ mfg, exp, qty }) => ({ mfg, exp, qty })) : null));
}
/**
 * What the bill's own PACT voucher adds to an item: the dates it does not have, or the answer to a question about them.
 * A date read or typed without a doubt is never replaced; one that is in doubt and differs from PACT keeps its question, saying so.
 */
export function fromVoucher(own: Kept & { qty: number }, v: { mfg: string; exp: string; qty: number }[], doc: string): (Kept & { datesFrom?: string }) | null {
  const dates = Array.from(new Map(v.map((x) => [x.mfg + ">" + x.exp, { ...x, qty: v.filter((y) => y.mfg === x.mfg && y.exp === x.exp).reduce((a, y) => a + y.qty, 0) }])).values());
  const sum = dates.reduce((a, x) => a + x.qty, 0), first = dates[0], none = { mfgMonth: false, expMonth: false, mfgAsk: undefined, expAsk: undefined };
  const many = dates.length > 1 && sum > 0 ? { batches: dates.map((x) => ({ mfg: x.mfg, exp: x.exp, qty: Math.round((x.qty / sum) * own.qty * 1e6) / 1e6 })) } : {};
  if (own.batches?.length) return null;
  if (!own.mfg && (!own.exp || own.exp === first.exp || own.expAsk)) return { mfg: first.mfg, exp: first.exp, ...none, ...many, datesFrom: doc };
  const same = dates.some((x) => x.mfg === own.mfg && (!own.exp || x.exp === own.exp));
  if (same && (own.mfgAsk || own.expAsk || (!own.exp && dates.find((x) => x.mfg === own.mfg)!.exp))) return { ...none, exp: own.exp || dates.find((x) => x.mfg === own.mfg)!.exp, datesFrom: doc };
  const says = `${doc} has ${first.mfg.split("-").reverse().join("/")} to ${first.exp.split("-").reverse().join("/")}`;
  return own.mfgAsk && !same && own.mfgAsk !== says ? { mfgAsk: says } : null;
}

/** Quantity of a row in the purchase unit. */
export const rowQty = (x: BatchRow, factor: number | null): number | "" => (x.read == null ? x.qty : factor == null ? "" : Math.round(x.read * factor * 1e6) / 1e6);

export type DateState = "" | "missing" | "future" | "before" | "expired";
export const mfgState = (mfg: string, today: string): DateState => (!mfg ? "missing" : mfg > today ? "future" : "");
export const expState = (exp: string, mfg: string, today: string): DateState => (!exp ? "missing" : mfg && exp <= mfg ? "before" : exp < today ? "expired" : "");
/** The date on this PC (toISOString alone gives yesterday until 5:30 in the morning in India). */
export const localDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
