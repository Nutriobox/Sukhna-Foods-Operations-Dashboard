/**
 * Matches the lines of a scanned bill to products bought before (table stock_inward_history).
 * Pure functions only; loading is in stockHistory.ts. Test: node --test tests/history-match.test.mjs
 *
 * PACT names differ a lot from the names printed on bills, so a line is only "matched" when one product is
 * clearly the best. Everything else is "review", with suggestions, and the operator picks.
 */
export type HistoryRow = {
  vendor_key: string; product_code: string; name: string; hsn: string | null; n: number; last_date: string | null;
  rate_min: number | null; rate_max: number | null; gst: number | null;
};
export type BillLine = { name: string; hsn?: string; uom?: string; qty?: number; price?: number | null };
export type Suggestion = { code: string; name: string };
export type LineMatch = {
  status: "matched" | "review";
  code?: string; name?: string; hsn?: string; gst?: number;
  unit?: string;        // PACT unit, when the unit printed by this vendor means something else
  pack?: string;        // PACT unit to buy it in, when `unit` is a single piece
  times?: number;       // lines bought before, from this vendor if any, else from all vendors
  fromVendor?: boolean;
  last?: string;        // yyyy-mm-dd
  auto?: boolean;       // not settled by past purchases: picked by the automatic check (autoReview.ts)
  suggestions: Suggestion[];
};
/** A vendor's own wording for a product, where the PACT name shares no words with it. */
export type Alias = { vendor: string; words: string; code: string; unit?: string; with?: string /* PACT books this second product beside it, the same number of pieces (a bowl and its lid sold as one) */ };

// The alias with the most words, all of them in the bill line.
/** Wordings used on the form too, so bills already in the inbox are settled when they are opened. */
export const BILL_NAMES: Alias[] = [
  // STI-26-27/2809: Sedna's box of Diet Coke cans is PACT's Carton.
  { vendor: "Sedna Horeca Pvt Ltd", words: "diet coke can", code: "RM0131", unit: "Carton" },
  // Mangalam (owner 2026-12-31, bill 1230). Pouch: 20,000 at 1.90 = STI-26-27/2276. Containers: bowl and lid are two products in PACT, booked
  // together in equal numbers: STI-26-27/2879, 2707, 2551, 2452, 2138; the 50 ml at 1.32 = STI-26-27/2276.
  { vendor: "Mangalam Packaging Solutions", words: "paper pouch sealed", code: "RM0427" },
  { vendor: "Mangalam Packaging Solutions", words: "reusable container lid 50 ml", code: "RM0401", with: "RM0402" },
  { vendor: "Mangalam Packaging Solutions", words: "reusable container lid 100 ml", code: "RM0389", with: "RM0390" },
];
export const aliasOf = (name: string, aliases: Alias[]): Alias | undefined => {
  const q = tokens(name);
  return aliases.filter((a) => tokens(a.words).every((w) => q.some((x) => sameWord(x, w))))
    .sort((a, b) => tokens(b.words).length - tokens(a.words).length)[0];
};

type Levels = Record<string, { u: string; s: number | null }>;

export const keyOf = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** HSN digits; PACT drops the leading zero of a food code: its "4062000" is "04062000" on the bill (bill ZHPUP27-00306126, 2027-01-01). */
export const hsnKey = (v: unknown) => { const d = String(v ?? "").replace(/\D/g, ""); return d.length > 4 && d.length % 2 ? "0" + d : d; };
/** Food (HSN chapters 1 to 24) is never the same article as a mug, a scale or a box. True only when both sides are known. */
export function otherKind(hsn: unknown, theirs: unknown[]): boolean {
  const food = (h: string) => Number(h.slice(0, 2)) <= 24, a = hsnKey(hsn), b = theirs.map(hsnKey).filter((h) => h.length >= 4);
  return a.length >= 4 && b.length > 0 && b.every((h) => food(h) !== food(a));
}

const STOP = new Set("of and with for the per in pack packing packed loose unbranded flavour flavoured flavored flv premium pkt pcs nos".split(" "));

