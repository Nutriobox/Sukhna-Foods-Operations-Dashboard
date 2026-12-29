/** PACT to Tally: the rows of every register, shared by the page (/api/pact-tally/invoices) and the Tally menu (/api/pact-tally/connector). Reads only. */
import type { Matcher } from "./automatch";
import { compare, REGISTERS, type Reg } from "./registers";
import { context, evaluate, feedDocs, feedPing, fetchInvoices, fetchInward, fetchOutward, fetchPast, jobs, lastDest, lastPull, lastReceived, matchCount, matcherOf, settings, shown, type Doc, type Link } from "./server";
import type { Settings } from "./validate";

const shift = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const total = (x: Doc) => x.inv.total;
const viewRow = (x: Doc, w: See, o: object = {}) => ({ id: x.inv.documentId, type: REGISTERS[x.reg].one, date: x.inv.date, party: x.inv.party, status: "view", total: total(x), lines: x.inv.lines.length, sourceLines: x.inv.sourceLines, items: x.inv.lines.slice(0, 3).map((l) => ({ name: l.name, qty: l.qty, unit: l.unit })), more: x.inv.lines.slice(3).map((l) => l.name).join(" "), billNo: x.billNo, issues: [], note: "", mapping: matchCount(x.inv.party, x.inv.lines, w.S, w.m), job: null, tally: null, ...o });
const newestFirst = (rows: any[]) => rows.sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id, undefined, { numeric: true }));
type See = { S: Settings; m: Matcher | null };
async function see(l: Link): Promise<See> { const d = lastDest(l), M = l.masters && l.masters.companyGuid === d?.guid ? l.masters : null; return { S: await settings(d?.guid), m: matcherOf(M) }; }
const odd = (x: Doc) => (x.inv.amountErrors.length ? `Amount is not rate x quantity on ${x.inv.amountErrors.length} line(s).` : "");
type Source = { text: string; at: string | null; how: "live" | "list" | "feed" | "none"; warn?: boolean };
/** Stock Inward, Stock Outward and the types PACT does not send. */
async function otherRegister(reg: Reg, from: string, to: string, w: See) {
  const def = REGISTERS[reg], now = new Date().toISOString();
  if (reg === "inward") {
    const r = await fetchInward(from, to), rows: any[] = r.rows.map((x) => viewRow(x.doc, w, { date: x.date, note: odd(x.doc), ...(x.gone ? { status: "gone", note: "Not in PACT's live list for these dates now: deleted, cancelled or moved to another date." } : {}) }));
    for (const b of r.bare) rows.push({ id: b.live.id, type: def.one, date: b.live.date, party: { name: b.party, code: "", gstin: b.live.gstin }, status: "view", total: null, lines: 0, sourceLines: 0, items: [], more: "", billNo: b.live.billNo, bare: true, issues: [], note: "PACT has this voucher, but has not sent its items.", mapping: null, job: null, tally: null });
    const sources: Source[] = [r.live !== null ? { how: "live", at: now, text: `Read live from PACT: it has ${r.live.toLocaleString("en-IN")} voucher(s) for these dates. ${(r.live - r.bare.length).toLocaleString("en-IN")} have their items here.` } : { how: "feed", at: r.last, warn: true, text: "PACT's live list did not answer, so these are the stored copies and may not be the latest. Press Fetch again." }];
    return { rows: newestFirst(rows), sources };
  }
  if (reg === "outward") {
    const [r, read] = await Promise.all([fetchOutward(from, to), lastPull("outward")]), row = (x: any, o: object) => ({ type: def.one, party: { name: x.party, code: "", gstin: "" }, status: "view", total: null, issues: [], note: "", mapping: x.items.length && !x.cut ? matchCount({ name: x.party }, x.items, w.S, w.m) : null, job: null, tally: null, id: x.id, date: x.date, items: x.items.slice(0, 3), more: x.items.slice(3).map((i: any) => i.name).join(" "), ...o });
    const rows = [...r.rep.docs.map((x) => row(x, { lines: x.products, sourceLines: x.lines })), ...r.newer.map((x) => row({ ...x, cut: x.items.length > 3 }, { lines: x.items.length, sourceLines: null, cut: x.items.length > 3 }))];
    const sources: Source[] = [{ how: "list", at: read || r.rep.last, text: `PACT's outward report. PACT has no live API for it, so Fetch reads the report again (about 1 minute).${r.rep.first && from < r.rep.first ? ` It is kept here from ${r.rep.first.split("-").reverse().join("-")}, so older vouchers are missing.` : ""}`, warn: !!r.rep.first && from < r.rep.first }, { how: "feed", at: r.last, text: "Last voucher sent by PACT." }];
    return { rows: newestFirst(rows), sources };
  }
  const docs = def.events.length ? await feedDocs(reg, from, to) : [], last = def.events.length ? await lastReceived(reg) : null;
  return { rows: newestFirst(docs.map((x) => viewRow(x, w, { note: [x.inv.authentic ? "" : "PACT sent this with its old key, so it is not a verified copy.", odd(x)].filter(Boolean).join(" ") }))), sources: [last ? { how: "feed", at: last, text: `PACT sends ${def.label.toLowerCase()} when they are saved. It has no live list to compare with.` } : { how: "none", at: null, warn: true, text: def.none || "PACT has not sent any." }] as Source[] };
}

