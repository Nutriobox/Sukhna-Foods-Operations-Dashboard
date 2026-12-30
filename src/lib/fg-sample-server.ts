/** FG sample stickers before the Batch 1 quantity, server side (owner 2026-12-26). The rules are in fg-sample.ts.
 *  Reads PACT's FG report (pact_fg_receipts), the challan table (read only) and the screens' print jobs (read only);
 *  writes only its own small records and one request file for the FG robot's existing receipt reprint step.
 *  Nothing here posts, queues a challan or touches a print job of a real FG entry. */
import {
  RECEIPT_DIR, SAMPLE_COUNT, SAMPLE_DIR, cleanLayout, cleanRec, cleanWho, isUuid, newRec, pickReceipt, productLike, productOfJob, receiptRef,
  sampleFile, sampleOn, skipAllowed, tryNow, tryRefused, viewOf, type Rec, type ReceiptRow, type ReqNow, type ScreenNow, type TryNow, type View,
} from "@/lib/fg-sample";
import { cleanPick } from "@/lib/printer-calibrate";
import { noteChoice } from "@/lib/printer-choice";
import { ENTRIES, SERVICE_KEY, SUPABASE_URL, dateAllowed, DATE_RE, fgQueueOn, sb } from "@/lib/wip-entries";

const BUCKET = "fg-robot";
const auth = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

/** On only with the server setting FG_SAMPLE_FIRST=on, and only while FG challans go to the robot at all. */
// Owner 2026-12-30: replaced by the Sample stickers switch (samples of the NEW receipt after posting, fg-sample-check.ts);
// "never use previous batch details". This step (last receipt's stickers before the quantity) is off: it now reads a setting that is not set (rollback = the old line).
// export const samplesOn = (): boolean => sampleOn(process.env.FG_SAMPLE_FIRST) && fgQueueOn();
export const samplesOn = (): boolean => sampleOn(process.env.FG_SAMPLE_FIRST) && fgQueueOn();   // owner 2026-12-30 (second word): kept as before

/** A stored file: the document, null = not there, undefined = could not be read now. */
async function getJson(path: string): Promise<unknown | null | undefined> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: auth(), cache: "no-store" });
    if (r.ok) return await r.json();
    const t = await r.text();
    return r.status === 404 || /not.?found/i.test(t) ? null : undefined;
  } catch { return undefined; }
}
async function putJson(path: string, doc: unknown): Promise<boolean> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST",
      headers: auth({ "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }), body: JSON.stringify(doc), cache: "no-store" });
    return r.ok;
  } catch { return false; }
}
async function rows<T>(path: string): Promise<T[] | null> {
  try {
    const r = await sb(path);
    return r.ok ? ((await r.json()) as T[]) : null;
  } catch { return null; }
}

/** One try now: the robot's request file and, once the robot is done, what the screen did with the print job. */
async function lastNow(rec: Rec): Promise<TryNow | null | undefined> {
  const t = rec.tries[rec.tries.length - 1];
  if (!t) return null;
  const req = await getJson(`${RECEIPT_DIR}/${t.id}.json`);
  if (req === undefined) return undefined;
  let screen: ScreenNow = null;
  if (req && (req as { status?: string }).status === "done") {
    const no = (/(\d+)\s*$/.exec(t.doc) || [])[1] || "";
    const pr = await rows<{ status: string; note: string | null }>(
      `print_requests?select=status,note&ref=eq.${encodeURIComponent(receiptRef({ no: Number(no) }))}&device_id=eq.${t.device_id}&created_at=gte.${encodeURIComponent(t.at)}&order=id.desc&limit=1`);
    if (pr === null) return undefined;
    screen = pr[0] || null;
  }
  return tryNow(t, req as ReqNow, screen, Date.now());
}

/** A job's record with its state; a sample seen printed is written down once, so it stays printed for good. */
async function seen(rec: Rec, path: string): Promise<{ rec: Rec; last: TryNow | null } | undefined> {
  if (rec.done) return { rec, last: null };
  const last = await lastNow(rec);
  if (last === undefined) return undefined;
  if (last && last.state === "printed") {
    rec.done = { how: "printed", at: new Date().toISOString(), try: rec.tries[rec.tries.length - 1].id };
    await putJson(path, rec);
  }
  return { rec, last };
}

