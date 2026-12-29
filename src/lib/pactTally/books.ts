/**
 * Compare what PACT has with the sales, purchase and note vouchers that are in the Tally books. Pure (no network), tested in tests/pact-tally-books.test.mjs.
 * The two systems number sales differently, so a pair needs EVIDENCE. It is called matched only when it is the only one that fits:
 *   number     Tally carries the PACT number
 *   bill       same vendor (GSTIN / PAN) and the same vendor bill number
 *   amount     same party, dates close, same total (within 1 rupee)
 *   quantity   same party, dates close, every quantity the same
 * Two or more that look the same on both sides (same party, day and quantities) are paired one to one. Anything weaker is only "possible":
 * a person confirms or refuses it (setting pair:<doc>). Nothing is ever used from a possible pair.
 */
export type Book = { g: string; d: string; t: string; n: string; r: string; rd: string; p: string; gst: string; a: number; o: number; c: number; doc: string; nr: string; i: [string, number, string, string, number][]; l: [string, number][] };
export type Side = "sales" | "purchase" | "return";
export type Src = { id: string; side: Side; kind: string; date: string; party: string; gstin: string; ledger: string; hint?: string; bill: string; total: number | null; taxable: number | null; gst: number | null; items: { name: string; qty: number; unit: string; alt?: number[]; rate?: number }[]; tested?: boolean };
export type Pair = { id: string; side: Side; kind: string; date: string; party: string; bill: string; total: number | null; items: number; status: "matched" | "possible" | "unmatched"; how: string; by?: string; tally: Mini[]; diff: string[]; qtyDiff: boolean; amountDiff: boolean; unitDiff: boolean; dateDiff: number; group?: number };
export type Mini = { g: string; t: string; n: string; d: string; r: string; p: string; a: number; q: string };
export type PairSetting = { guids?: string[]; none?: boolean; by?: string };

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const low = (s: string) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
export const pan = (g: string) => (/^\d{2}([A-Z]{5}\d{4}[A-Z])/.exec(String(g || "").toUpperCase()) || [])[1] || "";
const days = (a: string, b: string) => (a && b ? Math.abs(Date.parse(a) - Date.parse(b)) / 86400000 : 999);
const money = (n: number) => "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "INV-0349" and "inv349" are the same bill. Zeros in front of a number are dropped. */
export const billKey = (s: string) => String(s || "").toUpperCase().replace(/[^A-Z0-9]+/g, "").replace(/(^|[A-Z])0+(?=\d)/g, "$1");
/** The running number of a bill: DDK/26-27/2215 and 2215/DDK/26-27 -> 2215. Years are left out; under three digits it says too little. */
export const billTail = (s: string) => String(s || "").split(/\D+/).map((x) => x.replace(/^0+/, "")).filter((x) => x.length >= 3 && !/^(202[5-8]|2[5-8]2[5-8]|202[5-8]2[5-8])$/.test(x)).pop() || "";
const UNIT: Record<string, string> = { kgs: "kg", kilogram: "kg", ltr: "litre", l: "litre", liter: "litre", pieces: "pcs", pc: "pcs", nos: "pcs", boxs: "box", boxes: "box", packet: "pkt", pkts: "pkt", gm: "g", gms: "g" };
const unit = (s: string) => UNIT[low(s)] || low(s);
const TAX = /\b(cgst|sgst|utgst|igst|gst)\b/i, SIDE = /\bround|\btds\b|\btcs\b/i;
export const sideOf = (t: string): Side => (/credit note|debit note/i.test(t) ? "return" : /purchase/i.test(t) ? "purchase" : "sales");
export const bookGst = (b: Book) => r2(b.l.filter((x) => TAX.test(x[0]) && !SIDE.test(x[0])).reduce((s, x) => s + x[1], 0));
/** Value before tax: the items, or without items the other ledgers; tax, round-off and TDS are not part of it. */
export const bookTaxable = (b: Book) => r2(b.i.reduce((s, x) => s + x[4], 0) + b.l.filter((x) => !TAX.test(x[0]) && !SIDE.test(x[0])).reduce((s, x) => s + x[1], 0));
const usable = (b: Book) => !b.c && !b.o;
const qn = (n: number) => String(Math.round(n * 1000) / 1000);
const bookQty = (l: Book[]) => l.flatMap((b) => b.i).filter((x) => x[1] > 0);
const print = (q: number[]) => q.map(qn).sort().join("|");
const mini = (b: Book): Mini => ({ g: b.g, t: b.t, n: b.n, d: b.d, r: b.r, p: b.p, a: b.a, q: b.i.filter((x) => x[1] > 0).slice(0, 4).map((x) => `${x[0]}: ${x[1]} ${x[2]}`).join("; ") + (b.i.length > 4 ? `; and ${b.i.length - 4} more` : "") });

