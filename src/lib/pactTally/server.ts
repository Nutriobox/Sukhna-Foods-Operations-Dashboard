/**
 * PACT to Tally, server side: reads PACT's stored sales invoice posts (read-only), the dashboard's own job tables, and who may do what.
 *
 * Env (Vercel, Preview / Production):
 *   AIFI_SUPABASE_URL, AIFI_SUPABASE_SERVICE_KEY   already set: the project PACT's webhook posts into (only read here)
 * Everything else is one row in pact_tally_config (sql/pact_tally.sql): posting off / test / live, the one company allowed, approvers,
 * and the sha-256 of the connector key. Posting also has to be switched on in config.json on the Tally PC: both sides must agree.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import core from "../../../connector/pact-tally/core.js";
import { readToolsCookie, verifyToolsSession } from "@/lib/tools-session";
import { canMakeItems } from "./pactItems";
import { fillCosts, unitLink, type Recovery } from "./recover";
import { check, financialYear, fingerprintText, mapping, onlyUnread, itemKey, parseDate, partyKey, readWindow, toInvoice, type Checked, type Ctx, type Invoice, type Post, type Posted, type Settings } from "./validate";
import { matcher, type Matcher } from "./automatch";
import { calm, contentText, fold, listFinal, need, outwardFinal, salesFinal, settle, sign, unsign, type Final, type Fold, type Log, type Order, type Other } from "./hits";
import { bookStop, compareBooks, evidence, type Book, type PairSetting, type Src } from "./books";
import { againIn, historyFrom, next, OLD_WHY, outOld, review, type Auto, type Next, type Review } from "./auto";
import { decide, joinParties, ledgerChanges, ledgersSame, ledgerUpdates, linkStop, nameKey, nextRun, oneEach, type Ledger, type MapRow, type Party } from "./ledgerMap";
import { atLeast, changesOf, formOf, MANUAL_COMPANY, MANUAL_FROM, makeVoucher, OPTIONAL_FROM, readForm, type Form } from "./manual";
import { historyPost, months, readReport, REGISTERS, type LiveDoc, type Reg } from "./registers";

const SB = () => ({ url: (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, ""), key: process.env.SUPABASE_SERVICE_KEY || "" });
const FEED = () => ({ url: (process.env.AIFI_SUPABASE_URL || "").replace(/\/$/, ""), key: process.env.AIFI_SUPABASE_SERVICE_KEY || "" });
export const feedReady = () => !!FEED().url && !!FEED().key;
export const HEARTBEAT_MS = 90_000;
export const CONNECTOR = "main";
export const COMPANY_STATE = "09"; // Uttar Pradesh: company GSTIN 09AANCA9064A1ZL, as in .env.local.example

export class Fail extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
/** Vercel cuts a plain answer at 4.5 MB; a long list is sent as a stream, which has no such limit. */
const big = (t: string): BodyInit => (t.length < 2e6 ? t : new Blob([t]).stream());
export const json = (body: unknown, status = 200) => new Response(big(JSON.stringify(body)), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function rest(base: { url: string; key: string }, path: string, init: RequestInit = {}) {
  return fetch(`${base.url}/rest/v1/${path}`, { ...init, cache: "no-store", headers: { apikey: base.key, authorization: `Bearer ${base.key}`, "content-type": "application/json", ...((init.headers as Record<string, string>) || {}) } });
}
export async function db<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await rest(SB(), path, init);
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    if (r.status === 404 || /PGRST20[25]|does not exist/.test(t)) throw new Fail(503, "The PACT to Tally tables are not in the database yet (sql/pact_tally.sql).");
    throw new Fail(502, `The dashboard database answered ${r.status}.`);
  }
  const t = await r.text(); return (t ? JSON.parse(t) : null) as T;
}
export const rpc = <T = any>(fn: string, args: unknown) => db<T>(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
export async function audit(actor: string, event: string, extra: Record<string, unknown> = {}) {
  await db("pact_tally_audit", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ actor, event, ...extra }) });
}

// ---- who -------------------------------------------------------------------------------------------------
/** Viewing is open (owner 2026-12-28). Linking, approving and posting always need the existing dashboard email sign-in (dashboard_tool_emails), for the TEST company too. Approving = also an active "admin" in the existing production_people roles, or in pact_tally_config.approvers. Read fresh each time. */
export async function who(req: Request): Promise<{ email: string; canApprove: boolean; signedIn: boolean }> {
  const s = await verifyToolsSession(readToolsCookie(req.headers.get("cookie")));
  if (!s) return { email: "no sign-in", canApprove: false, signedIn: false };
  const e = encodeURIComponent(s.u);
  const mail = await db<{ is_active: boolean }[]>(`dashboard_tool_emails?select=is_active&email=eq.${e}`);
  if (!mail[0]?.is_active) throw new Fail(403, "This email is no longer allowed to open this tool.");
  const extra = (await config().catch(() => null))?.approvers || [];
  if (extra.includes(s.u)) return { email: s.u, canApprove: true, signedIn: true };
  const p = await db<{ role: string; is_active: boolean }[]>(`production_people?select=role,is_active&email=eq.${e}`).catch(() => []);
  return { email: s.u, canApprove: !!p[0] && p[0].is_active && p[0].role === "admin", signedIn: true };
}
export function sameOrigin(req: Request) {
  const o = req.headers.get("origin"); if (!o) return;
  let h = ""; try { h = new URL(o).host; } catch { /* refused below */ }
  if (h !== (req.headers.get("x-forwarded-host") || req.headers.get("host"))) throw new Fail(403, "Refused: the request came from another site.");
}
export type Config = { write_mode: "off" | "test" | "live"; company_guid: string | null; company_name: string | null; connector_key_hash: string | null; approvers: string[]; ledger_sync_at?: string };
export async function config(): Promise<Config> {
  return (await db<Config[]>("pact_tally_config?id=eq.1&select=*"))[0] || { write_mode: "off", company_guid: null, company_name: null, connector_key_hash: null, approvers: [] };
}
/** null = no key set up yet. */
export async function connectorTokenOk(given: string | null): Promise<boolean | null> {
  const want = (await config()).connector_key_hash || ""; if (!/^[0-9a-f]{64}$/.test(want)) return null;
  return !!given && given.length >= 32 && timingSafeEqual(createHash("sha256").update(given).digest(), Buffer.from(want, "hex"));
}