export type SampleItem = View;
/** GET ?samples=<date>: every job of the date that has a sample record. `on:false` = the page changes nothing. */
export async function samplesFor(date: string): Promise<{ ok: boolean; on: boolean; items?: Record<string, SampleItem>; error?: string }> {
  if (!samplesOn()) return { ok: true, on: false, items: {} };
  if (!DATE_RE.test(date)) return { ok: false, on: true, error: "bad_date" };
  let names: { name?: string }[];
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, { method: "POST", headers: auth({ "content-type": "application/json" }),
      body: JSON.stringify({ prefix: `${SAMPLE_DIR}/${date}/`, limit: 500 }), cache: "no-store" });
    if (!r.ok) return { ok: false, on: true, error: "unavailable" };
    names = (await r.json()) as { name?: string }[];
  } catch { return { ok: false, on: true, error: "unavailable" }; }
  const items: Record<string, SampleItem> = {};
  const files = (names || []).map((o) => String(o.name || "")).filter((n) => /^[A-Za-z0-9_-]+\.json$/.test(n));
  const all = await Promise.all(files.map(async (n) => {
    const path = `${SAMPLE_DIR}/${date}/${n}`, rec = cleanRec(await getJson(path));
    if (!rec || rec.date !== date) return null;
    const s = await seen(rec, path);
    return s ? { key: rec.job_key, view: viewOf(s.rec, s.last) } : undefined;
  }));
  if (all.some((x) => x === undefined)) return { ok: false, on: true, error: "unavailable" };   // never a half answer
  for (const x of all) if (x) items[x.key] = x.view;
  return { ok: true, on: true, items };
}

/** GET ?sample=<date>&job=<key>: one job (the page asks this while it waits for its sample). */
export async function sampleOf(date: string, jobKey: string): Promise<{ ok: boolean; on: boolean; item?: SampleItem; error?: string }> {
  if (!samplesOn()) return { ok: true, on: false };
  const path = sampleFile(date, jobKey);
  if (!path) return { ok: false, on: true, error: "bad_input" };
  const got = await getJson(path);
  if (got === undefined) return { ok: false, on: true, error: "unavailable" };
  const rec = cleanRec(got);
  if (!rec) return { ok: true, on: true, item: viewOf(null, null) };
  const s = await seen(rec, path);
  return s ? { ok: true, on: true, item: viewOf(s.rec, s.last) } : { ok: false, on: true, error: "unavailable" };
}

type Body = Record<string, unknown>;
type Ans = { status: number; body: Record<string, unknown> };
const no = (error: string, status = 409, more: Record<string, unknown> = {}): Ans => ({ status, body: { ok: false, error, ...more } });

function facts(body: Body): { date: string; jobKey: string; jobName: string; path: string } | null {
  const date = String(body.date || ""), jobKey = String(body.job_key == null ? "" : body.job_key).trim();
  const jobName = typeof body.job_name === "string" ? body.job_name.trim().slice(0, 300) : "";
  const path = sampleFile(date, jobKey);
  return path && dateAllowed(date) && Number(body.batch) === 1 ? { date, jobKey, jobName, path } : null;
}

/** POST { action:"sample", date, job_key, job_name, batch:1, device_id, layout, small, printer?, operator? }:
 *  asks the FG robot for 2 of PACT's own stickers of the product's last receipt, on that screen. Never posts. */
