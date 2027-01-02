/**
 * Sales Invoice: PACT decides the product and its unit (owner, 2 Jan 2027). Pure, tested in tests/pact-tally-items.test.mjs.
 * An item of Tally is used only when it is the same product, in PACT's own unit, with the GST rate PACT charged. In every other case a stock item of its own is
 * made in the Stock Group "All PACT New Data": one for each PACT product code AND unit, used again for every later invoice. No quantity is ever converted and
 * no existing item is ever changed. The PC makes them (connector/pact-tally/core.js: ensureItems) right before the invoice, only in a company with TEST in its name.
 */
import type { Line, Masters, Settings } from "./validate";
export const PACT_GROUP = "All PACT New Data", ITEMS_FROM = "1.8.0";
export type NewItem = { key: string; name: string; unit: string; gst: number | null; hsn: string };
export type PactLink = { tally: string; factor: 1; basis: "pack"; pactUnit: string; unit: string; auto?: string; make?: NewItem; stop?: string; /** made or used, but Accounts has to look at it */ verify?: string };
/** The rates GST law knows for goods. A rate PACT's amounts do not give exactly is never rounded to one of them. */
export const GST_RATES = [0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
const sp = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim(), low = (v: unknown) => sp(v).toLowerCase(), r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const canMakeItems = (version: unknown, company: string | undefined): boolean => {
  const a = String(version || "").split(".").map(Number), b = ITEMS_FROM.split(".").map(Number); if (!/\btest\b/i.test(company || "") || a.length < 3 || a.some((x) => !Number.isFinite(x))) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true;
};
/** A product without a code in PACT is known by its exact name. */
const nameId = (n: unknown) => { let a = 0x811c9dc5, b = 0x1000193; for (const c of low(n)) { const k = c.codePointAt(0)!; a = Math.imul(a ^ k, 0x01000193) >>> 0; b = Math.imul(b ^ k, 0x5bd1e995) >>> 0; } return "NAME-" + (a.toString(36) + b.toString(36)).toUpperCase(); };
export const pactKey = (l: Pick<Line, "code" | "unit"> & { name?: string }) => `PACT|${sp(l.code).toUpperCase() || nameId(l.name)}|${sp(l.unit).toUpperCase()}`;
export const pactName = (l: Pick<Line, "code" | "name" | "unit">) => (sp(l.code) ? `${sp(l.name)} [${sp(l.code)} - ${sp(l.unit)}]` : `${sp(l.name)} [${sp(l.unit)}]`);
const fits = (l: Line, rate: number) => Math.abs((l.amount * rate) / 100 - (l.cgst + l.sgst + l.igst)) <= Math.max(0.05, 0.01 * l.cartons);
/** The one rate that gives exactly PACT's tax on all these lines; null when PACT sent no tax or no rate fits. */
export function rateOf(lines: Line[]): number | null {
  const l = lines.filter((x) => x.amount > 0); if (!l.length || l.some((x) => !(x.cgst + x.sgst + x.igst > 0))) return null;
  const big = l.reduce((a, b) => (b.amount > a.amount ? b : a)), pct = ((big.cgst + big.sgst + big.igst) / big.amount) * 100, near = GST_RATES.filter((r) => l.every((x) => fits(x, r))).sort((a, b) => Math.abs(a - pct) - Math.abs(b - pct));
  return near.length ? near[0] : null;
}
/** For every product and unit of the invoice: the Tally item to use, the item to make, or why neither is possible. */
export function pactLinks(all: Line[], S: Settings, M: Masters | null, itemKey: (l: Line) => string, /** missing GST or price does not stop it: the item is made without a GST rate (Optional voucher) */ opt = false): Map<string, PactLink> {
  const out = new Map<string, PactLink>(), by = new Map<string, Line[]>(); if (!M) return out;
  for (const l of all) if ((l.code || opt) && l.unit) by.set(pactKey(l), [...(by.get(pactKey(l)) || []), l]);
  for (const [key, lines] of by) {
    const l = lines[0], rate = rateOf(lines), base = { factor: 1 as const, basis: "pack" as const, pactUnit: l.unit }, priced = lines.some((x) => x.amount > 0);
    const own = M.items.find((i) => i.key === key), k = S[itemKey(l)], old = k?.tally && k.factor === 1 && k.basis === "pack" ? M.items.find((i) => i.name === k.tally && !i.key) : undefined;
    if (own) { out.set(key, { ...base, tally: own.name, unit: own.unit, auto: `made from PACT in "${PACT_GROUP}"`, ...(low(own.unit) !== low(l.unit) ? { stop: `${l.name}: the Tally item "${own.name}" has the unit ${own.unit} now, PACT sent ${l.unit}.` } : {}) }); continue; }
    if (old && low(old.unit) === low(l.unit) && old.gst !== null && old.gst !== undefined && (!priced || lines.every((x) => !x.amount || fits(x, old.gst!)))) { out.set(key, { ...base, tally: old.name, unit: old.unit, auto: "same product, unit and GST" }); continue; }
    if (opt && old && rate === null && low(old.unit) === low(l.unit)) { out.set(key, { ...base, tally: old.name, unit: old.unit, auto: "same product and unit", ...(priced ? { verify: `${l.name}: PACT sent a price but no GST, so no GST is charged on it.` } : {}) }); continue; }
    const unit = M.units.find((u) => low(u) === low(l.unit)) || sp(l.unit), hsn = [...new Set(lines.map((x) => x.hsn).filter((h) => /^(\d{4}|\d{6}|\d{8})$/.test(h)))];
    const badUnit = /^[A-Za-z][A-Za-z0-9 .\-]{0,15}$/.test(unit) ? "" : `${l.name}: PACT's unit "${l.unit}" cannot be made in Tally.`, noRate = !priced || rate !== null ? "" : lines.some((x) => x.amount > 0 && !(x.cgst + x.sgst + x.igst > 0)) ? `${l.name}: PACT sent a price but no GST, so its GST rate is not known.` : `${l.name}: the GST PACT sent is not a known GST rate.`, twoHsn = hsn.length > 1 ? `${l.name}: PACT sent two HSN codes, ${hsn.join(" and ")}.` : "";
    const stop = opt ? badUnit : !priced ? "" : noRate || twoHsn || badUnit;
    const tally = pactName(l); if (!priced && !opt) continue;                     // no price at all: that is written on the invoice already, and nothing is made
    out.set(key, { ...base, tally, unit, ...(stop ? { stop } : { make: { key, name: tally, unit, gst: rate, hsn: hsn.length > 1 ? "" : hsn[0] || "" }, auto: `new item in "${PACT_GROUP}"`, ...(opt && (noRate || twoHsn) ? { verify: [noRate, twoHsn].filter(Boolean).join(" ") } : {}) }) });
  }
  return out;
}
export const taxOf = (lines: Line[]) => r2(lines.reduce((a, l) => a + l.cgst + l.sgst + l.igst, 0));
