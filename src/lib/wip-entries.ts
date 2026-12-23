/**
 * Shared Challan-entry helpers for /api/wip-entries and /api/wip-inbox (server only).
 * Supabase `wip_challan_entries` (append-only rows, qty may be edited via /api/wip-inbox)
 * and `wip_pact_queue` (sql/wip_pact_queue.sql). Nothing here touches PACT.
 */

import { withServer } from "./screen-servers";

export const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
export const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
export const ENTRIES = "wip_challan_entries";
export const QUEUE = "wip_pact_queue";
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_ENTRIES = 50;

/** Saving WIP challans into PACT is switched on by env WIP_PACT_QUEUE=on (Vercel). */
export const pactQueueOn = () => process.env.WIP_PACT_QUEUE === "on";
export const refFor = (entryId: number) => `DASH-WIP-${entryId}`;
export const kindOf = (v: unknown) => (v === "fg" ? "fg" : "wip");

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
export const sbHeaders = (extra: Record<string, string> = {}) =>
  ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

export function sb(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: sbHeaders({ "content-type": "application/json", ...((init.headers as Record<string, string>) || {}) }),
    cache: "no-store",
  });
}

// Production dates the page can enter: the last 10 days up to tomorrow (IST-safe margin).
export function dateAllowed(d: string): boolean {
  if (!DATE_RE.test(d)) return false;
  const t = Date.parse(d + "T00:00:00Z");
  if (!Number.isFinite(t)) return false;
  const now = Date.now();
  return t >= now - 11 * 86400000 && t <= now + 2 * 86400000;
}

export type InEntry = { item_code?: unknown; item_name?: unknown; batch?: unknown; challan_wip?: unknown; at?: unknown; pact_qty?: unknown };
export type EntryRow = {
  production_date: string; kind: string; job_key: string; job_name: string | null;
  batch: number; qty: number; client_at: string | null; pact_qty: number | null;
};

/** Validate page entries -> rows, or an error code. */
export function toRows(date: string, kind: string, raw: InEntry[]): EntryRow[] | string {
  if (raw.length === 0 || raw.length > MAX_ENTRIES) return "bad_input";
  const rows: EntryRow[] = [];
  for (const e of raw) {
    const key = typeof e.item_code === "string" ? e.item_code.trim() : "";
    const name = typeof e.item_name === "string" ? e.item_name.trim().slice(0, 300) : null;
    const batch = Number(e.batch);
    const qty = Number(e.challan_wip);
    const at = typeof e.at === "string" && Number.isFinite(Date.parse(e.at)) ? new Date(e.at).toISOString() : null;
    const pq = e.pact_qty === null || e.pact_qty === undefined || e.pact_qty === "" ? null : Number(e.pact_qty);
    if (pq !== null && (!Number.isFinite(pq) || pq < 0 || pq >= 1e8)) return "bad_entry";
    if (!key || key.length > 300 || !Number.isInteger(batch) || batch < 1 || batch > 50 || !Number.isFinite(qty) || qty <= 0 || qty >= 1e8) {
      return "bad_entry";
    }
    rows.push({ production_date: date, kind, job_key: key, job_name: name, batch, qty, client_at: at, pact_qty: pq });
  }
  return rows;
}

/** Insert entry rows; returns the saved rows (with id) or null when the store is unreachable. */
export async function insertEntries(rows: EntryRow[]): Promise<(EntryRow & { id: number })[] | null> {
  try {
    const res = await sb(ENTRIES, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(rows) });
    if (!res.ok) return null;
    return (await res.json()) as (EntryRow & { id: number })[];
  } catch {
    return null;
  }
}

/* ---- FG queue (owner 2026-12-07): its own table so the WIP robot never sees FG rows. ---- */
export const FG_QUEUE = "fg_pact_queue";
/** Saving FG challans into PACT is switched on by env FG_PACT_QUEUE=on (Vercel), apart from WIP. */
export const fgQueueOn = () => process.env.FG_PACT_QUEUE === "on";
export const fgRefFor = (entryId: number) => `DASH-FG-${entryId}`;

/** Insert queue rows. `servers` (owner 2026-12-23, sql/screen_servers.sql): the robot box of the screen that
 *  submitted each row, recorded in column `server`. None given = the insert is exactly what it always was. If the
 *  database does not take the tagged insert (the SQL not run yet), the same rows go in untagged, as before: a
 *  challan is never lost or refused because of the tag. */
async function insertQueue(table: string, q: Record<string, unknown>[], servers: (string | null | undefined)[]): Promise<boolean> {
  const post = (rows: unknown[]) => sb(`${table}?on_conflict=entry_id`, {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(rows),
  });
  const tagged = withServer(q, servers);
  if (tagged !== q && (await post(tagged)).ok) return true;
  return (await post(q)).ok;
}

/** Queue rows for saved FG entries (one per entry; a repeat is ignored thanks to unique entry_id).
 *  `servers`: per saved entry, see insertQueue. */