/** One register, from..to. */
export async function listDocs(reg: Reg, from: string, to: string, l: Link) {
  if (!["all", "sales"].includes(reg)) return { register: reg, ...(await otherRegister(reg, from, to, await see(l))), reconcile: null, total: 0 };
  const [list, ctx, old, extra] = await Promise.all([fetchInvoices(from, to), context(l, "", { from, to }), fetchPast(from, to),
    reg === "all" ? Promise.all((["sales_return", "purchase_return"] as Reg[]).map(async (x) => otherRegister(x, from, to, await see(l)))) : []]), js = await jobs(l, list.map((x) => x.documentId));
  const has = new Set(list.map((x) => x.documentId)), past = old.filter((x) => !has.has(x.id)), type = REGISTERS.sales.one;
  const rows: any[] = list.map((i) => ({ type, ...shown(i, evaluate(i, ctx), js.get(i.documentId), !!ctx.dest) }));
  for (const x of past) rows.push({ id: x.id, type, date: x.date, party: { name: x.party }, status: "past", total: null, lines: x.products, sourceLines: x.sourceLines, items: x.items.slice(0, 3), more: x.items.slice(3).map((i) => i.name).join(" "), issues: [], note: "", mapping: null, job: null, tally: null, short: x.got !== x.sourceLines });
  for (const x of extra) rows.push(...x.rows);
  newestFirst(rows);
  // reconcile with PACT's own posted list, for the days that list covers
  const P = ctx.posted, istDay = (t: string) => new Date(Date.parse(t) + 5.5 * 3600000).toISOString().slice(0, 10),
    full = P && P.syncedAt && P.to >= istDay(P.syncedAt) ? shift(istDay(P.syncedAt), -1) : P?.to || to,   // on the day of the sync invoices still grow
    end = P && full < to ? full : to, mine = [...list.filter((x) => x.date <= end).map((x) => ({ id: x.documentId, lines: x.sourceLines, receivedAt: x.receivedAt })), ...past.filter((x) => x.date <= end).map((x) => ({ id: x.id, lines: x.got, receivedAt: "" }))];
  const theirs = P ? [...P.docs].filter(([, d]) => d.date >= from && d.date <= end) : [];
  const last = (await feedPing().catch(() => ({ last: null }))).last;
  const sources: Source[] = [{ how: "feed", at: last, text: "Sales: PACT sends each invoice when it is saved. Last one received." }, { how: "list", at: P?.syncedAt || null, warn: !P, text: "Sales: PACT's own posted list. PACT has no live API for sales, so Fetch reads this list again (about 1 minute)." }];
  if (reg === "all") sources.push({ how: "none", at: null, text: "Not sent by PACT: " + (["purchase", "sales_return", "credit_note", "debit_note"] as Reg[]).filter((x) => x !== "sales_return" || !extra[0]?.rows.length).map((x) => REGISTERS[x].label).join(", ") + ". Stock Inward and Stock Outward are separate registers, because they are not invoices." });
  return { register: reg, rows, sources, reconcile: P ? { upTo: end, syncedAt: P.syncedAt, ...compare(mine, theirs, P.syncedAt) } : null, total: list.reduce((s, x) => s + x.total, 0) };
}
