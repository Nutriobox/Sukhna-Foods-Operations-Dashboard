/**
 * PACT to Tally, server side: reads PACT's stored sales invoice posts (read-only), the dashboard's own job tables, and who may do what.
 *
 * Env (Vercel, Preview / Production):
 *   AIFI_SUPABASE_URL, AIFI_SUPABASE_SERVICE_KEY   already set: the project PACT's webhook posts into (only read here)
 *   PACT_TALLY_CONNECTOR_TOKEN   secret shared with the Windows connector, 32+ characters
 *   PACT_TALLY_APPROVERS         optional: more emails that may approve (comma separated)
 *   PACT_TALLY_WRITE_MODE        "test" = one test voucher at a time into the TEST company below. Anything else = read-only.
 *   PACT_TALLY_TEST_COMPANY_GUID the only company a test voucher may go to
 * There is no setting that allows a live company.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readToolsCookie, verifyToolsSession } from "@/lib/tools-session";
import { check, fingerprintText, parseDate, toInvoice, type Checked, type Ctx, type Invoice, type Post, type Posted, type Settings } from "./validate";

const SB = () => ({ url: (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, ""), key: process.env.SUPABASE_SERVICE_KEY || "" });
const FEED = () => ({ url: (process.env.AIFI_SUPABASE_URL || "").replace(/\/$/, ""), key: process.env.AIFI_SUPABASE_SERVICE_KEY || "" });
export const feedReady = () => !!FEED().url && !!FEED().key;
export const HEARTBEAT_MS = 90_000;
export const CONNECTOR = "main";
export const COMPANY_STATE = "09"; // Uttar Pradesh: company GSTIN 09AANCA9064A1ZL, as in .env.local.example

export class Fail extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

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
/** Viewing = the existing dashboard email sign-in (dashboard_tool_emails). Approving = also an active "admin" in the existing production_people roles, or named in PACT_TALLY_APPROVERS. Read fresh each time. */
export async function who(req: Request): Promise<{ email: string; canApprove: boolean }> {
  const s = await verifyToolsSession(readToolsCookie(req.headers.get("cookie")));
  if (!s) throw new Fail(401, "Sign in to use this tool.");
  const e = encodeURIComponent(s.u);
  const mail = await db<{ is_active: boolean }[]>(`dashboard_tool_emails?select=is_active&email=eq.${e}`);
  if (!mail[0]?.is_active) throw new Fail(403, "This email is no longer allowed to open this tool.");
  const extra = (process.env.PACT_TALLY_APPROVERS || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  if (extra.includes(s.u)) return { email: s.u, canApprove: true };
  const p = await db<{ role: string; is_active: boolean }[]>(`production_people?select=role,is_active&email=eq.${e}`).catch(() => []);
  return { email: s.u, canApprove: !!p[0] && p[0].is_active && p[0].role === "admin" };
}
export function sameOrigin(req: Request) {
  const o = req.headers.get("origin"); if (!o) return;
  let h = ""; try { h = new URL(o).host; } catch { /* refused below */ }
  if (h !== (req.headers.get("x-forwarded-host") || req.headers.get("host"))) throw new Fail(403, "Refused: the request came from another site.");
}
export function connectorTokenOk(given: string | null): boolean | null {
  const t = process.env.PACT_TALLY_CONNECTOR_TOKEN || ""; if (t.length < 32) return null;
  const h = (x: string) => createHash("sha256").update(x).digest();
  return !!given && timingSafeEqual(h(given), h(t));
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
  const out: Invoice[] = [];
  for (let i = 0; i < pick.length; i += 5) {
    const part = pick.slice(i, i + 5), got = await feed<{ id: number; raw: any }[]>(`pact_events?select=id,raw&id=in.(${part.map((x) => x.best.id).join(",")})`);
    for (const { best, times } of part) { const r = got.find((x) => x.id === best.id); if (r) out.push(toInvoice({ ...best, raw: r.raw, times } as Post)); }
  }
  return out;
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
export async function fetchOne(id: string): Promise<Invoice | null> {
  const heads = await pages<Head>(`pact_events?${SEL}&${EVENTS}&voucher_no=eq.${encodeURIComponent(id)}&order=id.asc`);
  return (await newest(heads))[0] || null;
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

// ---- connector and Tally ---------------------------------------------------------------------------------
export type Link = { status: "connected" | "offline" | "not_configured"; message: string; next?: string; seenAt: string | null; tally: any; masters: any; mastersAt: string | null; vouchers: any; vouchersAt: string | null; tables: boolean };
export async function link(): Promise<Link> {
  const none = { seenAt: null, tally: null, masters: null, mastersAt: null, vouchers: null, vouchersAt: null };
  let row: any;
  try { row = (await db<any[]>(`pact_tally_connector?id=eq.${CONNECTOR}&select=*`))[0]; }
  catch (e) { return { status: "not_configured", message: (e as Error).message, next: "Run sql/pact_tally.sql once in the Supabase SQL editor of the dashboard project.", tables: false, ...none }; }
  if ((process.env.PACT_TALLY_CONNECTOR_TOKEN || "").length < 32) return { status: "not_configured", message: "The connector key is not set on the server.", next: "Set PACT_TALLY_CONNECTOR_TOKEN in Vercel, and the same value in config.json on the Tally PC.", tables: true, ...none };
  if (!row) return { status: "not_configured", message: "The Windows connector has never connected.", next: "On the Tally PC, fill in config.json and run start-connector.bat.", tables: true, ...none };
  const base = { seenAt: row.seen_at, tally: row.state, masters: row.masters, mastersAt: row.masters_at, vouchers: row.vouchers, vouchersAt: row.vouchers_at, tables: true };
  if (Date.now() - Date.parse(row.seen_at) > HEARTBEAT_MS) return { status: "offline", message: "The Windows connector is not answering.", next: "Switch on the Tally PC and run start-connector.bat.", ...base };
  return { status: "connected", message: "Connected", ...base };
}
export const destOf = (l: Link) => (l.status === "connected" && l.tally?.ok ? { name: String(l.tally.company.name), guid: String(l.tally.company.guid) } : null);
/** Company of the last good reading: settings and history stay visible while the PC is off (never used for posting). */
export const lastDest = (l: Link) => (l.tally?.ok ? { name: String(l.tally.company.name), guid: String(l.tally.company.guid) } : null);
export const writeMode = () => (process.env.PACT_TALLY_WRITE_MODE === "test" ? "test" : "off");
/** '' = a test voucher may be sent. */
export function writeStop(l: Link): string {
  if (writeMode() !== "test") return "Posting is switched off (dry run only).";
  if (l.status !== "connected") return `${l.message} ${l.next || ""}`.trim();
  if (!l.tally?.ok) return l.tally?.message || "Tally is not ready.";
  const d = destOf(l)!, g = process.env.PACT_TALLY_TEST_COMPANY_GUID || "";
  if (!g || d.guid !== g || !/\btest\b/i.test(d.name)) return "The open Tally company is not the configured TEST company. Posting is blocked.";
  if (l.tally.writeMode !== "test") return "Posting is switched off on the Tally PC (writeMode in config.json).";
  if (l.tally.otherImporter) return "The old PACT Import app is running on the Tally PC. Close it first.";
  return "";
}
export async function settings(guid: string | undefined): Promise<Settings> {
  if (!guid) return {};
  const rows = await db<{ key: string; value: any }[]>(`pact_tally_settings?dest_company_guid=eq.${encodeURIComponent(guid)}&select=key,value&limit=10000`).catch(() => []);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
export async function context(l: Link, approver = ""): Promise<Ctx> {
  const shown = lastDest(l), fits = (x: any) => (shown && x && x.companyGuid === shown.guid ? x : null), v = fits(l.vouchers);
  return { masters: fits(l.masters), settings: await settings(shown?.guid), vouchers: v?.list || null, vouchersFrom: v?.from, vouchersTo: v?.to, posted: await postedList(), dest: destOf(l), companyState: COMPANY_STATE, approver };
}
export const fingerprint = (inv: Invoice, c: Checked, dest: { guid: string } | null) => createHash("sha256").update(fingerprintText(inv, c, dest)).digest("hex");
export function evaluate(inv: Invoice, ctx: Ctx) { const c = check(inv, ctx); return { ...c, fingerprint: fingerprint(inv, c, ctx.dest) }; }