export async function queueFgEntries(saved: (EntryRow & { id: number })[], servers: (string | null | undefined)[] = []): Promise<boolean> {
  const keep = saved.map((r, i) => ({ r, s: servers[i] })).filter((x) => x.r.kind === "fg");
  const q = keep.map(({ r }) => ({
    entry_id: r.id, ref: fgRefFor(r.id), kind: "fg", production_date: r.production_date,
    job_key: r.job_key, job_name: r.job_name, batch: r.batch, qty: r.qty, status: "pending",
  }));
  if (!q.length) return true;
  try {
    return await insertQueue(FG_QUEUE, q, keep.map((x) => x.s));
  } catch {
    return false;
  }
}

/** Queue rows for saved WIP entries (one per entry; a repeat is ignored thanks to unique entry_id). */
export async function queueEntries(saved: (EntryRow & { id: number })[]): Promise<boolean> {
  const q = saved.filter((r) => r.kind === "wip").map((r) => ({
    entry_id: r.id, ref: refFor(r.id), kind: "wip", production_date: r.production_date,
    job_key: r.job_key, job_name: r.job_name, batch: r.batch, qty: r.qty, status: "pending",
  }));
  if (!q.length) return true;
  try {
    const res = await sb(`${QUEUE}?on_conflict=entry_id`, {
      method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(q),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/* ---- FG print jobs (owner 2026-12-11, sql/fg_print_jobs.sql): one per FG challan, with the
   "Stickers" count typed before Submit & Print (null = the challan qty). Printed only after the
   robot posts; see /api/fg-print. A missing table is ignored (the challan is still saved). ---- */
export const FG_PRINT_JOBS = "fg_print_jobs";

/** "Stickers" box value -> whole number 1..5000, null when empty, "bad" otherwise. */
export function stickersOf(v: unknown): number | null | "bad" {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5000 ? n : "bad";
}

export async function addFgPrintJobs(saved: (EntryRow & { id: number })[], stickers: (number | null)[],
  smalls: (number | null)[] = [], devices: (string | null)[] = [], layouts: (string | null)[] = []): Promise<boolean> {
  // FG only. small_stickers (owner 2026-12-17: big + small stickers per challan) is sent only when some were
  // typed, so the insert is exactly as before otherwise (and before sql/fg_print_jobs_small_stickers.sql).
  const withLayout = saved.some((r) => r.kind === "fg" && smalls[saved.indexOf(r)]);
  const withDevice = saved.some((r) => r.kind === "fg" && devices[saved.indexOf(r)]);
  const withType = saved.some((r) => r.kind === "fg" && layouts[saved.indexOf(r)]);
  const rows = saved.filter((r) => r.kind === "fg").map((r) => ({
    entry_id: r.id, ref: fgRefFor(r.id), stickers: stickers[saved.indexOf(r)] ?? null, status: "pending",
    ...(withLayout ? { small_stickers: smalls[saved.indexOf(r)] ?? null } : {}),
    // owner 2026-12-18 (print devices): the device whose app page submitted it; only sent when there is one
    ...(withDevice ? { device_id: devices[saved.indexOf(r)] ?? null } : {}),
    // owner 2026-12-19: PACT sticker type (Print Layout) chosen on the page; null = FG Label
    ...(withType ? { sticker_layout: layouts[saved.indexOf(r)] ?? null } : {}),
  }));
  if (!rows.length) return true;
  const post = (body: unknown) => sb(`${FG_PRINT_JOBS}?on_conflict=entry_id`, {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(body),
  });
  try {
    const res = await post(rows);
    if (res.ok || !(withLayout || withDevice || withType)) return res.ok;
    // Column not there yet: keep the print job (the default FG Label prints) rather than none, and say so on it.
    const plain = rows.map((r) => { const c: Record<string, unknown> = { ...r }; delete c.small_stickers; delete c.device_id; delete c.sticker_layout;
      return { ...c, note: `sticker type / size not saved (server said ${res.status}): FG Label, 100 x 100 mm prints` }; });
    return (await post(plain)).ok;
  } catch {
    return false;
  }
}

/* ---- Secondary Packing queue (owner 2026-12-10: one robot per module): its own table, so neither
   the WIP nor the FG robot ever sees a Secondary Packing row. ---- */
export const SP_QUEUE = "sp_pact_queue";
/** Sending Secondary Packing challans to PACT is switched on by env SP_PACT_QUEUE=on (Vercel), apart from WIP and FG. */
export const spQueueOn = () => process.env.SP_PACT_QUEUE === "on";
export const spRefFor = (entryId: number) => `DASH-SP-${entryId}`;

/** Queue rows for saved Secondary Packing entries (one per entry; a repeat is ignored thanks to unique entry_id).
 *  `servers`: per saved entry, see insertQueue. */
export async function queueSpEntries(saved: (EntryRow & { id: number })[], servers: (string | null | undefined)[] = []): Promise<boolean> {
  const keep = saved.map((r, i) => ({ r, s: servers[i] })).filter((x) => x.r.kind === "sp");
  const q = keep.map(({ r }) => ({
    entry_id: r.id, ref: spRefFor(r.id), kind: "sp", production_date: r.production_date,
    job_key: r.job_key, job_name: r.job_name, batch: r.batch, qty: r.qty, status: "pending",
  }));
  if (!q.length) return true;
  try {
    return await insertQueue(SP_QUEUE, q, keep.map((x) => x.s));
  } catch {
    return false;
  }
}