// ---- PACT (read only) ------------------------------------------------------------------------------------
const EVENTS = "event=in.(FACTORY_SALE_INVOICE,FACTORY_SALES_INVOICE)";
type Head = { id: number; voucher_no: string; received_at: string; token_ok: boolean; d: string | null };
async function feed<T>(path: string): Promise<T> {
  if (!feedReady()) throw new Fail(503, "PACT feed is not configured: set AIFI_SUPABASE_URL and AIFI_SUPABASE_SERVICE_KEY in Vercel.");
  const r = await rest(FEED(), path); if (!r.ok) throw new Fail(502, `The PACT feed answered ${r.status}.`);
  return r.json() as Promise<T>;
}
async function pages<T>(path: string): Promise<T[]> {
  const out: T[] = [];
  for (let off = 0; off < 20000; off += 1000) { const p = await feed<T[]>(`${path}&limit=1000&offset=${off}`); out.push(...p); if (p.length < 1000) return out; }
  throw new Fail(422, "Too many PACT posts for this period. Choose fewer days.");
}
export async function feedPing(): Promise<{ last: string | null }> {
  const r = await feed<{ received_at: string }[]>(`pact_events?select=received_at&${EVENTS}&token_ok=is.true&order=id.desc&limit=1`);
  return { last: r[0]?.received_at || null };
}
const SEL = "select=id,voucher_no,received_at,token_ok,d:raw->>voucher_date";
async function newest(heads: Head[]): Promise<Invoice[]> {
  const by = new Map<string, Head[]>(); for (const h of heads) if (h.voucher_no) by.set(h.voucher_no, [...(by.get(h.voucher_no) || []), h]);
  const pick = [...by.values()].map((l) => { const ok = l.filter((x) => x.token_ok), best = (ok.length ? ok : l).reduce((a, b) => (b.id > a.id ? b : a)); return { best, times: l.length }; });
  const parts: (typeof pick)[] = []; for (let i = 0; i < pick.length; i += 5) parts.push(pick.slice(i, i + 5));
  const out: Invoice[][] = []; let at = 0;
  const work = async () => { while (at < parts.length) {   // six readers: six months are about 30 parts
    const k = at++, part = parts[k], got = await feed<{ id: number; raw: any }[]>(`pact_events?select=id,raw&id=in.(${part.map((x) => x.best.id).join(",")})`);
    out[k] = part.flatMap(({ best, times }) => { const r = got.find((x) => x.id === best.id); return r ? [toInvoice({ ...best, raw: r.raw, times } as Post)] : []; });
  } };
  await Promise.all([...Array.from({ length: Math.min(6, parts.length) }, work)]);
  return settled(out.flat(), new Map(pick.map((x) => [x.best.voucher_no, x.best.id])));
}
/** Sales invoices dated from..to. An invoice whose newest copy moved to another date is left out here and found there. */
export async function fetchInvoices(from: string, to: string): Promise<Invoice[]> {
  const iso = await pages<Head>(`pact_events?${SEL}&${EVENTS}&raw->>voucher_date=gte.${from}&raw->>voucher_date=lte.${to}T99&order=id.asc`);
  const odd = (await pages<Head>(`pact_events?${SEL}&${EVENTS}&raw->>voucher_date=like.*/*&order=id.asc`)).filter((h) => { const d = parseDate(h.d); return d && d >= from && d <= to; });
  const ids = [...new Set([...iso, ...odd].map((h) => h.voucher_no).filter(Boolean))];
  const all: Head[] = [];   // every copy of these invoices, whatever date it carries
  for (let i = 0; i < ids.length; i += 40) all.push(...(await pages<Head>(`pact_events?${SEL}&${EVENTS}&voucher_no=in.(${ids.slice(i, i + 40).map((x) => encodeURIComponent('"' + x.replace(/["\\]/g, "") + '"')).join(",")})&order=id.asc`)));
  return (await newest(all)).filter((x) => x.date >= from && x.date <= to).sort((a, b) => (a.date + a.documentId).localeCompare(b.date + b.documentId, undefined, { numeric: true }));
}
/** Invoices of PACT's posted list that its feed never sent (it started on 27 Oct 2026): party, date and products only, no price or GST. They can be looked at, never posted. */
export type Past = { id: string; party: string; date: string; sourceLines: number | null; products: number; got: number; items: { name: string; lines: number; qty: number }[] };
export const fetchPast = (from: string, to: string, doc?: string) => rpc<Past[]>("pact_tally_past", { p_from: from, p_to: to, p_doc: doc || null });
export async function fetchOne(id: string): Promise<Invoice | null> {
  if (/^SOT-|-TEST\//.test(id)) { const r = await records1(`document_id=eq.${encodeURIComponent(id)}&register=in.(sales,outward)`); if (r.length) return (await current(r))[0]; if (id.startsWith("SOT-")) return null; }
  if (id.startsWith("FSIV-TEST/")) { const t = (await db<any[]>(`pact_tally_samples?select=voucher_no,received_at,raw&voucher_no=eq.${encodeURIComponent(id)}`))[0]; return t ? toInvoice({ ...t, token_ok: true }) : null; }   // made-up, only for a TEST company
  const heads = await pages<Head>(`pact_events?${SEL}&${EVENTS}&voucher_no=eq.${encodeURIComponent(id)}&order=id.asc`);
  const one = (await newest(heads))[0]; return one?.authentic ? one : (await oldSales([id])).get(id) || one || null;
}
/** Many sales invoices at once, each as fetchOne gives it. */
async function fetchMany(ids: string[]): Promise<Map<string, Invoice>> {
  const all: Head[] = []; for (let i = 0; i < ids.length; i += 40) all.push(...(await pages<Head>(`pact_events?${SEL}&${EVENTS}&voucher_no=${inList(ids.slice(i, i + 40))}&order=id.asc`)));
  const out = new Map((all.length ? await newest(all) : []).map((x) => [x.documentId, x])), rest = ids.filter((x) => !out.has(x)); for (const [k, x] of await oldSales(rest)) out.set(k, x); return out;
}
/**
 * Sales invoices from before PACT's messages had prices: PACT's own "Detail Factory Sales Invoices" report, read only and kept as it came (pact_tally_sources), one row per invoice in
 * pact_tally_old_sales. Quantity, unit, value, HSN and GST are the report's own. Only the product code is added, where PACT's Product Master has that exact name once.
 */
async function oldSales(ids: string[]): Promise<Map<string, Invoice>> {
  const out = new Map<string, Invoice>(), want = ids.filter((x) => x.startsWith("FSIV-")); if (!want.length) return out;
  const nk = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase(), rows: { doc_no: string; raw: any; read_at: string }[] = [];
  for (let i = 0; i < want.length; i += 40) rows.push(...(await db<typeof rows>(`pact_tally_old_sales?select=doc_no,raw,read_at&doc_no=${inList(want.slice(i, i + 40))}`)));
  if (!rows.length) return out; const codes = masterCodes(await recoveryData());
  for (const r of rows) { const raw = { ...r.raw, items: r.raw.items.map((i: any) => (i.code ? i : { ...i, code: codes[nk(i.name)] || "" })) }; out.set(r.doc_no, { ...toInvoice({ voucher_no: r.doc_no, received_at: `${raw.voucher_date}T00:00:00Z`, token_ok: true, raw }), content: sha(contentText(r.raw)), how: "it is in PACT's own detailed invoice report" }); }
  return out;
}
/** PACT's own posted list ("Detail Factory Sales Invoices"), kept by the existing sync. */
export async function postedList(): Promise<Posted> {
  try {
    const s = (await db<any[]>("detail_fsi_snapshot?id=eq.1&select=*"))[0]; if (!s || !Array.isArray(s.rows)) return null;
    const c = (s.columns || []).map((x: unknown) => String(x).trim().toLowerCase()), ix = (n: string) => c.indexOf(n);
    const [a, b, d, i] = [ix("doc no"), ix("account name"), ix("doc date"), ix("items")]; if ([a, b, d, i].some((x) => x < 0)) return null;
    return { docs: new Map(s.rows.map((r: any[]) => [String(r[a]).trim(), { party: String(r[b] ?? ""), date: String(r[d] ?? "").slice(0, 10), items: Number(r[i]) }])), from: String(s.date_from || ""), to: String(s.date_to || ""), syncedAt: String(s.synced_at || "") };
  } catch { return null; }
}

// ---- one current record per document (hits.ts joins PACT's many messages) ------------------------------------
type Rec = Pick<Fold, "raw" | "alt" | "mode" | "doubt"> & { company: string; financial_year: string; document_id: string; register: "sales" | "outward" | "order"; branch: string; doc_date: string | null; party_code: string; party_name: string; hits: number; log: Log[]; first_at: string; last_at: string; sig: string; content_key: string };
const TEST_ID = /^[A-Z]+-TEST\//, REG_OF: Record<string, Rec["register"]> = { FACTORY_SALE_INVOICE: "sales", FACTORY_SALES_INVOICE: "sales", FACTORY_SALES_ORDER: "order", STOCK_OUTWARD_OUTLET: "outward" };
const inList = (l: string[]) => `in.(${l.map((x) => encodeURIComponent('"' + x.replace(/["\\]/g, "") + '"')).join(",")})`, sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
async function records1(q: string, sel = "*"): Promise<Rec[]> { const out: Rec[] = []; for (let off = 0; ; off += 200) { const p = await db<Rec[]>(`pact_tally_records?select=${sel}&${q}&order=document_id.asc,register.asc&limit=200&offset=${off}`); out.push(...p); if (p.length < 200) return out; } }
/**
 * Reads PACT's new messages into the current records. A document with a new message is joined again from ALL its messages in the order PACT's feed
 * stored them, so running twice, running late or a message that is stored late gives the same record. PACT is only read.
 * Dispatches before `since` are left out: they are never posted. Returns how many documents changed, and whether more is waiting.
 */
export async function catchUp(since: string, test: boolean, ms = 25000): Promise<{ changed: number; more: boolean }> {
  const end = Date.now() + ms; let changed = 0, more = false;
  for (const src of test ? ["pact", "test"] : ["pact"]) {
    const get = <T,>(q: string) => (src === "pact" ? feed<T[]>("pact_events?token_ok=is.true&" + q) : db<T[]>("pact_tally_test_hits?" + q)), EV = `event=in.(${Object.keys(REG_OF).join(",")})`;
    let last = Number((await db<any[]>(`pact_tally_feed?id=eq.${src}&select=last_id`))[0]?.last_id || 0), back = 200;   // looks back a little: a message can become visible after a later one
    for (;;) {
      const heads = await get<{ id: number; event: string; voucher_no: string; d: string | null }>(`select=id,event,voucher_no,d:raw->>voucher_date&${EV}&id=gt.${Math.max(0, last - back)}&order=id.asc&limit=1000`); if (!heads.length) break;
      const use = heads.filter((h) => h.voucher_no && (REG_OF[h.event] !== "outward" || !(parseDate(h.d) < since)));
      const ids = [...new Set(use.map((h) => h.voucher_no))], known = new Set<string>();
      for (let i = 0; i < ids.length; i += 40) for (const r of await db<any[]>(`pact_tally_records?select=register,document_id,log&document_id=${inList(ids.slice(i, i + 40))}`)) for (const x of r.log) known.add(r.register + x.id);
      const todo = [...new Set(use.filter((h) => !known.has(REG_OF[h.event] + h.id)).map((h) => h.voucher_no))]; let done = true;
      for (let i = 0; i < todo.length; i += 8) {
        if (Date.now() > end) { done = false; break; }
        const part = todo.slice(i, i + 8), all: { id: number; event: string; voucher_no: string; received_at: string; raw: any }[] = [];
        for (let off = 0; ; off += 40) { const p = await get<(typeof all)[number]>(`select=id,event,voucher_no,received_at,raw&${EV}&voucher_no=${inList(part)}&order=id.asc&limit=40&offset=${off}`); all.push(...p); if (p.length < 40) break; }
        const by = new Map<string, typeof all>(); for (const h of all) { if (!Array.isArray(h.raw?.items) || !h.raw.items.length) continue; const k = [REG_OF[h.event], txt1(h.raw.company), h.voucher_no].join("|"); by.set(k, [...(by.get(k) || []), h]); }
        const put = [...by.values()].map((l) => recordOf(l, REG_OF[l[0].event]));
        if (put.length) await db("pact_tally_records?on_conflict=company,financial_year,register,document_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(put) });
        changed += put.length;
      }
      if (!done) { more = true; break; }
      const top = heads[heads.length - 1].id; if (top > last) await db(`pact_tally_feed?id=eq.${src}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ last_id: top, at: new Date().toISOString() }) });
      if (heads.length < 1000) break; last = Math.max(top, last); back = 0;
    }
  }
  return { changed, more };
}
const txt1 = (v: unknown) => String(v ?? "").trim();
function recordOf(l: { id: number; voucher_no: string; received_at: string; raw: any }[], register: Rec["register"]) {
  let f: Fold | null = null; const log: Log[] = []; let at = l[0].received_at;
  for (const h of l) { const kind: string = (f = fold(f, h.raw)).kind; log.push({ id: h.id, at: h.received_at, n: h.raw.items.length, kind }); at = h.received_at; }
  const raw = f!.raw, id = l[0].voucher_no, inv = toInvoice({ voucher_no: id, received_at: at, token_ok: true, raw }), m = /-([A-Z0-9]+)\/(\d\d-\d\d)\//.exec(id);
  return { company: inv.company, financial_year: m?.[2] || (inv.date ? financialYear(inv.date) : ""), document_id: id, register, branch: m?.[1] || "", doc_date: inv.date || null, party_code: inv.party.code, party_name: inv.party.name, hits: l.length, log, first_at: l[0].received_at, last_at: at, raw, alt: f!.alt, mode: f!.mode, doubt: f!.doubt, sig: sign(need(raw)), content_key: sha(contentText(raw)), updated_at: new Date().toISOString() };
}
/** Records -> documents, each with the proof that it is finished or the reason why not. */
async function current(recs: Rec[]): Promise<Invoice[]> {
  if (!recs.length) return [];
  const some = (r: string) => recs.some((x) => x.register === r), outIds = recs.filter((x) => x.register === "outward" && !TEST_ID.test(x.document_id)).map((x) => x.document_id);
  const [side, posted, read] = await Promise.all([some("sales") ? records1("register=in.(order,sales)", "document_id,register,branch,financial_year,party_code,party_name,sig,first_at") : [], some("sales") ? postedList() : null, outIds.length ? lastPull("outward") : null]);
  const orders: Order[] = [], others: Other[] = []; for (const x of side) if (x.register === "order") orders.push({ no: x.document_id, code: x.party_code, name: x.party_name, need: unsign(x.sig), at: x.first_at }); else others.push({ id: x.document_id, branch: x.branch, fy: x.financial_year, code: x.party_code, name: x.party_name, sig: x.sig, first: x.first_at });
  const rep = new Map<string, any>(); for (let i = 0; i < outIds.length; i += 40) for (const d of await db<any[]>(`pact_stock_outlet_outward_docs?select=doc_no,doc_date,transfer_location,total_qty,scraped_at&doc_no=${inList(outIds.slice(i, i + 40))}`)) rep.set(d.doc_no, d);
  return recs.map((r) => {
    const test = TEST_ID.test(r.document_id), d = rep.get(r.document_id), after = (t?: string | null) => !!t && Date.parse(t) > Date.parse(r.last_at), qty = test ? Number(r.raw?.test_report_qty) : Number(d?.total_qty);
    let raw = r.raw, f: Final, sure = "";
    if (r.register === "outward") {
      f = outwardFinal(raw, Number.isFinite(qty) ? { qty } : null, test || after(d?.scraped_at) || after(read));
      if (f.final && d && String(d.doc_date).slice(0, 10) !== r.doc_date) f = { final: false, how: "", wait: "list", why: `PACT's outward report has the date ${String(d.doc_date).slice(0, 10)}.` };
      if (r.doubt && !f.final && r.alt) { const g = outwardFinal(r.alt, Number.isFinite(qty) ? { qty } : null, true); if (g.final) { raw = r.alt; f = g; } }
      if (!test) f = calm(f, raw, r.last_at, [d?.scraped_at, read].filter(Boolean).sort((a, b) => Date.parse(a!) - Date.parse(b!)).pop() || null);
    } else {
      const list = test ? Number(r.raw?.test_list_lines) || null : after(posted?.syncedAt) ? posted!.docs.get(r.document_id)?.items ?? null : null, s = settle(r, list); raw = s.raw; sure = s.why;
      f = salesFinal({ id: r.document_id, branch: r.branch, fy: r.financial_year, code: r.party_code, name: r.party_name, at: r.last_at }, raw, orders, others); if (!test) f = listFinal(f, raw, r.last_at, posted?.docs.get(r.document_id), posted?.syncedAt);
    }
    return { ...toInvoice({ voucher_no: r.document_id, received_at: r.last_at, token_ok: true, raw, times: r.hits }, r.register === "outward" ? "outward" : "sales"), content: sha(contentText(raw)), log: r.log, ...(sure || !f.final ? { hold: sure || f.why } : { how: f.how }) };
  });
}
/** The sales invoices of the feed, replaced by their current records. One that has no record of its newest message yet can only be looked at. */
async function settled(list: Invoice[], newestId: Map<string, number>): Promise<Invoice[]> {
  const ids = list.map((x) => x.documentId), recs: Rec[] = []; for (let i = 0; i < ids.length; i += 40) recs.push(...(await records1(`register=eq.sales&document_id=${inList(ids.slice(i, i + 40))}`)));
  const has = new Map((await current(recs)).map((x) => [x.company + "|" + x.documentId, x]));
  const rep = await oldSales(list.filter((x) => !x.authentic).map((x) => x.documentId));   // sent with the old key only: PACT's own detailed report has them
  return list.map((x) => { if (!x.authentic) return rep.get(x.documentId) || x; const r = has.get(x.company + "|" + x.documentId), want = newestId.get(x.documentId); return r && r.log!.some((h) => h.id === want) ? r : { ...x, hold: "PACT's newest message about it is still being read. It is checked again in a minute, while the Tally PC is on." }; });
}
// ---- older dispatches (TEST company only) ---------------------------------------------------------------------------
/**
 * Dispatches from before automatic posting started, joined from all of PACT's messages. PACT re-sent many of them in Nov 2026 without a date or product code:
 * the date comes from PACT's own outward report, the code from PACT's other messages with exactly the same product name. Nothing else is filled in.
 */
export async function pastOutward(ids: string[]): Promise<Map<string, Invoice | null>> {
  const out = new Map<string, Invoice | null>(ids.map((x) => [x, null])); if (!ids.length) return out;
  const all: { id: number; event: string; voucher_no: string; received_at: string; raw: any }[] = [];
  for (let i = 0; i < ids.length; i += 10) for (let off = 0; ; off += 40) { const p = await feed<typeof all>(`pact_events?select=id,event,voucher_no,received_at,raw&event=eq.STOCK_OUTWARD_OUTLET&token_ok=is.true&voucher_no=${inList(ids.slice(i, i + 10))}&order=id.asc&limit=40&offset=${off}`); all.push(...p); if (p.length < 40) break; }
  const [heads, codes] = await Promise.all([rpc<{ id: string; date: string; dates: number; qty: number }[]>("pact_tally_outward_heads", { p_ids: ids }), Promise.all([rpc<Record<string, string>>("pact_tally_code_list", {}), recoveryData()]).then(([c, r]) => ({ ...masterCodes(r), ...c }))]), rep = new Map(heads.map((x) => [x.id, x])), nk = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase(), seen = new Map<string, { name_key: string; code: string }>();
  for (const id of ids) {
    const l = all.filter((h) => h.voucher_no === id && Array.isArray(h.raw?.items) && h.raw.items.length); if (!l.length) continue;
    const r = recordOf(l, "outward"), d = rep.get(id), fix = (raw: any) => ({ ...raw, voucher_date: txt1(raw.voucher_date) || d?.date || "" });
    let raw = fix(r.raw), f = outwardFinal(raw, d ? { qty: Number(d.qty) } : null, true);
    if (!f.final && r.doubt && r.alt) { const g = outwardFinal(fix(r.alt), d ? { qty: Number(d.qty) } : null, true); if (g.final) { raw = fix(r.alt); f = g; } }
    if (f.final && d && (d.dates > 1 || parseDate(raw.voucher_date) !== d.date)) f = { final: false, how: "", why: `PACT's outward report has the date ${d.date}.` };
    for (const i of raw.items) if (txt1(i?.code)) seen.set(nk(i.name) + "|" + txt1(i.code), { name_key: nk(i.name), code: txt1(i.code) });
    const content = sha(contentText(raw)), full = { ...raw, items: raw.items.map((i: any) => (txt1(i?.code) ? i : { ...i, code: codes[nk(i?.name)] || "" })) };
    out.set(id, { ...toInvoice({ voucher_no: id, received_at: r.last_at, token_ok: true, raw: full, times: r.hits }, "outward"), content, log: r.log, ...(f.final ? { how: f.how } : { hold: f.why }) });
  }
  if (seen.size) await db("pact_tally_codes?on_conflict=name_key,code", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify([...seen.values()].filter((x) => x.name_key)) });
  return out;
}
type Hist = { document_id: string; register: "sales" | "outward"; doc_date: string; party: string; total: number | null; status: string; why: string[]; checked_at: string | null };
/** Moves with every voucher that was sent, read back or looked at again. */
export const mark = async (guid?: string): Promise<string | null> => (guid ? (await db<any[]>(`pact_tally_jobs?select=updated_at&dest_company_guid=eq.${encodeURIComponent(guid)}&order=updated_at.desc&limit=1`))[0]?.updated_at || null : null);
/** What is known about the older dispatches from..to, for the list. */
async function histRows(from: string, to: string, reg = "outward"): Promise<Map<string, Hist>> {
  const out = new Map<string, Hist>(); for (let off = 0; ; off += 1000) { const p = await db<Hist[]>(`pact_tally_history?select=document_id,register,doc_date,party,total,status,why,checked_at&register=eq.${reg}&doc_date=gte.${from}&doc_date=lte.${to}&order=document_id.asc&limit=1000&offset=${off}`); for (const x of p) out.set(x.document_id, x); if (p.length < 1000) return out; }
}
/** PACT's messages have the sales invoices from this day on. */
const FEED_FROM = "2026-10-27";
const HIST_LOOK = 120, HIST_SEND = 5;
/** One small batch of older documents: the same checks as every new one, at most 5 sent per round, and only right after Tally was read. Returns a line for the log. */
async function runHistory(a: Auto, from: string, l: Link, d: { name: string; guid: string }, by: string, stop: string, queue: (op: string, params: object) => Promise<void>): Promise<string> {
  const now = Date.now(), iso = (ms: number) => new Date(now + ms).toISOString(), due = await db<Hist[]>(`pact_tally_history?select=*&next_at=lte.${iso(0)}&doc_date=gte.${from}&order=next_at.asc,doc_date.desc&limit=${HIST_LOOK}`);
  if (!due.length) return "";
  const first = plus(from, -1), last = plus(iso(0).slice(0, 10), 15), had = l.vouchers?.companyGuid === d.guid ? l.vouchers : null;
  if (!had || !(had.from <= first) || !(had.to >= due.reduce((s, x) => (x.doc_date > s ? x.doc_date : s), ""))) { await queue("vouchers", readWindow({ from: first, to: last }, had, 400)); return ""; }   // Tally's vouchers of the whole period first: no duplicates
  const past = await pastOutward(due.filter((x) => x.register === "outward").map((x) => x.document_id)), olds = await oldSales(due.filter((x) => x.register === "sales" && x.doc_date < FEED_FROM).map((x) => x.document_id)), many = await fetchMany(due.filter((x) => x.register === "sales" && !olds.has(x.document_id)).map((x) => x.document_id)), ctx = await context(l, by, { from, to: last }), js = await jobs(l, due.map((x) => x.document_id)), fresh = now - Date.parse(l.vouchersAt || "") < 5 * 60000; let sent = 0, wait = false;
  const put: object[] = [];
  for (const h of due) {
    if (Date.now() - now > 35000) break;   // the rest in the next round: the server stops a round after 60 seconds
    const base = { document_id: h.document_id, register: h.register, doc_date: h.doc_date, party: h.party, checked_at: iso(0) };
    try {
      const inv = h.register === "outward" ? past.get(h.document_id) : olds.get(h.document_id) || many.get(h.document_id);
      if (!inv) { put.push({ ...base, total: null, status: "pending", why: ["PACT never sent the prices of this document, only its name in a report. It cannot be posted without them."], next_at: iso(7 * 86400000) }); continue; }
      const e = evaluate(inv, ctx), j = js.get(h.document_id), n = next(inv, e, j, { ...a, since: from }, ctx.posted, stop, now), total = e.issues.some((x) => x.code === "tax") ? null : e.total;
      let status = n.green ? "posted" : "pending", why = n.why, at = againIn(n);
      if (n.go) {
        status = "ready"; at = -86400000;   /* first in the next round */ if (!fresh) { wait = true; } else if (sent < HIST_SEND) {
          let id = j?.status === "approved" && j.fingerprint === e.fingerprint ? j.id : "";
          if (!id) { const r = await rpc("pact_tally_approve", { p: { source_company: inv.company, branch: inv.branch, financial_year: inv.financialYear, register: inv.register, document_id: inv.documentId, dest_company_guid: d.guid, dest_company: d.name, invoice_date: inv.date, party: e.voucher!.party, total: e.total, fingerprint: e.fingerprint, voucher: e.voucher, actor: by } }); id = r.ok ? r.job.id : ""; }
          if (id) { await submitJob(id, by, l); sent++; status = "sent"; why = ["It is on its way to Tally. It turns green after it is read back."]; at = 3 * 60000; }
        }
      }
      put.push({ ...base, total, status, why: why.map((x) => x.slice(0, 400)), next_at: iso(at) });
    } catch (x) { put.push({ ...base, total: h.total, status: "pending", why: [x instanceof Fail ? x.message : "It could not be checked just now. It is tried again by itself."], next_at: iso(10 * 60000) }); if (!(x instanceof Fail)) console.error("pact-tally history", (x as Error).message); }
  }
  if (put.length) await db("pact_tally_history?on_conflict=document_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(put) });
  if (wait) await queue("vouchers", readWindow({ from: first, to: last }, had, 400));
  return `Older documents: ${put.length} checked, ${sent} sent.`;
}
/** Every document of these days that automatic posting looks at. */
const openDocs = async (from: string, to: string, test: boolean) => (await current(await records1(`register=in.(sales,outward)&doc_date=gte.${from}&doc_date=lte.${to}`))).filter((x) => test || x.branch !== "TEST");

// ---- the other registers (view only, read only) -----------------------------------------------------------
/** PACT's own report API, the same one the first Windows app used. Asked on every Fetch, so this list is live. */
const REPORT_API = () => process.env.PACT_REPORT_API_URL || "http://140.245.255.130:8443/PACTALLSUREDOCAPI/PactRevenUService.asmx/GetReport";
async function reportText(name: string, from: string, to: string): Promise<string> {
  const ask = JSON.stringify({ GetReport: { ReportName: name, FROMDATE: from, TODATE: to } });
  const r = await fetch(REPORT_API(), { method: "POST", cache: "no-store", signal: AbortSignal.timeout(20000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ Request: ask, Authorization: "" }) });
  if (!r.ok) throw new Error("PACT answered " + r.status); return r.text();
}
const report = async (name: string, from: string, to: string): Promise<LiveDoc[]> => readReport(await reportText(name, from, to));
/** Every Stock Inward voucher PACT has now for these dates, or null when PACT did not answer. */
export async function liveInward(from: string, to: string): Promise<LiveDoc[] | null> {
  const parts = months(from, to), out: LiveDoc[][] = []; let at = 0;
  const work = async () => { while (at < parts.length) { const k = at++, [a, b] = parts[k]; out[k] = await report("StockInwardAPI", a, b).catch(() => report("StockInwardAPI", a, b)); } };
  try { await Promise.all([work(), work(), work()]); } catch (e) { console.error("pact-tally live inward", (e as Error).message); return null; }
  return [...new Map(out.flat().filter((x) => x.date >= from && x.date <= to).map((x) => [x.id, x])).values()];
}
export type Doc = { reg: Reg; inv: Invoice; billNo: string; billDate: string; ref: string };
const doc = (reg: Reg, p: Post): Doc => ({ reg, inv: { ...toInvoice(p) }, billNo: String(p.raw?.invoice_no || ""), billDate: parseDate(p.raw?.invoice_date), ref: String(p.raw?.ref_voucher_no || "") });
const evs = (reg: Reg) => `event=in.(${REGISTERS[reg].events.join(",")})`;
const usable = (h: any) => !!h.voucher_no && !!h.i0;   // a post PACT sent as broken JSON has no items
/** Newest usable copy of each voucher: a copy with a date wins over PACT's undated re-send of 24 Nov 2026. */
function newestHeads<T extends Head>(heads: T[]): T[] {
  const by = new Map<string, T>(), rank = (h: T) => Number(h.token_ok) * 2 + Number(!!parseDate(h.d));
  for (const h of heads) { const o = by.get(h.voucher_no); if (!o || rank(h) > rank(o) || (rank(h) === rank(o) && h.id > o.id)) by.set(h.voucher_no, h); }
  return [...by.values()];
}
const HSEL = SEL + ",i0:raw->items->0->>name";
async function full(reg: Reg, heads: Head[]): Promise<Doc[]> {
  const parts: Head[][] = [], out: Doc[][] = []; for (let i = 0; i < heads.length; i += 40) parts.push(heads.slice(i, i + 40)); let at = 0;
  const work = async () => { while (at < parts.length) { const k = at++, part = parts[k], got = new Map((await feed<{ id: number; raw: any }[]>(`pact_events?select=id,raw&id=in.(${part.map((x) => x.id).join(",")})`)).map((x) => [x.id, x.raw])); out[k] = part.filter((h) => got.has(h.id)).map((h) => doc(reg, { ...h, raw: got.get(h.id) })); } };
  await Promise.all(Array.from({ length: Math.min(6, parts.length) }, work)); return out.flat();
}
/** Returns that PACT's feed sends (purchase returns; sales returns once PACT starts). */
export async function feedDocs(reg: Reg, from: string, to: string): Promise<Doc[]> {
  const heads = newestHeads((await pages<Head & { i0: string }>(`pact_events?${HSEL}&${evs(reg)}&order=id.asc`)).filter(usable));
  return full(reg, heads.filter((h) => { const d = parseDate(h.d); return d >= from && d <= to; }));
}
export async function lastReceived(reg: Reg): Promise<string | null> {
  return (await feed<{ received_at: string }[]>(`pact_events?select=received_at&${evs(reg)}&order=id.desc&limit=1`))[0]?.received_at || null;
}
const HIST = "stock_inward_history?select=doc_no,line_no,doc_date,vendor,vendor_gstin,bill_no,bill_date,product_code,product_name,hsn,unit,qty,base_qty,rate,batch_no,value,taxable,cgst_amt,sgst_amt,igst_amt,warehouse";
async function history(from: string, to: string): Promise<Map<string, Doc>> {
  const by = new Map<string, any[]>(); let stop = false;
  for (let off = 0; !stop && off < 40000; off += 4000) for (const part of await Promise.all([0, 1, 2, 3].map((k) => db<any[]>(`${HIST}&doc_date=gte.${from}&doc_date=lte.${to}&order=doc_no.asc,line_no.asc&limit=1000&offset=${off + k * 1000}`)))) { if (part.length < 1000) stop = true; for (const r of part) by.set(r.doc_no, [...(by.get(r.doc_no) || []), r]); }
  return new Map([...by].map(([id, l]) => [id, doc("inward", historyPost(l))]));
}
/** Stock Inward: PACT's live list says which vouchers exist; the item lines come from its feed (from 26 Oct 2026) or the purchase history. */
export async function fetchInward(from: string, to: string) {
  const [live, heads, hist, last] = await Promise.all([liveInward(from, to), pages<Head & { i0: string }>(`pact_events?${HSEL}&${evs("inward")}&order=id.asc`), history(from, to), lastReceived("inward")]);
  const on = live && new Map(live.map((x) => [x.id, x])), best = newestHeads(heads.filter(usable)).filter((h) => { const d = parseDate(h.d); return on?.has(h.voucher_no) || (d >= from && d <= to); });
  const got = new Map((await full("inward", best)).map((x) => [x.inv.documentId, x])); for (const [id, x] of hist) if (!got.has(id)) got.set(id, x);
  const names = new Map<string, string>(); for (const x of got.values()) if (x.inv.party.gstin && x.inv.party.name) names.set(x.inv.party.gstin, x.inv.party.name);
  const rows = [...got.values()].map((x) => { const l = on?.get(x.inv.documentId); return { doc: x, date: l?.date || x.inv.date, gone: !!on && !l }; });
  const bare = (live || []).filter((x) => !got.has(x.id)).map((x) => ({ live: x, party: names.get(x.gstin) || "" }));
  return { rows, bare, live: live ? live.length : null, last };
}
export type OutDoc = { id: string; date: string; party: string; lines: number; products: number; items: { name: string; qty: number; unit: string }[] };
const outward = (from: string, to: string, one?: string) => rpc<{ last: string | null; first: string | null; docs: OutDoc[] }>("pact_tally_outward", { p_from: from, p_to: to, p_doc: one || null });
/** Stock Outward: PACT's outward report, plus vouchers its feed sent after that report was read. Prices are read when one is opened (a voucher can have 700 lines). */
export async function fetchOutward(from: string, to: string, light = false) {   // light: number, date and outlet only (a year in 0.2 instead of 8 seconds)
  const four = [0, 1, 2, 3].map((k) => `,i${k}:raw->items->${k}->>name,q${k}:raw->items->${k}->>qty,u${k}:raw->items->${k}->>unit_name`).join("");
  const [rep, heads, last] = await Promise.all([light ? rpc<Awaited<ReturnType<typeof outward>>>("pact_tally_outward_list", { p_from: from, p_to: to }) : outward(from, to), pages<any>(`pact_events?${SEL},p:raw->party->>name${four}&${evs("outward")}&raw->>voucher_date=gte.${from}&raw->>voucher_date=lte.${to}T99&order=id.asc`), lastReceived("outward")]);
  const has = new Set(rep.docs.map((x) => x.id)), newer = newestHeads(heads.filter(usable) as any[]).filter((h) => !has.has(h.voucher_no));
  return { rep, last, newer: newer.map((h) => ({ id: h.voucher_no as string, date: parseDate(h.d), party: String(h.p || ""), items: [0, 1, 2, 3].filter((k) => h["i" + k]).map((k) => ({ name: String(h["i" + k]), qty: Number(h["q" + k]) || 0, unit: String(h["u" + k] || "") })) })) };
}
/** One voucher of these registers, with every line. */
export async function fetchDoc(reg: Reg, id: string): Promise<Doc | null> {
  const heads = newestHeads((await pages<Head & { i0: string }>(`pact_events?${HSEL}&${evs(reg)}&voucher_no=eq.${encodeURIComponent(id)}&order=id.asc`)).filter(usable));
  let d: Doc | null = (await full(reg, heads))[0] || null;
  if (reg === "inward" && !d) { const l = await db<any[]>(`${HIST}&doc_no=eq.${encodeURIComponent(id)}&order=line_no.asc`); if (l.length) d = doc("inward", historyPost(l)); }
  if (reg === "outward" && !d?.inv.date) {
    const o = (await outward("2000-01-01", "2000-01-01", id)).docs[0];
    if (o && d) d.inv.date = o.date;
    else if (o) { d = doc("outward", { voucher_no: id, received_at: "", token_ok: true, raw: { voucher_no: id, voucher_date: o.date, party: { name: o.party }, items: o.items.map((x) => ({ name: x.name, qty: x.qty, unit_name: x.unit })) } }); d.inv.sourceLines = o.lines; d.ref = "no-price"; }
  }
  return d;
}
// ---- what the printed documents need besides the items (looks only; used by the invoice page, never by the checks or the posting) ----
const same1 = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
/** The licence and bank lines at the foot of the Sales Invoice (pact_tally_config.invoice_footer). */
export const invoiceFoot = async (): Promise<string[]> => { try { const f = (await db<any[]>("pact_tally_config?id=eq.1&select=invoice_footer"))[0]?.invoice_footer; return Array.isArray(f) ? f.map(String) : []; } catch { return []; } };
/** Sale order of an invoice: the one all its goods prove, or the only order of this customer whose delivered quantities are exactly this invoice. Else empty. */
export async function saleOrderOf(inv: Invoice): Promise<string> {
  const sure = /all goods of sales order (\S+) are on it/.exec(inv.how || "")?.[1]; if (sure) return sure;
  try {
    const mine = (await db<any[]>(`pact_tally_records?select=sig&register=eq.sales&document_id=eq.${encodeURIComponent(inv.documentId)}`))[0]; if (!mine?.sig) return "";
    const twin = await db<any[]>(`pact_tally_records?select=document_id&register=eq.sales&party_name=eq.${encodeURIComponent(inv.party.name)}&sig=eq.${encodeURIComponent(mine.sig)}&limit=2`).catch(() => [1, 2]); if (twin.length !== 1) return "";
    const need = new Map<string, number>(); for (const l of inv.lines) need.set(same1(l.name), (need.get(same1(l.name)) || 0) + l.qty);
    const hit = (await db<any[]>(`all_sales_orders?select=so_number,items&customer=eq.${encodeURIComponent(inv.party.name)}&limit=1000`)).filter((o) => { const g = new Map<string, number>(); for (const i of o.items || []) if (Number(i.delivered)) g.set(same1(i.product), (g.get(same1(i.product)) || 0) + Number(i.delivered)); return g.size === need.size && [...need].every(([k, q]) => Math.abs((g.get(k) ?? -1) - q) < 0.001); });
    return hit.length === 1 && /^F?SOD-/.test(hit[0].so_number) ? hit[0].so_number : "";
  } catch { return ""; }
}
/** Issue type and narration from PACT's outward report, and the outlet's requisition that the narration names. */
export async function outletReq(id: string): Promise<{ issue: string; narration: string; omr: string; only: boolean; items: { name: string; unit: string; ordered: number }[] | null } | null> {
  try {
    const head = (t: string) => db<any[]>(`${t}?select=outlet_issue_type,narration&doc_no=eq.${encodeURIComponent(id)}&limit=1000`), now = await head("pact_stock_outlet_outward"), r = now.length ? now : await head("pact_tally_old_outward"); if (!r.length) return null;
    const one = (k: string) => [...new Set(r.map((x) => String(x[k] || "").trim()).filter(Boolean))].join(", "), narration = one("narration"), all = [...new Set(narration.match(/OMR-[A-Z]+\/\d\d-\d\d\/\d+/g) || [])], omr = all.length === 1 ? all[0] : "";
    if (!omr) return { issue: one("outlet_issue_type"), narration, omr, only: false, items: null };
    const [q, docs] = await Promise.all([db<any[]>(`pending_outlet_requisitions?select=items&omr_number=eq.${encodeURIComponent(omr)}&limit=2`), db<any[]>(`pact_stock_outlet_outward?select=doc_no&narration=like.${encodeURIComponent("*" + omr + "*")}&doc_no=neq.${encodeURIComponent(id)}&limit=200`)]);
    const others = docs.length > 0, items = q.length === 1 && Array.isArray(q[0].items) ? q[0].items.map((i: any) => ({ name: String(i.name || ""), unit: String(i.unit || ""), ordered: Number(i.ordered) || 0 })).filter((i: any) => i.name) : null;
    return { issue: one("outlet_issue_type"), narration, omr, only: !others, items };
  } catch { return null; }
}
/** Product name -> HSN for the printed Stock Outward (pact_tally_hsn), because PACT's dispatch message has none. A product that is not in the list stays without one. */
export async function hsnOf(lines: { code: string; name: string }[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}; if (!lines.length) return out;
  try {
    const names = [...new Set(lines.map((l) => same1(l.name)))], codes = [...new Set(lines.map((l) => l.code).filter(Boolean))], rows: { code: string; name_key: string; hsn: string }[] = [];
    for (const [col, l] of [["code", codes], ["name_key", names]] as [string, string[]][]) for (let i = 0; i < l.length; i += 60) rows.push(...(await db<any[]>(`pact_tally_hsn?select=code,name_key,hsn&${col}=${inList(l.slice(i, i + 60))}`)));
    const byCode = new Map(rows.map((r) => [r.code, r.hsn])), byName = new Map(rows.map((r) => [r.name_key, r.hsn])); for (const l of lines) { const h = byCode.get(l.code) || byName.get(same1(l.name)); if (h) out[same1(l.name)] = h; }
  } catch { /* the column stays empty */ }
  return out;
}
/** Ask the existing PACT reader for a fresh copy of PACT's own list (it only reads PACT). Used by Fetch; one reading is shared by everybody. */
const LISTS: Record<string, string> = { sales: "detail-fsi", outward: "outlet-outward" };
export async function pullState(reg: string) {
  const s = LISTS[reg]; if (!s) return null;
  const j = (await db<any[]>(`pact_jobs?select=id,status,created_at,updated_at&invoice=eq.${encodeURIComponent("sync:" + s)}&order=created_at.desc&limit=1`))[0];
  return j ? { id: j.id as string, status: j.status as string, at: j.created_at as string, done: ["done", "failed"].includes(j.status) } : null;
}
/** When PACT's own list was last read without a problem. */
export async function lastPull(reg: string): Promise<string | null> {
  const s = LISTS[reg]; return s ? (await db<any[]>(`pact_jobs?select=updated_at&invoice=eq.${encodeURIComponent("sync:" + s)}&status=eq.done&order=created_at.desc&limit=1`))[0]?.updated_at || null : null;
}
export async function pull(reg: string) {
  const s = LISTS[reg]; if (!s) return null;
  const j = await pullState(reg), age = j ? Date.now() - Date.parse(j.at) : Infinity;
  if (j && ((!j.done && age < 4 * 60000) || (j.status === "done" && age < 90000))) return j;
  const id = crypto.randomUUID();
  await db("pact_jobs", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id, invoice: "sync:" + s, status: "queued", dry_run: false, payload: { __sync: s } }) });
  return { id, status: "queued", at: new Date().toISOString(), done: false };
}

