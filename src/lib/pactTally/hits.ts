/**
 * PACT sends one document several times. This keeps ONE current copy of it and says whether that copy is the finished one. Pure, tested in
 * tests/pact-tally-hits.test.mjs.
 *
 * What PACT really does (all 477 sales posts from 27 Oct to 30 Dec 2026): every post is CUMULATIVE: 244 times the next one held all earlier lines and
 * more, 78 times the same lines, 4 times a line was taken away. Single-item posts never came; they are handled in case PACT changes. A post carries
 * no "finished" sign, no version and no sending time. 78 of the 326 gaps were longer than 15 minutes, the longest over 2 days, so time proves nothing.
 *
 * Proof that a sales invoice is finished: PACT's own flag, if it ever sends one; or its quantities are exactly those of a sales order of the same
 * customer. In the same history no half-scanned copy (0 of 326) was equal to an order. Stock Outward: PACT's outward report has the same quantity.
 */
export type Log = { id: number; at: string; n: number; kind: string };
export type Fold = { raw: any; alt: any | null; mode: "single" | "cumulative" | "items"; doubt: "" | "removed" | "items"; kind: string };
const t = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim(), low = (v: unknown) => t(v).toLowerCase(), num = (v: unknown) => { const n = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const items = (raw: any): any[] => (Array.isArray(raw?.items) ? raw.items : []);
const product = (i: any) => t(i?.code) || low(i?.name);
/** One scanned line. Price and tax are left out: the same line with a new price is the same line. */
const key = (i: any) => [product(i), t(i?.batch_no), num(i?.qty), low(i?.unit_name), num(i?.base_qty)].join("|");
const bag = (raw: any) => { const m = new Map<string, number>(); for (const i of items(raw)) { const k = key(i); m.set(k, (m.get(k) || 0) + 1); } return m; };
const inside = (a: Map<string, number>, b: Map<string, number>) => [...a].every(([k, n]) => (b.get(k) || 0) >= n);

export function fold(prev: Pick<Fold, "raw" | "alt" | "mode" | "doubt"> | null, raw: any): Fold {
  if (!prev) return { raw, alt: null, mode: "single", doubt: "", kind: "first" };
  const A = bag(prev.raw), N = bag(raw), into = inside(A, N), from = inside(N, A);
  if (into && from) return { ...prev, raw: prev.mode === "items" ? prev.raw : raw, kind: "repeat" };
  if (into) return { raw, alt: null, mode: "cumulative", doubt: "", kind: "grown" };
  if (prev.mode === "items" && from) return { ...prev, kind: "repeat" };                                  // one item sent again
  if (from) return { raw, alt: prev.alt && inside(A, bag(prev.alt)) ? prev.alt : prev.raw, mode: "cumulative", doubt: "removed", kind: "fewer lines" };   // a line taken away, or an old copy that came late: only PACT's list can tell
  const have = new Set(items(prev.raw).map(product)), shared = items(raw).some((i) => have.has(product(i)));
  if (!shared || prev.mode === "items") return { raw: { ...raw, items: [...items(prev.raw), ...items(raw)] }, alt: raw, mode: "items", doubt: "items", kind: "single items" };
  return { raw, alt: null, mode: "cumulative", doubt: "", kind: "edited" };
}
/** Which copy counts. In doubt PACT's own list decides by its number of lines; without it nobody guesses. */
export function settle(f: Pick<Fold, "raw" | "alt" | "doubt">, listLines: number | null): { raw: any; sure: boolean; why: string } {
  if (!f.doubt) return { raw: f.raw, sure: true, why: "" };
  if (listLines !== null && listLines === items(f.raw).length) return { raw: f.raw, sure: true, why: "" };
  if (listLines !== null && f.alt && listLines === items(f.alt).length) return { raw: f.alt, sure: true, why: "" };
  return { raw: f.raw, sure: false, why: f.doubt === "removed" ? "PACT's last message has fewer lines than the one before. It is not clear yet if a line was removed or an old message came late. PACT's own list will tell." : "PACT sent single items instead of the whole document. PACT's own list has not confirmed yet that all of them are here." };
}

/** PACT's own finished sign, when it sends one. null = it says nothing. */
export function finalFlag(raw: any): boolean | null {
  for (const k of ["is_final", "final", "finalized", "is_finalized", "dispatch_completed", "is_completed"]) if (raw && k in raw && raw[k] !== null && raw[k] !== "") { const v = low(raw[k]); if (/^(true|1|y|yes)$/.test(v)) return true; if (/^(false|0|n|no)$/.test(v)) return false; }
  for (const k of ["dispatch_status", "invoice_status"]) { const v = low(raw?.[k]); if (/^(completed?|final|finali[sz]ed|dispatched|closed)$/.test(v)) return true; if (v && v !== "-") return false; }
  return null;
}
export type Need = Map<string, number>;
/** Product -> total quantity in PACT's base unit (grams, ml, pieces). By name: PACT's orders often have no product code. */
export function need(raw: any): Need { const m: Need = new Map(); for (const i of items(raw)) { const k = low(i?.name); if (k) m.set(k, Math.round(((m.get(k) || 0) + num(i?.base_qty)) * 100) / 100); } return m; }
export const sign = (n: Need) => [...n].filter(([, q]) => q > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, q]) => `${k}=${q}`).join("\n");
export const unsign = (s: string): Need => new Map(s.split("\n").filter(Boolean).map((x) => { const i = x.lastIndexOf("="); return [x.slice(0, i), Number(x.slice(i + 1))] as [string, number]; }));
const within = (a: Need, b: Need) => [...a].every(([k, q]) => (b.get(k) || 0) >= q - 0.005);
export type Order = { no: string; code: string; name: string; need: Need; at: string };
/** Only an order PACT sent before the invoice, and not months before, can prove it. */
const ORDER_DAYS = 45;
export type Other = { id: string; branch: string; fy: string; code: string; name: string; sig: string; first: string };
export type Final = { final: boolean; how: string; why: string; wait?: "list" };
const same = (a: { code: string; name: string }, b: { code: string; name: string }) => (t(a.code) && t(b.code) ? t(a.code) === t(b.code) : low(a.name) === low(b.name));
const nr = (id: string) => Number(/(\d+)$/.exec(id)?.[1] || 0);