/** How many quantities of the document are found in the vouchers (each Tally line is used once). */
function overlap(s: Src, l: Book[]) {
  const have = bookQty(l).map((x) => ({ q: x[1], u: unit(x[2]) })); let hit = 0; const left: Src["items"] = [];
  for (const it of s.items) { const k = have.findIndex(({ q }) => [it.qty, ...(it.alt || [])].some((v) => Math.abs(q - v) < 0.002 * Math.max(1, v))); if (k >= 0) { have.splice(k, 1); hit++; } else left.push(it); }
  return { hit, left, extra: have };
}
const NEAR = { sales: 3, purchase: 10, return: 10 };

export function compareBooks(docs: Src[], books: Book[], saved: Record<string, PairSetting>, o: { from: string; to: string; booksTo: string }) {
  const byG = new Map(books.map((b) => [b.g, b])), used = new Map<string, string>(), out = new Map<string, Pair>(), idx = new Map<string, Book[]>(), put = (k: string, b: Book) => { if (k.length > 2) idx.set(k, [...(idx.get(k) || []), b]); };
  for (const b of books) if (usable(b)) { put("n:" + low(b.p), b); const p = pan(b.gst); if (p) put("p:" + p, b); }
  /** PACT often leaves the GSTIN out: the same party name on another document supplies it. */
  const gst = new Map<string, string>(); for (const d of docs) if (pan(d.gstin) && !gst.has(low(d.party))) gst.set(low(d.party), d.gstin);
  /** Every voucher of this party, whatever its date. A ledger with only a SIMILAR name (hint) is looked at too, but can never make a match by itself. */
  const all = new Map<string, Book[]>(), ofParty = (d: Src) => { const h = all.get(d.id); if (h) return h; const k = pan(d.gstin) || pan(gst.get(low(d.party)) || ""), l = new Map<string, Book>(); for (const b of [...(idx.get("n:" + low(d.ledger || d.party)) || []), ...(k ? idx.get("p:" + k) || [] : []), ...(d.hint ? idx.get("n:" + low(d.hint)) || [] : [])]) if (sideOf(b.t) === d.side) l.set(b.g, b); all.set(d.id, [...l.values()]); return all.get(d.id)!; };
  const onlyAlike = (d: Src, b: Book) => { if (!d.hint || low(b.p) !== low(d.hint)) return false; const k = pan(d.gstin) || pan(gst.get(low(d.party)) || ""); return low(b.p) !== low(d.ledger || d.party) && !(k && pan(b.gst) === k); };
  const mine = (d: Src, near: number) => ofParty(d).filter((b) => near > 9000 || Math.min(days(b.d, d.date), days(b.rd, d.date)) <= near);
  const free = (l: Book[]) => l.filter((b) => !used.has(b.g));
  const close = (d: Src, l: Book[], status: Pair["status"], how: string, x: Partial<Pair> = {}) => {
    const diff: string[] = []; let qtyDiff = false, amountDiff = false, unitDiff = false; const dd = l.length ? Math.min(...l.map((b) => days(b.d, d.date))) : 0;
    if (l.length) {
      const sum = r2(l.reduce((s, b) => s + b.a, 0)), taxable = r2(l.reduce((s, b) => s + bookTaxable(b), 0)), tax = r2(l.reduce((s, b) => s + bookGst(b), 0));
      if (dd > 0) diff.push(`Date: PACT ${d.date}, Tally ${l[0].d}`);
      if (d.taxable) {
        if (Math.abs(d.taxable - taxable) > Math.max(1, l.length)) { amountDiff = true; diff.push(`Value before tax: PACT ${money(d.taxable)}, Tally ${money(taxable)}`); }
        if (d.gst !== null && Math.abs(d.gst - tax) > Math.max(1, l.length)) diff.push(d.gst ? `GST: PACT ${money(d.gst)}, Tally ${money(tax)}` : `GST: PACT sent none, Tally ${money(tax)}`);
        if (!amountDiff && d.gst && Math.abs((d.total || 0) - sum) > Math.max(1, l.length)) { amountDiff = true; diff.push(`Total: PACT ${money(d.total || 0)}, Tally ${money(sum)}`); }
      } else diff.push(`Amount: PACT sent no price, Tally ${money(sum)}`);
      if (!bookQty(l).length) diff.push("Quantity: Tally has no items on it (accounts only)");
      else { const v = overlap(d, l); if (v.left.length || v.extra.length) {
        // 56,160 ML against 144 litre is another way of counting, not a different quantity: it is said, not counted as a difference
        unitDiff = v.left.length === v.extra.length && v.left.every((i) => unit(i.unit) !== "pack" && !v.extra.some((x) => x.u === unit(i.unit))); qtyDiff = !unitDiff;
        diff.push(`${unitDiff ? "Units differ, so please check" : "Quantity"}: ${v.hit} of ${d.items.length} the same.${v.left.length ? ` Only in PACT: ${v.left.slice(0, 3).map((i) => `${i.name} ${qn(i.qty)} ${i.unit}`.trim()).join("; ")}${v.left.length > 3 ? " ..." : ""}.` : ""}${v.extra.length ? ` Only in Tally: ${v.extra.slice(0, 5).map((x) => `${qn(x.q)} ${x.u}`.trim()).join(", ")}${v.extra.length > 5 ? " ..." : ""}.` : ""}`); } }
    }
    if (status === "matched" && x.by === undefined && l.some((b) => onlyAlike(d, b))) { status = "possible"; how += `, but the party name is only similar (${l[0].p}). Link the party first`; }
    if (status === "matched") for (const b of l) used.set(b.g, d.id);
    out.set(d.id, { id: d.id, side: d.side, kind: d.kind, date: d.date, party: d.party, bill: d.bill, total: d.total, items: d.items.length, status, how, tally: l.map(mini), diff, qtyDiff, amountDiff, unitDiff, dateDiff: dd === 999 ? 0 : dd, ...x });
  };
  const open = () => docs.filter((d) => !out.has(d.id));

  // 1. a person's decision, then the PACT number itself
  for (const d of docs) { const s = saved["pair:" + d.id]; if (!s) continue; if (s.none) close(d, [], "unmatched", "Not in Tally, confirmed by a person", { by: s.by || "" }); else { const l = (s.guids || []).map((g) => byG.get(g)).filter((b): b is Book => !!b && usable(b)); if (l.length && l.length === s.guids!.length) close(d, l, "matched", "Confirmed by a person", { by: s.by || "" }); } }
  const tagged = new Map<string, Book[]>(); for (const b of books) if (!b.c) for (const k of new Set([b.doc, b.n, b.r].filter(Boolean))) tagged.set(k, [...(tagged.get(k) || []), b]);
  for (const d of open()) { const l = free(tagged.get(d.id) || []); if (!l.length) continue; const opt = l.every((b) => b.o);
    close(d, l, "matched", opt ? "PACT number in Tally, on an optional voucher (not in the accounts yet)" : "PACT number in Tally");
    const near = opt ? mine(d, 3).filter((b) => !used.has(b.g) && Math.abs(b.a - l[0].a) <= 0.1 * l[0].a) : []; if (near.length) out.get(d.id)!.diff.unshift(`Careful: ${near.map((b) => `${b.t} ${b.n} (${money(b.a)})`).join(", ")} is a regular voucher of the same party and time. It may be the same sale entered twice`); }

  // 2. vendor bills: one bill can come in two deliveries, and one delivery only ever has one bill
  const bills = new Map<string, Src[]>(); for (const d of open()) if (d.side !== "sales" && billKey(d.bill)) { const k = [d.side, pan(d.gstin) || low(d.ledger || d.party), billKey(d.bill)].join("|"); bills.set(k, [...(bills.get(k) || []), d]); }
  const billPass = (test: (d: Src, b: Book) => boolean, how: string) => {
    for (const all of bills.values()) for (const d of all) {
      if (out.has(d.id)) continue; const l = free(mine(d, 45)).filter((b) => test(d, b)); if (!l.length) continue;
      if (l.length > 1) { close(d, l, "possible", `${l.length} Tally vouchers have this bill number`); continue; }
      const g = all.filter((x) => !out.has(x.id) && (x === d || Math.min(days(l[0].d, x.date), days(l[0].rd, x.date)) <= 10)); if (g.length === 1) { close(d, l, "matched", how); continue; }
      // the same bill on several PACT vouchers: compared together, shown on each
      const sum: Src = { ...d, items: g.flatMap((x) => x.items), total: g.some((x) => x.total === null) ? null : r2(g.reduce((s, x) => s + (x.total || 0), 0)), taxable: r2(g.reduce((s, x) => s + (x.taxable || 0), 0)), gst: r2(g.reduce((s, x) => s + (x.gst || 0), 0)) };
      close(sum, l, "matched", how, { group: g.length }); const m = out.get(d.id)!; for (const x of g) out.set(x.id, { ...m, id: x.id, date: x.date, total: x.total, items: x.items.length, diff: [`The bill is on ${g.length} PACT vouchers (${g.map((y) => y.id).join(", ")}); compared together`, ...m.diff] });
    }
  };
  billPass((d, b) => billKey(b.r) === billKey(d.bill), "Same vendor and bill number");
  billPass((d, b) => !!billTail(d.bill) && billTail(b.r) === billTail(d.bill) && Math.min(days(b.rd, d.date), days(b.d, d.date)) <= 7, "Same vendor, same running number of the bill, date within 7 days");

  // 3. same total, then the same quantities; the two sides must have the same number of look-alikes
  const pass = (near: number, key: (d: Src) => string, bkey: (b: Book) => string, how: string) => {
    const groups = new Map<string, Src[]>(); for (const d of open()) { const k = key(d); if (k) groups.set([d.side, pan(d.gstin) || pan(gst.get(low(d.party)) || "") || low(d.ledger || d.party), k].join("|"), [...(groups.get([d.side, pan(d.gstin) || pan(gst.get(low(d.party)) || "") || low(d.ledger || d.party), k].join("|")) || []), d]); }
    for (const g of groups.values()) {
      const want = key(g[0]), cand = new Map<string, Book[]>(); for (const d of g) cand.set(d.id, free(mine(d, near)).filter((b) => bkey(b) === want));
      for (const d of g) {
        const l = cand.get(d.id)!.filter((b) => !used.has(b.g)); if (!l.length) continue;
        const best = Math.min(...l.map((b) => days(b.d, d.date))), at = l.filter((b) => days(b.d, d.date) === best), rivals = g.filter((x) => !out.has(x.id) && x.date === d.date).length;
        if (at.length === 1 && rivals === 1) { if (g.some((x) => x !== d && !out.has(x.id) && days(x.date, at[0].d) <= best)) continue; close(d, at, "matched", how); }
        else if (at.length === rivals) close(d, [at[0]], "matched", `${how} (${rivals} alike on both sides)`);
      }
    }
  };
  const amt = (n: number | null) => (n && n > 0 ? String(Math.round(n)) : "");
  const qk = (d: Src) => (d.items.length >= 2 ? print(d.items.map((x) => x.qty)) : ""), bq = (b: Book) => { const q = bookQty([b]); return q.length >= 2 ? print(q.map((x) => x[1])) : ""; };
  for (const near of [0, 1, NEAR.sales]) { pass(near, (d) => amt(d.total), (b) => amt(b.a), "Same party and total"); pass(near, qk, bq, "Same party and all quantities"); }

  // 4. one PACT invoice in two Tally vouchers of the same day (taxed items on Sales, exempt items on Bill of Supply)
  for (const d of open()) if (d.side === "sales" && d.items.length >= 2) {
    const l = free(mine(d, 1)).filter((b) => bookQty([b]).length), fits = l.filter((b) => { const v = overlap({ ...d, items: bookQty([b]).map((x) => ({ name: x[0], qty: x[1], unit: "" })) }, [{ ...b, i: d.items.map((x) => [x.name, x.qty, x.unit, "", 0]) } as Book]); return !v.left.length; }), pairs: Book[][] = [];
    for (let a = 0; a < fits.length; a++) for (let z = a + 1; z < fits.length; z++) if (fits[a].d === fits[z].d && fits[a].t !== fits[z].t && low(fits[a].nr) === low(fits[z].nr) && print([...bookQty([fits[a]]), ...bookQty([fits[z]])].map((x) => x[1])) === qk(d)) pairs.push([fits[a], fits[z]]);
    if (pairs.length === 1) close(d, pairs[0], "matched", "Same party and all quantities, on two Tally vouchers");
  }

  // 5. what is left: the nearest one is shown for a person to decide
  for (const d of open()) {
    const l = free(mine(d, NEAR[d.side])).map((b) => { const v = overlap(d, [b]), n = Math.max(d.items.length, bookQty([b]).length), q = n ? v.hit / n : 0, t = bookTaxable(b), a = d.taxable && t ? 1 - Math.min(1, Math.abs(d.taxable - t) / Math.max(d.taxable, t)) : 0; return { b, s: Math.max(q, a > 0.9 ? a - 0.1 : 0) - Math.min(days(b.d, d.date), days(b.rd, d.date)) * 0.05 }; }).filter((x) => x.s >= 0.45).sort((x, y) => y.s - x.s);
    if (l.length) { close(d, [l[0].b], "possible", l.length === 1 ? "Similar: please check" : `${Math.min(3, l.length)} similar vouchers: please check`); out.get(d.id)!.tally = l.slice(0, 3).map((x) => mini(x.b)); } else close(d, [], "unmatched", !mine(d, 9999).length ? "This party has no voucher in these books" : d.date > o.booksTo ? `Later than the last voucher in Tally (${o.booksTo})` : "No voucher of this party fits");
  }

  const inside = (b: Book) => b.d >= o.from && b.d <= o.to, rows = docs.map((d) => out.get(d.id)!), left = books.filter((b) => usable(b) && inside(b) && !used.has(b.g)), maybe = new Set(rows.filter((r) => r.status === "possible").flatMap((r) => r.tally.map((x) => x.g)));
  return { rows, left: left.map((b) => ({ ...mini(b), side: sideOf(b.t), maybe: maybe.has(b.g) })), used, tally: books.filter((b) => usable(b) && inside(b)).length, skipped: books.filter((b) => !usable(b) && inside(b)).length, duplicates: duplicates(docs, books.filter((b) => usable(b) && inside(b))) };
}