// ---- connector and Tally ---------------------------------------------------------------------------------
export type Link = { status: "connected" | "offline" | "not_configured"; message: string; next?: string; seenAt: string | null; tally: any; masters: any; mastersAt: string | null; vouchers: any; vouchersAt: string | null; tables: boolean; cfg: Config | null };
export async function link(): Promise<Link> {
  const none = { seenAt: null, tally: null, masters: null, mastersAt: null, vouchers: null, vouchersAt: null };
  let row: any, cfg: Config;
  try { cfg = await config(); row = (await db<any[]>(`pact_tally_connector?id=eq.${CONNECTOR}&select=*`))[0]; }
  catch (e) { return { status: "not_configured", message: (e as Error).message, next: "Run sql/pact_tally.sql once in the Supabase SQL editor of the dashboard project.", tables: false, cfg: null, ...none }; }
  if (!cfg.connector_key_hash) return { status: "not_configured", message: "The connector key is not set on the server.", next: "See connector/pact-tally/README.md, step 2.", tables: true, cfg, ...none };
  if (!row) return { status: "not_configured", message: "The Windows connector has never connected.", next: "On the Tally PC, fill in config.json and run start-connector.bat.", tables: true, cfg, ...none };
  const base = { seenAt: row.seen_at, tally: row.state, masters: row.masters, mastersAt: row.masters_at, vouchers: row.vouchers, vouchersAt: row.vouchers_at, tables: true, cfg };
  if (Date.now() - Date.parse(row.seen_at) > HEARTBEAT_MS) return { status: "offline", message: "The Windows connector is not answering.", next: "Switch on the Tally PC and run start-connector.bat.", ...base };
  return { status: "connected", message: "Connected", ...base };
}
export const destOf = (l: Link) => (l.status === "connected" && l.tally?.ok ? { name: String(l.tally.company.name), guid: String(l.tally.company.guid) } : null);
/** Company of the last good reading: settings and history stay visible while the PC is off (never used for posting). */
export const lastDest = (l: Link) => (l.tally?.ok ? { name: String(l.tally.company.name), guid: String(l.tally.company.guid) } : null);
/** Demo Tally only: any company with the word TEST, and the demo copy "Allsure PACT Import". The same rule is in connector/pact-tally/core.js. */
export const isDemo = (name: string) => /\btest\b/i.test(name) || name === "Allsure PACT Import";
export const writeMode = (l: Link) => l.cfg?.write_mode || "off";
/** '' = an approved invoice may be posted. */
export function writeStop(l: Link): string {
  const m = writeMode(l);
  if (m === "off") return "Posting is switched off (checking only).";
  if (l.status !== "connected") return `${l.message} ${l.next || ""}`.trim();
  if (!l.tally?.ok) return l.tally?.message || "Tally is not ready.";
  const d = destOf(l)!;
  if (!l.cfg?.company_guid || d.guid !== l.cfg.company_guid || d.name !== l.cfg.company_name) return "The open Tally company is not the one allowed for posting. Posting is blocked.";
  if (m === "test" && !isDemo(d.name)) return "Test mode allows only a demo company. Posting is blocked.";
  if (l.tally.writeMode !== m) return "Posting is not switched on in config.json on the Tally PC.";
  if (l.tally.otherImporter) return "The old PACT Import app is running on the Tally PC. Close it first.";
  return "";
}
export async function settings(guid: string | undefined): Promise<Settings> {
  if (!guid) return {};
  const rows: { key: string; value: any }[] = [];   // the database gives 1,000 at a time. An error stops the check: a missing decision must never look like "nothing decided"
  for (let off = 0; ; off += 1000) { const p = await db<{ key: string; value: any }[]>(`pact_tally_settings?dest_company_guid=eq.${encodeURIComponent(guid)}&select=key,value&order=key.asc&limit=1000&offset=${off}`); rows.push(...p); if (p.length < 1000) break; }
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
let hsns: { at: number; m: Record<string, string> } | null = null;
/** PACT's own product list with HSN codes (pact_tally_hsn), by code and by exact name; a code or name with two HSNs is left out. Kept for ten minutes. */
async function hsnBook(): Promise<Record<string, string>> {
  if (!hsns || Date.now() - hsns.at > 600000) try {
    const m: Record<string, string> = {}, put = (k: string, h: string) => { if (k) m[k] = k in m && m[k] !== h ? "" : h; };
    for (let off = 0; ; off += 1000) { const p = await db<{ code: string; name_key: string; hsn: string }[]>(`pact_tally_hsn?select=code,name_key,hsn&order=code.asc,name_key.asc&limit=1000&offset=${off}`); for (const x of p) if (/^(\d{4}|\d{6}|\d{8})$/.test(x.hsn)) { put(x.code, x.hsn); put(x.name_key, x.hsn); } if (p.length < 1000) break; }
    hsns = { at: Date.now(), m };
  } catch (e) { console.error("pact-tally hsn", (e as Error).message); }
  return hsns?.m || {};
}
let recovery: { at: number; r: Recovery } | null = null;
/** PACT's own pack sizes and batch costs (pact_tally_recovery in sql/pact_tally.sql), kept for ten minutes. Without them nothing is filled in. */
async function recoveryData(): Promise<Recovery | null> {
  if (!recovery || Date.now() - recovery.at > 600000) { const r = await rpc<Recovery>("pact_tally_recovery", {}).catch((e) => { console.error("pact-tally recovery", (e as Error).message); return null; }); if (r?.costs && r?.units) recovery = { at: Date.now(), r }; }
  return recovery?.r || null;
}
/** Product name -> code, where PACT's Product Master has that exact name only once. */
const masterCodes = (r: Recovery | null) => { const by: Record<string, string> = {}; for (const [code, [name]] of Object.entries(r?.units || {})) { const k = String(name).replace(/\s+/g, " ").trim().toLowerCase(); by[k] = k in by ? "" : code; } return by; };
/** New purchase entries of PACT: what one batch cost. Read by message number, each once. */
async function newCosts() {
  const from = Number((await db<any[]>("pact_tally_feed?id=eq.inward&select=last_id"))[0]?.last_id) || 0, got = await feed<{ id: number; voucher_no: string; raw: any }[]>(`pact_events?select=id,voucher_no,raw&event=eq.STOCK_INWARD&token_ok=is.true&id=gt.${from}&order=id.asc&limit=100`); if (!got.length) return;
  const rows = new Map<string, object>();
  for (const g of got) for (const i of Array.isArray(g.raw?.items) ? g.raw.items : []) {
    const code = txt1(i?.code), batch = String(i?.batch_no ?? "").replace(/\s+/g, " ").trim().toLowerCase(), rate = Number(i?.rate), base = Number(i?.base_qty), amount = Number(i?.amount);
    if (code && batch && rate > 0 && base > 0 && Math.abs(rate * base - amount) <= Math.max(1, amount * 0.002)) rows.set([code, batch, g.voucher_no].join("|"), { code, batch_key: batch, rate, doc_no: g.voucher_no, doc_date: txt1(g.raw?.voucher_date), source: "PACT stock inward message" });
  }
  if (rows.size) await db("pact_tally_batch_costs?on_conflict=code,batch_key,doc_no", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify([...rows.values()]) });
  await db("pact_tally_feed?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify([{ id: "inward", last_id: got[got.length - 1].id, at: new Date().toISOString() }]) });
}
export async function context(l: Link, approver = "", near?: { from: string; to: string }): Promise<Ctx> {
  const shown = lastDest(l), fits = (x: any) => (shown && x && x.companyGuid === shown.guid ? x : null), v = fits(l.vouchers);
  const [S, parties, recover] = await Promise.all([settings(shown?.guid), partyMap(shown?.guid), recoveryData()]), M = fits(l.masters);
  return { ...(shown && !/\btest\b/i.test(shown.name) ? { book: near ? await bookCheck(shown.guid, near.from, near.to, S, M) : new Map() } : {}), masters: M, settings: S, parties, recover, optional: shown?.name === MANUAL_COMPANY && atLeast(l.tally?.version, OPTIONAL_FROM), hsn: await hsnBook(), pactItems: !!shown && canMakeItems(l.tally?.version, shown.name) && writeMode(l) === "test", vouchers: v?.list || null, vouchersFrom: v?.from, vouchersTo: v?.to, posted: await postedList(), dest: destOf(l), companyState: COMPANY_STATE, approver, testMode: writeMode(l) === "test" && !!shown && isDemo(shown.name) };
}
export const fingerprint = (inv: Invoice, c: Checked, dest: { guid: string } | null) => createHash("sha256").update(fingerprintText(inv, c, dest)).digest("hex");
const matchers = new WeakMap<object, Matcher>();
export const matcherOf = (M: Ctx["masters"]): Matcher | null => { if (!M) return null; let m = matchers.get(M); if (!m) matchers.set(M, (m = matcher({ ledgers: M.ledgers, items: M.items.filter((i) => !i.key) }))); return m; };
/** Saved links first; for the rest only a SURE automatic match is used. `S` = the links this result was made with. */
export function evaluate(sent: Invoice, ctx: Ctx) {
  const { inv, notes: filled } = fillCosts(sent, ctx.recover);
  const S: Settings = { ...ctx.settings }, m = matcherOf(ctx.masters);
  if (m) {
    const pk = partyKey(inv), row = ctx.parties?.get(pk) || (ctx.parties?.size ? soloMatch(inv, ctx) : null);   // the Ledger Mapping decides; a party that is newer than the last sync is decided by the same rules
    if (row?.status === "matched") S[pk] = { ...S[pk], tally: row.ledger, ...(row.confirmed ? {} : { auto: row.how }) };
    else if (row) { if (S[pk]) S[pk] = { ...S[pk], stop: row.reason }; else S["why:" + pk] = row.reason; }
    else if (!S[pk]) { const x = m.party(inv.party); if (x?.sure) S[pk] = { tally: x.tally, auto: x.how }; }
    const has = (n: unknown) => ctx.masters!.items.some((x) => x.name === n);   // a saved link whose item was only written differently in Tally still means that item
    for (const l of inv.lines) { const k = S[itemKey(l)]; if (k?.tally && !has(k.tally) && k.factor === 1 && k.basis === "pack") { const t = m.renamed(String(k.tally), l.unit); if (t) S[itemKey(l)] = { ...k, tally: t }; } }
    for (const l of inv.lines) if (!S[itemKey(l)]) { const x = m.item(l); if (x?.sure) S[itemKey(l)] = { tally: x.tally, factor: 1, basis: "pack", pactUnit: l.unit, auto: x.how }; else { const u = unitLink(inv.lines.filter((y) => itemKey(y) === itemKey(l)), m.named(l.name), ctx.recover); if (u) S[itemKey(l)] = u; } }
  }
  const c = check(inv, { ...ctx, settings: S }); c.notes.push(...filled); return { ...c, fingerprint: fingerprint(inv, c, ctx.dest), S };
}
/** How far a document that is only looked at matches Tally: party and items found by saved link or sure match. */
export function matchCount(party: { name: string; code?: string; gstin?: string }, lines: { name: string; unit: string; code?: string }[], S: Settings, m: Matcher | null) {
  if (!m) return null; const low = (x: string) => x.replace(/\s+/g, " ").trim().toLowerCase();
  return { party: !!S["party:" + (party.code || low(party.name))] || !!m.party(party)?.sure, items: lines.filter((l) => S["item:" + (l.code || low(l.name))] || m.item(l)?.sure).length, of: lines.length };
}

export type Job = { id: string; document_id: string; status: string; fingerprint: string; approved_by: string; approved_at: string; tally_voucher_no: string | null; tally_master_id: string | null; error: string | null; dest_company: string; dest_company_guid: string; attempts: number; party: string; total: number; invoice_date: string; updated_at: string; src: string | null; manual: string | null; optional: string | null; verify: string[] | null };
const JOB = "select=id,document_id,status,fingerprint,approved_by,approved_at,tally_voucher_no,tally_master_id,error,dest_company,dest_company_guid,attempts,party,total,invoice_date,updated_at,src:voucher->>src,manual:voucher->>manual,optional:voucher->>optional,verify:voucher->verify";
export async function jobs(l: Link, ids: string[]): Promise<Map<string, Job>> {
  const d = lastDest(l), out = new Map<string, Job>(); if (!d || !l.tables) return out;
  for (let i = 0; i < ids.length; i += 40) for (const j of await db<Job[]>(`pact_tally_jobs?${JOB}&dest_company_guid=eq.${encodeURIComponent(d.guid)}&document_id=in.(${ids.slice(i, i + 40).map((x) => encodeURIComponent('"' + x.replace(/["\\]/g, "") + '"')).join(",")})`)) out.set(j.document_id, j);
  return out;
}
export type Eval = ReturnType<typeof evaluate>;
/** Status shown = the job's, when there is one, else what the checks say. */
export function shown(inv: Invoice, e: ReturnType<typeof evaluate>, j: Job | undefined, connected: boolean) {
  let status: string = e.status, note = "";
  if (j) {
    if (j.status === "verified") status = "in_tally";
    else if (["queued", "posting"].includes(j.status)) status = "sending";
    else if (["unknown", "review"].includes(j.status)) { status = "unclear"; note = j.error || ""; }
    else if (j.status === "approved" && (j.fingerprint === e.fingerprint || !connected)) status = "approved";
    else if (j.status === "approved") note = "Changed after approval. Review it again.";
    else { note = j.error || ""; if (j.status === "failed" && e.status === "ready") status = "failed"; }
  }
  return { id: inv.documentId, date: inv.date, party: inv.party, total: e.total, taxable: inv.taxable, lines: inv.lines.length, sourceLines: inv.sourceLines, status, note, issues: e.issues, fingerprint: e.fingerprint, mapping: mapping(inv, e.S),
    items: inv.lines.slice(0, 3).map((x) => ({ name: x.name, qty: x.qty, unit: x.unit })), more: inv.lines.slice(3).map((x) => x.name).join(" "),
    job: j ? { id: j.id, status: j.status, by: j.approved_by, at: j.approved_at, voucherNo: j.tally_voucher_no, error: j.error } : null, tally: e.inTally ? { number: e.inTally.number, type: e.inTally.type, optional: e.inTally.optional } : null };
}
/** Post one approved invoice: everything is read and checked again first. Used by the page and by the Tally menu. */
export async function submitJob(jobId: string, actor: string, l: Link): Promise<string> {
  const j = (await db<Job[]>(`pact_tally_jobs?id=eq.${jobId}&${JOB}`))[0]; if (!j) throw new Fail(404, "Not found.");
  const stop = writeStop(l); if (stop) throw new Fail(409, stop);
  if (destOf(l)?.guid !== j.dest_company_guid) throw new Fail(409, "This was approved for another Tally company.");
  if (j.status !== "approved") throw new Fail(409, j.status === "verified" ? "Already in Tally." : ["queued", "posting"].includes(j.status) ? "It is already on its way to Tally." : ["unknown", "review"].includes(j.status) ? "The last result is not clear. Check it in Tally first." : "Approve it again first.");
  const inv = (await fetchOne(j.document_id)) || (/^SOT-/.test(j.document_id) && historyFrom(await autoRow(), l.cfg?.company_name) ? (await pastOutward([j.document_id])).get(j.document_id) || null : null), ctx = await context(l, j.approved_by, inv ? { from: inv.date, to: inv.date } : undefined), e = inv && evaluate(inv, ctx);
  if (e && e.fingerprint === j.fingerprint && onlyUnread(e.issues)) throw new Fail(409, "Tally was not read for this invoice's date. Press Fetch from PACT for its dates, then post again. The approval is kept.");
  if (!e || e.status !== "ready" || e.fingerprint !== j.fingerprint) {
    await db(`pact_tally_jobs?id=eq.${j.id}&status=eq.approved`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "changed", error: "Changed after approval. Review it again.", updated_at: new Date().toISOString() }) });
    await audit(actor, "approval ended", { document_id: j.document_id, dest_company: j.dest_company, job_id: j.id, status: "changed", error: e?.issues[0]?.message || "Changed after approval." });
    throw new Fail(409, "The invoice or its links changed after approval. Review it again.");
  }
  const r = await rpc("pact_tally_submit", { p_job: j.id, p_actor: actor, p_fingerprint: j.fingerprint, p_params: {} });
  if (!r.ok) throw new Fail(409, "It is already on its way to Tally.");
  return r.job.status;
}