export function salesFinal(inv: { id: string; branch: string; fy: string; code: string; name: string; at: string }, raw: any, orders: Order[], others: Other[]): Final {
  const f = finalFlag(raw); if (f === true) return { final: true, how: "PACT marks it as finished", why: "" }; if (f === false) return { final: false, how: "", why: "Dispatch is not finished: PACT marks this invoice as still open." };
  const n = need(raw), s = sign(n), mine = orders.filter((o) => { const d = Date.parse(inv.at) - Date.parse(o.at); return d >= 0 && d < ORDER_DAYS * 86400000 && same(o, inv); }); if (!s) return { final: false, how: "", why: "PACT sent no items yet." };
  const eq = mine.filter((o) => sign(o.need) === s), used = others.filter((o) => o.id !== inv.id && same(o, inv) && o.sig === s && nr(o.id) < nr(inv.id)).length;
  if (eq.length <= used) {
    const near = mine.filter((o) => within(n, o.need) && [...n.keys()].some((k) => o.need.has(k))).slice(-1)[0];
    return { final: false, how: "", why: near ? `Dispatch is not confirmed as finished: sales order ${near.no} still has more to scan than this invoice has.` : "Dispatch cannot be confirmed as finished: PACT sends no finished sign, and the quantities are not those of a sales order of this customer." };
  }
  // the same goods could also be the first part of a bigger order: then PACT must have moved on to a later invoice
  const o = eq[used], bigger = mine.find((x) => x !== o && sign(x.need) !== s && within(n, x.need)), later = others.some((x) => x.branch === inv.branch && x.fy === inv.fy && nr(x.id) > nr(inv.id) && Date.parse(x.first) > Date.parse(inv.at));
  if (bigger && !later) return { final: false, how: "", why: `It equals sales order ${o.no}, but it could also be the start of ${bigger.no}. It is confirmed when PACT starts the next invoice.` };
  return { final: true, how: `all goods of sales order ${o.no} are on it`, why: "" };
}
/**
 * PACT sends no finished sign, and an invoice can hold only a part of a sales order. Then PACT's own posted invoice list decides, in the same way as for a dispatch: nothing
 * changed for 24 hours, and the list read AFTER that has exactly as many lines as the message. Never the waiting time alone.
 */
