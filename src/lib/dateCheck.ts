/**
 * MFG and EXP dates are read more than once (owner 2026-12-28: "11/1226" became November and 5/12/26 became February on
 * PACT voucher 3000, from one reading that nothing compared). Each reading copies the dates as they are written, with the
 * number written beside them (the prompt holds no example dates: they came back as answers); the conversion is done here, day first. A date is only taken as sure when the readings agree
 * and it makes sense; else it carries `mfgAsk` / `expAsk` (what is on the paper) and a person confirms it before posting.
 * Nothing is made up: a date no reading found stays blank. Test: tests/date-check.test.mjs
 */
import { isStamp, readDates, stampDates } from "./billDates";

export const DATES_PROMPT =
  "This is a photo of an Indian purchase bill. Find every manufacturing date and expiry date on the WHOLE page: printed in or under the item table, and HANDWRITTEN " +
  "anywhere (bottom of the page, margins, between lines, beside stamps). Labels: MFG, MFR, MFD, Mfg Dt, PKD, Manufacturing Date; EXP, Expiry Date, Use By, Best Before.\n" +
  "Copy each date character by character, exactly as it is written: every digit, and only the slashes, dashes or dots that are really there. When a separator is missing, leave it missing. " +
  "Do not correct, complete, convert or reorder it. Look at each handwritten digit by itself: digits of similar shape are easily confused, and two digits are often written close together.\n" +
  "A number in a circle, or at the start of a group (1, 2, 3, 4), is the serial number (S No.) of the item in the table that the dates below or beside it belong to, unless a product is written beside the number: copy that product into item, the same product can be written again under the next number for another batch.\n" +
  "Do NOT copy the invoice, order, due, e-way bill, acknowledgement, digital signature, gate stamp or store stamp dates. Rubber stamps (\"INWARD\", \"GATE NO\", \"STORE CHECKED\", \"MIS ENTRY\") have a date filled in by pen: it is never a manufacturing or expiry date, also when it touches a table row. A date with none of the labels above beside it or above its column is left out.\n" +
  'Return ONLY JSON: {"dates":[{"no": string (serial number written beside the dates, else the S No. of the table row they are printed in, else ""), "item": string (product name written or printed beside the dates, else ""), "mfg": string, "exp": string, "handwritten": boolean (true when these dates are written by hand with a pen, false when they are printed), "qty": number|null (quantity written for this batch)}]}. ' +
  'One entry per item; several entries with the same no only when one item has several batches. {"dates":[]} when there are none.';

export type DateRead = { no: string; item: string; mfg: string; exp: string; hand?: boolean /* written with a pen */; qty?: number };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseDateRead(text: string): DateRead[] | null {
  try {
    const j = JSON.parse((String(text || "").match(/\{[\s\S]*\}/) || ["null"])[0]);
    if (!Array.isArray(j?.dates)) return null;
    const s = (v: unknown) => String(v ?? "").trim();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return j.dates.slice(0, 200).map((x: any) => ({ no: s(x?.no).replace(/\D/g, ""), item: s(x?.item), mfg: s(x?.mfg), exp: s(x?.exp), ...(x?.handwritten === true ? { hand: true } : {}), ...(Number(x?.qty) > 0 ? { qty: Number(x.qty) } : {}) })).filter((x: DateRead) => x.mfg || x.exp);
  } catch { return null; }
}

type One = { iso: string; month: boolean; fixed: boolean };
/** A date as written, day first. fixed: a slash was missing ("11/1226", "111226") and was put back, so a person looks at it. */
export function asWritten(raw: unknown, field: "mfg" | "exp"): One {
  const s = String(raw ?? "").trim().replace(/^(mfg|mfd|mfr|pkd|exp(iry)?|use by|best before)\b[\s.:-]*/i, "").replace(/\s*([/.-])\s*/g, "$1").replace(/[\\|]/g, "/");
  const get = (v: string): One => { const d = readDates({ [field]: v }); return { iso: d[field], month: !!(field === "mfg" ? d.mfgMonth : d.expMonth), fixed: false }; };
  const plain = get(s);
  if (plain.iso || !s) return plain;
  const g = s.split(/[/.\- ]+/).filter(Boolean);
  if (g.some((x) => !/^\d+$/.test(x))) return plain;
  const rest = g.length > 1 && g[0].length <= 2 ? [g[0], g.slice(1).join("")] : [g.join("").slice(0, 2), g.join("").slice(2)];
  const m = /^(\d{2})(\d{4}|\d{2})$/.exec(rest[1]);
  const back = m ? get(`${rest[0]}/${m[1]}/${m[2]}`) : plain;
  return back.iso ? { ...back, fixed: true } : plain;
}