export type Dup = { where: "Tally" | "PACT"; what: string; party: string; list: string[] };
/** The same number twice: a Tally voucher number of one type, a vendor bill of one vendor in Tally, or one vendor bill on several PACT vouchers. */
export function duplicates(docs: Src[], books: Book[]): Dup[] {
  const out: Dup[] = [], group = <T,>(l: T[], k: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of l) { const y = k(x); if (y) m.set(y, [...(m.get(y) || []), x]); } return [...m.values()].filter((x) => x.length > 1); };
  for (const g of group(books, (b) => (b.n && sideOf(b.t) === "sales" ? b.t + "|" + low(b.n) : ""))) out.push({ where: "Tally", what: `${g[0].t} number ${g[0].n} is used ${g.length} times`, party: [...new Set(g.map((b) => b.p))].join(", "), list: g.map((b) => `${b.d} ${money(b.a)}`) });
  for (const g of group(books, (b) => (sideOf(b.t) === "purchase" && billKey(b.r).length > 1 ? (pan(b.gst) || low(b.p)) + "|" + billKey(b.r) : ""))) out.push({ where: "Tally", what: `Vendor bill ${g[0].r} is entered ${g.length} times`, party: g[0].p, list: g.map((b) => `${b.t} ${b.n}, ${b.d}, ${money(b.a)}`) });
  for (const g of group(docs, (d) => (d.side === "purchase" && billKey(d.bill).length > 1 ? (pan(d.gstin) || low(d.party)) + "|" + billKey(d.bill) : ""))) out.push({ where: "PACT", what: `Vendor bill ${g[0].bill} is on ${g.length} Stock Inward vouchers`, party: g[0].party, list: g.map((d) => `${d.id}, ${d.date}${d.total ? ", " + money(d.total) : ""}`) });
  return out;
}