// "White Sugar 1.5 Kg" -> ["white", "sugar", "1500g"]: sizes become one token, plurals and filler words go.
// Short model codes stay whole: "Suma Grill (D9)" -> ["suma", "grill", "d9"].
export function tokens(s: string): string[] {
  const t = String(s || "").toLowerCase()
    .replace(/(\d+(?:\.\d+)?)\s*(kgs?|gms?|grams?|g|ml|ltrs?|lts?|litres?|liters?|l)\b/g, (_, n, u) =>
      ` ${Math.round(Number(n) * (/^(k|l)/.test(u) ? 1000 : 1))}${/^(k|g)/.test(u) ? "g" : "ml"} `);
  const out = (t.match(/\d+(?:g|ml)\b|\b[a-z]\d{1,2}\b|[a-z]{2,}/g) || [])
    .map((w) => (/^[a-z]{4,}s$/.test(w) && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .filter((w) => !STOP.has(w));
  return Array.from(new Set(out));
}

function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/\d/.test(a + b) || Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  // one letter different, missing or extra
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = a.length >= b.length ? [a, b] : [b, a];
  return x.slice(i + 1) === (x.length === y.length ? y.slice(i + 1) : y.slice(i));
}

/** Do two product names have any word in common? "Measuring Mug, 1 L" and "1 Boiled Egg" do not. Sizes do not count. */
export function shareWord(a: string, b: string): boolean {
  const words = (s: string) => tokens(s).filter((w) => !/^\d/.test(w));
  const q = words(b);
  return words(a).some((x) => q.some((y) => sameWord(x, y) || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x)))));
}

