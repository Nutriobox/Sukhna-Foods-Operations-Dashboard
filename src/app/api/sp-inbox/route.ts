/**
 * Stock Secondary Packing challans -> PACT queue (owner 2026-12-10: one robot per module). Same shape
 * as /api/fg-inbox, but its own table (sp_pact_queue, sql/sp_pact_queue.sql) and switch
 * (env SP_PACT_QUEUE=on), so the WIP and FG robots never see a Secondary Packing row.
 * The Secondary Packing robot (pact-worker/fg-desktop/sp_desktop.py, run by fg_watch.py on the box
 * whose module.txt is "sp") saves each queued challan in PACT.
 *
 *   POST { date, kind:"sp", entries:[...] } -> saves the challans (wip_challan_entries, kind sp)
 *        and, when the switch is on, queues them (status pending). Switch off = save only (as before).
 *   POST { action:"retry", entry_id }      -> failed (or never queued) challan back to pending
 *   POST { action:"update", entry_id, qty } -> new qty while the challan is not yet in PACT.
 *        Once PACT has it (done) the qty is changed in PACT by hand (409 "posted").
 *   GET  ?date=YYYY-MM-DD -> { ok, enabled, items: { <entry_id>: { status, pact_doc, note, qty, attempts } } }
 * Nothing here touches PACT.
 */
import { cleanPick } from "@/lib/printer-calibrate";
import { noteChoice } from "@/lib/printer-choice";
import { txApplies, txEditGate, txRetryEnd, txRetryGate, txSave, txStopped } from "@/lib/production-tx-server";
import { loadServers, screenIdOf } from "@/lib/screen-servers";
import {
  ENTRIES, SP_QUEUE, SERVICE_KEY, SUPABASE_URL, dateAllowed, DATE_RE, spQueueOn, spRefFor,
  insertEntries, json, queueSpEntries, sb, toRows, type InEntry,
} from "@/lib/wip-entries";
import { adjustedDoc, cleanBatch, cleanKey, planLine, sampleDoc, verifiedDoc, type OsDoc, type Plan } from "@/lib/fg-one-sample";
import { SP_OS_BATCH } from "@/lib/sp-one-sample";
import { claim, entryExists, hasSpChallan, laterChallan, markSingle, printAgain, readDoc, reprintSample, statusOf, writeDoc } from "@/lib/sp-one-sample-server";
import { otpDone, otpStep } from "@/lib/reprint-otp-server";

export const dynamic = "force-dynamic";

type QRow = { entry_id: number; status: string; pact_doc: string | null; note: string | null; qty: number; attempts: number };