/**
 * May this PACT sales invoice be posted next to books that were also filled by hand? '' = yes.
 * Not when it is (or may be) in Tally already, and not when the party has any voucher around that date that no other PACT invoice explains.
 */
export function bookStop(d: Src, p: Pair | undefined, books: Book[], used: Map<string, string>): string {
  if (!p) return "It has not been compared with the Tally books yet.";
  if (p.status === "matched") return `Already in Tally as ${p.tally.map((x) => `${x.t} ${x.n}`).join(" and ")} (${p.how.toLowerCase()}).`;
  if (p.by !== undefined) return "";   // a person said: not in Tally
  if (p.status === "possible") return `May be in Tally already as ${p.tally.slice(0, 3).map((x) => `${x.t} ${x.n}`).join(" or ")}. Decide it in the comparison first.`;
  const k = pan(d.gstin), near = books.filter((b) => usable(b) && sideOf(b.t) === "sales" && !used.has(b.g) && days(b.d, d.date) <= 7 && (low(b.p) === low(d.ledger || d.party) || (!!d.hint && low(b.p) === low(d.hint)) || (!!k && pan(b.gst) === k)));
  return near.length ? `Tally has ${near.length} voucher(s) of this party within 7 days that match no PACT invoice (${near.slice(0, 3).map((b) => `${b.t} ${b.n}`).join(", ")}). Confirm in the comparison that this invoice is not one of them.` : "";
}