// ---- the Tally books, filled by hand as well (books.ts) -----------------------------------------------------
const plus = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const monthsOf = (from: string, to: string) => months(from, to).map(([a]) => a.slice(0, 7));
export const BOOKS_FRESH_MS = 24 * 3600000;
/** The stored vouchers of these months, and which months were never read or not in the last 24 hours. */
export async function loadBooks(guid: string, from: string, to: string): Promise<{ books: Book[]; missing: string[]; stale: string[]; readAt: string | null }> {
  const want = monthsOf(from, to), at = `company_guid=eq.${encodeURIComponent(guid)}`, parts = await Promise.all(want.map((m) => db<{ month: string; read_at: string; rows: Book[] }[]>(`pact_tally_books?select=month,read_at,rows&${at}&month=eq.${m}&order=part.asc`)));
  const seen = parts.map((p) => p[0]?.read_at || ""), by = new Map<string, Book>(); for (const p of parts) for (const x of p) for (const b of x.rows) by.set(b.g, b);
  return { books: [...by.values()], missing: want.filter((_, k) => !seen[k]), stale: want.filter((_, k) => seen[k] && Date.now() - Date.parse(seen[k]) > BOOKS_FRESH_MS), readAt: seen.filter(Boolean).sort()[0] || null };
}
const KIND: Partial<Record<Reg, string>> = { sales: "Sales Invoice", inward: "Stock Inward", purchase_return: "Purchase Return", sales_return: "Sales Return" };
/** One PACT document as the comparison wants it: one line per product and unit. */
function srcOf(inv: Invoice, reg: Reg, bill: string, S: Settings, m: Matcher | null): Src {
  const by = new Map<string, { name: string; unit: string; qty: number; base: number }>(); for (const l of inv.lines) { const k = l.name + "|" + l.unit, o = by.get(k) || { name: l.name, unit: l.unit, qty: 0, base: 0 }; o.qty += l.qty; o.base += l.baseQty; by.set(k, o); }
  const p = m?.party(inv.party), saved = S[partyKey(inv)]?.tally as string | undefined;
  return { id: inv.documentId, side: reg === "sales" ? "sales" : reg === "inward" ? "purchase" : "return", kind: KIND[reg] || REGISTERS[reg].one, date: inv.date, party: inv.party.name, gstin: inv.party.gstin, ledger: saved || (p?.sure ? p.tally : ""), hint: !saved && p && !p.sure ? p.tally : undefined, bill, total: inv.total || null, taxable: inv.taxable || null, gst: Math.round((inv.cgst + inv.sgst + inv.igst) * 100) / 100, items: [...by.values()].filter((x) => x.qty > 0).map((x) => ({ name: x.name, unit: x.unit, qty: Math.round(x.qty * 1e4) / 1e4, alt: [x.base, x.base / 1000] })) };
}
const pastSrc = (x: Past, S: Settings, m: Matcher | null): Src => { const p = m?.party({ name: x.party }), saved = S["party:" + x.party.replace(/\s+/g, " ").trim().toLowerCase()]?.tally; return { id: x.id, side: "sales", kind: "Sales Invoice, older", date: x.date, party: x.party, gstin: "", ledger: saved || (p?.sure ? p.tally : ""), hint: !saved && p && !p.sure ? p.tally : undefined, bill: "", total: null, taxable: null, gst: null, items: x.items.map((i) => ({ name: i.name, qty: i.lines, unit: "pack", alt: [i.qty, i.qty / 1000] })) }; };
const salesSrc = async (from: string, to: string, S: Settings, m: Matcher | null) => { const [now, old] = await Promise.all([fetchInvoices(from, to), fetchPast(from, to)]), has = new Set(now.map((x) => x.documentId)); return { now, docs: [...now.map((x) => srcOf(x, "sales", "", S, m)), ...old.filter((x) => !has.has(x.id)).map((x) => pastSrc(x, S, m))] }; };
const lastDate = (b: Book[]) => b.reduce((s, x) => (!x.c && x.d > s ? x.d : s), "");
/** For every sales invoice from..to: is it in the books already, or may it be? The invoices around them are compared too, so that one voucher is never counted for two. */
export async function bookCheck(guid: string, from: string, to: string, S: Settings, M: any): Promise<NonNullable<Ctx["book"]>> {
  const a = plus(from, -10), z = plus(to, 10), m = matcherOf(M), [B, { docs }] = await Promise.all([loadBooks(guid, a, z), salesSrc(a, z, S, m)]), out: NonNullable<Ctx["book"]> = new Map(), sales = B.books.filter((b) => !/purchase|debit note|credit note/i.test(b.t)), r = compareBooks(docs, sales, S as Record<string, PairSetting>, { from: a, to: z, booksTo: lastDate(sales) }), pair = new Map(r.rows.map((x) => [x.id, x])), bad = new Set([...B.missing, ...B.stale]);
  for (const d of docs) { const p = pair.get(d.id), t = p?.status === "matched" ? p.tally[0] : null; out.set(d.id, t ? { stop: "", in: { type: t.t, number: p!.tally.map((x) => x.n).join(" + "), date: t.d, amount: p!.tally.reduce((s, x) => s + x.a, 0), party: t.p, guid: t.g, how: p!.how } } : { stop: monthsOf(plus(d.date, -7), plus(d.date, 7)).some((x) => bad.has(x) && x <= new Date().toISOString().slice(0, 7)) ? "The Tally books of this month were not read in the last 24 hours. Press Read Tally books again." : bookStop(d, p, sales, r.used) }); }
  return out;
}
/** The whole comparison for the page. */
export async function comparison(l: Link, from: string, to: string) {
  const d = lastDest(l); if (!d) throw new Fail(409, "Tally has never been connected."); const M = l.masters?.companyGuid === d.guid ? l.masters : null, m = matcherOf(M), S = await settings(d.guid);
  const [B, sales, inward, back] = await Promise.all([loadBooks(d.guid, plus(from, -31), plus(to, 31)), salesSrc(from, to, S, m), fetchInward(from, to), feedDocs("purchase_return", from, to)]);
  const real = B.books, docs = [...sales.docs, ...inward.rows.filter((x) => !x.gone).map((x) => ({ ...srcOf(x.doc.inv, "inward", x.doc.billNo, S, m), date: x.date })), ...back.map((x) => srcOf(x.inv, "purchase_return", x.billNo || x.ref, S, m))];
  const r = compareBooks(docs, real, S as Record<string, PairSetting>, { from, to, booksTo: lastDate(real) }), ev = evidence(docs, r.rows, real), low = (x: string) => x.replace(/\s+/g, " ").trim().toLowerCase();
  // names that have no sure place in Tally, with what may be right and why
  type Miss = { key: string; name: string; code: string; gstin: string; unit: string; docs: number; hint: string; how: string; side: string };
  const led = new Map<string, Miss>(), itm = new Map<string, Miss>(), names = new Set((M?.items || []).map((x: any) => x.name)), unitOf = new Map((M?.items || []).map((x: any) => [x.name, x.unit]));
  const full: [string, Invoice][] = [...sales.now.map((x) => ["Sales", x] as [string, Invoice]), ...inward.rows.filter((x) => !x.gone).map((x) => ["Stock Inward", x.doc.inv] as [string, Invoice])];
  const parties = new Set<string>(), products = new Set<string>();
  for (const [side, i] of full) {
    const pk = partyKey(i), p = m?.party(i.party); parties.add(pk);
    if (!S[pk] && !p?.sure) { const o = led.get(pk), e = ev.parties.get(low(i.party.name)); if (o) o.docs++; else led.set(pk, { key: pk, name: i.party.name, code: i.party.code, gstin: i.party.gstin, unit: "", docs: 1, side, ...(e && e.same >= 3 && e.same / e.of >= 0.9 ? { hint: e.tally, how: `used on ${e.same} of ${e.of} matched documents` } : { hint: p?.tally || "", how: p?.how || "" }) }); }
    for (const k of new Map(i.lines.map((x) => [itemKey(x), x])).values()) { const key = itemKey(k), h = m?.item(k); products.add(key); if (S[key] || h?.sure) continue; const o = itm.get(key), e = ev.items.get(low(k.name)); if (o) o.docs++; else { const good = e && e.same >= 2 && e.same / e.of >= 0.9 && names.has(e.tally); itm.set(key, { key, name: k.name, code: k.code, gstin: "", unit: k.unit, docs: 1, side, hint: good ? e!.tally : h?.tally || "", how: good ? `same quantity on ${e!.same} of ${e!.of} matched documents` : h?.how || "" }); } }
  }
  const js = await jobs(l, sales.now.map((x) => x.documentId)), tagged = new Set(real.filter((b) => !b.c && b.doc).map((b) => b.doc)), n = (f: (x: (typeof r.rows)[number]) => boolean) => r.rows.filter(f).length, sort = (x: Miss, y: Miss) => y.docs - x.docs;
  return { company: d.name, from, to, books: { readAt: B.readAt, missing: B.missing.filter((x) => x >= from.slice(0, 7) && x <= to.slice(0, 7)), stale: B.stale, last: lastDate(real) }, rows: r.rows, left: r.left.map(({ g, q, ...x }) => x), duplicates: r.duplicates, ledgers: [...led.values()].sort(sort), products: [...itm.values()].sort(sort).map((x) => ({ ...x, hintUnit: x.hint ? unitOf.get(x.hint) || "" : "" })),
    count: { pact: r.rows.length, tally: r.tally, skipped: r.skipped, matched: n((x) => x.status === "matched"), possible: n((x) => x.status === "possible"), unmatched: n((x) => x.status === "unmatched"), left: r.left.length, ledgers: led.size, parties: parties.size, products: itm.size, productsAll: products.size, qty: n((x) => x.status === "matched" && x.qtyDiff), amount: n((x) => x.status === "matched" && x.amountDiff), unit: n((x) => x.status === "matched" && x.unitDiff), duplicates: r.duplicates.length, inTally: n((x) => x.side === "sales" && x.status === "matched"), posted: [...js.values()].filter((j) => j.status === "verified").length, tagged: tagged.size, bare: inward.bare.length } };
}
/** A decision about one pair may only name vouchers that are really in the stored books of this company. */
export async function booksHave(guid: string, guids: string[]): Promise<boolean> {
  for (const g of guids) if (!(await db<any[]>(`pact_tally_books?select=part&company_guid=eq.${encodeURIComponent(guid)}&rows=cs.${encodeURIComponent(JSON.stringify([{ g }]))}&limit=1`)).length) return false;
  return true;
}

