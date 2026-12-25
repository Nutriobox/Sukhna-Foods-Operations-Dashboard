import SUPPLIERS from "./supplier-master.json";

/**
 * Supplier (vendor) master — the "Creditors" ledgers exported from PACT.
 * When a bill is pushed to PACT the party must match one of THESE records
 * (that is what PACT holds), not the free-text name printed on the bill.
 * Matching is by GSTIN first (unique + reliable), then a fuzzy name fallback.
 */
export type Supplier = {
  code: string;
  name: string;
  gstin: string;
  gstState: string;
  gstReg: string;
  city: string;
  addr: string;
  zip: string;
  phone: string;
  email: string;
};

// In PACT's Stock Inward vouchers but not in the supplier list exported from PACT (seen 2026-12-24). The PACT code is not
// known, so PACT is given the name only. Sedna's GSTIN is the one printed on its bills.
const NOT_IN_EXPORT: Supplier[] = ([["Sedna Horeca Pvt Ltd", "07ABICS8984K1ZE"], ["BHAVNEET ELITE", ""], ["Prosangueo Global", ""], ["SMC FOODS LIMITED", ""], ["Malik Seasoning & Spices", ""]] as const)
  .map(([name, gstin]) => ({ code: "", name, gstin, gstState: "", gstReg: "", city: "", addr: "", zip: "", phone: "", email: "" }));
const EXPORTED = SUPPLIERS as Supplier[];
const SUP: Supplier[] = [...EXPORTED, ...NOT_IN_EXPORT.filter((x) => !EXPORTED.some((s) => s.name.trim().toLowerCase() === x.name.toLowerCase()))];
export const ALL_SUPPLIERS = SUP;

// PACT and the bill reader mix up look-alikes (PACT has Om Solution as 09AAEF0..., the bill says 09AAEFO...). A GSTIN
// is always 2 digits, 5 letters, 4 digits, 1 letter, so in those places O/0, I/1, S/5 and B/8 can only be one of the two.
const normGst = (g: string) => {
  const s = (g || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length !== 15) return s;
  return [...s].map((c, i) => (i > 11 ? c : (i > 1 && i < 7) || i === 11 ? ({ "0": "O", "1": "I", "5": "S", "8": "B" } as Record<string, string>)[c] || c : ({ O: "0", I: "1", S: "5", B: "8" } as Record<string, string>)[c] || c)).join("");
};
/** Both GSTINs are complete and they are different companies' (one company's branches share the middle ten). */
export function otherCompany(a: string, b: string, sameName = false): boolean {
  const x = normGst(a), y = normGst(b);
  // With the same whole name, one wrong character is a misread, not another company (06AAHFC7366R1ZK for ...7866..., bill 26/769).
  if (sameName && x.length === 15 && y.length === 15 && [...x].filter((c, i) => c !== y[i]).length === 1) return false;
  return x.length === 15 && y.length === 15 && x.slice(2, 12) !== y.slice(2, 12);
}

const BY_GST = new Map<string, Supplier>();
for (const s of SUP) {
  const g = normGst(s.gstin);
  if (g && !BY_GST.has(g)) BY_GST.set(g, s);
}

// Drop legal-form / filler words so "Asha Ram & Sons Pvt. Ltd." and
// "Asha Ram And Sons" still line up on their meaningful tokens.
const LEGAL = new Set(["pvt", "private", "ltd", "limited", "llp", "inc", "co", "company", "and", "the"]);
function tokens(s: string): string[] {
  return (s || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !LEGAL.has(w));
}

// Printed names PACT spells differently, for bills whose GSTIN cannot be read (our gate stamp often covers it).
const PRINTED_AS: [RegExp, string][] = [
  [/\bananda dairy\b/i, "09HPJPS6754A1ZF"], // "Anada Dairy" in PACT
];

export type SupplierMatch = { supplier: Supplier | null; by: "gst" | "name" | null; score: number };

// Resolve a bill's vendor to a PACT supplier record. GSTIN wins; otherwise a
// token-overlap name match (>= 0.6) so near-identical names still resolve, but
// weak guesses fall through to "not found" (so the UI can flag + ask).
export function matchSupplier(gst: string, name: string): SupplierMatch {
  const g = normGst(gst);
  if (g && BY_GST.has(g)) return { supplier: BY_GST.get(g) as Supplier, by: "gst", score: 1 };
  const known = PRINTED_AS.find(([re]) => re.test(name || ""));
  if (known && BY_GST.has(known[1])) return { supplier: BY_GST.get(known[1]) as Supplier, by: "name", score: 1 };
  const qt = tokens(name);
  if (!qt.length) return { supplier: null, by: null, score: 0 };
  // The same name spaced differently: "COSMOS ECO FRIENDS" on the bill, "Cosmos Ecofriends" in PACT (bill 26/769, whose
  // GSTIN was also read one digit wrong). Only the whole name counts, and only when one supplier has it.
  const whole = qt.join(""), same = whole.length >= 6 ? SUP.filter((s) => tokens(s.name).join("") === whole) : [];
  if (same.length === 1) return { supplier: same[0], by: "name", score: 1 };
  const qset = new Set(qt);
  let best: Supplier | null = null;
  let bestScore = 0;
  for (const s of SUP) {
    const st = tokens(s.name);
    if (!st.length) continue;
    const inter = st.filter((w) => qset.has(w)).length;
    if (!inter) continue;
    const score = inter / Math.max(qt.length, st.length);
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  if (best && bestScore >= 0.6) return { supplier: best, by: "name", score: bestScore };
  return { supplier: null, by: null, score: bestScore };
}

// Name as printed on the bill's letterhead, keyed by GSTIN. The bill reader can garble small print,
// so for these suppliers the form shows this name. PACT posting still uses the PACT master name.
export const PRINTED_NAME_BY_GST: Record<string, string> = {
  "09ABSPG3380Q1ZT": "VRISHTY ENTERPRISES", // Vrishty Enterprise (PACT master), WP-41 Sector-71, Noida
};