const words = (s: string) => new Set(s.toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length > 2));
/** Which item of the bill each entry belongs to: the serial number, else the product name, else the only item. -1: not known. */
export function itemOf(d: DateRead, items: { name: string; sno?: string }[]): number {
  // The store numbers its own list too: "3 Diced Pizza cheese" is the second batch of item 2, not item 3, a Measuring Mug (2027-01-01).
  const said = d.item ? words(d.item) : new Set<string>(), fits = items.map((x) => Array.from(words(x.name)).filter((k) => said.has(k)).length), most = Math.max(0, ...fits);
  const named = most && fits.filter((x) => x === most).length === 1 ? fits.indexOf(most) : -1;
  if (d.no) {
    const hit = items.map((x, i) => (x.sno && Number(x.sno) === Number(d.no) ? i : -1)).filter((i) => i >= 0);
    if (hit.length === 1) return named >= 0 && !fits[hit[0]] ? named : hit[0];
    if (!items.some((x) => x.sno) && items[Number(d.no) - 1]) return named >= 0 && !fits[Number(d.no) - 1] ? named : Number(d.no) - 1;
  }
  if (named >= 0) return named;
  return !d.no && items.length === 1 ? 0 : -1;
}

const dmy = (iso: string) => iso.split("-").reverse().join("/");
type Vote = One & { raw: string };