export async function GET(req: Request) {
  const u = new URL(req.url);
  // owner 1 Jan 2027: the one-time test carton of each carton job (sp-one-sample.ts); keys = "job|batch,job|batch"
  if (u.searchParams.get("onesample") !== null) return oneSampleGet(String(u.searchParams.get("keys") || ""));
  const date = u.searchParams.get("date") || "";
  if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (!spQueueOn()) return json({ ok: true, enabled: false, items: {} });
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const r = await sb(`${SP_QUEUE}?select=entry_id,status,pact_doc,note,qty,attempts&production_date=eq.${date}&order=id.asc`);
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
  if (typeof body?.action === "string" && /^onesample_(verify|first1|reprint|printagain)$/.test(body.action)) return oneSampleAction(body as Record<string, unknown>);

  const date = typeof body?.date === "string" ? body.date : "";
  if (!dateAllowed(date)) return json({ ok: false, error: "bad_date" }, 400);
  const raw = Array.isArray(body?.entries) ? (body.entries as (InEntry & { device_id?: unknown; printer?: unknown })[]) : [];
  const rows0 = toRows(date, "sp", raw);
  if (typeof rows0 === "string") return json({ ok: false, error: rows0 }, 400);
  // owner 1 Jan 2027: the test carton of Batch 1, and the first quantity after it (qty - 1); queue off = as before
  const os = spQueueOn() ? await oneSamplePlan(raw as OsIn[]) : { lines: [] as OsLine[] };
  if ("stop" in os) return os.stop;
  const rows = os.lines.some((L) => L.plan.kind === "first") ? toRows(date, "sp", raw) : rows0;
  if (typeof rows === "string") return json({ ok: false, error: rows }, 400);

  // owner 2026-12-26 (production-tx.ts): one key per challan line. The same Submit sent again (answer lost, page
  // opened again) gets the challan it already made, not a second one. Off / not listed / no key = as before.
  // (the screen's server is read first only when the record is in use for this screen: otherwise as before, at queueing)
  const servers = spQueueOn() && txApplies("sp", raw) ? await loadServers(raw.map((e) => screenIdOf(e?.device_id)), sb) : null;
  const tx = spQueueOn() ? await txSave("sp", rows, raw, servers || []) : null;
  if (txStopped(tx)) return tx.stop;
  const saved = tx ? tx.saved : await insertEntries(rows);
  if (!saved) return json({ ok: true, saved: false, source: "not_connected" });
  // owner 2026-12-24: the printer chosen in the popup, noted before the challan is queued so the robot cannot be first
  await Promise.all(saved.map((r, i) => { const pick = !tx || tx.fresh[i] ? cleanPick(raw[i]?.printer) : null; return pick ? noteChoice(spRefFor(r.id), pick) : null; }));
  // owner 2026-12-23 (stage 1, record only): the robot box of the submitting screen goes on the queue row.
  // A missing or odd device id records nothing; the challan is saved and queued exactly as before.
  // owner 1 Jan 2027: the test carton's record and its "print once" mark, before it is queued; not written = not queued
  const osOk = await Promise.all(os.lines.map(async (L, i) => {
    if (L.plan.kind !== "sample" || !saved[i]) return true;
    const ref = spRefFor(saved[i].id), dev = typeof raw[i]?.device_id === "string" ? raw[i].device_id as string : null;
    return (await markSingle(ref)) && (await writeDoc(sampleDoc(L.key!, L.batch!, ref, saved[i].id, date, dev, new Date().toISOString())));
  }));
  if (osOk.includes(false)) return json({ ok: false, error: "sample_record" }, 503);
  // the first quantity's challan noted on the record: the deduction is used up (a repeat can never take it again)
  await Promise.all(os.lines.map((L, i) => L.plan.kind === "first" && L.doc && saved[i] ? writeDoc({ ...L.doc, first_entry: saved[i].id } as OsDoc) : null));
  const queued = spQueueOn() ? await queueSpEntries(saved, tx && !tx.loose ? tx.servers : servers || await loadServers(raw.map((e) => screenIdOf(e?.device_id)), sb)) : false;
  // the test carton's 2 production stickers, once, for a first quantity (no code, no PACT entry); a failure shows a button
  const reprinted = await Promise.all(os.lines.map(async (L) => {
    if (L.plan.kind !== "first" || !L.plan.reprint || !L.doc || !queued) return null;
    const r = await reprintSample(L.doc);
    if (r.ok) await writeDoc({ ...L.doc, reprint_at: new Date().toISOString(), reprint_note: r.note });
    return { ok: r.ok };
  }));
  return json({
    ok: true, saved: true, count: saved.length, queued,
    items: saved.map((r, i) => ({ id: r.id, ref: spRefFor(r.id), at: isoAt(r.client_at), qty: Number(r.qty), k: `${r.job_key}|${r.batch}`,
      typed: os.lines[i]?.plan.kind === "first" ? os.lines[i].typed : undefined })),
    one_sample: os.lines.some((L) => L.plan.kind !== "normal") ? os.lines.map((L, i) => ({ k: L.key ? `${L.key}|${L.batch}` : null, plan: L.plan.kind,
      typed: L.typed, posted: Number(raw[i]?.challan_wip), reprint: reprinted[i] ? reprinted[i]!.ok : null })) : undefined,
  });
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
  const r = await sb(`${SP_QUEUE}?select=id,status,qty,pact_doc,note,started_at,updated_at&entry_id=eq.${entryId}`);
  if (!r.ok) throw new Error("queue " + r.status);
  return ((await r.json()) as { id: number; status: string; qty: number; pact_doc: string | null; note: string | null; started_at: string | null; updated_at: string | null }[])[0] || null;
}