export async function startSample(body: Body): Promise<Ans> {
  if (!samplesOn()) return no("off");
  const f = facts(body);
  if (!f || !f.jobName) return no("bad_input", 400);
  const device = isUuid(body.device_id) ? String(body.device_id).toLowerCase() : "";
  if (!device) return no("no_screen");
  const got = await getJson(f.path);
  if (got === undefined) return no("unavailable", 503);
  const rec = cleanRec(got) || newRec(f.date, f.jobKey, f.jobName);
  const s = await seen(rec, f.path);
  if (!s) return no("unavailable", 503);
  const why = tryRefused(s.rec, s.last);
  if (why) return why === "done" ? { status: 200, body: { ok: true, state: viewOf(s.rec, s.last).state, already: true } } : no(why);
  // a sample is for a Batch 1 that has no FG challan yet: afterwards it would only be a free reprint
  const had = await rows<{ id: number }>(`${ENTRIES}?select=id&kind=eq.fg&production_date=eq.${f.date}&job_key=eq.${encodeURIComponent(f.jobKey)}&batch=eq.1&limit=1`);
  if (had === null) return no("unavailable", 503);
  if (had.length) return no("not_needed");
  const dev = await rows<{ id: string; name: string }>(`print_devices?select=id,name&id=eq.${device}&active=eq.true`);
  if (dev === null) return no("unavailable", 503);
  if (!dev.length) return no("no_screen");
  // the product's last receipt, from PACT's own FG report (never from the page)
  const product = productOfJob(f.jobName), like = productLike(product);
  let hit = null;
  if (like) {
    // a first sieve by the product's words (newest first); pickReceipt then compares the whole name
    const found = await rows<ReceiptRow>(`pact_fg_receipts?select=job_name,batch_no,product_code,product_name,entries`
      + `&or=(job_name.ilike.*${like}*,product_name.ilike.*${like}*)&order=last_doc_date.desc.nullslast&limit=1000`);
    if (found === null) return no("unavailable", 503);
    hit = pickReceipt(found, product);
  }
  const now = new Date().toISOString(), by = cleanWho(body.operator);
  if (!hit) {
    // nothing of this product was ever received in PACT: there is no sticker to show, so the box opens
    s.rec.done = { how: "none", at: now, by };
    if (!(await putJson(f.path, s.rec))) return no("unavailable", 503);
    return { status: 200, body: { ok: true, state: "none" } };
  }
  const layout = cleanLayout(body.layout), small = body.small === true, id = crypto.randomUUID();
  // the same request file as "Reprint stickers" of a receipt entered in PACT (fg-print reprint_receipt), for 2 stickers
  const reqDoc = { id, status: "pending", what: "stickers", doc: hit.doc, code: hit.code, product_name: hit.name, qty: hit.qty,
    job_name: hit.job_name, batch: hit.batch, batch_alloc: `Batch ${hit.batch}`, date: hit.date, device_id: device, device_name: dev[0].name, at: now,
    count: SAMPLE_COUNT, layout, small, sample: `${f.date}/${f.jobKey}` };
  // the try is written down first: a request the robot runs is then always known to the record
  s.rec.tries.push({ id, at: now, doc: hit.doc, code: hit.code, product: hit.name, layout, small, device_id: device, device_name: dev[0].name, by });
  if (!s.rec.job_name) s.rec.job_name = f.jobName;
  if (!(await putJson(f.path, s.rec))) return no("unavailable", 503);
  const pick = cleanPick(body.printer);
  await noteChoice(receiptRef(hit), pick && pick.device_id === device ? pick : null);   // the printer chosen in the popup
  if (!(await putJson(`${RECEIPT_DIR}/${id}.json`, reqDoc))) return no("unavailable", 503);
  return { status: 200, body: { ok: true, state: "waiting", id, doc: hit.doc, device: dev[0].name } };
}

/** POST { action:"sample_skip", date, job_key, batch:1, operator?, why? }: after a sample that failed, the operator
 *  goes on without one. Written down with the name and the reason the sample gave. */
export async function skipSample(body: Body): Promise<Ans> {
  if (!samplesOn()) return no("off");
  const f = facts(body);
  if (!f) return no("bad_input", 400);
  const got = await getJson(f.path);
  if (got === undefined) return no("unavailable", 503);
  const rec = cleanRec(got);
  if (!rec) return no("not_tried");
  const s = await seen(rec, f.path);
  if (!s) return no("unavailable", 503);
  if (s.rec.done || (s.last && s.last.state === "printed")) return { status: 200, body: { ok: true, state: viewOf(s.rec, s.last).state, already: true } };
  if (!skipAllowed(s.rec, s.last)) return no(s.last && s.last.state === "waiting" ? "waiting" : "not_tried");
  s.rec.done = { how: "skipped", at: new Date().toISOString(), by: cleanWho(body.operator), why: String(s.last?.step || "").slice(0, 200) };
  if (!(await putJson(f.path, s.rec))) return no("unavailable", 503);
  return { status: 200, body: { ok: true, state: "skipped" } };
}