/** One date out of the readings, and what a person has to look at ("" = the readings agree). `main`: the reading of the whole bill. */
export function settle(reads: (Vote | null)[], main: string, mainMonth = false): { iso: string; month: boolean; ask: string } {
  const got = reads.filter((x): x is Vote => !!x && !!x.iso), all = [...got, ...(main ? [{ iso: main, month: mainMonth, fixed: false, raw: "" }] : [])];
  if (!all.length) {
    const raw = reads.find((x) => x?.raw)?.raw;   // something is written, but it is not a date
    return { iso: "", month: false, ask: raw ? `written "${raw}"` : "" };
  }
  const count = (iso: string) => all.filter((x) => x.iso === iso).length;
  const best = all.slice().sort((a, b) => count(b.iso) - count(a.iso))[0];   // on a tie the exact copies come before the main reading
  const isos = Array.from(new Set(all.map((x) => x.iso))), fixed = got.find((x) => x.iso === best.iso && x.fixed);
  const ask = fixed ? `written "${fixed.raw}"` : isos.length > 1 ? `could be ${isos.map(dmy).join(" or ")}` : all.length < 2 ? "hard to read" : "";
  return { iso: best.iso, month: best.month, ask };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Item = { name: string; sno?: string; mfg: string; exp: string; [k: string]: any };
/** Puts the dates of the extra readings on the items. Returns warnings for dates that fit no item. */
export function checkDates(items: Item[], reads: (DateRead[] | null)[], invoiceDate: string, note = ""): string[] {
  const stamps = stampDates(note, invoiceDate);
  reads = reads.map((r) => r && r.filter((d) => { const m = asWritten(d.mfg, "mfg"), e = asWritten(d.exp, "exp"); return !(isStamp({ mfg: m.iso, exp: e.iso, expMonth: e.month }, stamps, invoiceDate) || (d.hand && m.iso && !e.iso && !m.month && stamps.has(m.iso))); }));
  for (const it of items) if (isStamp(it, stamps, invoiceDate)) it.exp = "";
  const warn: string[] = [], by = reads.map((r) => items.map((_, i) => (r || []).filter((d) => itemOf(d, items) === i)));
  // The reading of the whole bill gave a line the dates that every other reading has on another product: they are not its own.
  const read = reads.filter(Boolean).length, pair = (d: DateRead) => asWritten(d.mfg, "mfg").iso + ">" + asWritten(d.exp, "exp").iso;
  items.forEach((it, i) => {
    if (!read || !(it.mfg || it.exp) || by.some((r) => r[i].length)) return;
    if (reads.every((r, k) => !r || by[k].some((l, j) => j !== i && l.some((d) => pair(d) === it.mfg + ">" + it.exp)))) { it.mfg = ""; it.exp = ""; delete it.batches; delete it.mfgMonth; delete it.expMonth; }
  });
  const lost = new Set(reads.flatMap((r) => (r || []).filter((d) => itemOf(d, items) < 0).map((d) => [d.mfg, d.exp].filter(Boolean).join(" to "))));
  items.forEach((it, i) => {
    const own = by.map((r) => r[i]), many = Math.max(it.batches?.length || 0, ...own.map((x) => x.length));
    if (many > 1) {
      // Several batches: the readings must give the same list, else the person compares them all with the paper.
      const key = (l: { mfg: string; exp: string }[]) => l.map((x) => x.mfg + ">" + x.exp).sort().join("|");
      const lists = own.map((l) => l.map((x) => { const m = asWritten(x.mfg, "mfg"), e = asWritten(x.exp, "exp"); return { mfg: m.iso, exp: e.iso, ...(x.qty ? { qty: x.qty } : {}), ...(m.month ? { mfgMonth: true } : {}), ...(e.month ? { expMonth: true } : {}), fixed: m.fixed || e.fixed }; }).filter((x) => x.mfg || x.exp));
      const main = it.batches || [{ mfg: it.mfg, exp: it.exp }], list = [main, ...lists].sort((a, b) => b.length - a.length)[0];
      const plain = lists.every((l) => !l.some((x) => x.fixed)), sum = list.reduce((a, x) => a + (Number(x.qty) || 0), 0);
      // Or: both extra readings are alike, every batch has its quantity, and together they are exactly the quantity of the line.
      const sure = plain && (lists.every((l) => key(l) === key(main)) || (lists.length > 1 && lists.every((l) => key(l) === key(list)) && list.every((x) => Number(x.qty) > 0) && Math.abs(sum - Number(it.qty)) < 1e-6));
      if (list !== main) {
        it.batches = list.map(({ fixed: _f, ...x }: { fixed?: boolean; mfg: string; exp: string }) => x);
        Object.assign(it, { mfg: list[0].mfg, exp: list[0].exp });
      }
      if (!sure) it.mfgAsk = it.expAsk = "compare the batches";
      return;
    }
    const vote = (f: "mfg" | "exp") => settle(own.map((l) => (l[0]?.[f] ? { ...asWritten(l[0][f], f), raw: l[0][f] } : null)), it[f], !!it[f + "Month"]);
    const m = vote("mfg"), e = vote("exp");
    // The bill's or a stamp's date, seen by the reading of the whole page alone: no manufactured date (never a default).
    if (m.iso && !m.month && stamps.has(m.iso) && !own.some((l) => l[0]?.mfg)) { m.iso = ""; m.ask = ""; }
    if (m.iso && invoiceDate && m.iso > invoiceDate && !m.month) m.ask ||= "after the bill date";
    if (m.iso && e.iso && e.iso <= m.iso) { m.ask ||= "expiry is not after it"; e.ask ||= "not after the manufactured date"; }
    // Written by hand: the readings come from one AI, which puts a lost slash back without saying so and can misread a digit
    // the same way each time. So a person looks at each such line once (one question for both dates).
    if (!m.ask && !e.ask && own.some((l) => l[0]?.hand)) { if (m.iso) m.ask = e.iso ? "handwritten, check both dates" : "handwritten, check"; else if (e.iso) e.ask = "handwritten, check"; }
    it.mfg = m.iso; it.exp = e.iso;
    for (const [f, v] of [["mfg", m], ["exp", e]] as const) {
      if (v.month) it[f + "Month"] = true; else delete it[f + "Month"];
      if (v.ask) it[f + "Ask"] = v.ask;
    }
  });
  if (lost.size) warn.push("dates " + Array.from(lost).join(", ") + " are on the bill but fit no item: enter them on the right item");
  const ask = items.map((it, i) => (it.mfgAsk || it.expAsk ? i + 1 : 0)).filter(Boolean);
  if (ask.length) warn.push(`dates of item${ask.length > 1 ? "s" : ""} ${ask.join(", ")} are handwritten or not clear: you confirm them before posting`);
  return warn;
}
