/** Sticker verification, server side (owner 2026-12-25). See src/lib/sticker-verify.ts for the states. */
import { REQUESTS } from "@/lib/print-devices";
import { NOTE, VERIFY_FILE, allNote, noteOf, readNote, restNote, sampleNote, splitJob, stickers, type Held } from "@/lib/sticker-verify";
import { SERVICE_KEY, SUPABASE_URL, sb } from "@/lib/wip-entries";

const BUCKET = "fg-robot";
const auth = () => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` });

export type VJob = { id: number; device_id: string; kind: string; ref: string | null; size: string; file_path: string; bytes: number | null;
  copies: number; status: string; note: string | null; attempts: number; created_at: string; updated_at: string; printed_at?: string | null };

/** The switch file; {} when there is none yet; undefined = not readable now (asked again in 5 s). */
export async function verifySettings(): Promise<unknown | undefined> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${VERIFY_FILE}?t=${Date.now()}`, { headers: auth(), cache: "no-store" });
    if (r.ok) return await r.json();
    const t = await r.text();
    return r.status === 404 || /not.?found/i.test(t) ? {} : undefined;
  } catch { return undefined; }
}
export async function putVerifySettings(doc: unknown): Promise<boolean> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${VERIFY_FILE}`, {
    method: "POST", headers: { ...auth(), "content-type": "application/json", "x-upsert": "true" }, body: JSON.stringify(doc) });
  return r.ok;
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
async function patch(filter: string, body: Record<string, unknown>): Promise<VJob[]> {
  const r = await sb(`${REQUESTS}?${filter}`, { method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }) });
  return r.ok ? ((await r.json()) as VJob[]) : [];
}
async function addJob(from: VJob, path: string, bytes: number, note: string): Promise<boolean> {
  const r = await sb(REQUESTS, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
    device_id: from.device_id, kind: from.kind, ref: from.ref, entry_id: (from as { entry_id?: number | null }).entry_id ?? null, size: from.size,
    file_path: path, bytes, copies: 1, status: "queued", note }) });
  return r.ok;
}
const side = (path: string, what: string) => path.replace(/(\.prn)?$/i, `-${what}.prn`);

/** A job of a screen with verification on: held, and its 2-sticker sample queued instead. Only one call can take a
 *  job (it is claimed while still queued and never printed). Nothing is lost: a job that cannot be split is held
 *  as "nosplit" and the supervisor can print it all. */
export async function holdForCheck(j: VJob): Promise<void> {
  const [mine] = await patch(`id=eq.${j.id}&status=eq.queued&attempts=eq.0`, { status: "cancelled", note: NOTE + "held" });
  if (!mine) return;
  const hold = (h: Parameters<typeof noteOf>[0]) => patch(`id=eq.${j.id}`, { note: noteOf(h) });
  try {
    const data = await getFile(j.file_path);
    if (!data) { await hold({ state: "nosplit", why: "the sticker file could not be read", all: j.file_path }); return; }
    const s = splitJob(data, j.size);
    if (s.ok === false) { await hold({ state: "nosplit", why: s.why, all: j.file_path }); return; }
    const sp = side(j.file_path, "sample"), rp = s.rest ? side(j.file_path, "rest") : "";
    if (!(await putFile(sp, s.sample)) || (s.rest && !(await putFile(rp, s.rest)))) {
      await hold({ state: "nosplit", why: "the sample file could not be saved", all: j.file_path }); return;
    }
    await hold({ state: "held", sample: sp, rest: rp, n: `${stickers(s.sampleLabels, j.size)}+${stickers(s.restLabels, j.size)}` });
    if (!(await addJob(j, sp, s.sample.length, sampleNote(j.id)))) await hold({ state: "nosplit", why: "the sample could not be queued", all: j.file_path });
  } catch {
    await hold({ state: "nosplit", why: "the sample could not be made", all: j.file_path });
  }
}

/* ---- What the page shows and the supervisor's buttons ---- */
export type Check = { id: number; ref: string; device_id: string; size: string; state: Held["state"]; by: string; why: string; n: string;
  sample: { status: string; note: string | null; at: string } | null; rest: { status: string; note: string | null } | null; at: string };

/** Held jobs of these challans (latest hold per challan), with what their sample and rest did. */
export async function checksFor(refs: string[]): Promise<Check[]> {
  if (!refs.length) return [];
  const list = refs.map((r) => `"${r}"`).join(",");
  return checksOf(`ref=in.(${list})`);
}
/** Held jobs of the last 2 days for one page: FG (DASH-FG-) or Secondary (DASH-SP-). */
export async function checksRecent(kind: "fg" | "sp"): Promise<Check[]> {
  const since = new Date(Date.now() - 2 * 86400000).toISOString();
  return checksOf(`ref=like.DASH-${kind.toUpperCase()}-*&created_at=gte.${encodeURIComponent(since)}`);
}
async function checksOf(filter: string): Promise<Check[]> {
  const r = await sb(`${REQUESTS}?select=id,device_id,ref,size,status,note,created_at,updated_at,printed_at&${filter}&note=like.VERIFY*&order=id.asc&limit=500`);
  if (!r.ok) return [];
  const all = (await r.json()) as VJob[];
  const out = new Map<string, Check>();
  for (const x of all) {
    const h = x.status === "cancelled" ? readNote(x.note) : null;
    if (h) out.set(String(x.ref), { id: x.id, ref: String(x.ref), device_id: x.device_id, size: x.size, state: h.state, by: h.by, why: h.why, n: h.n,
      sample: null, rest: null, at: x.created_at });
  }
  for (const x of all) {
    const m = /^VERIFY (sample|rest|all) of #(\d+)$/.exec(String(x.note || ""));
    const c = m ? out.get(String(x.ref)) : undefined;
    if (!c || c.id !== Number(m![2])) continue;
    if (m![1] === "sample") c.sample = { status: x.status, note: x.status === "failed" ? x.note : null, at: x.printed_at || x.updated_at };
    else c.rest = { status: x.status, note: x.status === "failed" ? x.note : null };
  }
  return [...out.values()];
}

/** The held row, read fresh. */
async function heldRow(id: number): Promise<VJob | null> {
  const r = await sb(`${REQUESTS}?select=*&id=eq.${id}&status=eq.cancelled&note=like.VERIFY*`);
  if (!r.ok) return null;
  const [x] = (await r.json()) as VJob[];
  return x || null;
}
async function lastSample(id: number): Promise<VJob | null> {
  const r = await sb(`${REQUESTS}?select=*&note=eq.${encodeURIComponent(sampleNote(id))}&order=id.desc&limit=1`);
  if (!r.ok) return null;
  const [x] = (await r.json()) as VJob[];
  return x || null;
}

export type Act = { ok: true; state: string } | { ok: false; error: string };
/** Approve: once only (the note changes from "held" in one step), and only after the sample printed. */
export async function approve(id: number, by: string): Promise<Act> {
  const x = await heldRow(id);
  const h = x && readNote(x.note);
  if (!x || !h) return { ok: false, error: "not_found" };
  if (h.state === "approved") {
    // the rest did not print (printer off, no labels): Approve again sends it once more; only one press wins
    const r = await sb(`${REQUESTS}?select=id,status&note=eq.${encodeURIComponent(restNote(id))}&order=id.desc&limit=1`);
    const [last] = r.ok ? ((await r.json()) as VJob[]) : [];
    if (h.rest && last && last.status === "failed" && (await patch(`id=eq.${last.id}&status=eq.failed`, { status: "cancelled" })).length) {
      if (!(await addJob(x, h.rest, 0, restNote(id)))) return { ok: false, error: "unavailable" };
    }
    return { ok: true, state: "approved" };
  }
  if (h.state !== "held") return { ok: false, error: "not_held" };
  const s = await lastSample(id);
  if (!s || s.status !== "printed") return { ok: false, error: "sample_not_printed" };
  const [won] = await patch(`id=eq.${id}&note=eq.${encodeURIComponent(String(x.note))}`, { note: noteOf({ ...h, state: "approved", by }) });
  if (!won) return { ok: true, state: "approved" };   // someone else pressed it at the same moment: printed once
  if (h.rest && !(await addJob(x, h.rest, 0, restNote(id)))) {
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
  const [won] = await patch(`id=eq.${id}&note=eq.${encodeURIComponent(String(x.note))}`, { note: noteOf({ ...h, state: "rejected", by, why: why || "no reason given" }) });
  return won ? { ok: true, state: "rejected" } : { ok: false, error: "not_held" };
}
/** Print the same 2-sticker sample again (after a rejection or a failed sample); the job is held again. */
export async function resample(id: number): Promise<Act> {
  const x = await heldRow(id);
  const h = x && readNote(x.note);
  if (!x || !h || !h.sample) return { ok: false, error: "not_found" };
  if (h.state === "approved" || h.state === "nosplit") return { ok: false, error: "not_held" };
  const s = await lastSample(id);
  if (s && (s.status === "queued" || s.status === "sending")) return { ok: true, state: "held" };   // one is still on its way
  const [won] = await patch(`id=eq.${id}&note=eq.${encodeURIComponent(String(x.note))}`, { note: noteOf({ ...h, state: "held", by: "", why: "" }) });
  if (!won) return { ok: false, error: "not_held" };
  return (await addJob(x, h.sample, 0, sampleNote(id))) ? { ok: true, state: "held" } : { ok: false, error: "unavailable" };
}
/** A job that could not be split: print it all as the robot made it (supervisor). Once only. */
export async function printAll(id: number, by: string): Promise<Act> {
  const x = await heldRow(id);
  const h = x && readNote(x.note);
  if (!x || !h) return { ok: false, error: "not_found" };
  if (h.state !== "nosplit" || !h.all) return { ok: false, error: "not_held" };
  const [won] = await patch(`id=eq.${id}&note=eq.${encodeURIComponent(String(x.note))}`, { note: noteOf({ ...h, state: "approved", by }) });
  if (!won) return { ok: true, state: "approved" };
  return (await addJob(x, h.all, x.bytes || 0, allNote(id))) ? { ok: true, state: "approved" } : { ok: false, error: "unavailable" };
}
