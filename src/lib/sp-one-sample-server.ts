/** Secondary Packing one-time test carton, server side (owner 1 Jan 2027). Rules: src/lib/sp-one-sample.ts. */
import { docOf, type OsDoc, type OsView } from "@/lib/fg-one-sample";
import { ENTRIES, SERVICE_KEY, SP_QUEUE, SUPABASE_URL, sb } from "@/lib/wip-entries";
import { singlePath, spClaimPath, spOsPath, spView, sspRef } from "@/lib/sp-one-sample";

const BUCKET = "fg-robot";
const auth = () => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` });

async function getJson(path: string): Promise<unknown | null | undefined> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: auth(), cache: "no-store" });
    if (r.ok) return await r.json().catch(() => undefined);
    const t = await r.text();
    return r.status === 404 || /not.?found/i.test(t) ? null : undefined;
  } catch { return undefined; }
}
async function putJson(path: string, v: unknown, upsert = true): Promise<Response | null> {
  try {
    return await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST",
      headers: { ...auth(), "content-type": "application/json", "x-upsert": upsert ? "true" : "false", "cache-control": "no-cache" },
      body: JSON.stringify(v), cache: "no-store" });
  } catch { return null; }
}

/** null = no record; undefined = not readable now (the caller stops: never guessed). */
export async function readDoc(key: string, batch: number): Promise<OsDoc | null | undefined> {
  const v = await getJson(spOsPath(key, batch));
  return v === null ? null : v === undefined ? undefined : docOf(v) ?? undefined;
}
export async function writeDoc(d: OsDoc): Promise<boolean> {
  for (let i = 0; i < 2; i++) { const r = await putJson(spOsPath(d.key, d.batch), d); if (r && r.ok) return true; }
  return false;
}
/** The test carton's sticker job prints once: marked before its challan is queued. */
export async function markSingle(ref: string): Promise<boolean> {
  const p = singlePath(ref); if (!p) return false;
  for (let i = 0; i < 2; i++) { const r = await putJson(p, { ref, at: new Date().toISOString() }); if (r && r.ok) return true; }
  return false;
}
/** true = the test carton (printed once); false = an ordinary challan; undefined = not readable now. */
export async function isSingle(ref: string): Promise<boolean | undefined> {
  const p = singlePath(ref); if (!p) return false;
  const v = await getJson(p);
  return v === undefined ? undefined : v !== null;
}

async function rows<T>(path: string): Promise<T[] | null> {
  try { const r = await sb(path); return r.ok ? ((await r.json()) as T[]) : null; } catch { return null; }
}

export type SpOsStatus = { view: OsView; ref: string | null; entry_id: number | null; pact_doc: string | null; note: string | null; doc: OsDoc | null };
/** The test carton's PACT and print state. undefined = not readable now. */
export async function statusOf(d: OsDoc | null): Promise<SpOsStatus | undefined> {
  if (!d) return { view: "none", ref: null, entry_id: null, pact_doc: null, note: null, doc: null };
  if (d.state !== "sample") return { view: d.state, ref: d.ref, entry_id: d.entry_id, pact_doc: null, note: null, doc: d };
  const q = await rows<{ status: string; pact_doc: string | null; note: string | null; finished_at: string | null }>(
    `${SP_QUEUE}?select=status,pact_doc,note,finished_at&entry_id=eq.${d.entry_id}`);
  const pr = await rows<{ status: string; note: string | null; created_at: string | null }>(
    `print_requests?select=status,note,created_at&ref=eq.${encodeURIComponent(d.ref)}&order=id.desc&limit=20`);
  if (!q || !pr) return undefined;
  const qq = q[0] || null;
  const view = spView(d, qq, pr, Date.now());
  const lastPr = pr.find((x) => x.status !== "cancelled");
  const note = view === "post_failed" ? qq?.note || null : view === "print_failed" ? (lastPr?.note || "no sticker came from PACT") : null;
  return { view, ref: d.ref, entry_id: d.entry_id, pact_doc: qq?.pact_doc || null, note, doc: d };
}

type SR = { device_id: string; kind: string; ref: string; entry_id: number | null; size: string; file_path: string; bytes: number | null; status: string };
/** The test carton's PACT sticker file, queued on its screen again. `asRef` = the ref it goes with: the test carton's own
 *  (printed once again, "print test label again") or SSP-<no> (a production reprint: doubled = 2 stickers). */
async function requeue(d: OsDoc, asRef: string, note: string): Promise<{ ok: boolean; note: string }> {
  const srs = await rows<SR>(`print_requests?select=device_id,kind,ref,entry_id,size,file_path,bytes,status&ref=eq.${encodeURIComponent(d.ref)}&order=id.desc&limit=20`);
  if (!srs) return { ok: false, note: "print jobs not readable" };
  const last = srs.find((x) => x.status !== "cancelled" && x.file_path);
  if (!last) return { ok: false, note: "no sticker file of the test carton yet" };
  const { status: _s, ...rest } = last;
  try {
    const w = await sb("print_requests", { method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ ...rest, ref: asRef, copies: 1, status: "queued", note }) });
    return w.ok ? { ok: true, note: "sent to the screen" } : { ok: false, note: "not queued" };
  } catch { return { ok: false, note: "not queued" }; }
}
/** The first quantity: the test carton's 2 production stickers (same PACT sticker, doubled), no code, no PACT entry. */
export async function reprintSample(d: OsDoc): Promise<{ ok: boolean; note: string }> {
  const q = await rows<{ status: string; pact_doc: string | null }>(`${SP_QUEUE}?select=status,pact_doc&entry_id=eq.${d.entry_id}`);
  if (!q || !q[0] || q[0].status !== "done") return { ok: false, note: "test carton not posted" };
  const ref = sspRef(q[0].pact_doc);
  if (!ref) return { ok: false, note: "PACT number of the test carton not read" };
  return requeue(d, ref, "test carton: its 2 production stickers (first quantity)");
}
/** The test label did not print: the same 1 sticker once more (still printed once). */
export async function printAgain(d: OsDoc): Promise<{ ok: boolean; note: string }> {
  return requeue(d, d.ref, "test carton sticker again");
}

export type Claim = { ck: string | null; qty?: number; at: string };
/** Create-only claim files: of two screens at the same moment only one gets the test carton / the deduction. */
export async function claim(key: string, batch: number, what: "adjust" | "sample", c: Claim, overwrite = false):
  Promise<{ state: "won" } | { state: "taken"; claim: Claim | null } | { state: "error" }> {
  const path = spClaimPath(key, batch, what);
  const r = await putJson(path, c, overwrite);
  if (!r) return { state: "error" };
  if (r.ok) return { state: "won" };
  const t = await r.text().catch(() => "");
  if (r.status === 409 || /duplicate|already exists|409/i.test(t)) {
    const v = await getJson(path);
    return { state: "taken", claim: v && typeof v === "object" ? (v as Claim) : null };
  }
  return { state: "error" };
}

/** Is the challan of a test carton record still there? (a deleted test challan = stale record). undefined = not readable. */
export async function entryExists(id: number): Promise<boolean | undefined> {
  const r = await rows<{ id: number }>(`${ENTRIES}?select=id&id=eq.${id}`);
  return r ? r.length > 0 : undefined;
}
/** Has Batch 1 of this carton job any Secondary challan of ours already (any day)? undefined = not readable. */
export async function hasSpChallan(key: string, batch: number): Promise<boolean | undefined> {
  const r = await rows<{ id: number }>(`${ENTRIES}?select=id&kind=eq.sp&job_key=eq.${encodeURIComponent(key)}&batch=eq.${batch}&limit=1`);
  return r ? r.length > 0 : undefined;
}
/** Is there a Secondary challan of this job + batch saved after the test carton (its entry id)? undefined = not readable. */
export async function laterChallan(key: string, batch: number, sampleEntry: number): Promise<boolean | undefined> {
  const r = await rows<{ id: number }>(`${ENTRIES}?select=id&kind=eq.sp&job_key=eq.${encodeURIComponent(key)}&batch=eq.${batch}&id=gt.${sampleEntry}&limit=1`);
  return r ? r.length > 0 : undefined;
}
