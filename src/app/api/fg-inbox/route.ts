/**
 * FG challans -> PACT queue (owner 2026-12-07: "build FG queue"). Same shape as /api/wip-inbox,
 * but its own table (fg_pact_queue) and switch (env FG_PACT_QUEUE=on), so WIP is untouched.
 * The FG robot (pact-worker/wip_agent.py with WIP_KIND=fg, AWS desktop) saves each queued
 * challan in PACT as "FG Receipt from Production".
 *
 *   POST { date, kind:"fg", entries:[...] } -> saves the challans (wip_challan_entries, kind fg)
 *        and, when the switch is on, queues them (status pending). Switch off = save only.
 *        entries[].stickers (owner 2026-12-11) = the "Stickers" box, kept in fg_print_jobs for the
 *        print after the post (empty = the challan qty); see /api/fg-print.
 *        entries[].small_stickers (owner 2026-12-17, size only since 2026-12-19) = how many packs print on the
 *        50 x 50 mm roll; the rest 100 x 100 mm. Whole number, at most the qty; kept in fg_print_jobs.
 *        entries[].sticker_layout (owner 2026-12-19) = PACT's Print Layout the robot picks; empty = FG Label.
 *   POST { action:"retry", entry_id }      -> failed (or never queued) challan back to pending
 *   POST { action:"update", entry_id, qty } -> new qty while the challan is not yet in PACT.
 *        Once PACT has it (done) the qty is changed in PACT by hand (409 "posted"): the FG robot
 *        does not edit saved FG receipts.
 *   GET  ?date=YYYY-MM-DD -> { ok, enabled, items: { <entry_id>: { status, pact_doc, note, qty, attempts } } }
 * Nothing here touches PACT.
 */
import { layoutOf, smallOf } from "@/lib/fg-print";
import { deviceIdOf } from "@/lib/print-devices";
import { cleanPick } from "@/lib/printer-calibrate";
import { noteChoice } from "@/lib/printer-choice";
import { noteTx as noteSampleTx } from "@/lib/fg-sample-check-server";
import { OS_BATCH, adjustedDoc, cleanBatch, cleanKey, planLine, sampleDoc, type OsDoc, type Plan } from "@/lib/fg-one-sample";
import { claim, entryExists, hasFgChallan, readDoc, reprintSample, writeDoc } from "@/lib/fg-one-sample-server";
import { batchGate } from "@/lib/fg-batch-gate";
import { lowerFacts } from "@/lib/fg-batch-gate-server";
import { txApplies, txEditGate, txRetryEnd, txRetryGate, txSave, txStopped } from "@/lib/production-tx-server";
import { loadServers } from "@/lib/screen-servers";
import {
  ENTRIES, FG_QUEUE, SERVICE_KEY, SUPABASE_URL, dateAllowed, DATE_RE, fgQueueOn, fgRefFor,
  addFgPrintJobs, insertEntries, json, queueFgEntries, sb, stickersOf, toRows, type InEntry,
} from "@/lib/wip-entries";

export const dynamic = "force-dynamic";

type QRow = { entry_id: number; status: string; pact_doc: string | null; note: string | null; qty: number; attempts: number };

