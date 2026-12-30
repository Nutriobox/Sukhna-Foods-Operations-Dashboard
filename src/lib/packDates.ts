/**
 * The manufactured and expiry date on a photo of the pack itself (owner 2026-12-30). Read twice, on differently cut pictures, and
 * copied as printed; the conversion is done here, day first. "Best before 9 months from packaging" is counted from the date made.
 * Nothing is made up: what is not on the pack stays blank. Test: tests/pack-dates.test.mjs
 */
import { asWritten, settle } from "./dateCheck";

export const PACK_PROMPT =
  "This is a photo of a food or packaging product: a pack, bottle, tin, carton or its label, sold in India. Find the date it was made and the date it expires. " +
  "Labels: MFG, MFD, MFG DT, PKD, PACKED ON, MANUFACTURED; EXP, EXPIRY, USE BY, BEST BEFORE. They are often stamped or dot-printed.\n" +
  "Copy each date character by character, exactly as it is printed, with only the separators that are really there. Do not correct, complete, convert or reorder it. " +
  "When the pack gives no expiry date but a time (\"best before 9 months from packaging\"), give that time in best. Never use the date of the photo.\n" +
  'Return ONLY JSON: {"mfg": string ("" when not on the photo), "exp": string ("" when not on the photo), "best": {"n": number, "unit": "days"|"months"|"years"} | null}';

type Read = { mfg: string; exp: string; best: { n: number; unit: string } | null };
export function parsePack(text: string): Read | null {
  try {
    const j = JSON.parse((String(text || "").match(/\{[\s\S]*\}/) || ["null"])[0]), n = Number(j?.best?.n), unit = String(j?.best?.unit || "").toLowerCase().replace(/s$/, "");
    if (!j || typeof j !== "object") return null;
    return { mfg: String(j.mfg ?? "").trim(), exp: String(j.exp ?? "").trim(), best: n > 0 && n < 4000 && /^(day|month|year)$/.test(unit) ? { n, unit } : null };
  } catch { return null; }
}
/** The last day of "n months from the date made": 9 months from 05/12/2026 is good until 04/09/2027. */
export function lastGood(mfg: string, best: { n: number; unit: string }): string {
  const [y, m, d] = mfg.split("-").map(Number);
  if (best.unit === "day") return new Date(Date.UTC(y, m - 1, d + best.n)).toISOString().slice(0, 10);
  const months = m - 1 + best.n * (best.unit === "year" ? 12 : 1), end = new Date(Date.UTC(y, months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, months, Math.min(d, end + 1) - 1)).toISOString().slice(0, 10);
}
export type PackDates = { mfg: string; exp: string; mfgMonth?: boolean; expMonth?: boolean; mfgAsk?: string; expAsk?: string };
export function packDates(reads: (Read | null)[], today: string): PackDates {
  const got = reads.filter((x): x is Read => !!x);
  const one = (f: "mfg" | "exp") => settle(got.map((r) => (r[f] ? { ...asWritten(r[f], f), raw: r[f] } : null)), "");
  const m = one("mfg"), e = one("exp"), best = got.map((r) => JSON.stringify(r.best)), b = got[0]?.best;
  if (!e.iso && !e.ask && m.iso && !m.month && b && best.every((x) => x === best[0])) e.iso = lastGood(m.iso, b);
  if (m.iso && m.iso > today && !m.month) m.ask ||= "in the future";
  if (m.iso && e.iso && e.iso <= m.iso) { m.ask ||= "expiry is not after it"; e.ask ||= "not after the manufactured date"; }
  return { mfg: m.iso, exp: e.iso, ...(m.month ? { mfgMonth: true } : {}), ...(e.month ? { expMonth: true } : {}), ...(m.iso && m.ask ? { mfgAsk: m.ask } : {}), ...(e.iso && e.ask ? { expAsk: e.ask } : {}) };
}
