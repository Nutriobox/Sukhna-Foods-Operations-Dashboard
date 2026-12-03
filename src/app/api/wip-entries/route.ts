/**
 * Challan WIP entries for the WIP page, stored in Supabase `wip_challan_entries`
 * (sql/wip_challan_entries.sql). It NEVER writes to PACT.
 *
 * Owner decision 2026-12-03: anyone who can open the WIP page may add entries
 * (no login), so the page works on factory computers/phones.
 *   GET  ?date=YYYY-MM-DD[&kind=fg]  -> { ok, source:"server", entries: { "jobKey|batch": [{qty, at}] } }
 *   POST { date, kind?, entries:[{ item_code, item_name, batch, challan_wip, at? }] }
 * kind = "wip" (default, WIP receipts page) or "fg" (FG receipts page).
 *        -> { ok, saved:true, count }  |  { ok:true, saved:false, source:"not_connected" }
 * POST only INSERTS validated rows (append-only); there is no edit or delete path.
 *
 * Batch locks (owner 2026-12-04; sql/pact_live_sync.sql, final, no unlock):
 *   - a batch is locked once a LATER batch of the same job has an entry (here or in PACT), or
 *   - someone pressed "Lock batch": POST { action:"lock", date, kind?, item_code, item_name, batch }
 *     -> { ok, locked:true }  (only for a batch that already has an entry)
 * GET also returns { locks: { "jobKey|batch": true } } (manual locks; the page works out the rest).
 * POST of entries for a locked batch is refused: 409 { ok:false, error:"locked", locked:["key|batch"] }.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const TABLE = "wip_challan_entries";
const LOCKS = "wip_batch_locks";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ENTRIES = 50;
const kindOf = (v: unknown) => (v === "fg" ? "fg" : "wip");

// Production dates the page can enter: the last 10 days up to tomorrow (IST-safe margin).
function dateAllowed(d: string): boolean {
  if (!DATE_RE.test(d)) return false;
  const t = Date.parse(d + "T00:00:00Z");
  if (!Number.isFinite(t)) return false;
  const now = Date.now();
  return t >= now - 11 * 86400000 && t <= now + 2 * 86400000;
}

function sbHeaders(extra: Record<string, string> = {}) {
  return { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra };
}

type Row = { job_key: string; batch: number; qty: number; client_at: string | null; created_at: string };

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const date = sp.get("date") || "";
  const kind = kindOf(sp.get("kind"));
  if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: true, source: "not_connected", entries: {} });
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/${TABLE}?select=job_key,batch,qty,client_at,created_at` +
        `&production_date=eq.${date}&kind=eq.${kind}&order=created_at.asc,id.asc`,
      { headers: sbHeaders(), cache: "no-store" },
    );
    if (!res.ok) return json({ ok: true, source: "not_connected", entries: {} });
    const entries: Record<string, { qty: number; at: string }[]> = {};
    for (const r of (await res.json()) as Row[]) {
      const k = `${r.job_key}|${r.batch}`;
      (entries[k] = entries[k] || []).push({ qty: Number(r.qty), at: r.client_at || r.created_at });
    }
    const locks: Record<string, true> = {};
    for (const l of await manualLocks(date, kind, null)) locks[`${l.job_key}|${l.batch}`] = true;
    return json({ ok: true, source: "server", entries, locks });
  } catch {
    return json({ ok: true, source: "not_connected", entries: {} });
  }
}

// PostgREST in.(...) list with every value double-quoted (job names contain commas / brackets).
const inList = (vals: string[]) => "in.(" + vals.map((v) => '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"').join(",") + ")";

async function sbGet<T>(path: string): Promise<T[] | null> {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: sbHeaders(), cache: "no-store" });
    return r.ok ? ((await r.json()) as T[]) : null;
  } catch {
    return null;
  }
}

async function manualLocks(date: string, kind: string, keys: string[] | null) {
  const q = `${LOCKS}?select=job_key,batch&production_date=eq.${date}&kind=eq.${kind}` +
    (keys ? `&job_key=${encodeURIComponent(inList(keys))}` : "");
  return (await sbGet<{ job_key: string; batch: number }>(q)) || [];
}

// Highest batch with an entry, per job: dashboard challans (by job key) and PACT receipts (by name).
async function latestBatches(date: string, kind: string, keys: string[], names: string[]) {
  const byKey: Record<string, number> = {}, byName: Record<string, number> = {};
  const dash = await sbGet<{ job_key: string; batch: number }>(
    `${TABLE}?select=job_key,batch&production_date=eq.${date}&kind=eq.${kind}&job_key=${encodeURIComponent(inList(keys))}`);
  for (const r of dash || []) byKey[r.job_key] = Math.max(byKey[r.job_key] || 0, Number(r.batch));
  if (names.length) {
    const pact = await sbGet<{ job_name: string; batch_no: number }>(
      `${kind === "fg" ? "pact_fg_receipts" : "pact_wip_receipts"}?select=job_name,batch_no&job_name=${encodeURIComponent(inList(names))}`);
    for (const r of pact || []) byName[r.job_name] = Math.max(byName[r.job_name] || 0, Number(r.batch_no));
  }
  return { byKey, byName };
}

type InEntry = { item_code?: unknown; item_name?: unknown; batch?: unknown; challan_wip?: unknown; at?: unknown };

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: true, saved: false, source: "not_connected" });

  let body: { date?: unknown; entries?: unknown; kind?: unknown; action?: unknown; item_code?: unknown; item_name?: unknown; batch?: unknown; at?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  const date = typeof body?.date === "string" ? body.date : "";
  const kind = kindOf(body?.kind);
  const raw = Array.isArray(body?.entries) ? (body.entries as InEntry[]) : [];
  if (!dateAllowed(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (body?.action === "lock") return lockBatch(date, kind, body);
  if (raw.length === 0 || raw.length > MAX_ENTRIES) return json({ ok: false, error: "bad_input" }, 400);

  const rows = [];
  for (const e of raw) {
    const key = typeof e.item_code === "string" ? e.item_code.trim() : "";
    const name = typeof e.item_name === "string" ? e.item_name.trim().slice(0, 300) : null;
    const batch = Number(e.batch);
    const qty = Number(e.challan_wip);
    const at = typeof e.at === "string" && Number.isFinite(Date.parse(e.at)) ? new Date(e.at).toISOString() : null;
    if (!key || key.length > 300 || !Number.isInteger(batch) || batch < 1 || batch > 50 || !Number.isFinite(qty) || qty <= 0 || qty >= 1e8) {
      return json({ ok: false, error: "bad_entry" }, 400);
    }
    rows.push({ production_date: date, kind, job_key: key, job_name: name, batch, qty, client_at: at });
  }

  // Refuse entries for a locked batch (manual lock, or a later batch already has an entry).
  const keys = [...new Set(rows.map((r) => r.job_key))];
  const names = [...new Set(rows.map((r) => r.job_name).filter((n): n is string => !!n))];
  const [manual, later] = await Promise.all([manualLocks(date, kind, keys), latestBatches(date, kind, keys, names)]);
  const manualSet = new Set(manual.map((l) => `${l.job_key}|${l.batch}`));
  const locked = rows
    .filter((r) => manualSet.has(`${r.job_key}|${r.batch}`) ||
      (later.byKey[r.job_key] || 0) > r.batch || (r.job_name ? (later.byName[r.job_name] || 0) > r.batch : false))
    .map((r) => `${r.job_key}|${r.batch}`);
  if (locked.length) return json({ ok: false, error: "locked", locked: [...new Set(locked)] }, 409);

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}`, {
      method: "POST",
      headers: sbHeaders({ "content-type": "application/json", Prefer: "return=minimal" }),
      body: JSON.stringify(rows),
      cache: "no-store",
    });
    if (!res.ok) return json({ ok: true, saved: false, source: "not_connected" });
    return json({ ok: true, saved: true, count: rows.length });
  } catch {
    return json({ ok: true, saved: false, source: "not_connected" });
  }
}

// Manual "Lock batch" (final). Only a batch that already has an entry (here or in PACT) can be locked.
async function lockBatch(date: string, kind: string, body: { item_code?: unknown; item_name?: unknown; batch?: unknown; at?: unknown }) {
  const key = typeof body.item_code === "string" ? body.item_code.trim() : "";
  const name = typeof body.item_name === "string" ? body.item_name.trim().slice(0, 300) : null;
  const batch = Number(body.batch);
  const at = typeof body.at === "string" && Number.isFinite(Date.parse(body.at)) ? new Date(body.at).toISOString() : null;
  if (!key || key.length > 300 || !Number.isInteger(batch) || batch < 1 || batch > 50) return json({ ok: false, error: "bad_input" }, 400);
  const own = await sbGet<{ id: number }>(
    `${TABLE}?select=id&production_date=eq.${date}&kind=eq.${kind}&job_key=eq.${encodeURIComponent(key)}&batch=eq.${batch}&limit=1`);
  let has = !!(own && own.length);
  if (!has && name) {
    const pact = await sbGet<{ batch_no: number }>(
      `${kind === "fg" ? "pact_fg_receipts" : "pact_wip_receipts"}?select=batch_no&job_name=eq.${encodeURIComponent(name)}&batch_no=eq.${batch}&limit=1`);
    has = !!(pact && pact.length);
  }
  if (!has) return json({ ok: false, error: "no_entry" }, 400);
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${LOCKS}?on_conflict=kind,production_date,job_key,batch`, {
      method: "POST",
      headers: sbHeaders({ "content-type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" }),
      body: JSON.stringify([{ kind, production_date: date, job_key: key, job_name: name, batch, client_at: at }]),
      cache: "no-store",
    });
    if (!res.ok) return json({ ok: false, error: "unavailable" });
    return json({ ok: true, locked: true });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