// ---- automatic posting (auto.ts decides, this carries it out) -------------------------------------------------
export async function autoRow(): Promise<Auto & { state: any }> {
  return (await db<any[]>("pact_tally_auto?id=eq.1&select=*").catch(() => []))[0] || { enabled: false, since: "2999-12-31", edu: true, state: {} };
}
const SYS = "Automatic posting";
/**
 * One round, asked for by the Windows connector every minute. One at a time (claim), short, and safe to stop at any point:
 * the job row is unique per invoice and company, only approved -> queued makes a command, and the PC looks in Tally before and after it sends.
 */
export async function runAuto(): Promise<string> {
  const a = await rpc<any>("pact_tally_auto_claim", {}); if (!a) return "";
  const st = a.state || {}, now = Date.now(), ago = (t?: string) => now - (Date.parse(t || "") || 0); let say = "", keep: any = st;
  try {
    const l = await link(), d = destOf(l), stop = writeStop(l), test = /\btest\b/i.test(l.cfg?.company_name || ""), fresh = await catchUp(a.since, test), cg = l.cfg?.company_guid || "";   // PACT's messages are kept up to date also while Tally is not ready
    if (cg) { try { await newParties(cg, test); await newCosts(); if (ago(st.full) >= 10 * 60000) await remap(cg); } catch (e) { console.error("pact-tally auto-match", (e as Error).message); } }   // new parties now; everything unresolved again every ten minutes
    const mapAt = (await db<any[]>("pact_tally_feed?id=eq.mapping&select=at"))[0]?.at || "";
    if (!d || stop) { say = stop || "Tally is not ready."; return say; }
    if (!isDemo(d.name)) { say = "Automatic posting is allowed only for a demo company."; return say; }
    const queue = async (op: string, params: object) => { const open = await db<any[]>(`pact_tally_commands?select=id&op=eq.${op}&status=in.(queued,running)&limit=1`); if (!open.length) await db("pact_tally_commands", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([{ op, params, asked_by: SYS }]) }); };
    // an unclear result: only look in Tally, never send again
    for (const j of await db<any[]>(`pact_tally_jobs?select=id&status=eq.unknown&dest_company_guid=eq.${encodeURIComponent(d.guid)}&updated_at=lt.${new Date(now - 5 * 60000).toISOString()}&limit=5`)) await rpc("pact_tally_reconcile", { p_job: j.id, p_actor: SYS, p_params: {} });
    // one that a person must look at: seen again every hour, so it turns green by itself after the correction in Tally
    for (const j of await db<any[]>(`pact_tally_jobs?select=id&status=eq.review&dest_company_guid=eq.${encodeURIComponent(d.guid)}&updated_at=lt.${new Date(now - 3600000).toISOString()}&limit=5`)) await rpc("pact_tally_reconcile", { p_job: j.id, p_actor: SYS, p_params: {} });
    const hist = historyFrom(a, l.cfg?.company_name), hy = hist ? await runHistory(a, hist, l, d, `AUTO (switched on by ${a.changed_by || "the owner"})`, stop, queue).catch((e) => { console.error("pact-tally history", (e as Error).message); return ""; }) : "";
    // nothing new from PACT and nothing waiting: the full check every 10 minutes is enough
    if (!fresh.changed && !fresh.more && !st.again && st.mapAt === mapAt && ago(st.full) < 10 * 60000) return hy;
    const to = new Date(now + 35 * 86400000).toISOString().slice(0, 10), list = await openDocs(a.since, to, test);
    if (!list.length) { keep = { ...st, mapAt, full: new Date(now).toISOString(), again: fresh.more }; say = `No document dated ${a.since} or later yet.`; return say; }
    const days = list.map((x) => x.date).filter(Boolean).sort(), from = days[0], end = days[days.length - 1];
    const by = `AUTO (switched on by ${a.changed_by || "the owner"})`, ctx = await context(l, by, { from, to: end }), js = await jobs(l, list.map((x) => x.documentId)), told: Record<string, string> = { ...(st.told || {}) };
    let sent = 0, green = 0, again = fresh.more, reread = false; const relist = new Set<string>(); let names = false; const problems: string[] = [];
    for (const inv of list) {
      const e = evaluate(inv, ctx), j = js.get(inv.documentId), n = next(inv, e, j, a, ctx.posted, stop, now);
      if (n.green) { green++; delete told[inv.documentId]; continue; }
      if (n.wait) again = true; if (n.wait === "list" && inv.branch !== "TEST") relist.add(inv.register);
      if (n.recheck && j?.status === "verified" && e.proposal && !core.voucherProblems(e.proposal).length) { await rpc("pact_tally_recheck", { p_job: j.id, p_actor: SYS, p_voucher: e.proposal }); again = true; }   // compares only, never posts
      if (j?.status === "verified" && ago(l.vouchersAt || "") > 10 * 60000) reread = true;
      if (e.issues.some((x) => x.code === "existing" && x.message.startsWith("Tally has not been checked"))) { reread = true; again = true; }
      if (e.issues.some((x) => ["party", "item", "ledger", "masters", "choice"].includes(x.code) || (x.code === "tax" && /Tally item/.test(x.message)))) names = true;
      const why = n.why.join(" | ").slice(0, 900);
      if (!n.go) { if (told[inv.documentId] !== why) { told[inv.documentId] = why; await audit(SYS, "checked, not posted", { document_id: inv.documentId, dest_company: d.name, error: why }); } continue; }
      if (!l.vouchersAt || ago(l.vouchersAt) > 5 * 60000) { reread = true; again = true; continue; }     // look at Tally just before posting
      if (sent >= 5) { again = true; continue; }
      let id = j?.status === "approved" && j.fingerprint === e.fingerprint ? j.id : "";
      if (!id) {
        const r = await rpc("pact_tally_approve", { p: { source_company: inv.company, branch: inv.branch, financial_year: inv.financialYear, register: inv.register, document_id: inv.documentId, dest_company_guid: d.guid, dest_company: d.name, invoice_date: inv.date, party: e.voucher!.party, total: e.total, fingerprint: e.fingerprint, voucher: e.voucher, actor: by } });
        if (!r.ok) continue; id = r.job.id;
      }
      try { await submitJob(id, by, l); sent++; again = true; delete told[inv.documentId]; } catch (x) { again = true; problems.push(`${inv.documentId}: ${x instanceof Fail ? x.message : "not sent"}`); if (!(x instanceof Fail)) throw x; }
    }
    if (reread) await queue("vouchers", readWindow({ from: plus(from, -15), to: plus(end, 15) }, l.vouchers?.companyGuid === d.guid ? l.vouchers : null, hist ? 400 : 75));
    if (names && ago(l.mastersAt || "") > 30 * 60000) await queue("masters", {});                      // a new ledger or item in Tally is found by itself
    for (const r of relist) { const p = await pullState(r); if (!p || Date.now() - Date.parse(p.at) > 10 * 60000) await pull(r); }
    keep = { mapAt, full: new Date(now).toISOString(), again, told: Object.fromEntries(Object.entries(told).slice(-300)) };
    say = `${list.length} document(s) since ${a.since}: ${green} in Tally, ${sent} sent now, ${list.length - green - sent} pending.${problems.length ? " " + problems.join(" ") : ""}`;
    return say;
  } catch (x) { say = "Problem: " + (x instanceof Fail ? x.message : "server error") + " It is tried again in a minute."; console.error("pact-tally auto", x instanceof Error ? x.message : x); return say; }
  finally { await db("pact_tally_auto?id=eq.1", { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ lease_until: null, last_run: new Date().toISOString(), ...(say ? { last_result: say.slice(0, 500) } : {}), state: keep }) }).catch(() => undefined); }
}
/** The simple table of the page: two statuses only, the reasons are in View. */
export type Row = { id: string; type: string; date: string; party: string; gstin: string; total: number | null; green: boolean; led?: string; review?: Review; push?: { state: string; why: string[]; at: string | null; voucher: string | null; error: string | null; /** the kind of voucher in Tally now, and what Accounts has to verify in an Optional one */ kind?: "optional" | "regular"; verify?: string[] }; manual?: ManualInfo };
/** The Ledger Mapping of the parties in a list, once each. Outlets come from PACT's outward report as "Noida" and from its feed as "Nutriobox (Noida)". */
export type LedView = { key: string; name: string; code: string; gstin: string; status: MapRow["status"]; confirmed: boolean; ledger: string; ledgerGstin: string; how: string; reason: string; hint: string; hintGstin: string; evidence: string[] };
const outletKey = (n: string) => n.toLowerCase().replace(/^nutriobox/, "").replace(/[^a-z0-9]/g, "");
function ledgerBook(parties: Map<string, MapRow>, solo: ((i: Invoice) => MapRow | null) | null, L: Ledger[]) {
  const out: Record<string, LedView> = {}, gst = new Map(L.map((l) => [l.name, l.gstin || ""])), outlets = new Map<string, MapRow>(); for (const p of parties.values()) if (p.kinds.includes("outlet")) outlets.set(outletKey(p.name), p);
  const add = (p: MapRow | null | undefined) => { if (!p) return undefined; out[p.key] ||= { key: p.key, name: p.name, code: p.key === nameKey(p.name) ? "" : p.key.slice(6), gstin: p.gstin, status: p.status, confirmed: p.confirmed, ledger: p.ledger, ledgerGstin: p.ledger_gstin, how: p.how, reason: p.reason, hint: p.hint, hintGstin: gst.get(p.hint) || "", evidence: p.evidence || [] }; return p.key; };
  return { out, sale: (i: Invoice) => add(parties.get(partyKey(i)) || parties.get(nameKey(i.party.name)) || solo?.(i)), name: (n: string) => add(parties.get(nameKey(n))), outlet: (n: string) => add(parties.get(nameKey(n)) || outlets.get(outletKey(n))) };
}
const pushOf = (n: Next, j: Job | undefined, e: Eval): Row["push"] => ({ state: n.green ? "updated" : j && ["queued", "posting"].includes(j.status) ? "sending" : j && ["failed", "unknown", "review"].includes(j.status) ? "problem" : "pending", why: n.green ? [] : n.why,
  at: j && (j.status === "verified" || j.tally_master_id) ? j.updated_at : null, voucher: j?.tally_voucher_no || e.inTally?.number || null, error: !n.green && j && ["failed", "unknown", "review"].includes(j.status) ? j.error : null });