const unitKey = (u: string) => {
  const k = String(u || "").toLowerCase().replace(/\(.*$/, "").replace(/[^a-z]/g, "").replace(/s$/, "");
  return ({ kilogram: "kg", kgm: "kg", gm: "g", gram: "g", ltr: "l", litre: "l", lt: "l", packet: "pkt", pack: "pkt", pac: "pkt", btl: "bottle", pc: "nos", piece: "nos", no: "nos" } as Record<string, string>)[k] || k;
};

/** The vendor's key as PACT has it: "OM SOLUTIONS" on the bill is "OM SOLUTION" there. Unchanged when none or several fit. */
export function knownVendor(rows: { vendor_key: string }[], key: string): string {
  const keys = Array.from(new Set(rows.map((r) => r.vendor_key)));
  if (key.length < 8 || keys.includes(key)) return key;
  const near = keys.filter((k) => k.length >= 8 && sameWord(k, key));
  return near.length === 1 ? near[0] : key;
}

/** The running number inside a bill number: "D4170-2026-27", "d4170" and "4170" are all "4170". "" when unclear. */
export function billCore(no: unknown): string {
  // Years go: "2026-27", "26/27", "2026", and the 27 or 012627 in "ZBSUP27-00125622", "UPN012627-022408".
  const year = (r: string) => /^(20)?\d\d$/.test(r) && Number(r.slice(-2)) >= 24 && Number(r.slice(-2)) <= 40
    || /^\d{4,6}$/.test(r) && Number(r.slice(-2)) === Number(r.slice(-4, -2)) + 1 && Number(r.slice(-2)) >= 24 && Number(r.slice(-2)) <= 40;
  const runs = String(no ?? "").match(/\d+/g) || [];
  // Exactly one number may be left: "123/345" and "123/456" are different bills.
  const left = runs.length > 1 ? runs.filter((r) => !year(r)) : runs;
  const core = left.length === 1 ? left[0].replace(/^0+/, "") : "";
  return core.length >= 3 ? core : "";
}

const PIECE = new Set(["nos", "pic", "box", "unit", "each", "ea"]); // unitKey() of units that can mean one piece

/** The same bill number typed in two ways, also when PACT has only the last part: "006869" for "1020227IN/006869". */
export function sameBillNo(a: unknown, b: unknown): boolean {
  const core = billCore(a);
  if (core && core === billCore(b)) return true;
  const runs = (x: unknown) => (String(x ?? "").match(/\d+/g) || []).map((r) => r.replace(/^0+/, ""));
  const p = runs(a), q = runs(b);
  const [one, many] = p.length === 1 ? [p, q] : [q, p];
  return one.length === 1 && many.length > 1 && one[0].length >= 4 && one[0] === many[many.length - 1];
}

export function matchLines(rows: HistoryRow[], vendorKey: string, lines: BillLine[], levelsOf: (code: string) => Levels | undefined, aliases: Alias[] = []): LineMatch[] {
  type P = { code: string; name: string; tk: string[]; all: HistoryRow[]; own: HistoryRow[] };
  const byCode = new Map<string, P>();
  for (const r of rows) {
    let p = byCode.get(r.product_code);
    if (!p) { p = { code: r.product_code, name: r.name, tk: tokens(r.name), all: [], own: [] }; byCode.set(r.product_code, p); }
    p.all.push(r);
    if (r.vendor_key === vendorKey) p.own.push(r);
  }
  const products = Array.from(byCode.values());
  const df = new Map<string, number>();
  for (const p of products) for (const w of p.tk) df.set(w, (df.get(w) || 0) + 1);
  // Rare words say more than common ones; a pack size on its own says little.
  const weight = (w: string) => Math.log(1 + products.length / (df.get(w) || 1)) * (/^\d/.test(w) ? 0.4 : 1);

  return lines.map((line) => {
    const q = tokens(line.name);
    const qTotal = q.reduce((s, w) => s + weight(w), 0);
    const hsn = hsnKey(line.hsn);
    const scored = products.map((p) => {
      // "pineapple" on the bill also counts as "Pine Apple"
      const hit = p.tk.filter((w, i) => q.some((x) => sameWord(x, w) || x === w + p.tk[i + 1] || x === p.tk[i - 1] + w));
      const words = hit.some((w) => !/\d/.test(w));
      const got = hit.reduce((s, w) => s + weight(w), 0);
      const total = p.tk.reduce((s, w) => s + weight(w), 0);
      const cover = total ? got / total : 0;             // how much of the PACT name is on the bill
      const back = qTotal ? Math.min(1, got / qTotal) : 0; // how much of the bill name is in the PACT name
      const hist = p.own.length ? p.own : p.all;
      const sameHsn = hsn.length >= 4 && hist.some((r) => hsnKey(r.hsn).startsWith(hsn) || (hsnKey(r.hsn).length >= 4 && hsn.startsWith(hsnKey(r.hsn))));
      let samePrice = false;
      const lv = line.price ? Object.values(levelsOf(p.code) || {}).find((l) => unitKey(l.u) === unitKey(line.uom || "")) : undefined;
      if (lv?.s) {
        const base = (line.price as number) / lv.s;
        samePrice = p.own.some((r) => r.rate_min != null && base >= r.rate_min * 0.85 && base <= (r.rate_max as number) * 1.15);
      }
      // "5000 Box at 7.00" of a product PACT counts in pieces, bought before at 7.00 a piece: Box is the piece here.
      const L = levelsOf(p.code) || {}, one = L.L1;
      const piece = !!one && one.s === 1 && !!line.price && !Object.values(L).some((l) => unitKey(l.u) === unitKey(line.uom || ""))
        && PIECE.has(unitKey(one.u)) && PIECE.has(unitKey(line.uom || ""))
        && p.own.some((r) => r.rate_min != null && (line.price as number) >= r.rate_min * 0.97 && (line.price as number) <= (r.rate_max as number) * 1.03);
      const score = words ? 0.55 * cover + 0.2 * back + (p.own.length ? 0.13 : 0) + (sameHsn ? 0.06 : 0) + (samePrice || piece ? 0.06 : 0) : 0;
      // A word or code only this product has ("spaghetti", "d9"), from this vendor, settles it when the HSN is the
      // same, or when PACT has no HSN to compare and more than one word fits.
      const only = hit.some((w) => !/^\d/.test(w) && df.get(w) === 1);
      const noHsn = hist.every((r) => !r.hsn) && hit.filter((w) => !/^\d/.test(w)).length >= 2;
      return { p, cover, score, piece: piece && words, unique: only && (sameHsn || noHsn) && p.own.length > 0 };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);

    const suggestions = scored.slice(0, 5).map(({ p }) => ({ code: p.code, name: p.name }));
    const [best, second] = scored;
    const alias = aliasOf(line.name, aliases.filter((a) => keyOf(a.vendor) === vendorKey));
    const known = alias && byCode.get(alias.code);
    // The vendor's only product of that name, at the price paid per piece before.
    const own = scored.filter((x) => x.p.own.length);
    const byPrice = !known && own.length === 1 && own[0].piece ? own[0] : undefined;
    const clear = (gap: number) => !second || best.score - second.score >= gap;
    const sure = known || (best && ((best.cover >= 0.6 && best.score >= 0.62 && clear(0.06)) || (best.unique && clear(0.15))));
    if (!sure && !byPrice) return { status: "review" as const, suggestions };

    const p = known || (sure ? best : byPrice!).p;
    const piece = !known && scored.find((x) => x.p === p)?.piece ? levelsOf(p.code) : undefined;
    const pack = piece && line.qty ? Object.values(piece).filter((l) => l.s && Number.isInteger((line.qty as number) / l.s)).sort((a, b) => b.s! - a.s!)[0]?.u : undefined;
    const hist = p.own.length ? p.own : p.all;
    const hsns = Array.from(new Set(p.all.map((r) => r.hsn).filter(Boolean))) as string[];
    const gsts = Array.from(new Set(p.all.map((r) => r.gst).filter((g) => !!g))) as number[];
    return {
      status: "matched" as const, code: p.code, name: p.name, suggestions,
      // Only offered when PACT has always used the same value.
      ...(hsns.length === 1 ? { hsn: hsns[0] } : {}),
      ...(gsts.length === 1 ? { gst: gsts[0] } : {}),
      ...(known && alias.unit ? { unit: alias.unit } : {}),
      ...(piece ? { unit: piece.L1.u, ...(pack ? { pack } : {}) } : {}),
      times: hist.reduce((s, r) => s + r.n, 0), fromVendor: p.own.length > 0,
      last: hist.map((r) => r.last_date || "").sort().pop() || undefined,
    };
  });
}
