/** FG one-time sample per batch, server side (owner 31 Dec 2026). Rules: src/lib/fg-one-sample.ts. */
import { neverPrinted } from "@/lib/fg-print";
import { claimPath, docOf, osPath, robotFailed, viewOf, type OsDoc, type OsView } from "@/lib/fg-one-sample";
import { ENTRIES, FG_PRINT_JOBS, FG_QUEUE, SERVICE_KEY, SUPABASE_URL, sb } from "@/lib/wip-entries";

const BUCKET = "fg-robot";
const auth = () => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` });

/** null = no record; undefined = not readable now (the caller stops: never guessed). */
export async function readDoc(key: string, batch: number): Promise<OsDoc | null | undefined> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${osPath(key, batch)}?t=${Date.now()}`, { headers: auth(), cache: "no-store" });
    if (r.ok) return docOf(await r.json().catch(() => null)) ?? undefined;
    const t = await r.text();
    return r.status === 404 || /not.?found/i.test(t) ? null : undefined;
  } catch { return undefined; }
}
export async function writeDoc(d: OsDoc): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${osPath(d.key, d.batch)}`, { method: "POST",
        headers: { ...auth(), "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }, body: JSON.stringify(d), cache: "no-store" });
      if (r.ok) return true;
    } catch { /* tried again once */ }
  }
  return false;
}

async function rows<T>(path: string): Promise<T[] | null> {
  try { const r = await sb(path); return r.ok ? ((await r.json()) as T[]) : null; } catch { return null; }
}

export type OsStatus = { view: OsView; ref: string | null; entry_id: number | null; pact_doc: string | null; note: string | null; doc: OsDoc | null };

/** The sample challan's PACT and print state. undefined = not readable now. */
export async function statusOf(d: OsDoc | null): Promise<OsStatus | undefined> {
  if (!d) return { view: "none", ref: null, entry_id: null, pact_doc: null, note: null, doc: null };
  if (d.state !== "sample") return { view: viewOf(d, null, true, false), ref: d.ref, entry_id: d.entry_id, pact_doc: null, note: null, doc: d };
  const q = await rows<{ status: string; pact_doc: string | null; note: string | null }>(`${FG_QUEUE}?select=status,pact_doc,note&entry_id=eq.${d.entry_id}`);
  const j = await rows<{ status: string; note: string | null }>(`${FG_PRINT_JOBS}?select=status,note&entry_id=eq.${d.entry_id}`);
  const pr = await rows<{ status: string; note: string | null }>(`print_requests?select=status,note&ref=eq.${encodeURIComponent(d.ref)}&order=id.desc&limit=20`);
  if (!q || !j || !pr) return undefined;
  const qq = q[0] || null, job = j[0] || null;
  const printed = !neverPrinted(job?.status, pr.map((x) => x.status));
  const lastPr = pr.find((x) => x.status !== "cancelled");
  // owner 31 Dec 2026: the robot could not make the sticker (its report says so) = failed too, not "printing" for ever
  const robot = qq?.status === "done" && !printed ? robotFailed(job, await robotSticker(d.ref)) : null;
  const failed = job?.status === "failed" || lastPr?.status === "failed" || !!robot;
  return { view: viewOf(d, qq, printed, failed), ref: d.ref, entry_id: d.entry_id, pact_doc: qq?.pact_doc || null,
    note: (failed ? (lastPr?.status === "failed" ? lastPr.note : robot || job?.note) : qq?.status === "failed" ? qq.note : null) || null, doc: d };
}

/** The robot's report of a challan (Storage <ref>/report.json): its "sticker" part, or null. */
async function robotSticker(ref: string): Promise<{ ok?: boolean; error?: string } | null> {
  if (!/^DASH-FG-\d+$/.test(ref)) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${ref}/report.json?t=${Date.now()}`, { headers: auth(), cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json().catch(() => null)) as { sticker?: { ok?: boolean; error?: string } } | null;
    return j && j.sticker && typeof j.sticker === "object" ? j.sticker : null;
  } catch { return null; }
}

/** owner 31 Dec 2026 ("automatic printing without repeated manual retries; never repost"): the test label's sticker
 *  asked from the robot once more, by itself, when its first try failed. Only the print job (no PACT post), only once per
 *  batch (auto_retry_at written first). */