async function retry(entryId: number, printer?: unknown, device?: unknown) {
  if (!spQueueOn()) return json({ ok: false, error: "disabled" }, 400);
  if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);
  let gate: Awaited<ReturnType<typeof txRetryGate>> | { server: undefined } | null = null;
  try {
    const pick = cleanPick(printer);
    if (pick) await noteChoice(spRefFor(entryId), pick);
    const q = await queueRow(entryId);
    // owner 2026-12-26: no Retry while the PACT result of this challan is not known (production-tx.ts)
    // owner 2026-12-28: and not while the screen that presses it still has another challan with the robot
    gate = !q || q.status === "failed" ? await txRetryGate("sp", entryId, q, device) : { server: undefined };
    if (txStopped(gate)) return gate.stop;
    if (!q) {
      const e = await entryById(entryId);
      if (!e || e.kind !== "sp") return json({ ok: false, error: "not_found" }, 404);
      const ok = await queueSpEntries([{ ...e, qty: Number(e.qty) }], gate.server ? [gate.server] : []);   // its own server, as at Submit
      if (ok && "used" in gate && gate.used) await gate.used();
      return json({ ok, status: "pending", key: ("key" in gate && gate.key) || undefined });
    }
    if (q.status !== "failed") return json({ ok: true, status: q.status, unchanged: true });
    const r = await sb(`${SP_QUEUE}?entry_id=eq.${entryId}&status=eq.failed`, {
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
  // owner 1 Jan 2027: the test carton is exactly 1 carton; its quantity is never changed
  if (Number.isInteger(entryId) && entryId > 0 && qty !== 1) {
    const e = await entryById(entryId).catch(() => null);
    if (e && e.kind === "sp") {
      const d = await readDoc(e.job_key, e.batch);
      if (d === undefined) return json({ ok: false, error: "unavailable" });
      if (d && d.entry_id === entryId) return json({ ok: false, error: "sample_qty" }, 409);
    }
  }
  if (!Number.isInteger(entryId) || entryId < 1 || !Number.isFinite(qty) || qty <= 0 || qty >= 1e8) {
    return json({ ok: false, error: "bad_input" }, 400);
  }
  try {
    const e = await entryById(entryId);
    if (!e || e.kind !== "sp") return json({ ok: false, error: "not_found" }, 404);
    if (!dateAllowed(e.production_date)) return json({ ok: false, error: "bad_date" }, 400);
    const q = spQueueOn() ? await queueRow(entryId) : null;
    if (q && q.status === "processing") return json({ ok: false, error: "busy" }, 409);
    if (q && q.status === "done") return json({ ok: false, error: "posted", pact_doc: q.pact_doc }, 409);
    // owner 2026-12-26: a challan whose PACT result is not known is not edited either (production-tx.ts)
    const stop = await txEditGate("sp", entryId, q);
    if (stop) return stop;
    const now = new Date().toISOString();
    const r1 = await sb(`${ENTRIES}?id=eq.${entryId}`, {
      method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ qty, updated_at: now }),
    });
    if (!r1.ok) return json({ ok: false, error: "unavailable" });
    if (q) {
      // Failed stays Failed with the new qty until Retry (manual retry only, as on WIP).
      const status = q.status === "failed" ? "failed" : "pending";
      const r2 = await sb(`${SP_QUEUE}?entry_id=eq.${entryId}&status=eq.${q.status}`, {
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

/* ---- owner 1 Jan 2027: one-time test carton per carton job (src/lib/sp-one-sample.ts) ---- */
type OsIn = InEntry & { one_sample?: unknown; client_key?: unknown; device_id?: unknown };
type OsLine = { key: string | null; batch: number | null; doc: OsDoc | null; plan: Plan; typed: number };
/** Reads each line's record and turns a first quantity into qty - 1 (raw is changed in place). Batch 1 with no
 *  Secondary in PACT yet and no challan of ours is refused until its test carton is verified, whatever page sent it;
 *  the test carton and the one-time deduction are claimed with create-only files (two screens: only one gets them). */
async function oneSamplePlan(raw: OsIn[]): Promise<{ stop: Response } | { lines: OsLine[] }> {
  const lines: OsLine[] = [];
  const stop = (error: string, k: string, extra: Record<string, unknown> = {}, code = 409) => ({ stop: json({ ok: false, error, k, ...extra }, code) });
  const now = () => new Date().toISOString();
  for (const e of raw) {
    const key = cleanKey(e.item_code), batch = cleanBatch(e.batch), qty = Number(e.challan_wip), isSample = e.one_sample === "sample";
    if (!key || !batch || !Number.isFinite(qty)) { lines.push({ key, batch, doc: null, plan: { kind: "normal" }, typed: qty }); continue; }
    const k = `${key}|${batch}`, ck = typeof e.client_key === "string" ? e.client_key : null;
    if (batch !== SP_OS_BATCH) {
      if (isSample) return stop("sample_qty", k);
      lines.push({ key, batch, doc: null, plan: { kind: "normal" }, typed: qty }); continue;
    }
    let doc = await readDoc(key, batch);
    if (doc === undefined) return stop("sample_unreadable", k, {}, 503);
    if (doc && doc.state === "sample") {
      const there = await entryExists(doc.entry_id);
      if (there === undefined) return stop("sample_unreadable", k, {}, 503);
      if (!there) doc = null;   // its test challan was removed: the record no longer counts
    }
    let plan = planLine(doc, qty, isSample, ck);
    if (plan.kind === "normal" && !doc) {
      const pq = e.pact_qty === null || e.pact_qty === undefined || e.pact_qty === "" ? 0 : Number(e.pact_qty);
      if (!(pq > 0)) {
        const had = await hasSpChallan(key, batch);
        if (had === undefined) return stop("sample_unreadable", k, {}, 503);
        if (!had) return stop("sample_required", k);
      }
    }
    if (plan.kind === "sample") {
      const c = await claim(key, batch, "sample", { ck, at: now() });
      if (c.state === "error") return stop("sample_record", k, {}, 503);
      if (c.state === "taken" && !(c.claim && ck && c.claim.ck === ck)) {
        const age = c.claim ? Date.now() - Date.parse(c.claim.at) : Infinity;
        if (!(age > 15 * 60 * 1000)) return stop("sample_exists", k);
        const fresh = await claim(key, batch, "sample", { ck, at: now() }, true);
        if (fresh.state !== "won") return stop("sample_record", k, {}, 503);
      }
    }
    if (plan.kind === "sample_again") return stop("sample_exists", k, { ref: plan.ref });
    if (plan.kind === "first" && doc && doc.state === "verified") {
      // only the request that creates the claim takes the carton off; another one looks at the record again
      const c = await claim(key, batch, "adjust", { ck, qty, at: now() });
      if (c.state === "error") return stop("sample_record", k, {}, 503);
      if (c.state === "won") {
        const d = adjustedDoc(doc, qty, ck, now());
        if (!(await writeDoc(d))) return stop("sample_record", k, {}, 503);
        lines.push({ key, batch, doc: d, plan, typed: qty }); continue;
      }
      const again = await readDoc(key, batch);
      if (again === undefined) return stop("sample_unreadable", k, {}, 503);
      if (!again || again.state !== "adjusted") return stop("sample_busy", k);   // the other request is still writing it
      doc = again;
    }
    if (doc && doc.state === "adjusted" && !isSample) {
      // owner 1 Jan 2027 ("prevent duplicate postings and repeated deductions"): the one-carton deduction belongs to the
      // first challan SAVED after the test. Already used -> later quantities in full; the same Submit again -> refused
      // (its challan is saved). Not used yet (that save failed) -> this Submit is the first quantity.
      const D = doc as OsDoc & { first_entry?: number };
      const later = D.adjusted_qty === 1 || D.first_entry ? true : await laterChallan(key, batch, D.entry_id);
      if (later === undefined) return stop("sample_unreadable", k, {}, 503);
      if (later) {
        if (ck && D.adjusted_ck === ck) return stop("sample_first_saved", k);
        plan = { kind: "normal" };
      } else {
        if (ck !== D.adjusted_ck && D.adjusted_at && Date.now() - Date.parse(D.adjusted_at) < 2 * 60 * 1000) return stop("sample_busy", k);
        if (qty <= 1) return stop("first_is_one", k);
        plan = { kind: "first", post: qty - 1, reprint: !D.reprint_at };
        if (ck !== D.adjusted_ck || qty !== D.adjusted_qty) {
          const d = { ...D, adjusted_ck: ck, adjusted_qty: qty, adjusted_at: now() };
          if (!(await writeDoc(d))) return stop("sample_record", k, {}, 503);
          doc = d;
        }
      }
    }
    if (plan.kind === "refuse") return stop(plan.error, k, { ref: doc?.ref });
    lines.push({ key, batch, doc, plan, typed: qty });
  }
  for (let i = 0; i < raw.length; i++) if (lines[i].plan.kind === "first" && lines[i].doc) raw[i].challan_wip = (lines[i].plan as { post: number }).post;
  return { lines };
}

async function oneSampleGet(keysRaw: string) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const keys = keysRaw.split(",").map((x) => { const p = x.lastIndexOf("|"); return p > 0 ? { k: cleanKey(decodeURIComponent(x.slice(0, p))), b: cleanBatch(x.slice(p + 1)) } : null; })
    .filter((x): x is { k: string; b: number } => !!x && !!x.k && !!x.b).slice(0, 80);
  const out: Record<string, unknown> = {};
  for (const { k, b } of keys) {
    let d = b !== SP_OS_BATCH ? null : await readDoc(k, b);
    if (d && d.state === "sample") { const there = await entryExists(d.entry_id); if (there === undefined) d = undefined; else if (!there) d = null; }
    const st = d === undefined ? undefined : await statusOf(d);
    out[`${k}|${b}`] = st === undefined ? { view: "unknown" } : { view: st.view, ref: st.ref, entry_id: st.entry_id, pact_doc: st.pact_doc, note: st.note,
      reprint_due: !!st.doc && st.doc.state === "adjusted" && !st.doc.reprint_at && (st.doc.adjusted_qty || 0) >= 1 };
  }
  return json({ ok: true, items: out });
}

const cleanWho = (v: unknown) => String(v ?? "").trim().slice(0, 60);
async function oneSampleAction(b: Record<string, unknown>) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const key = cleanKey(b.job_key), batch = cleanBatch(b.batch), now = new Date().toISOString();
  if (!key || !batch) return json({ ok: false, error: "bad_input" }, 400);
  if (batch !== SP_OS_BATCH) return json({ ok: false, error: "no_sample" }, 409);
  const d = await readDoc(key, batch);
  if (d === undefined) return json({ ok: false, error: "unavailable" });
  if (!d) return json({ ok: false, error: "no_sample" }, 409);
  if (b.action === "onesample_verify") {
    if (d.state !== "sample") return json({ ok: true, state: d.state, unchanged: true });
    const st = await statusOf(d);
    if (!st) return json({ ok: false, error: "unavailable" });
    if (st.view !== "ready") return json({ ok: false, error: "not_ready", view: st.view }, 409);   // posted AND printed first
    const step = await otpStep({ kind: "sp_voucher", ref: st.pact_doc ? `SSP-${st.pact_doc}` : d.ref, doc: st.pact_doc || "", product: String(b.job_name || "").slice(0, 200),
      batch: `Batch ${batch}`, qty: 1, device_id: typeof b.origin === "string" ? b.origin : "" }, b);
    if ("stop" in step) return step.stop;
    const ok = await writeDoc(verifiedDoc(d, cleanWho(b.operator), step.pass, now));
    await otpDone(step.pass, ok, ok ? "test carton verified: quantity box opened" : "");
    return ok ? json({ ok: true, state: "verified" }) : json({ ok: false, error: "unavailable" });
  }
  if (b.action === "onesample_first1") {
    // a first quantity of 1: nothing is posted (the test carton is that carton), only its 2 production stickers print
    if (d.state === "adjusted") return json({ ok: true, state: "adjusted", unchanged: true, reprint_due: !d.reprint_at });
    if (d.state !== "verified") return json({ ok: false, error: "sample_not_verified" }, 409);
    const c = await claim(key, batch, "adjust", { ck: "first1", qty: 1, at: now });
    if (c.state === "error") return json({ ok: false, error: "unavailable" });
    if (c.state === "taken") return json({ ok: true, state: "adjusted", unchanged: true });
    const a = adjustedDoc(d, 1, null, now);
    if (!(await writeDoc(a))) return json({ ok: false, error: "unavailable" });
    const r = await reprintSample(a);
    if (r.ok) await writeDoc({ ...a, reprint_at: now, reprint_note: r.note });
    return json({ ok: true, state: "adjusted", reprint: r.ok });
  }
  if (b.action === "onesample_printagain") {
    // the test label did not print: the same 1 sticker once more (only while it is still the test carton, never posts)
    if (d.state !== "sample") return json({ ok: true, unchanged: true });
    const r = await printAgain(d);
    return json({ ok: r.ok, note: r.note });
  }
  // onesample_reprint: the automatic 2 production stickers did not get queued; asked again (no code, only while due)
  if (d.state !== "adjusted" || d.reprint_at) return json({ ok: true, unchanged: true });
  const r = await reprintSample(d);
  if (r.ok) await writeDoc({ ...d, reprint_at: now, reprint_note: r.note });
  return json({ ok: r.ok, reprint: r.ok });
}