export async function GET(req: Request) {
  const date = new URL(req.url).searchParams.get("date") || "";
  if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (!fgQueueOn()) return json({ ok: true, enabled: false, items: {} });
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const r = await sb(`${FG_QUEUE}?select=entry_id,status,pact_doc,note,qty,attempts&production_date=eq.${date}&order=id.asc`);
    if (!r.ok) return json({ ok: false, error: "unavailable" });
    const items: Record<string, Omit<QRow, "entry_id">> = {};
    for (const q of (await r.json()) as QRow[]) {
      items[q.entry_id] = { status: q.status, pact_doc: q.pact_doc, note: q.note, qty: Number(q.qty), attempts: q.attempts };
    }
    return json({ ok: true, enabled: true, items });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: true, saved: false, source: "not_connected" });
  let body: { date?: unknown; entries?: unknown; action?: unknown; entry_id?: unknown; qty?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  if (body?.action === "retry") return retry(Number(body.entry_id), (body as { printer?: unknown }).printer, (body as { device_id?: unknown }).device_id);
  if (body?.action === "update") return update(Number(body.entry_id), Number(body.qty));

  const date = typeof body?.date === "string" ? body.date : "";
  if (!dateAllowed(date)) return json({ ok: false, error: "bad_date" }, 400);
  const raw = Array.isArray(body?.entries) ? (body.entries as (InEntry & { stickers?: unknown; small_stickers?: unknown; device_id?: unknown; sticker_layout?: unknown; printer?: unknown; sample?: unknown })[]) : [];
  // owner 31 Dec 2026 (fg-one-sample.ts): the one-time 1-unit sample of a batch, and its first quantity posted as qty - 1.
  // Decided and written down BEFORE anything is saved or queued, so a repeat never deducts or reprints twice.
  const os = await oneSamplePlan(raw as OsIn[]);
  if ("stop" in os) return os.stop;
  // owner 31 Dec 2026 (fg-batch-gate.ts): Batch 2 onward only after the batch before has a real quantity confirmed in PACT
  for (const e of raw as OsIn[]) {
    const key = cleanKey(e.item_code), batch = cleanBatch(e.batch);
    if (!key || !batch || batch <= 1) continue;
    const facts = await lowerFacts(key, typeof e.item_name === "string" ? e.item_name : null, batch);
    if (facts === undefined) return json({ ok: false, error: "batch_unreadable", k: `${key}|${batch}` }, 503);   // never guessed
    const g = batchGate(batch, facts);
    if (!g.ok) return json({ ok: false, error: "batch_locked", k: `${key}|${batch}`, wait: "wait" in g ? g.wait : 1 }, 409);
  }
  const rows = toRows(date, "fg", raw);
  if (typeof rows === "string") return json({ ok: false, error: rows }, 400);
  const stickers = raw.map((e) => stickersOf(e.stickers));
  if (stickers.includes("bad")) return json({ ok: false, error: "bad_entry" }, 400);
  const smalls = raw.map((e) => smallOf(e.small_stickers, e.challan_wip));   // owner 2026-12-17: big + small stickers
  if (smalls.includes("bad")) return json({ ok: false, error: "bad_entry" }, 400);
  const devices = raw.map((e) => deviceIdOf(e.device_id));   // owner 2026-12-18: the app device that submitted it
  if (devices.includes("bad")) return json({ ok: false, error: "bad_entry" }, 400);

  const layouts = raw.map((e) => layoutOf(e.sticker_layout));   // owner 2026-12-19: PACT sticker type
  if (layouts.includes("bad")) return json({ ok: false, error: "bad_entry" }, 400);

  // owner 2026-12-26 (production-tx.ts): one key per challan line. The same Submit sent again (answer lost, page
  // opened again) gets the challan it already made, not a second one. Off / not listed / no key = as before.
  // (the screen's server is read first only when the record is in use for this screen: otherwise as before, at queueing)
  const servers = fgQueueOn() && txApplies("fg", raw) ? await loadServers(devices as (string | null)[], sb) : null;
  const tx = fgQueueOn() ? await txSave("fg", rows, raw, servers || []) : null;
  if (txStopped(tx)) return tx.stop;
  const saved = tx ? tx.saved : await insertEntries(rows);
  if (!saved) return json({ ok: true, saved: false, source: "not_connected" });
  // owner 2026-12-24: the printer chosen in the popup, noted before the challan is queued so the robot cannot be first
  await Promise.all(saved.map((r, i) => { const pick = !tx || tx.fresh[i] ? cleanPick(raw[i]?.printer) : null; return pick ? noteChoice(fgRefFor(r.id), pick) : null; }));
  // owner 2026-12-30: the Sample stickers ON / OFF this challan was submitted with, kept for it (refresh, switch changed
  // later) and written before it is queued. Only ON is written; no record = printed in full as before.
  // owner 31 Dec: the new sample challan's record, before it is queued; not written = not queued (nothing posts)
  const osOk = await Promise.all(os.lines.map((L, i) => L.plan.kind !== "sample" || !saved[i] ? true
    : writeDoc(sampleDoc(L.key!, L.batch!, fgRefFor(saved[i].id), saved[i].id, date, typeof devices[i] === "string" ? devices[i] as string : null, new Date().toISOString()))));
  if (osOk.includes(false)) return json({ ok: false, error: "sample_record" }, 503);
  await Promise.all(saved.map((r, i) => (!tx || tx.fresh[i]) && raw[i]?.sample === true ? noteSampleTx(fgRefFor(r.id), true, typeof devices[i] === "string" ? devices[i] as string : null) : null));
  // owner 2026-12-23 (stage 1, record only): the robot box of the submitting screen goes on the queue row
  const queued = fgQueueOn() ? await queueFgEntries(saved, tx && !tx.loose ? tx.servers : servers || await loadServers(devices as (string | null)[], sb)) : false;
  if (queued) await addFgPrintJobs(saved, stickers as (number | null)[], smalls as (number | null)[], devices as (string | null)[], layouts as (string | null)[]);
  // the sample receipt's 1 sticker again, once, for a first quantity (no code); a failure is shown on the page with a button
  const reprinted = await Promise.all(os.lines.map(async (L) => {
    if (L.plan.kind !== "first" || !L.plan.reprint || !L.doc || !queued) return null;
    const r = await reprintSample(L.doc);
    if (r.ok) await writeDoc({ ...L.doc, reprint_at: new Date().toISOString(), reprint_note: r.note });
    return { k: `${L.doc.key}|${L.doc.batch}`, ok: r.ok };
  }));
  return json({
    ok: true, saved: true, count: saved.length, queued,
    // typed: the first quantity as the operator typed it (qty is what goes to PACT: typed - 1), so the page finds its line
    items: saved.map((r, i) => ({ id: r.id, ref: fgRefFor(r.id), at: isoAt(r.client_at), qty: Number(r.qty), k: `${r.job_key}|${r.batch}`,
      typed: os.lines[i]?.plan.kind === "first" ? os.lines[i].typed : undefined })),
    one_sample: os.lines.some((L) => L.plan.kind !== "normal") ? os.lines.map((L, i) => ({ k: L.key ? `${L.key}|${L.batch}` : null, plan: L.plan.kind,
      typed: L.typed, posted: Number(raw[i]?.challan_wip), reprint: reprinted[i] ? reprinted[i]!.ok : null })) : undefined,
  });
}