export async function autoRetrySticker(d: OsDoc): Promise<boolean> {
  if (d.state !== "sample" || d.auto_retry_at) return false;
  const now = new Date().toISOString();
  if (!(await writeDoc({ ...d, auto_retry_at: now }))) return false;
  const r = await reprintSample(d, "reprint requested (test label sticker, automatic retry)");
  return r.ok;
}

/** The sample receipt's 1 sticker printed again, with no code (owner 31 Dec: first quantity of the batch). The same
 *  two steps as the FG page's Reprint stickers: the robot's print job asked again, and the screen's last file queued again. */
export async function reprintSample(d: OsDoc, why = "reprint requested (sample of the first quantity)"): Promise<{ ok: boolean; note: string }> {
  const now = new Date().toISOString();
  const q = await rows<{ status: string; pact_doc: string | null }>(`${FG_QUEUE}?select=status,pact_doc&entry_id=eq.${d.entry_id}`);
  if (!q || !q[0] || q[0].status !== "done") return { ok: false, note: "sample not posted" };
  const j = await rows<{ status: string; reprints: number }>(`${FG_PRINT_JOBS}?select=status,reprints&entry_id=eq.${d.entry_id}`);
  if (!j) return { ok: false, note: "print job not readable" };
  const job = j[0] || null;
  const r = job
    ? await sb(`${FG_PRINT_JOBS}?entry_id=eq.${d.entry_id}&status=eq.${encodeURIComponent(job.status)}`, { method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "pending", note: why, reprints: (Number(job.reprints) || 0) + 1, updated_at: now }) })
    : await sb(FG_PRINT_JOBS, { method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ entry_id: d.entry_id, ref: d.ref, status: "pending", note: why }) });
  type SR = { device_id: string; kind: string; ref: string; entry_id: number; size: string; file_path: string; bytes: number; status: string; note: string | null };
  const srs = (await rows<SR>(`print_requests?select=device_id,kind,ref,entry_id,size,file_path,bytes,status,note&ref=eq.${encodeURIComponent(d.ref)}&order=id.desc&limit=20`)) || [];
  const last = srs.find((x) => x.status !== "cancelled");
  let screen = false;
  if (last) {
    const { status: _s, note: _n, ...rest } = last;
    const w = await sb("print_requests", { method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ ...rest, status: "queued", note: "sample reprint (first quantity)" }) }).catch(() => null);
    screen = !!w && w.ok;
  }
  return { ok: r.ok || screen, note: screen ? "sent to the screen again" : r.ok ? "sent to the FG robot" : "not queued" };
}

export type Claim = { ck: string | null; qty?: number; at: string };
/** "won" = this request made the claim; "taken" = another request made it first (its claim is returned);
 *  "error" = the store did not answer (the caller stops: nothing is guessed). */
export async function claim(key: string, batch: number, what: "adjust" | "sample", c: Claim, overwrite = false):
  Promise<{ state: "won" } | { state: "taken"; claim: Claim | null } | { state: "error" }> {
  const path = claimPath(key, batch, what);
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST",
      headers: { ...auth(), "content-type": "application/json", "x-upsert": overwrite ? "true" : "false", "cache-control": "no-cache" }, body: JSON.stringify(c), cache: "no-store" });
    if (r.ok) return { state: "won" };
    const t = await r.text();
    if (r.status === 409 || /duplicate|already exists|409/i.test(t)) {
      const g = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: auth(), cache: "no-store" });
      const v = g.ok ? ((await g.json().catch(() => null)) as Claim | null) : null;
      return { state: "taken", claim: v && typeof v === "object" ? v : null };
    }
    return { state: "error" };
  } catch { return { state: "error" }; }
}

/** Is the challan of a test label record still there? (a deleted test challan = stale record). undefined = not readable. */
export async function entryExists(id: number): Promise<boolean | undefined> {
  const r = await rows<{ id: number }>(`${ENTRIES}?select=id&id=eq.${id}`);
  return r ? r.length > 0 : undefined;
}
/** Has Batch 1 of this job any FG challan of ours already (any day)? undefined = not readable. */
export async function hasFgChallan(key: string, batch: number): Promise<boolean | undefined> {
  const r = await rows<{ id: number }>(`${ENTRIES}?select=id&kind=eq.fg&job_key=eq.${encodeURIComponent(key)}&batch=eq.${batch}&limit=1`);
  return r ? r.length > 0 : undefined;
}