const newestFirst = (a: Row, b: Row) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id, "en", { numeric: true });
export async function records(reg: "sales" | "outward", from: string, to: string, l: Link) {
  const [a, posted, parties] = await Promise.all([autoRow(), postedList(), partyMap(l.cfg?.company_guid || undefined)]), M: Ledger[] = l.masters?.companyGuid === l.cfg?.company_guid ? l.masters?.ledgers || [] : [];
  if (reg === "outward") {
    const [r, read] = await Promise.all([fetchOutward(from, to, true), lastPull("outward")]);
    const cur = a.since <= to ? (await current(await records1(`register=eq.outward&doc_date=gte.${from > a.since ? from : a.since}&doc_date=lte.${to}`))).filter((x) => x.branch !== "TEST") : [], ctx = cur.length ? await context(l, "", { from, to }) : null, js = await jobs(l, cur.map((x) => x.documentId)), stop = writeStop(l);
    const B = ledgerBook(parties, null, M), old = (d: string): string => (d < a.since ? outOld(a.since) : "PACT's newest message about it is still being read. It is checked again in a minute, while the Tally PC is on.");
    const done = new Map(cur.map((i) => { const e = evaluate(i, ctx!), n = next(i, e, js.get(i.documentId), a, null, stop); return [i.documentId, { total: e.voucher?.voucherType && !e.issues.some((x) => x.code === "tax") ? e.total : null, green: n.green, led: B.sale(i), review: review(e), push: pushOf(n, js.get(i.documentId), e) }]; }));
    const hf = historyFrom(a, l.cfg?.company_name), past = hf && from < a.since ? await histRows(from, to < a.since ? to : a.since) : null, pj = new Map<string, Job>(), dg = lastDest(l)?.guid;
    if (past && dg) for (let off = 0; ; off += 1000) { const p = await db<Job[]>(`pact_tally_jobs?${JOB}&dest_company_guid=eq.${encodeURIComponent(dg)}&register=eq.outward&invoice_date=lt.${a.since}&order=id.asc&limit=1000&offset=${off}`); for (const j of p) pj.set(j.document_id, j); if (p.length < 1000) break; }
    for (const h of past?.values() || []) if (h.checked_at && !done.has(h.document_id)) {   // green only after the voucher was read back from Tally
      const j = pj.get(h.document_id), newer = !!j && Date.parse(j.updated_at) > Date.parse(h.checked_at), green = newer ? j!.status === "verified" : h.status === "posted", why = green ? [] : newer ? [j!.error || "It is on its way to Tally. It turns green after it is read back."] : h.why;
      done.set(h.document_id, { total: h.total === null ? null : Number(h.total), green, led: B.outlet(h.party), review: green || h.status === "ready" ? { status: "ok", issues: [] } : { status: "review", issues: why }, push: { ...pushOf({ go: false, green, why }, j, { inTally: null } as unknown as Eval), why } });
    }
    const rows: Row[] = [...r.rep.docs, ...r.newer].map((x) => ({ id: x.id, type: "Stock Outward", date: x.date, party: x.party, gstin: "", total: null, green: false, led: B.outlet(x.party), review: { status: "review", issues: ["Not checked. " + old(x.date)] }, push: { state: "pending", why: [old(x.date)], at: null, voucher: null, error: null }, ...done.get(x.id) }));
    await manualRows(rows, "outward", l); rows.sort(newestFirst);
    return { rows, ledgers: B.out, readAt: read || r.rep.last, sentAt: r.last, mark: await mark(dg), auto: pub(a) };
  }
  const [list, ctx, old] = await Promise.all([fetchInvoices(from, to), context(l, "", { from, to }), fetchPast(from, to)]), js = await jobs(l, list.map((x) => x.documentId)), has = new Set(list.map((x) => x.documentId)), stop = writeStop(l);
  const B = ledgerBook(parties, ctx.parties?.size ? (i) => soloMatch(i, ctx) : null, M);
  const sa = { ...a, since: historyFrom(a, l.cfg?.company_name) || a.since }, rows: Row[] = list.map((i) => { const e = evaluate(i, ctx), n = next(i, e, js.get(i.documentId), sa, ctx.posted, stop); return { id: i.documentId, type: "Sales Invoice", date: i.date, party: i.party.name, gstin: i.party.gstin, total: e.total, green: n.green, led: B.sale(i), review: review(e), push: pushOf(n, js.get(i.documentId), e) }; });
  // older invoices that PACT's detailed report has with prices: checked and posted like the older dispatches
  const hs = historyFrom(a, l.cfg?.company_name) && old.length ? await histRows(from, to < a.since ? to : a.since, "sales") : new Map<string, Hist>(), hj = hs.size ? await jobs(l, old.map((x) => x.id).filter((x) => !has.has(x) && hs.has(x))) : new Map<string, Job>();
  for (const x of old) if (!has.has(x.id) && hs.get(x.id)?.checked_at) {
    const h = hs.get(x.id)!, j = hj.get(x.id), newer = !!j && Date.parse(j.updated_at) > Date.parse(h.checked_at!), green = newer ? j!.status === "verified" : h.status === "posted", why = green ? [] : newer ? [j!.error || "It is on its way to Tally. It turns green after it is read back."] : h.why; has.add(x.id);
    rows.push({ id: x.id, type: "Sales Invoice", date: x.date, party: x.party, gstin: "", total: h.total === null ? null : Number(h.total), green, led: B.name(x.party), review: green || h.status === "ready" ? { status: "ok", issues: [] } : { status: "review", issues: why }, push: { ...pushOf({ go: false, green, why }, j, { inTally: null } as unknown as Eval), why } });
  }
  for (const x of old) if (!has.has(x.id)) { const b = ctx.book?.get(x.id)?.in; rows.push({ id: x.id, type: "Sales Invoice", date: x.date, party: x.party, gstin: "", total: null, green: !!b, led: B.name(x.party), review: b ? { status: "ok", issues: [] } : { status: "review", issues: [OLD_WHY] }, push: { state: b ? "updated" : "pending", why: b ? [] : [OLD_WHY], at: null, voucher: b?.number || null, error: null } }); }
  for (const r of rows) { const j = js.get(r.id) || hj.get(r.id); if (r.green && r.push) { const k = voucherKind(r.id, "sales", j, l); r.push.kind = k; if (k === "optional" && j?.verify?.length) r.push.verify = j.verify; } }
  rows.sort(newestFirst);
  return { rows, ledgers: B.out, readAt: posted?.syncedAt || null, sentAt: (await feedPing().catch(() => ({ last: null }))).last, mark: await mark(lastDest(l)?.guid), auto: pub(a) };
}
export const pub = (a: Auto) => ({ enabled: a.enabled, since: a.since, edu: a.edu, by: a.changed_by || null, lastRun: a.last_run || null, lastResult: a.last_result || null });