type OsIn = InEntry & { one_sample?: unknown; client_key?: unknown; small_stickers?: unknown; stickers?: unknown };
type OsLine = { key: string | null; batch: number | null; doc: OsDoc | null; plan: Plan; typed: number };
/** Reads each line's batch record and turns a first quantity into qty - 1 (raw is changed in place).
 *  owner 31 Dec safety fixes: (1) Batch 1 with no FG yet is refused here until its test label is verified, whatever
 *  page sent it; (2) the one-time deduction and the test label challan are claimed with create-only files, so two
 *  screens at the same moment can never both get them. Other batches: exactly as before. */
async function oneSamplePlan(raw: OsIn[]): Promise<{ stop: Response } | { lines: OsLine[] }> {
  const lines: OsLine[] = [];
  const stop = (error: string, k: string, extra: Record<string, unknown> = {}, code = 409) => ({ stop: json({ ok: false, error, k, ...extra }, code) });
  const now = () => new Date().toISOString();
  for (const e of raw) {
    const key = cleanKey(e.item_code), batch = cleanBatch(e.batch), qty = Number(e.challan_wip), isSample = e.one_sample === "sample";
    if (!key || !batch || !Number.isFinite(qty)) { lines.push({ key, batch, doc: null, plan: { kind: "normal" }, typed: qty }); continue; }
    const k = `${key}|${batch}`, ck = typeof e.client_key === "string" ? e.client_key : null;
    if (batch !== OS_BATCH) {
      if (isSample) return stop("sample_qty", k);   // no test label on other batches
      lines.push({ key, batch, doc: null, plan: { kind: "normal" }, typed: qty }); continue;
    }
    let doc = await readDoc(key, batch);
    if (doc === undefined) return stop("sample_unreadable", k, {}, 503);   // never guessed
    if (doc && doc.state === "sample") {
      const there = await entryExists(doc.entry_id);
      if (there === undefined) return stop("sample_unreadable", k, {}, 503);
      if (!there) doc = null;   // its test challan was removed (e.g. a preview test): the record no longer counts
    }
    let plan = planLine(doc, qty, isSample, ck);
    if (plan.kind === "normal" && !doc) {
      // safety fix 1: Batch 1 with Punched FG = 0 and no challan of ours takes no quantity before the test label
      const pq = e.pact_qty === null || e.pact_qty === undefined || e.pact_qty === "" ? 0 : Number(e.pact_qty);
      if (!(pq > 0)) {
        const had = await hasFgChallan(key, batch);
        if (had === undefined) return stop("sample_unreadable", k, {}, 503);
        if (!had) return stop("sample_required", k);
      }
    }
    if (plan.kind === "sample") {
      const c = await claim(key, batch, "sample", { ck, at: now() });
      if (c.state === "error") return stop("sample_record", k, {}, 503);
      if (c.state === "taken" && !(c.claim && ck && c.claim.ck === ck)) {
        // another screen claimed it: refused, unless that claim is over 15 minutes old and left no live record
        // (its test challan was removed, e.g. a preview test), then it is taken over
        const age = c.claim ? Date.now() - Date.parse(c.claim.at) : Infinity;
        if (!(age > 15 * 60 * 1000)) return stop("sample_exists", k);
        const fresh = await claim(key, batch, "sample", { ck, at: now() }, true);
        if (fresh.state !== "won") return stop("sample_record", k, {}, 503);
      }
    }
    if (plan.kind === "refuse") return stop(plan.error, k, { ref: doc?.ref });
    if (plan.kind === "sample_again") return stop("sample_exists", k, { ref: plan.ref });
    if (plan.kind === "first" && doc && doc.state === "verified") {
      // safety fix 2: only the request that creates the claim takes the unit off
      const c = await claim(key, batch, "adjust", { ck, qty, at: now() });
      if (c.state === "error") return stop("sample_record", k, {}, 503);
      if (c.state === "taken") {
        const same = !!c.claim && !!ck && c.claim.ck === ck && Number(c.claim.qty) === qty;
        plan = same ? { kind: "first", post: qty - 1, reprint: !doc.reprint_at } : { kind: "normal" };
        if (!same) { lines.push({ key, batch, doc, plan, typed: qty }); continue; }
      }
      const d = adjustedDoc(doc, qty, ck, now());
      if (!(await writeDoc(d))) return stop("sample_record", k, {}, 503);
      doc = d;
    }
    lines.push({ key, batch, doc, plan, typed: qty });
  }
  for (let i = 0; i < raw.length; i++) {
    const L = lines[i], e = raw[i];
    if (L.plan.kind !== "first" || !L.doc) continue;
    const post = L.plan.post;
    e.challan_wip = post;
    const sm = Number(e.small_stickers); if (Number.isFinite(sm) && sm > post) e.small_stickers = post;
    const st = Number(e.stickers); if (e.stickers !== null && e.stickers !== undefined && Number.isFinite(st) && st > post) e.stickers = post;
  }
  return { lines };
}

