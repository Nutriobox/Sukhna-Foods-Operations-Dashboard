/** FG sample stickers after posting, server side (owner 2026-12-30). States: src/lib/fg-sample-check.ts. */
import { REQUESTS } from "@/lib/print-devices";
import {
  FIRST_OFF_FILE, NOTE, SETTINGS_FILE, fullNote, noteOf, readNote, sampleNote, sampleOf, samplePath, txOnOf, txPath, viewOf,
  type Held, type View,
} from "@/lib/fg-sample-check";
import { FG_QUEUE, SERVICE_KEY, SUPABASE_URL, sb } from "@/lib/wip-entries";

const BUCKET = "fg-robot";
const auth = () => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` });

export type SJob = { id: number; device_id: string; kind: string; ref: string | null; entry_id?: number | null; size: string; file_path: string;
  bytes: number | null; copies: number; status: string; note: string | null; attempts: number; created_at: string; updated_at: string; printed_at?: string | null };

/** {} = not there yet; undefined = not readable now (asked again, never printed on a guess). */
async function readJson(path: string): Promise<unknown | undefined> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: auth(), cache: "no-store" });
    if (r.ok) return await r.json();
    const t = await r.text();
    return r.status === 404 || /not.?found/i.test(t) ? {} : undefined;
  } catch { return undefined; }
}
async function putJson(path: string, doc: unknown): Promise<boolean> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST",
      headers: { ...auth(), "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }, body: JSON.stringify(doc), cache: "no-store" });
    return r.ok;
  } catch { return false; }
}
export const readSettings = () => readJson(SETTINGS_FILE);
export const saveSettings = (doc: unknown) => putJson(SETTINGS_FILE, doc);
export const readFirstOff = () => readJson(FIRST_OFF_FILE);
export const saveFirstOff = (doc: unknown) => putJson(FIRST_OFF_FILE, doc);

/** Written at Submit, before the challan is queued (so the robot can never be first). Tried twice. */
export async function noteTx(ref: string, on: boolean, device: string | null): Promise<boolean> {
  const p = txPath(ref);
  if (!p) return false;
  const doc = { on, device: device || "", at: new Date().toISOString() };
  return (await putJson(p, doc)) || putJson(p, doc);
}
/** true / false = the challan's own record; false when it has none (printed as before); undefined = not readable now. */
export async function txOn(ref: string): Promise<boolean | undefined> {
  const p = txPath(ref);
  if (!p) return false;
  const v = await readJson(p);
  return v === undefined ? undefined : txOnOf(v);
}

async function getFile(path: string): Promise<Uint8Array | null> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { headers: auth(), cache: "no-store" });
  return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
}
async function putFile(path: string, data: Uint8Array): Promise<boolean> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST", headers: { ...auth(), "content-type": "application/octet-stream", "x-upsert": "true" }, body: Buffer.from(data) });
  return r.ok;
}
async function patch(filter: string, body: Record<string, unknown>): Promise<SJob[]> {
  const r = await sb(`${REQUESTS}?${filter}`, { method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }) });
  return r.ok ? ((await r.json()) as SJob[]) : [];
}
async function addJob(from: SJob, path: string, bytes: number, note: string): Promise<boolean> {
  const r = await sb(REQUESTS, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
    device_id: from.device_id, kind: from.kind, ref: from.ref, entry_id: from.entry_id ?? null, size: from.size,
    file_path: path, bytes, copies: 1, status: "queued", note }) });
  return r.ok;
}
/** The challan's sticker count (small stickers, else its quantity); null when unknown. */
async function stickerCount(ref: string): Promise<number | null> {
  try {
    const r = await sb(`${FG_QUEUE}?select=entry_id,qty&ref=eq.${encodeURIComponent(ref)}&limit=1`);
    if (!r.ok) return null;
    const [q] = (await r.json()) as { entry_id: number; qty: number | string }[];
    if (!q) return null;
    const j = await sb(`fg_print_jobs?select=small_stickers,stickers&entry_id=eq.${q.entry_id}&limit=1`);
    const [p] = j.ok ? ((await j.json()) as { small_stickers: number | null; stickers: number | null }[]) : [];
    const n = Number(p?.small_stickers) || Number(p?.stickers) || Number(q.qty);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}

/** Only the FIRST sticker job of a challan gets a sample: a later one (Reprint, Retry printing, a robot reprint) prints
 *  as it is. true / false; undefined = not readable now. */
export async function firstJob(j: { id: number; ref: string | null }): Promise<boolean | undefined> {
  const r = await sb(`${REQUESTS}?select=id&ref=eq.${encodeURIComponent(String(j.ref))}&id=lt.${j.id}&limit=1`);
  if (!r.ok) return undefined;
  return ((await r.json()) as unknown[]).length === 0;
}

/** The challan's sticker job: held, and its 2-sticker sample queued on the same screen and printer instead. Only one
 *  call can take a job (claimed while still queued and never sent). A job that cannot be split is held as "nosplit":
 *  nothing is lost, "Print all" prints it as the robot made it. */
export async function holdForSample(j: SJob): Promise<void> {
  const [mine] = await patch(`id=eq.${j.id}&status=eq.queued&attempts=eq.0`, { status: "cancelled", note: NOTE + "held" });
  if (!mine) return;
  const hold = (h: Parameters<typeof noteOf>[0]) => patch(`id=eq.${j.id}`, { note: noteOf(h) });
  try {
    const data = await getFile(j.file_path);
    if (!data) { await hold({ state: "nosplit", why: "the sticker file could not be read" }); return; }
    const s = sampleOf(data, j.size, await stickerCount(String(j.ref)));
    if (s.ok === false) { await hold({ state: "nosplit", why: s.why }); return; }
    const sp = samplePath(j.file_path);
    if (!(await putFile(sp, s.sample))) { await hold({ state: "nosplit", why: "the sample file could not be saved" }); return; }
    await hold({ state: "held", sample: sp, n: `${s.sampleStickers}+${s.stickers}` });
    if (!(await addJob(j, sp, s.sample.length, sampleNote(j.id)))) await hold({ state: "nosplit", why: "the sample could not be queued" });
  } catch {
    await hold({ state: "nosplit", why: "the sample could not be made" });
  }
}

/* ---- What the FG page shows, and its buttons ---- */
export type SampleInfo = { id: number; device_id: string; state: Held["state"]; view: View; by: string; why: string; n: string;
  sample: { status: string; note: string | null } | null; full: { status: string; note: string | null } | null; at: string };

const COLS = "id,device_id,ref,size,status,note,file_path,created_at,updated_at,printed_at";
/** The latest hold of each of these challans, with what its sample and its full print did. */
export async function samplesFor(refs: string[]): Promise<Map<string, SampleInfo>> {
  const out = new Map<string, SampleInfo>();
  if (!refs.length) return out;
  const r = await sb(`${REQUESTS}?select=${COLS}&ref=in.(${refs.map((x) => `"${x}"`).join(",")})&order=id.asc&limit=1000`);
  if (!r.ok) return out;
  const all = (await r.json()) as SJob[];
  const held = new Map<string, { x: SJob; h: Held }>();
  for (const x of all) { const h = x.status === "cancelled" ? readNote(x.note) : null; if (h) held.set(String(x.ref), { x, h }); }
  for (const [ref, { x, h }] of held) {
    let sample: SJob | null = null, full: SJob | null = null;
    for (const y of all) {
      if (y.ref !== ref || y.id <= x.id || y.status === "cancelled") continue;
      if (h.sample && y.file_path === h.sample) sample = y;          // the newest sample row
      else if (y.file_path === x.file_path) full = y;                // the newest full print of the job's own file
    }
    const st = (y: SJob | null) => (y ? { status: y.status, note: y.status === "failed" ? y.note : null } : null);
    out.set(ref, { id: x.id, device_id: x.device_id, state: h.state, view: viewOf(h.state, sample, full), by: h.by, why: h.why, n: h.n,
      sample: st(sample), full: st(full), at: x.created_at });
  }
  return out;
}
/** Is this challan's newest sticker job held for its sample and not yet approved? (Reprint waits for it.) */
export async function awaitingSample(ref: string): Promise<boolean> {
  const m = await samplesFor([ref]);
  const s = m.get(ref);
  return !!s && s.state !== "approved" && !(s.state === "nosplit" && s.full);
}

async function heldRow(id: number): Promise<SJob | null> {
  const r = await sb(`${REQUESTS}?select=*&id=eq.${id}&status=eq.cancelled&note=like.FGSAMPLE*`);
  if (!r.ok) return null;
  const [x] = (await r.json()) as SJob[];
  return x || null;
}
async function lastOf(id: number, path: string): Promise<SJob | null> {
  if (!path) return null;
  const r = await sb(`${REQUESTS}?select=*&file_path=eq.${encodeURIComponent(path)}&id=gt.${id}&status=neq.cancelled&order=id.desc&limit=1`);
  if (!r.ok) return null;
  const [x] = (await r.json()) as SJob[];
  return x || null;
}
const sameNote = (x: SJob) => `id=eq.${x.id}&note=eq.${encodeURIComponent(String(x.note))}`;

export type Act = { ok: true; state: string } | { ok: false; error: string };
/** Approve: once only, and only after the sample printed. Prints the WHOLE job (all N stickers) on the same screen.
 *  Pressed again after the full print failed: sent once more (only one press wins). */
export async function approve(id: number, by: string): Promise<Act> {
  const x = await heldRow(id);
  const h = x && readNote(x.note);
  if (!x || !h) return { ok: false, error: "not_found" };
  if (h.state === "approved") {
    const last = await lastOf(id, x.file_path);
    if (last && last.status === "failed" && (await patch(`id=eq.${last.id}&status=eq.failed`, { status: "cancelled" })).length) {
      if (!(await addJob(x, x.file_path, x.bytes || 0, fullNote(id)))) return { ok: false, error: "unavailable" };
    }
    return { ok: true, state: "approved" };
  }
  if (h.state !== "held") return { ok: false, error: "not_held" };
  const s = await lastOf(id, h.sample);
  if (!s || s.status !== "printed") return { ok: false, error: "sample_not_printed" };
  const [won] = await patch(sameNote(x), { note: noteOf({ ...h, state: "approved", by }) });
  if (!won) return { ok: true, state: "approved" };   // pressed on two screens at once: printed once
  if (!(await addJob(x, x.file_path, x.bytes || 0, fullNote(id)))) {
    await patch(`id=eq.${id}`, { note: String(x.note) });   // back to held: Approve can be pressed again
    return { ok: false, error: "unavailable" };
  }
  return { ok: true, state: "approved" };
}
export async function reject(id: number, by: string, why: string): Promise<Act> {
  const x = await heldRow(id);
  const h = x && readNote(x.note);
  if (!x || !h) return { ok: false, error: "not_found" };
  if (h.state !== "held") return { ok: false, error: "not_held" };
  const [won] = await patch(sameNote(x), { note: noteOf({ ...h, state: "rejected", by, why: why || "no reason given" }) });
  return won ? { ok: true, state: "rejected" } : { ok: false, error: "not_held" };
}
/** The same 2-sticker sample again (after a rejection or a failed sample); the job is held again. */
export async function resample(id: number): Promise<Act> {
  const x = await heldRow(id);
  const h = x && readNote(x.note);
  if (!x || !h || !h.sample) return { ok: false, error: "not_found" };
  if (h.state === "approved" || h.state === "nosplit") return { ok: false, error: "not_held" };
  const s = await lastOf(id, h.sample);
  if (s && (s.status === "queued" || s.status === "sending")) return { ok: true, state: "held" };   // one is on its way
  const [won] = await patch(sameNote(x), { note: noteOf({ ...h, state: "held", by: "", why: "" }) });
  if (!won) return { ok: false, error: "not_held" };
  return (await addJob(x, h.sample, 0, sampleNote(id))) ? { ok: true, state: "held" } : { ok: false, error: "unavailable" };
}
/** A job that could not be split: print it all as the robot made it. Once only; again after a failed print. */
export async function printAll(id: number, by: string): Promise<Act> {
  const x = await heldRow(id);
  const h = x && readNote(x.note);
  if (!x || !h) return { ok: false, error: "not_found" };
  if (h.state !== "nosplit") return { ok: false, error: "not_held" };
  const last = await lastOf(id, x.file_path);
  if (last) {
    if (last.status !== "failed") return { ok: true, state: "nosplit" };
    if (!(await patch(`id=eq.${last.id}&status=eq.failed`, { status: "cancelled" })).length) return { ok: true, state: "nosplit" };
  }
  const [won] = last ? [x] : await patch(sameNote(x), { note: noteOf({ ...h, why: `${h.why} (printed in full by ${by})` }) });
  if (!won) return { ok: true, state: "nosplit" };
  return (await addJob(x, x.file_path, x.bytes || 0, fullNote(id))) ? { ok: true, state: "nosplit" } : { ok: false, error: "unavailable" };
}
