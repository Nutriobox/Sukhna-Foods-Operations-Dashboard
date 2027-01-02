/**
 * Automatic matching of PACT names to the ledgers and items Tally has. Pure, tested in tests/pact-tally.test.mjs.
 * SURE (used by itself):   party = the only ledger with the same valid GSTIN, or the only ledger with the same name;
 *                          item  = the only item with the same name AND the same unit. Spaces, hyphens and brackets do not count: "Pita Bread (6 Pcs)" = "Pita Bread(6pcs)".
 * NOT SURE (only shown):   anything alike. It is never used until a person saves the link.
 */
import type { Masters } from "./validate";
export type Match = { tally: string; how: string; sure: boolean };
const norm = (s: string) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
/** Only spaces, hyphens, brackets and quotes (7" or 7'') go; every letter, digit, point, star and slash stays, so 1.5 Kg is never 15 Kg. */
const bare = (s: string) => norm(s).replace(/[\s()\-"'’”]+/g, "");
const words = (s: string) => new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !["the", "of", "and", "pvt", "ltd", "private", "limited", "india"].includes(w)));
const GST = /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;
function alike(name: string, list: { name: string; w: Set<string> }[]): string {
  const a = words(name); if (!a.size) return ""; let best = 0, hit = "", tie = false;
  for (const x of list) { let n = 0; for (const w of a) if (x.w.has(w)) n++; const s = (2 * n) / (a.size + x.w.size); if (s > best) { best = s; hit = x.name; tie = false; } else if (s === best) tie = true; }
  return best >= 0.6 && !tie ? hit : "";
}
export function matcher(M: Pick<Masters, "ledgers" | "items"> | null) {
  const group = <T,>(l: T[], k: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of l) { const y = k(x); if (y) m.set(y, [...(m.get(y) || []), x]); } return m; };
  const L = M?.ledgers || [], I = M?.items || [], byGst = group(L, (x) => String(x.gstin || "").toUpperCase()), byName = group(L, (x) => norm(x.name)), items = group(I, (x) => norm(x.name)), plain = group(I, (x) => bare(x.name));
  const same = (name: string, unit: string) => { const b = bare(name), l = /\d-\d/.test(name) ? [] : plain.get(b) || []; return b.length >= 5 && l.length === 1 && !/\d-\d/.test(l[0].name) && norm(l[0].unit) === norm(unit) ? l[0].name : ""; };
  let lw: { name: string; w: Set<string> }[] | null = null, iw: typeof lw = null; const seenP = new Map<string, Match | null>(), seenI = new Map<string, Match | null>();
  const memo = (m: Map<string, Match | null>, k: string, f: () => Match | null) => { if (!m.has(k)) m.set(k, f()); return m.get(k)!; };
  return {
    /** the item a saved link means, after it was written a little differently in Tally; "" when that is not certain */
    /** the only item with this name, whatever its unit */
    named: (name: string) => { const l = bare(name).length >= 4 ? plain.get(bare(name)) || [] : []; return l.length === 1 && !/\d-\d/.test(name + "|" + l[0].name) ? l[0] : null; },
    renamed: (tally: string, unit: string) => same(tally, unit),
    party: (p: { name: string; gstin?: string }) => memo(seenP, `${p.gstin || ""}|${p.name}`, () => {
      const g = GST.test(p.gstin || "") ? byGst.get(p.gstin!) || [] : [], n = byName.get(norm(p.name)) || [];
      if (g.length === 1) return { tally: g[0].name, how: "same GSTIN", sure: true };
      const both = g.filter((x) => norm(x.name) === norm(p.name)); if (both.length === 1) return { tally: both[0].name, how: "same GSTIN and name", sure: true };
      if (g.length > 1) return { tally: g[0].name, how: `${g.length} ledgers have this GSTIN`, sure: false };
      if (n.length === 1) { const t = n[0]; return t.gstin && GST.test(p.gstin || "") && t.gstin.toUpperCase() !== p.gstin ? { tally: t.name, how: "same name, other GSTIN", sure: false } : { tally: t.name, how: "same name", sure: true }; }
      const a = alike(p.name, (lw ||= L.map((x) => ({ name: x.name, w: words(x.name) })))); return a ? { tally: a, how: "similar name", sure: false } : null;
    }),
    item: (l: { name: string; unit: string }) => memo(seenI, `${l.name}|${l.unit}`, () => {
      const n = items.get(norm(l.name)) || [];
      if (n.length === 1) return norm(n[0].unit) === norm(l.unit) ? { tally: n[0].name, how: "same name and unit", sure: true } : { tally: n[0].name, how: `same name, but Tally has the unit ${n[0].unit || "(none)"}`, sure: false };
      const p = same(l.name, l.unit); if (p) return { tally: p, how: "same name and unit, only written differently", sure: true };
      const a = alike(l.name, (iw ||= I.map((x) => ({ name: x.name, w: words(x.name) })))); return a ? { tally: a, how: "similar name", sure: false } : null;
    }),
  };
}
export type Matcher = ReturnType<typeof matcher>;