function isoAt(v: string | null) {
  const d = v ? new Date(v) : null;
  return d && !isNaN(d.getTime()) ? d.toISOString() : v;
}

async function entryById(id: number) {
  const r = await sb(`${ENTRIES}?select=id,production_date,kind,job_key,job_name,batch,qty,client_at,pact_qty&id=eq.${id}`);
  if (!r.ok) return null;
  return ((await r.json()) as { id: number; production_date: string; kind: string; job_key: string; job_name: string | null; batch: number; qty: number; client_at: string | null; pact_qty: number | null }[])[0] || null;
}
async function queueRow(entryId: number) {
  const r = await sb(`${FG_QUEUE}?select=id,status,qty,pact_doc,note,started_at,updated_at&entry_id=eq.${entryId}`);
  if (!r.ok) throw new Error("queue " + r.status);
  return ((await r.json()) as { id: number; status: string; qty: number; pact_doc: string | null; note: string | null; started_at: string | null; updated_at: string | null }[])[0] || null;
}

async function retry(entryId: number, printer?: unknown, device?: unknown) {
  if (!fgQueueOn()) return json({ ok: false, error: "disabled" }, 400);
  if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);
  let gate: Awaited<ReturnType<typeof txRetryGate>> | { server: undefined } | null = null;
  try {
    const pick = cleanPick(printer);
    if (pick) await noteChoice(fgRefFor(entryId), pick);
    const q = await queueRow(entryId);
    // owner 2026-12-26: no Retry while the PACT result of this challan is not known (production-tx.ts)
    // owner 2026-12-28: and not while the screen that presses it still has another challan with the robot
    gate = !q || q.status === "failed" ? await txRetryGate("fg", entryId, q, device) : { server: undefined };
    if (txStopped(gate)) return gate.stop;
    if (!q) {
      const e = await entryById(entryId);
      if (!e || e.kind !== "fg") return json({ ok: false, error: "not_found" }, 404);
      const ok = await queueFgEntries([{ ...e, qty: Number(e.qty) }], gate.server ? [gate.server] : []);   // its own server, as at Submit
      if (ok && "used" in gate && gate.used) await gate.used();
      return json({ ok, status: "pending", key: ("key" in gate && gate.key) || undefined });
    }
    if (q.status !== "failed") return json({ ok: true, status: q.status, unchanged: true });
    const r = await sb(`${FG_QUEUE}?entry_id=eq.${entryId}&status=eq.failed`, {
      method: "PATCH", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "pending", note: "retry requested", updated_at: new Date().toISOString() }),
    });
    if (r.ok && "used" in gate && gate.used) await gate.used();   // an MIS "not posted" decision is used up only now
    return json({ ok: r.ok, status: "pending", key: ("key" in gate && gate.key) || undefined });
  } catch {
    return json({ ok: false, error: "unavailable" });
  } finally {
    await txRetryEnd(gate);   // the screen's turn is given back
  }
}