export type Seen = { tally: string; same: number; of: number };
/** What the matched pairs themselves say about products and parties: on how many of them a PACT name stands next to a Tally name with the same quantity. A help for the person who links them, never used by itself. */
export function evidence(docs: Src[], rows: Pair[], books: Book[]) {
  const byG = new Map(books.map((b) => [b.g, b])), src = new Map(docs.map((d) => [d.id, d])), item = new Map<string, Map<string, number>>(), party = new Map<string, Map<string, number>>(), add = (m: typeof item, a: string, b: string) => { const x = m.get(a) || m.set(a, new Map()).get(a)!; x.set(b, (x.get(b) || 0) + 1); };
  for (const r of rows) if (r.status === "matched" && !r.group) {
    const d = src.get(r.id)!, l = r.tally.map((x) => byG.get(x.g)!).filter(Boolean), q = bookQty(l), once = <T,>(all: T[], f: (x: T) => boolean) => { const h = all.filter(f); return h.length === 1 ? h[0] : null; };
    if (l[0]) add(party, low(d.party), l[0].p);
    for (const i of d.items) if (d.items.filter((x) => x.qty === i.qty).length === 1) { const t = once(q, (x) => Math.abs(x[1] - i.qty) < 0.001); if (t) add(item, low(i.name), t[0]); }
  }
  const best = (m: typeof item) => new Map([...m].map(([k, v]) => { const s = [...v].sort((a, b) => b[1] - a[1]), of = s.reduce((n, x) => n + x[1], 0); return [k, { tally: s[0][0], same: s[0][1], of }] as [string, Seen]; }));
  return { items: best(item), parties: best(party) };
}