export function listFinal(f: Final, raw: any, lastAt: string, list: { items: number } | undefined, readAt: string | null | undefined): Final {
  if (f.final || finalFlag(raw) === false || !list || !(items(raw).length > 0) || list.items !== items(raw).length || !(Date.parse(readAt || "") >= Date.parse(lastAt) + CALM_H * 3600000)) return f;
  return { final: true, how: `PACT's own invoice list has the same ${list.items} lines, and nothing changed for ${CALM_H} hours`, why: "" };
}
/** rep = PACT's outward report for this voucher; fresh = the report was read after PACT's last message. */
export function outwardFinal(raw: any, rep: { qty: number } | null, fresh: boolean): Final {
  const f = finalFlag(raw); if (f === true) return { final: true, how: "PACT marks it as finished", why: "" }; if (f === false) return { final: false, how: "", why: "Dispatch is not finished: PACT marks this voucher as still open." };
  if (!fresh || !rep) return { final: false, how: "", wait: "list", why: "Waiting for PACT's own outward report to be read again, to confirm that the dispatch is finished." };
  const q = items(raw).reduce((s, i) => s + num(i?.qty), 0);
  return Math.abs(q - rep.qty) < 0.01 ? { final: true, how: "PACT's outward report has the same quantity", why: "" } : { final: false, how: "", wait: "list", why: `Not confirmed as finished: PACT's outward report has a total quantity of ${Math.round(rep.qty * 100) / 100}, this message has ${Math.round(q * 100) / 100}.` };
}
/**
 * A dispatch whose quantity agrees with PACT's report can still be opened again in PACT. Of 699 dispatches (25 Nov 2026 to 2 Jan 2027) 136 were changed after they
 * were first saved, 171 changes in all, the latest 22 hours later. So both must be true: nothing changed for 24 hours, and the report read AFTER that still agrees.
 */
export const CALM_H = 24;
const ist = (ms: number) => new Date(ms).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
export function calm(f: Final, raw: any, lastAt: string, readAt: string | null, now = Date.now()): Final {
  if (!f.final || finalFlag(raw) === true) return f; const end = Date.parse(lastAt) + CALM_H * 3600000;
  if (!(now >= end)) return { final: false, how: "", why: `PACT can still change this dispatch. It is taken as finished when nothing has changed for ${CALM_H} hours (${ist(end)}).` };
  if (!readAt || Date.parse(readAt) < end) return { final: false, how: "", wait: "list", why: `Nothing changed for ${CALM_H} hours. PACT's own outward report is read once more to confirm it.` };
  return { ...f, how: `${f.how}, and nothing changed for ${CALM_H} hours` };
}
/** What was posted. Another value later = PACT sent a correction. */
export function contentText(raw: any): string {
  const m = new Map<string, number[]>(); for (const i of items(raw)) { const k = [product(i), low(i?.unit_name)].join("|"), a = m.get(k) || [0, 0, 0, 0, 0]; [i?.qty, i?.amount, i?.cgsttax_amount, i?.sgsttax_amount, i?.igsttax_amount].forEach((v, x) => (a[x] += num(v))); m.set(k, a); }
  return JSON.stringify([t(raw?.voucher_date), t(raw?.party?.code) || low(raw?.party?.name), t(raw?.party?.gstin).toUpperCase(), [...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, a]) => [k, ...a.map((x) => Math.round(x * 100) / 100)])]);
}
