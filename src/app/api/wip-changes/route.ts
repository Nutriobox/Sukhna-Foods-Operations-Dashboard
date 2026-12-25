/**
 * "Has anything changed?" for the WIP / FG / Secondary Packing page (owner 2026-12-25: automatic sync within
 * 15 seconds, no manual refresh, no extra server load).
 *
 *   GET -> { ok, v: { wip, fg, sp, pact }, at }
 *
 * v.* = when that part last changed (newest challan entered, newest queue status change, newest PACT read).
 * The page asks every 5 seconds and reloads its lists only when a stamp it shows has changed. The answer is
 * shared for 2 seconds (one database read however many screens are open). Read-only for the page data: the only
 * thing it may write is ONE request for a PACT report read right after the FG robot posted a challan (the same
 * request the "Sync from PACT" button makes, with its 2-minute limit), so Secondary Packing gets the FG receipt
 * and its lot soon. Nothing here touches PACT, a challan, a queue row or a print job.
 */
import { needPactRead, needRegularRead, newest, type Stamps, type SyncReq } from "@/lib/auto-sync";
import { ENTRIES, FG_QUEUE, QUEUE, SERVICE_KEY, SP_QUEUE, SUPABASE_URL, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";

const SHARE_MS = 2000;
let cache: { at: number; body: string } | null = null;
let running: Promise<string> | null = null;

const out = (body: string, status = 200) => new Response(body, { status, headers: {
  "content-type": "application/json", "cache-control": "public, max-age=0, s-maxage=2" } });

async function one<T>(path: string): Promise<T | null> {
  const r = await sb(path, { cache: "no-store" });
  if (!r.ok) return null;
  return ((await r.json()) as T[])[0] || null;
}
const top = async (table: string, col: string, filter = "") =>
  ((await one<Record<string, string>>(`${table}?select=${col}${filter}&order=${col}.desc.nullslast&limit=1`)) || {})[col] || "";

async function build(): Promise<string> {
  const [wq, fq, sq, we, fe, se, flow, fgrec, spsnap, req, fgPost] = await Promise.all([
    top(QUEUE, "updated_at"), top(FG_QUEUE, "updated_at"), top(SP_QUEUE, "updated_at"),
    top(ENTRIES, "created_at", "&kind=eq.wip"), top(ENTRIES, "created_at", "&kind=eq.fg"), top(ENTRIES, "created_at", "&kind=eq.sp"),
    top("pact_process_flow_cache", "synced_at"), top("pact_fg_receipts", "synced_at"), top("sp_packing_snapshots", "synced_at"),
    one<NonNullable<SyncReq>>("pact_sync_requests?select=status,requested_at,finished_at&order=id.desc&limit=1"),
    top(FG_QUEUE, "finished_at", "&status=eq.done&pact_doc=not.is.null"),
  ]);
  const v: Stamps = { wip: newest(wq, we), fg: newest(fq, fe), sp: newest(sq, se), pact: newest(flow, fgrec, spsnap) };
  let asked = false;
  const afterPost = needPactRead(fgPost, req, Date.now());
  if (afterPost || needRegularRead(req, Date.now())) {
    const r = await sb("pact_sync_requests", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([{ source: afterPost ? "auto-fg-post" : "auto" }]) });
    asked = r.ok;
  }
  return JSON.stringify({ ok: true, v, at: new Date().toISOString(), ...(asked ? { pact_read_asked: true } : {}) });
}

export async function GET() {
  if (!SUPABASE_URL || !SERVICE_KEY) return out(JSON.stringify({ ok: false, error: "not_connected" }));
  const now = Date.now();
  if (cache && now - cache.at < SHARE_MS) return out(cache.body);
  try {
    if (!running) running = build().finally(() => { running = null; });
    const body = await running;
    cache = { at: Date.now(), body };
    return out(body);
  } catch {
    return out(JSON.stringify({ ok: false, error: "unavailable" }));
  }
}
