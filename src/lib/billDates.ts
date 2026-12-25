/**
 * Manufactured and expiry dates read from a bill, and the batch rows "Upload to PACT" starts with.
 * A date that was not read stays "": today's or the bill's date is never put in its place (owner 2026-12-25).
 * Test: tests/bill-dates.test.mjs
 */
export type ReadBatch = { mfg: string; exp: string; qty?: number };
export type ReadDates = { mfg: string; exp: string; mfgMonth?: boolean /* only the month was printed: day 1 is filled in */; batches?: ReadBatch[] };
/** `read`: quantity in the bill's own unit, turned into the purchase unit when shown. `qty` counts once a person typed it. */
export type BatchRow = { id: number; mfg: string; exp: string; expSet?: boolean; month?: boolean; qty: number | ""; read?: number };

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
const ends = (raw: unknown) => { const p = parts(raw); return p ? `${p.y}-${two(p.m)}-${two(p.d || lastDay(p.y, p.m))}` : ""; };

/** The dates of one line as the AI returned them. Several batches only when their dates really differ. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function readDates(it: any): ReadDates {
  const list: (ReadBatch & { month: boolean })[] = [];
  for (const x of Array.isArray(it?.batches) ? it.batches.slice(0, 20) : []) {
    const m = made(x?.mfg ?? x?.mfgDate), exp = ends(x?.exp ?? x?.expDate), n = Number(String(x?.qty ?? "").replace(/,/g, ""));
    if (!m.iso && !exp) continue;
    const qty = n > 0 ? n : undefined, same = list.find((o) => o.mfg === m.iso && o.exp === exp);
    if (!same) list.push({ mfg: m.iso, exp, month: m.month, ...(qty ? { qty } : {}) });
    else if (same.qty && qty) same.qty += qty; else delete same.qty;
  }
  const own = made(it?.mfg ?? it?.mfgDate), first = list[0];
  if (list.length > 1) return { mfg: first.mfg, exp: first.exp, ...(list.some((x) => x.month) ? { mfgMonth: true } : {}), batches: list.map(({ mfg, exp, qty }) => ({ mfg, exp, ...(qty ? { qty } : {}) })) };
  const mfg = own.iso || first?.mfg || "", month = own.iso ? own.month : !!first?.month;
  return { mfg, exp: ends(it?.exp ?? it?.expDate) || first?.exp || "", ...(month ? { mfgMonth: true } : {}) };
}

const dmy = (d?: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || ""); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
type Line = { qty: number; mfg?: string; exp?: string; mfgMonth?: boolean; batches?: ReadBatch[]; pactMfg?: string; pactExp?: string; pactBatches?: { mfg: string; exp: string; qty?: number }[] };

/** The rows of one line: what PACT saved, else what was read. `noteExp`: expiry found in the note of an older bill. */
export function startBatches(it: Line, noteExp = ""): BatchRow[] {
  if (it.pactBatches && it.pactBatches.length > 1) return it.pactBatches.map((x, id) => ({ id, mfg: dmy(x.mfg), exp: dmy(x.exp), qty: x.qty ?? "" }));
  if (dmy(it.pactMfg)) return [{ id: 0, mfg: dmy(it.pactMfg), exp: dmy(it.pactExp), qty: 0 }];
  const bs = it.batches || [];
  if (bs.length < 2) return [{ id: 0, mfg: it.mfg || "", exp: it.exp || noteExp, month: it.mfgMonth, qty: 0 }];
  // One quantity missing: it is what is left of the line. More than one: they are typed in.
  const known = bs.reduce((a, x) => a + (x.qty || 0), 0), blanks = bs.filter((x) => !x.qty).length, rest = Math.round((it.qty - known) * 1e6) / 1e6;
  return bs.map((x, id) => { const read = x.qty || (blanks === 1 && rest > 0 ? rest : undefined); return { id, mfg: x.mfg, exp: x.exp, month: it.mfgMonth && x.mfg.endsWith("-01"), qty: "" as const, ...(read ? { read } : {}) }; });
}

/** Quantity of a row in the purchase unit. */
export const rowQty = (x: BatchRow, factor: number | null): number | "" => (x.read == null ? x.qty : factor == null ? "" : Math.round(x.read * factor * 1e6) / 1e6);

export type DateState = "" | "missing" | "future" | "before" | "expired";
export const mfgState = (mfg: string, today: string): DateState => (!mfg ? "missing" : mfg > today ? "future" : "");
export const expState = (exp: string, mfg: string, today: string): DateState => (!exp ? "missing" : mfg && exp <= mfg ? "before" : exp < today ? "expired" : "");
/** The date on this PC (toISOString alone gives yesterday until 5:30 in the morning in India). */
export const localDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
