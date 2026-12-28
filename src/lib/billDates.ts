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
type Line = { qty: number; mfg?: string; exp?: string; mfgMonth?: boolean; expMonth?: boolean; batches?: ReadBatch[]; mfgAsk?: string; expAsk?: string; pactMfg?: string; pactExp?: string; pactBatches?: { mfg: string; exp: string; qty?: number }[] };

/** A date for the screen: a month without a day is blank, and the month is kept to ask for the day. */
const shown = (mfg: string, exp: string, m?: boolean, e?: boolean) => ({ mfg: m ? "" : mfg, exp: e ? "" : exp, ...(m && mfg ? { month: mfg.slice(0, 7) } : {}), ...(e && exp ? { expMonth: exp.slice(0, 7) } : {}) });

const asks = (it: { mfgAsk?: string; expAsk?: string }) => ({ ...(it.mfgAsk ? { mfgAsk: it.mfgAsk } : {}), ...(it.expAsk ? { expAsk: it.expAsk } : {}) });

/** The rows of one line: what PACT saved, else what was read. `noteExp`: expiry found in the note of an older bill. */
export function startBatches(it: Line, noteExp = ""): BatchRow[] {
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

/** Quantity of a row in the purchase unit. */
export const rowQty = (x: BatchRow, factor: number | null): number | "" => (x.read == null ? x.qty : factor == null ? "" : Math.round(x.read * factor * 1e6) / 1e6);

export type DateState = "" | "missing" | "future" | "before" | "expired";
export const mfgState = (mfg: string, today: string): DateState => (!mfg ? "missing" : mfg > today ? "future" : "");
export const expState = (exp: string, mfg: string, today: string): DateState => (!exp ? "missing" : mfg && exp <= mfg ? "before" : exp < today ? "expired" : "");
/** The date on this PC (toISOString alone gives yesterday until 5:30 in the morning in India). */
export const localDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