async function update(entryId: number, qty: number) {
  if (!Number.isInteger(entryId) || entryId < 1 || !Number.isFinite(qty) || qty <= 0 || qty >= 1e8) {
    return json({ ok: false, error: "bad_input" }, 400);
  }
  try {
    const e = await entryById(entryId);
    if (!e || e.kind !== "fg") return json({ ok: false, error: "not_found" }, 404);
    if (!dateAllowed(e.production_date)) return json({ ok: false, error: "bad_date" }, 400);
    const q = fgQueueOn() ? await queueRow(entryId) : null;
    if (q && q.status === "processing") return json({ ok: false, error: "busy" }, 409);
    if (q && q.status === "done") return json({ ok: false, error: "posted", pact_doc: q.pact_doc }, 409);
    // owner 2026-12-26: a challan whose PACT result is not known is not edited either (production-tx.ts)
    const stop = await txEditGate("fg", entryId, q);
    if (stop) return stop;
    const now = new Date().toISOString();
    const r1 = await sb(`${ENTRIES}?id=eq.${entryId}`, {
      method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ qty, updated_at: now }),
    });
    if (!r1.ok) return json({ ok: false, error: "unavailable" });
    if (q) {
      // Failed stays Failed with the new qty until Retry (manual retry only, as on WIP).
      const status = q.status === "failed" ? "failed" : "pending";
      const r2 = await sb(`${FG_QUEUE}?entry_id=eq.${entryId}&status=eq.${q.status}`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ qty, status, note: status === "failed" ? `qty changed to ${qty}; press Retry to send it to PACT` : "qty changed", updated_at: now }),
      });
      if (!r2.ok) return json({ ok: false, error: "unavailable" });
      return json({ ok: true, entry_id: entryId, qty, status });
    }
    return json({ ok: true, entry_id: entryId, qty, status: null });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