// ---- ledger mapping (ledgerMap.ts decides, this reads and stores) ---------------------------------------------------
const at = (g: string) => `company_guid=eq.${encodeURIComponent(g)}`, REP = { Prefer: "return=minimal" };
export async function partyRows(guid: string): Promise<(MapRow & { synced_at: string })[]> {
  const out: any[] = []; for (let off = 0; ; off += 1000) { const p = await db<any[]>(`pact_tally_parties?${at(guid)}&order=key.asc&limit=1000&offset=${off}`); out.push(...p); if (p.length < 1000) return out; }
}
/** Every key PACT uses for a party -> its row. */
async function partyMap(guid?: string): Promise<Map<string, MapRow>> { const m = new Map<string, MapRow>(); if (guid) for (const r of await partyRows(guid)) for (const k of [...r.aliases, r.key]) m.set(k, r); return m; }
/** A party PACT sent after the last sync. A ledger that already belongs to someone is never given to it. */
function soloMatch(inv: Invoice, ctx: Ctx): MapRow | null {
  const p = joinParties([{ ...inv.party, kind: "customer" }])[0], rows = [...new Set(ctx.parties!.values())]; if (!p) return null;
  const r = decide([p], (ctx.masters?.ledgers || []) as Ledger[], ctx.settings)[0], o = r.status === "matched" && !r.confirmed && rows.find((x) => x.status !== "unmatched" && x.ledger === r.ledger);
  return o && !(r.outlet && o.outlet === r.outlet) ? { ...r, status: "review", ledger: "", reason: `Tally ledger "${r.ledger}" is already used for the PACT party "${o.name}".` } : r;
}
const partyIn = (p: any) => ({ code: String(p?.code ?? ""), name: String(p?.name ?? ""), gstin: String(p?.gstin ?? "") });
/** Everybody PACT knows: customers, vendors and outlets from its feed, older vendors and customers from its reports, PAN from its Stock Inward report. Reads only. */
async function pactParties(guid: string, test: boolean): Promise<{ raw: Parameters<typeof joinParties>[0]; notes: string[] }> {
  const notes: string[] = [], KIND: [RegExp, string][] = [[/SALE(S)?_(INVOICE|ORDER)/, "customer"], [/INWARD|GRN/, "vendor"], [/OUTWARD|OUTLET/, "outlet"]], seen = new Map<string, any>();
  const EV = ["FACTORY_SALE_INVOICE", "FACTORY_SALES_INVOICE", "FACTORY_SALES_ORDER", "STOCK_INWARD", "GRN_RETURN", "STOCK_OUTWARD_OUTLET", "OUTLET_STOCK_RECEIPT", "OUTLET_SALES_RETURN"];
  const top = (await feed<{ id: number }[]>("pact_events?select=id&order=id.desc&limit=1"))[0]?.id || 0, low0 = (await feed<{ id: number }[]>(`pact_events?select=id&event=in.(${EV.join(",")})&order=id.asc&limit=1`))[0]?.id || 0, lanes = 6, step = Math.ceil((top - low0 + 1) / lanes);
  const lane = async (k: number) => { const out: any[] = []; let from = low0 + k * step; const end = Math.min(top, from + step - 1); for (;;) { const p = await feed<any[]>(`pact_events?select=id,event,p:raw->party&event=in.(${EV.join(",")})&id=gte.${from}&id=lte.${end}&order=id.asc&limit=1000`); out.push(...p); if (p.length < 1000) return out; from = p[p.length - 1].id + 1; } };
  for (const x of (await Promise.all(Array.from({ length: lanes }, (_, k) => lane(k)))).flat()) { const p = partyIn(x.p), kind = KIND.find(([re]) => re.test(x.event))![1]; if (!p.name) continue; const k = JSON.stringify([p, kind]); seen.delete(k); seen.set(k, { ...p, kind }); }   // newest last
  const old: any[] = [], [vendors, posted] = await Promise.all([rpc<{ name: string; gstin: string }[]>("pact_tally_old_vendors", {}), postedList()]);
  for (const v of vendors) old.push({ ...v, kind: "vendor" }); for (const n of new Set([...(posted?.docs.values() || [])].map((x) => x.party.trim()))) if (n) old.push({ name: n, kind: "customer" });
  if (test) for (const t of await db<any[]>("pact_tally_samples?select=p:raw->party&order=id.asc")) old.push({ ...partyIn(t.p), kind: "test" });
  const raw = [...old, ...seen.values()];
  try { const d = new Date().toISOString().slice(0, 10), pan = await pans(plus(d, -60), d); for (const r of raw) { const x = pan.get(String(r.gstin || "").toUpperCase()); if (x) r.pan = x; } } catch { notes.push("PACT's PAN report did not answer; the PAN inside the GSTIN was used."); }
  return { raw, notes };
}
async function pans(from: string, to: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of await Promise.all(months(from, to).map(([a, b]) => reportText("StockInwardAPI", a, b)))) for (const m of part.matchAll(/"PANno"\s*:\s*"([^"]*)"\s*,\s*"GSTNo"\s*:\s*"([^"]*)"/g)) if (/^[A-Z]{5}\d{4}[A-Z]$/i.test(m[1].trim()) && m[2].trim()) out.set(m[2].trim().toUpperCase(), m[1].trim().toUpperCase());
  return out;
}
/** Decide again and store. One at a time for the company: a sync, a new party and a person's choice never write over each other. */
async function storeMap(guid: string, parties: Party[] | null, ledgers: Ledger[], synced: string | null): Promise<MapRow[]> {
  const mine = crypto.randomUUID(); for (let i = 0; !(await rpc<boolean>("pact_tally_map_lock", { p_guid: guid, p_by: mine })); i++) { if (i > 25) throw new Fail(409, "The mapping is being updated just now. Try again in a minute."); await new Promise((k) => setTimeout(k, 600)); }
  try { return await writeMap(guid, parties || (await partyRows(guid)).map(({ key, name, gstin, pan, kinds, aliases }) => ({ key, name, gstin, pan, kinds, aliases })), ledgers, synced); }
  finally { await rpc("pact_tally_map_unlock", { p_guid: guid, p_by: mine }).catch(() => undefined); }
}
/** The rows are replaced only after the new ones are complete. */
async function writeMap(guid: string, parties: Party[], ledgers: Ledger[], synced: string | null): Promise<MapRow[]> {
  const [S, old] = await Promise.all([settings(guid), partyRows(guid)]), prev = new Map(old.map((r) => [r.key, r])), rows = decide(parties, ledgers, S, prev), run = crypto.randomUUID();
  if (!rows.length) throw new Fail(502, "PACT sent no parties.");
  const face = (r: MapRow) => JSON.stringify([r.key, r.name, r.gstin, r.pan, r.kinds, r.aliases, r.status, r.confirmed, r.ledger, r.ledger_guid, r.ledger_gstin, r.how, r.reason, r.hint, r.outlet, r.evidence]), learn = rows.some((r) => r.confirmed && r.status === "matched" && !S[[r.key, ...r.aliases].find((x) => S[x]?.tally)!]?.seen);
  if (!synced && !learn && rows.length === old.length && rows.every((r) => { const o = prev.get(r.key); return o && face(o) === face(r); })) return rows;   // nothing new: nothing is written
  const put = rows.map((r) => ({ ...r, company_guid: guid, run, synced_at: synced || prev.get(r.key)?.synced_at || new Date().toISOString() }));
  // rows that let go of a ledger first, so the one-ledger rule of the table never stops a correct exchange
  put.sort((a, b) => Number(a.status === "matched") - Number(b.status === "matched")); const n = put.filter((r) => r.status !== "matched").length, moved = put.filter((r) => r.status === "matched" && prev.get(r.key)?.status === "matched" && prev.get(r.key)!.ledger_guid !== r.ledger_guid);
  const save = (l: any[]) => (l.length ? db("pact_tally_parties?on_conflict=company_guid,key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(l) }) : null);
  const now = new Set(rows.map((r) => r.key)); for (const o of old) if (!now.has(o.key) && o.ledger_guid) await db(`pact_tally_parties?${at(guid)}&key=eq.${encodeURIComponent(o.key)}`, { method: "PATCH", headers: REP, body: JSON.stringify({ status: "review", ledger_guid: "" }) });   // now part of another row
  await save(put.slice(0, n)); await save(moved.map((r) => ({ ...r, status: "review", ledger_guid: "" }))); for (let i = n; i < put.length; i += 500) await save(put.slice(i, i + 500));
  await db(`pact_tally_parties?${at(guid)}&run=neq.${run}`, { method: "DELETE", headers: REP });
  // a confirmed link learns the ledger's id, and follows a rename by that id
  for (const r of rows) if (r.confirmed && r.status === "matched") { const k = [r.key, ...r.aliases].find((x) => S[x]?.tally)!, c = S[k]; if (r.ledger_guid.startsWith("name:") || (c.guid === r.ledger_guid && c.tally === r.ledger && c.seen)) continue;
    await db(`pact_tally_settings?dest_${at(guid)}&key=eq.${encodeURIComponent(k)}`, { method: "PATCH", headers: REP, body: JSON.stringify({ value: { ...c, tally: r.ledger, guid: r.ledger_guid, seen: c.seen || { name: r.name, gstin: r.gstin, ledgerGstin: r.ledger_gstin }, ...(c.tally !== r.ledger ? { was: [...(c.was || []), c.tally].slice(-5) } : {}) } }) });
    if (c.tally !== r.ledger) await audit("Ledger sync", "ledger renamed in Tally", { detail: { key: k, from: c.tally, to: r.ledger } }); }
  // solved, lost or changed: the open invoices are checked again in the next round (runAuto), and the history says what happened
  const turned = rows.filter((r) => { const o = prev.get(r.key); return (o?.status === "matched" ? o.ledger_guid : "") !== (r.status === "matched" ? r.ledger_guid : ""); });
  if (turned.length) { await db("pact_tally_feed?id=eq.mapping", { method: "PATCH", headers: REP, body: JSON.stringify({ at: new Date().toISOString() }) });
    for (const r of turned.slice(0, 40)) await audit("Auto-match", r.status === "matched" ? (r.confirmed ? "ledger mapping confirmed" : "ledger matched by itself") : "ledger mapping needs a person", { detail: { key: r.key, party: r.name, ledger: r.ledger || r.hint, how: r.how, reason: r.reason } }); }
  return rows;
}
const count = (rows: MapRow[], L: Ledger[]) => ({ ledgers: L.filter((l) => l.party).length, all: L.length, parties: rows.length, matched: rows.filter((r) => r.status === "matched").length, review: rows.filter((r) => r.status === "review").length, unmatched: rows.filter((r) => r.status === "unmatched").length });
/** The 5-minute look, also when no page is open. It counts as a good reading; only a change is stored and matched again. Tally is only read. */
async function ledgersLook(r: any) {
  const g = (await config()).company_guid; if (!g || r.error || r.companyGuid !== g || !Array.isArray(r.ledgers)) return; const L = oneEach(r.ledgers as Ledger[]); if (!L.length || L.some((l) => !l.name || !l.guid)) return;
  const had = (await db<any[]>(`pact_tally_ledger_base?${at(g)}&select=ledgers`))[0]?.ledgers as Ledger[] | undefined, now = new Date().toISOString(); if (!had) return reconnected(g);   // never read before: a whole synchronisation
  if (ledgersSame(had, L)) { await db(`pact_tally_ledger_base?${at(g)}`, { method: "PATCH", headers: REP, body: JSON.stringify({ read_at: now }) }); return; }
  await keepLedgers(g, L); await storeMap(g, null, L, null); await db(`pact_tally_ledger_base?${at(g)}`, { method: "PATCH", headers: REP, body: JSON.stringify({ ledgers: L, read_at: now, ...changeNote(had, L, now) }) });
  const ch = { ...ledgerChanges(had, L), updated: ledgerUpdates(had, L) }; if (ch.added.length + ch.renamed.length + ch.gone.length + ch.updated.length) await audit("Change check", "ledgers changed in Tally", { detail: ch });
}
/** What was different in Tally the last time something was. Nothing new keeps the old note. */
const changeNote = (had: Ledger[] | null, L: Ledger[], now: string) => { const c = ledgerChanges(had, L), updated = ledgerUpdates(had, L).slice(0, 50); return c.added.length + c.renamed.length + c.gone.length + updated.length ? { changes: { at: now, added: c.added.slice(0, 50), renamed: c.renamed.slice(0, 50), gone: c.gone.slice(0, 50), updated } } : {}; };
/** The same ledgers for the checks of the invoices. */
async function keepLedgers(g: string, L: Ledger[]) { const con = (await db<any[]>(`pact_tally_connector?id=eq.${CONNECTOR}&select=masters`))[0]; if (con?.masters?.companyGuid === g) await db(`pact_tally_connector?id=eq.${CONNECTOR}`, { method: "PATCH", headers: REP, body: JSON.stringify({ masters: { ...con.masters, ledgers: L } }) }); }
/** The ledgers of a synchronisation have arrived. A problem keeps every mapping as it is and the run is tried again by itself. */
export async function ledgersArrived(command: string, r: any) {
  const run = (await db<any[]>(`pact_tally_ledger_syncs?command_id=eq.${command}&status=eq.running&select=*`))[0]; if (!run) return ledgersLook(r);
  const patch = (o: object) => db(`pact_tally_ledger_syncs?id=eq.${run.id}&status=eq.running`, { method: "PATCH", headers: REP, body: JSON.stringify(o) });
  try {
    if (r.error || !Array.isArray(r.ledgers)) throw new Fail(502, String(r.message || "Tally sent no ledgers."));
    const cfg = await config(); if (r.companyGuid !== run.company_guid || r.companyGuid !== cfg.company_guid) throw new Fail(409, "Another Tally company answered. Nothing was changed.");
    const L = oneEach(r.ledgers as Ledger[]); if (!L.length || L.some((l) => !l.name || !l.guid)) throw new Fail(502, "Tally's ledger list is not complete. Nothing was changed.");
    const g = run.company_guid as string, now = new Date().toISOString(), before = (await db<any[]>(`pact_tally_ledger_base?${at(g)}&select=ledgers`))[0]?.ledgers || null, { raw, notes } = await pactParties(g, /\btest\b/i.test(cfg.company_name || ""));
    const rows = await storeMap(g, joinParties(raw), L, now), ch = ledgerChanges(before, L);
    await keepLedgers(g, L);
    await db("pact_tally_ledger_base?on_conflict=company_guid", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ company_guid: g, ledgers: L, read_at: now, ...changeNote(before, L, now) }) });
    const counts = { ...count(rows, L), added: ch.added.slice(0, 50), renamed: ch.renamed.slice(0, 50), gone: ch.gone.slice(0, 50), notes };
    await patch({ status: "done", finished_at: new Date().toISOString(), error: null, counts }); await audit(run.asked_by, "ledgers synchronised", { dest_company: cfg.company_name, detail: counts });
  } catch (e) {
    const why = e instanceof Fail ? e.message : "The mapping could not be refreshed on the server."; if (!(e instanceof Fail)) console.error("pact-tally ledgers", e instanceof Error ? e.message : e);
    await patch({ status: "waiting", error: why.slice(0, 500), next_try: new Date(Date.now() + Math.min(15, 2 ** Math.min(4, run.tries - 1)) * 60000).toISOString() });
  }
}
/** After an edit, or when Tally's ledgers were read for another reason: decide again with the parties already known. Not counted as a synchronisation. */
export async function remap(guid: string, ledgers?: Ledger[]) {
  const L = ledgers || (await db<any[]>(`pact_tally_ledger_base?${at(guid)}&select=ledgers`))[0]?.ledgers; if (!L?.length || L.some((l: Ledger) => !l.guid)) return;
  if (!(await db<any[]>(`pact_tally_parties?${at(guid)}&select=key&limit=1`)).length) return; await storeMap(guid, null, L, null);
}
/** Everybody PACT knows, read again and matched. */
export async function refreshParties(guid: string, test: boolean): Promise<number> {
  const L = (await db<any[]>(`pact_tally_ledger_base?${at(guid)}&select=ledgers`))[0]?.ledgers; if (!L?.length) throw new Fail(409, "Tally's ledgers have not been read yet."); return (await storeMap(guid, joinParties((await pactParties(guid, test)).raw), L, null)).length;
}
/** Parties that PACT's new messages bring, or that now come with another name or GSTIN, are matched at once and not only at the next sync. */
export async function newParties(guid: string, test: boolean): Promise<void> {
  const EV = "event=in.(FACTORY_SALE_INVOICE,FACTORY_SALES_INVOICE,FACTORY_SALES_ORDER,STOCK_INWARD,GRN_RETURN,STOCK_OUTWARD_OUTLET,OUTLET_STOCK_RECEIPT,OUTLET_SALES_RETURN)", from = Number((await db<any[]>("pact_tally_feed?id=eq.parties&select=last_id"))[0]?.last_id || 0);
  if (!from) { const top = (await feed<{ id: number }[]>("pact_events?select=id&order=id.desc&limit=1"))[0]?.id || 0; await db("pact_tally_feed?id=eq.parties", { method: "PATCH", headers: REP, body: JSON.stringify({ last_id: top }) }); return; }   // the last sync knows everybody until now
  const news = await feed<{ id: number; p: any }[]>(`pact_events?select=id,p:raw->party&${EV}&id=gt.${from}&order=id.asc&limit=1000`); if (!news.length) return;
  const known = await partyMap(guid), last = new Map<string, ReturnType<typeof partyIn>>(); for (const x of news) { const p = partyIn(x.p); if (p.name) last.set(p.code && p.code !== "-" ? "party:" + p.code : nameKey(p.name), p); }
  const same = (a: string, b: string) => a.replace(/[\s-]/g, "").toUpperCase() === b.replace(/[\s-]/g, "").toUpperCase();
  if (known.size && [...last].some(([k, p]) => { const r = known.get(k); return !r || (p.gstin && p.gstin !== "-" && !same(p.gstin, r.gstin)) || (k === r.key && nameKey(p.name) !== nameKey(r.name)); })) { const L = (await db<any[]>(`pact_tally_ledger_base?${at(guid)}&select=ledgers`))[0]?.ledgers; if (L?.length) await storeMap(guid, joinParties((await pactParties(guid, test)).raw), L, null); }
  await db("pact_tally_feed?id=eq.parties", { method: "PATCH", headers: REP, body: JSON.stringify({ last_id: news[news.length - 1].id, at: new Date().toISOString() }) });
}
/** The connector is back after a break: the ledgers may have changed meanwhile. Not more than one run in ten minutes, and never beside another one. */
export async function reconnected(guid: string) {
  const s = (await db<any[]>(`pact_tally_ledger_syncs?${at(guid)}&select=status,finished_at&order=asked_at.desc&limit=1`))[0]; if (s && (s.status !== "done" || Date.now() - Date.parse(s.finished_at) < 600000)) return;
  await db("pact_tally_ledger_syncs", { method: "POST", headers: REP, body: JSON.stringify({ company_guid: guid, kind: "automatic", asked_by: "Connector reconnected" }) }).catch(() => undefined);   // the open-run index refuses a second one
}
export const tick = (l: { guid: string; ok: boolean; message: string }) => rpc("pact_tally_ledger_tick", { p_guid: l.guid, p_ok: l.ok, p_error: l.message });
/** What the Ledger Mapping section shows. */
export async function ledgerView(l: Link) {
  const g = l.cfg?.company_guid; if (!g) throw new Fail(409, "No Tally company is set for this page.");
  const S = "pact_tally_ledger_syncs?" + at(g), [rows, last, open, base] = await Promise.all([partyRows(g), db<any[]>(`${S}&status=eq.done&order=finished_at.desc&limit=1`), db<any[]>(`${S}&status=neq.done&limit=1`), db<any[]>(`pact_tally_ledger_base?${at(g)}&select=ledgers,read_at,changes`)]);
  const L: Ledger[] = base[0]?.ledgers || [], of = new Map<string, string[]>(); for (const r of rows) if (r.status === "matched" && r.ledger_guid) of.set(r.ledger_guid, [...(of.get(r.ledger_guid) || []), r.name]);
  const o = open[0], down = l.status !== "connected" ? `${l.message} ${l.next || ""}`.trim() : !l.tally?.ok ? String(l.tally?.message || "Tally is not ready.") : l.tally.company.guid !== g ? "Another company is open in Tally." : "";
  const rank = { review: 0, unmatched: 1, matched: 2 } as Record<string, number>;
  return { company: l.cfg!.company_name, auto: { on: true, matched: rows.filter((r) => r.status === "matched" && !r.confirmed).length }, counts: count(rows, L), read: base[0]?.read_at || null, change: base[0]?.changes || null,
    ledgers: L.map((x) => ({ key: x.guid || x.name, id: x.id || "", name: x.name, gstin: x.gstin || "", pan: x.pan || "", group: (x.parent || "").replace(/[^\x20-\uFFFF]/g, "").trim(), main: x.main || "", state: x.state || "", reg: x.reg || "", addr: x.addr || [], pin: x.pin || "", terms: x.terms || "", party: !!x.party, pact: of.get(x.guid || "") || [] })).sort((a, b) => a.name.localeCompare(b.name)),
    last: last[0] ? { at: last[0].finished_at, kind: last[0].kind, added: last[0].counts?.added || [], renamed: last[0].counts?.renamed || [], gone: last[0].counts?.gone || [], notes: last[0].counts?.notes || [] } : null, next: nextRun(l.cfg!.ledger_sync_at || "04:00"), down,
    open: o ? { status: o.status, kind: o.kind, error: (o.status === "waiting" && (down || o.error)) || null, tries: o.tries, nextTry: o.next_try } : null, options: L.filter((x) => x.party).map((x) => ({ name: x.name, gstin: x.gstin || "" })).sort((a, b) => a.name.localeCompare(b.name)),
    rows: rows.map((r) => ({ key: r.key, code: r.key === nameKey(r.name) ? "" : r.key.slice(6), name: r.name, gstin: r.gstin, kinds: r.kinds, ledger: r.ledger, ledgerGstin: r.ledger_gstin, status: r.status, confirmed: r.confirmed, how: r.how, reason: r.reason, hint: r.hint, evidence: r.evidence || [], at: r.synced_at })).sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name)) };
}
/** A person links a party, or takes the link away again. */
export async function saveLink(guid: string, key: string, tally: string | null, by: string) {
  const [rows, base] = await Promise.all([partyRows(guid), db<any[]>(`pact_tally_ledger_base?${at(guid)}&select=ledgers`)]), p = rows.find((r) => r.key === key || r.aliases.includes(key)); if (!base[0]) throw new Fail(409, "Press Sync from Tally first."); if (!p) throw new Fail(404, "This PACT party is not in the mapping yet. Press Sync from Tally first.");
  const l = (base[0].ledgers as Ledger[]).find((x) => x.name === tally), S = await settings(guid), keys = [p.key, ...p.aliases].filter((k) => S[k]), was = keys.map((k) => S[k]?.tally)[0] || null;
  if (tally !== null) { const stop = linkStop(p, l, rows); if (stop) throw new Fail(409, stop); }
  for (const k of keys) if (tally === null || k !== p.key) await db(`pact_tally_settings?dest_${at(guid)}&key=eq.${encodeURIComponent(k)}`, { method: "DELETE", headers: REP });
  if (tally !== null) await db("pact_tally_settings?on_conflict=dest_company_guid,key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ dest_company_guid: guid, key: p.key, value: { tally, guid: l!.guid, seen: { name: p.name, gstin: p.gstin, ledgerGstin: l!.gstin || "" } }, updated_by: by, updated_at: new Date().toISOString() }) });
  await audit(by, tally === null ? "ledger mapping removed" : "ledger mapping changed", { detail: { party: p.name, key: p.key, from: was || p.ledger || null, to: tally } }); await remap(guid);
}
/** The mapped ledger of a document that is only looked at (Stock Outward). */
export async function ledgerFor(guid: string | undefined, party: { code: string; name: string }) { const m = await partyMap(guid), r = (party.code && m.get("party:" + party.code)) || m.get(nameKey(party.name)); return r ? { status: r.status, ledger: r.status === "matched" ? r.ledger : "", reason: r.reason } : null; }

// ---- "Edit & Approve": one pending document, corrected and approved by a person, as an Optional voucher (manual.ts) ---------------------------------
/** kind: what the voucher is in Tally now; "gone" = it was there and the newest reading of Tally does not have it. */
export type ManualInfo = { kind: "" | "optional" | "regular" | "gone"; by: string; at: string; reason: string };
type ManualRow = { doc: string; by: string; at: string; reason: string; last: boolean; command: string; status: string; error: string | null; updated: string; voucher: string | null; type: string | null; optional: boolean | null; date: string; changes?: unknown; overridden?: unknown; original?: unknown; edited?: unknown };
const manualList = (guid: string, reg: string, doc?: string) => rpc<ManualRow[]>("pact_tally_manual_list", { p_guid: guid, p_register: reg, p_doc: doc || null });
/** Optional or Regular, from the newest reading of Tally; before that reading, from the moment it was read back. */
function manualKind(m: ManualRow, reg: string, l: Link): { kind: ManualInfo["kind"]; number: string | null } {
  if (m.status !== "verified") return { kind: "", number: m.voucher };
  const V = l.vouchers, newer = !!l.vouchersAt && Date.parse(l.vouchersAt) > Date.parse(m.updated) + 60000 && V?.companyGuid === lastDest(l)?.guid && V.from <= m.date && V.to >= m.date;
  const v = newer ? (V.list as any[]).find((x) => !x.cancelled && ((x.tagDoc === m.doc && x.tagRegister === reg) || x.udfDoc === m.doc)) : null;
  return v ? { kind: v.optional ? "optional" : "regular", number: v.number || m.voucher } : { kind: newer ? "gone" : m.optional === false ? "regular" : "optional", number: m.voucher };
}
/** An automatic voucher: Optional or Regular, as the newest reading of Tally has it, else as it was sent and read back. */
function voucherKind(id: string, reg: string, j: Job | undefined, l: Link): "optional" | "regular" {
  const V = l.vouchers, v = V?.companyGuid === lastDest(l)?.guid && (!j || Date.parse(l.vouchersAt || "") > Date.parse(j.updated_at)) ? (V.list as any[]).find((x) => !x.cancelled && ((x.tagDoc === id && x.tagRegister === reg) || x.udfDoc === id)) : null;
  return v ? (v.optional ? "optional" : "regular") : j?.optional === "true" ? "optional" : "regular";
}
/** What people approved by hand, put over the list: green only when the voucher was read back from Tally. */
async function manualRows(rows: Row[], reg: "sales" | "outward", l: Link) {
  const d = l.cfg; if (!d?.company_guid || d.company_name !== MANUAL_COMPANY) return; const by = new Map((await manualList(d.company_guid, reg)).map((m) => [m.doc, m])); if (!by.size) return;
  for (const r of rows) {
    const m = by.get(r.id); if (!m) continue; const { kind, number } = manualKind(m, reg, l), green = m.status === "verified" && kind !== "gone", moving = ["queued", "posting"].includes(m.status);
    r.green = green; r.manual = { kind, by: m.by, at: m.at, reason: m.reason }; if (green) r.review = { status: "ok", issues: [] };
    r.push = { state: green ? "updated" : moving ? "sending" : "problem", why: green ? [] : moving ? ["It is on its way to Tally. It turns green after it is read back."] : kind === "gone" ? ["The manually approved voucher is not in Tally any more. Open Edit & Approve to send it again."] : r.push?.why || [], at: m.status === "verified" ? m.updated : null, voucher: number, error: green || moving || kind === "gone" ? null : m.error };
  }
}
/** '' = a manual approval may be sent now. Posting in test mode, into exactly this company, by a connector that knows optional vouchers. */
export function manualStop(l: Link): string {
  if (l.cfg?.company_name !== MANUAL_COMPANY || writeMode(l) !== "test") return `Edit & Approve works only for ${MANUAL_COMPANY}.`;
  const stop = writeStop(l); if (stop) return stop; if (destOf(l)?.name !== MANUAL_COMPANY) return "Another company is open in Tally.";
  return atLeast(l.tally?.version, MANUAL_FROM) ? "" : "The connector on the Tally PC is an older version. It must be updated first.";
}
/** One document as PACT has it, also when PACT never sent its prices. Only read. */
async function manualSource(id: string): Promise<{ inv: Invoice; note: string } | null> {
  const one = await fetchOne(id); if (one) return { inv: one, note: "" };
  if (id.startsWith("SOT-")) {
    const old = (await pastOutward([id])).get(id); if (old) return { inv: old, note: "" };
    const d = await fetchDoc("outward", id); return d ? { inv: { ...d.inv, register: "outward" }, note: "PACT sent only the products and quantities of this dispatch, no price." } : null;
  }
  const p = (await fetchPast("2000-01-01", "2999-12-31", id))[0]; if (!p) return null;
  return { inv: toInvoice({ voucher_no: id, received_at: "", token_ok: true, raw: { company: "", voucher_no: id, voucher_date: p.date, party: { name: p.party }, items: p.items.map((x) => ({ name: x.name })) } }), note: "PACT sent only the product names of this invoice. Quantity, UOM and price must be entered." };
}
async function manualOpen(id: string, l: Link, by: string) {
  const src = await manualSource(id); if (!src) throw new Fail(404, "PACT has not sent the items of this document."); const g = l.cfg?.company_guid, reg = src.inv.register;
  if (!g || l.cfg?.company_name !== MANUAL_COMPANY) throw new Fail(409, `Edit & Approve works only for ${MANUAL_COMPANY}.`);
  const ctx = await context(l, by, { from: src.inv.date, to: src.inv.date }), { inv: filled } = fillCosts(src.inv, ctx.recover), e = evaluate(src.inv, ctx), [hist, js, au] = await Promise.all([manualList(g, reg, id), jobs(l, [id]), autoRow()]), j = js.get(id), last = hist.find((x) => x.last);
  const original = formOf(src.inv, e, e.S, ctx.masters), start = formOf(filled, e, e.S, ctx.masters), gone = !!last && manualKind(last, reg, l).kind === "gone";
  // one voucher per document: whatever is in Tally or on its way is never sent a second time
  const block = gone ? "" : j?.status === "verified" ? `It is already in Tally as voucher ${j.tally_voucher_no || "-"}.` : j && ["queued", "posting"].includes(j.status) ? "It is on its way to Tally." : j && ["unknown", "review"].includes(j.status) ? `A voucher of this document was already sent. ${j.error || ""} Correct it in Tally; a second one is not made.`
    : e.inTally ? `It is already in Tally as ${e.inTally.type} ${e.inTally.number}${e.inTally.optional ? " (Optional)" : ""}.` : e.issues.find((x) => x.code === "existing" && !x.message.startsWith("Tally has not been checked"))?.message || "";
  return { ...src, filled, ctx, e, hist, job: j, edu: au.edu, original, start, gone, block, hash: sha(JSON.stringify([src.inv.content || contentText0(src.inv), start])) };
}
const contentText0 = (i: Invoice) => JSON.stringify([i.date, i.party, i.lines.map((x) => [x.code, x.name, x.unit, x.qty, x.amount])]);
const face1 = (h: ManualRow[], reg: string, l: Link) => h.map((x) => ({ ...x, kind: x.last ? manualKind(x, reg, l).kind : x.status === "verified" ? "earlier" : "" }));
/** What the Edit & Approve window shows. */
export async function manualView(id: string, l: Link, by: string) {
  const o = await manualOpen(id, l, by), M = o.ctx.masters, c = o.inv.party;
  return { id, register: o.inv.register, type: REGISTERS[o.inv.register].one, company: MANUAL_COMPANY, party: c, note: o.note, original: o.original, start: o.start, hash: o.hash, edu: o.edu, block: o.block, stop: manualStop(l), why: [...new Set(o.e.issues.map((x) => x.message))], checked: makeVoucher(o.filled, o.start, { masters: M, settings: o.e.S, edu: o.edu, approver: by }),
    ledgers: (M?.ledgers || []).map((x) => ({ name: x.name, gstin: x.gstin || "" })), items: (M?.items || []).map((x) => ({ name: x.name, unit: x.unit, gst: x.gst ?? null })), units: M?.units || [], history: face1(o.hist, o.inv.register, l) };
}
export async function manualHistory(id: string, l: Link) { const g = l.cfg?.company_guid, reg = id.startsWith("SOT-") ? "outward" : "sales"; return g ? face1(await manualList(g, reg, id), reg, l) : []; }
/** Check only, or approve and send. The document is read from PACT again; what the browser says PACT had is never used. */
export async function manualPush(id: string, b: { form?: unknown; hash?: unknown; reason?: unknown; company?: unknown }, l: Link, by: string, send: boolean) {
  const f = readForm(b.form); if (!f) throw new Fail(400, "The form is not complete."); const o = await manualOpen(id, l, by), made = makeVoucher(o.filled, f, { masters: o.ctx.masters, settings: o.e.S, edu: o.edu, approver: by }), changes = changesOf(o.original, f);
  const out = { errors: made.errors, warnings: made.warnings, total: made.total, changes, newItems: made.voucher?.newItems || [] }; if (!send) return { ...out, sent: false };
  const stop = manualStop(l); if (stop) throw new Fail(409, stop); if (o.block) throw new Fail(409, o.block); if (b.company !== MANUAL_COMPANY) throw new Fail(400, "Confirm the destination company first.");
  if (b.hash !== o.hash) throw new Fail(409, "PACT or the Tally lists changed since you opened this window. Close it and open it again."); const reason = String(b.reason || "").replace(/\s+/g, " ").trim().slice(0, 1000); if (reason.length < 5) throw new Fail(400, "Write the reason for the manual approval.");
  if (!made.voucher) return { ...out, sent: false }; const bad = core.voucherProblems(made.voucher); if (bad.length) throw new Fail(400, bad.join(" "));
  const d = destOf(l)!, v = made.voucher, twin = (o.ctx.vouchers || []).find((x) => !x.cancelled && !x.tagDoc && !x.udfDoc && x.party.toLowerCase() === v.party.toLowerCase() && x.date === v.date && Math.abs(x.amount - v.total) < 1); if (twin) throw new Fail(409, `May be a duplicate: Tally has ${twin.type} ${twin.number} for the same party, date and amount.`);
  const old = (await db<any[]>(`pact_tally_jobs?select=source_company,branch,financial_year&dest_company_guid=eq.${encodeURIComponent(d.guid)}&register=eq.${o.inv.register}&document_id=eq.${encodeURIComponent(id)}&limit=1`))[0];
  const r = await rpc("pact_tally_manual_push", { p: { source_company: old?.source_company ?? o.inv.company, branch: old?.branch ?? o.inv.branch, financial_year: old?.financial_year ?? o.inv.financialYear, register: o.inv.register, document_id: id, dest_company_guid: d.guid, dest_company: d.name, invoice_date: v.date, party: v.party, total: v.total,
    fingerprint: sha(JSON.stringify(v)), voucher: v, actor: by, reason, gone: o.gone, original: { ...o.original, total: o.inv.total, party: o.inv.party }, edited: { ...f, total: v.total }, changes, overridden: [...new Set(o.e.issues.map((x) => x.message))] } });
  if (!r.ok) throw new Fail(409, r.job?.status === "verified" ? "It is already in Tally." : "It is already on its way to Tally."); return { ...out, sent: true };
}
