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
/** Held jobs of the last 2 days for one page: FG (DASH-FG-, FGRN-) or Secondary (DASH-SP-, SSP-). */
export async function checksRecent(kind: "fg" | "sp"): Promise<Check[]> {
  const since = new Date(Date.now() - 2 * 86400000).toISOString();
  const refs = kind === "fg" ? "ref.like.DASH-FG-*,ref.like.FGRN-*" : "ref.like.DASH-SP-*,ref.like.SSP-*";
  return checksOf(`or=(${refs})&created_at=gte.${encodeURIComponent(since)}`);
}
const quoted = (list: string[]) => list.map((p) => `"${p.replace(/["\\]/g, "")}"`).join(",");
/** The screen's answer clears a job's note, so the sample / rest of a held job are found by their file. */
async function checksOf(filter: string): Promise<Check[]> {
  const cols = "id,device_id,ref,size,status,note,file_path,created_at,updated_at,printed_at";
  const r = await sb(`${REQUESTS}?select=${cols}&${filter}&status=eq.cancelled&note=like.VERIFY*&order=id.asc&limit=300`);
  if (!r.ok) return [];
  const out = new Map<string, Check>(), part = new Map<string, { c: Check; what: "sample" | "rest" }>();
  for (const x of (await r.json()) as VJob[]) {
    const h = readNote(x.note);
    if (!h) continue;
    const c: Check = { id: x.id, ref: String(x.ref), device_id: x.device_id, size: x.size, state: h.state, by: h.by, why: h.why, n: h.n, sample: null, rest: null, at: x.created_at };
    out.set(c.ref, c);   // the latest hold of a challan / receipt
    if (h.sample) part.set(h.sample, { c, what: "sample" });
    if (h.rest) part.set(h.rest, { c, what: "rest" });
    if (h.all) part.set(h.all, { c, what: "rest" });
  }
  const live = [...part.entries()].filter(([, v]) => out.get(v.c.ref) === v.c);
  if (!live.length) return [...out.values()];
  const found: VJob[] = [];
  for (let i = 0; i < live.length; i += 30) {   // a few files a request: the address stays short
    const pr = await sb(`${REQUESTS}?select=${cols}&file_path=in.(${encodeURIComponent(quoted(live.slice(i, i + 30).map(([p]) => p)))})&status=neq.cancelled&order=id.asc&limit=300`);
    if (pr.ok) found.push(...((await pr.json()) as VJob[]));
  }
  for (const x of found) {
    const v = part.get(x.file_path);
    if (!v || x.id <= v.c.id || out.get(v.c.ref) !== v.c) continue;
    const failed = x.status === "failed" ? x.note : null;
    if (v.what === "sample") v.c.sample = { status: x.status, note: failed, at: x.printed_at || x.updated_at };
    else v.c.rest = { status: x.status, note: failed };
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
/** The newest job of one file made after its hold (a sample or a rest); found by the file, never by the note. */
async function lastOf(id: number, path: string): Promise<VJob | null> {
  if (!path) return null;
  const r = await sb(`${REQUESTS}?select=*&file_path=eq.${encodeURIComponent(path)}&id=gt.${id}&status=neq.cancelled&order=id.desc&limit=1`);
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
    const last = await lastOf(id, h.rest || h.all);
    if (last && last.status === "failed" && (await patch(`id=eq.${last.id}&status=eq.failed`, { status: "cancelled" })).length) {
      if (!(await addJob(x, last.file_path, 0, h.rest ? restNote(id) : allNote(id)))) return { ok: false, error: "unavailable" };
    }
    return { ok: true, state: "approved" };
  }
  if (h.state !== "held") return { ok: false, error: "not_held" };
  const s = await lastOf(id, h.sample);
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
  const s = await lastOf(id, h.sample);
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

/** Is the newest job of this ref on hold for its sample check (made at or after `since`)? */
export async function heldSince(ref: string, since: string): Promise<boolean> {
  const r = await sb(`${REQUESTS}?select=id&ref=eq.${encodeURIComponent(ref)}&status=eq.cancelled&note=like.VERIFY*&created_at=gte.${encodeURIComponent(since)}&limit=1`);
  return r.ok && ((await r.json()) as unknown[]).length > 0;
}
