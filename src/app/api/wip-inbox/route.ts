/**
 * WIP challans -> PACT queue (owner 2026-12-04: "Submit & Print should also save in PACT RevenU").
 * The page never waits for PACT: Submit saves + queues here, prints, and shows the status.
 * The robot pact-worker/wip_agent.py (EC2) saves each queued challan in PACT.
 *
 *   POST { date, kind:"wip", entries:[{ item_code, item_name, batch, challan_wip, at, pact_qty? }] }
 *        -> { ok, saved:true, queued:boolean, items:[{ id, ref, at, qty, k }] }
 *        saves the challans (wip_challan_entries) and queues them (wip_pact_queue, status pending)
 *   POST { action:"retry", entry_id }   -> failed (or never queued) challan back to pending
 *   POST { action:"update", entry_id, qty } -> new qty on the challan; the robot edits the SAME
 *        PACT voucher (409 "busy" while the robot is saving it). A Failed challan stays Failed
 *        with the new qty until Retry (owner 2026-12-05: manual retry only).
 *   GET  ?date=YYYY-MM-DD -> { ok, enabled, items: { <entry_id>: { status, pact_doc, note, qty, attempts } } }
 *
 * Queueing is on only with env WIP_PACT_QUEUE=on; when off, POST just saves (as /api/wip-entries)
 * and GET says enabled:false, so the page shows no PACT status. Challans made before it was
 * switched on are never queued (owner: skip older challans). Nothing here touches PACT.
 */
import {
  ENTRIES, QUEUE, SERVICE_KEY, SUPABASE_URL, dateAllowed, DATE_RE, insertEntries, json, kindOf,
  pactQueueOn, queueEntries, refFor, sb, toRows, type InEntry,
} from "@/lib/wip-entries";
import { deviceIdOf } from "@/lib/print-devices";
import { txApplies, txEditGate, txRetryEnd, txRetryGate, txSave, txStopped } from "@/lib/production-tx-server";
import { noteSlipScreen } from "@/lib/wip-slip-screen";
import { claimForScreen, cleanReadback, docOk, finishScreenRow, screenOf, screenRow, screenTag, writeReadback } from "@/lib/wip-screen-post";

export const dynamic = "force-dynamic";

type QRow = { entry_id: number; status: string; pact_doc: string | null; note: string | null; qty: number; attempts: number };

export async function GET(req: Request) {
  // Owner 2026-12-30 (WIP posted from the screen's own PACT): one challan's queue row, for the in-page robot
  // (/extension/pact-wip.js). Read only; ?entry_id=<id>.
  const entryParam = new URL(req.url).searchParams.get("entry_id");
  if (entryParam !== null) return challanRow(Number(entryParam));
  const date = new URL(req.url).searchParams.get("date") || "";
  if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (!pactQueueOn()) return json({ ok: true, enabled: false, items: {} });
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const r = await sb(`${QUEUE}?select=entry_id,status,pact_doc,note,qty,attempts&production_date=eq.${date}&order=id.asc`);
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

// owner 2026-12-30: the screen that took a challan (wip-screen-post.ts) says how its post went.
//   { action:"screen_done", entry_id, device_id, doc:"RFP-26-27/<no>", readback:{ writes, log, slip } }
//   { action:"screen_back", entry_id, device_id, posted:"no"|"unknown", error }
async function screenReport(b: Record<string, unknown>) {
  const entryId = Number(b.entry_id), name = screenOf(b.device_id);
  if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);
  if (!name) return json({ ok: false, error: "not_a_posting_screen" }, 403);
  try {
    const row = await screenRow(entryId);
    if (!row || row.status !== "processing" || row.claimed_by !== screenTag(name)) return json({ ok: false, error: "not_this_screens_challan", status: row?.status || null }, 409);
    const err = String(b.error || "").replace(/\s+/g, " ").slice(0, 300);
    if (b.action === "screen_done") {
      const rb = cleanReadback(b.readback);
      if (!docOk(b.doc) || !rb) {
        // it says it posted but the answer is not usable: never retried by itself
        await finishScreenRow(entryId, name, { status: "failed", finished_at: new Date().toISOString(), note: `POSTED? check PACT: screen ${name} reported a post without a usable RFP number` });
        return json({ ok: false, error: "bad_report" }, 400);
      }
      const doc = String(b.doc);
      const kept = await writeReadback(row.ref, doc, rb, name);   // the slip printer reads this, then the row is done
      const ok = await finishScreenRow(entryId, name, { status: "done", pact_doc: doc, finished_at: new Date().toISOString(),
        note: `saved as ${doc} on screen ${name}` + (kept ? "" : " (slip details not kept: Reprint slip from the page)") });
      return json({ ok, status: "done", doc, readback: kept });
    }
    if (b.posted === "no") {
      // nothing saved in PACT: the office robot takes it, as before (it checks PACT for the ref first anyway)
      const ok = await finishScreenRow(entryId, name, { status: "pending", claimed_by: null, started_at: null, note: `screen ${name} could not post (${err || "stopped"}); the office robot posts it` });
      return json({ ok, status: "pending" });
    }
    const ok = await finishScreenRow(entryId, name, { status: "failed", finished_at: new Date().toISOString(), note: `POSTED? check PACT (screen ${name}): ${err || "Post was pressed, no RFP number came back"}` });
    return json({ ok, status: "failed" });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

async function challanRow(id: number) {
  if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "bad_entry_id" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const r = await sb(`${QUEUE}?select=entry_id,ref,job_name,batch,qty,production_date,status,pact_doc&entry_id=eq.${id}`);
    if (!r.ok) return json({ ok: false, error: "unavailable" });
    const row = ((await r.json()) as Record<string, unknown>[])[0];
    if (!row) return json({ ok: false, error: "not_queued" }, 404);
    return json({ ok: true, row });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: true, saved: false, source: "not_connected" });
  let body: { date?: unknown; kind?: unknown; entries?: unknown; action?: unknown; entry_id?: unknown; qty?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  if (body?.action === "retry") return retry(Number(body.entry_id), (body as { device_id?: unknown }).device_id);
  if (body?.action === "update") return update(Number(body.entry_id), Number(body.qty), (body as { device_id?: unknown }).device_id);
  if (body?.action === "screen_done" || body?.action === "screen_back") return screenReport(body as Record<string, unknown>);

  const date = typeof body?.date === "string" ? body.date : "";
  const kind = kindOf(body?.kind);
  if (!dateAllowed(date)) return json({ ok: false, error: "bad_date" }, 400);
  const raw = Array.isArray(body?.entries) ? (body.entries as (InEntry & { device_id?: unknown })[]) : [];
  const rows = toRows(date, kind, raw);
  if (typeof rows === "string") return json({ ok: false, error: rows }, 400);

  // owner 2026-12-26 (production-tx.ts): one key per challan line. The same Submit sent again (answer lost, page
  // opened again) gets the challan it already made, not a second one. Off / not listed / no key = as before.
  const tx = pactQueueOn() && kind === "wip" ? await txSave("wip", rows, raw) : null;
  if (txStopped(tx)) return tx.stop;
  const saved = tx ? tx.saved : await insertEntries(rows);
  if (!saved) return json({ ok: true, saved: false, source: "not_connected" });
  // owner 2026-12-25: the screen it was entered on prints the slip. Only a note for printing: it never stops the save.
  if (kind === "wip") await Promise.all(saved.map((r, i) => { const id = !tx || tx.fresh[i] ? deviceIdOf(raw[i]?.device_id) : null; return id && id !== "bad" ? noteSlipScreen(r.id, id) : null; }));
  const queued = pactQueueOn() && kind === "wip" ? await queueEntries(saved) : false;
  // owner 2026-12-30: a screen in SCREEN_POSTERS posts its own fresh challans in its own PACT (wip-screen-post.ts).
  // Empty list = nothing taken: the office robot posts everything as before.
  const screen = queued && kind === "wip" ? screenOf(raw[0]?.device_id) : null;
  const mine = screen ? await claimForScreen(saved.filter((r, i) => !tx || tx.fresh[i]).map((r) => r.id), screen) : new Set<number>();
  return json({
    ok: true, saved: true, count: saved.length, queued,
    items: saved.map((r) => ({ id: r.id, ref: refFor(r.id), at: isoAt(r.client_at), qty: Number(r.qty), k: `${r.job_key}|${r.batch}`, ...(mine.has(r.id) ? { poster: "screen" } : {}) })),
  });
}

// Same form the page sends ("…Z"); Postgres returns "…+00:00".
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
  const r = await sb(`${QUEUE}?select=id,status,qty,pact_doc,note,started_at,updated_at&entry_id=eq.${entryId}`);
  if (!r.ok) throw new Error("queue " + r.status);
  return ((await r.json()) as { id: number; status: string; qty: number; pact_doc: string | null; note: string | null; started_at: string | null; updated_at: string | null }[])[0] || null;
}

// Retry: a failed row goes back to pending (the robot checks PACT for the ref first, so a
// voucher that was in fact saved is never saved twice). A WIP challan that was saved but never
// queued (queue write failed) gets its row now.
async function retry(entryId: number, device?: unknown) {
  if (!pactQueueOn()) return json({ ok: false, error: "disabled" }, 400);
  if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);
  let gate: Awaited<ReturnType<typeof txRetryGate>> | { server: undefined } | null = null;
  try {
    const q = await queueRow(entryId);
    // owner 2026-12-26: no Retry while the PACT result of this challan is not known (production-tx.ts)
    // owner 2026-12-28: and not while the screen that presses it still has another challan with the robot
    gate = !q || q.status === "failed" ? await txRetryGate("wip", entryId, q, device) : { server: undefined };
    if (txStopped(gate)) return gate.stop;
    if (!q) {
      const e = await entryById(entryId);
      if (!e || e.kind !== "wip") return json({ ok: false, error: "not_found" }, 404);
      const ok = await queueEntries([{ ...e, qty: Number(e.qty) }]);
      if (ok && "used" in gate && gate.used) await gate.used();
      return json({ ok, status: "pending", key: ("key" in gate && gate.key) || undefined });
    }
    if (q.status !== "failed") return json({ ok: true, status: q.status, unchanged: true });
    const r = await sb(`${QUEUE}?entry_id=eq.${entryId}&status=eq.failed`, {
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

// Update: change the challan's qty; the robot then edits the existing PACT voucher (same ref).
async function update(entryId: number, qty: number, device?: unknown) {
  if (!Number.isInteger(entryId) || entryId < 1 || !Number.isFinite(qty) || qty <= 0 || qty >= 1e8) {
    return json({ ok: false, error: "bad_input" }, 400);
  }
  let gate: Awaited<ReturnType<typeof txRetryGate>> | null = null;
  try {
    const e = await entryById(entryId);
    if (!e) return json({ ok: false, error: "not_found" }, 404);
    if (!dateAllowed(e.production_date)) return json({ ok: false, error: "bad_date" }, 400);
    const q = pactQueueOn() ? await queueRow(entryId) : null;
    if (q && q.status === "processing") return json({ ok: false, error: "busy" }, 409);
    // owner 2026-12-26: a challan whose PACT result is not known is not edited either (production-tx.ts)
    const stop = e.kind === "wip" ? await txEditGate("wip", entryId, q) : null;
    if (stop) return stop;
    // owner 2026-12-28: Edit of a challan that is in PACT sends it to the robot again, so it is a command of the
    // screen like Submit and Retry: refused while that screen has another challan with the robot
    if (q && q.status === "done" && e.kind === "wip") { gate = await txRetryGate("wip", entryId, q, device); if (txStopped(gate)) return gate.stop; }
    const now = new Date().toISOString();
    const r1 = await sb(`${ENTRIES}?id=eq.${entryId}`, {
      method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ qty, updated_at: now }),
    });
    if (!r1.ok) return json({ ok: false, error: "unavailable" });
    if (q && q.status === "failed") {
      // Owner 2026-12-05 ("Manual Retry Only"): Edit of a Failed challan changes the qty and keeps it
      // Failed; it goes to PACT only when the person presses Retry.
      const r3 = await sb(`${QUEUE}?entry_id=eq.${entryId}&status=eq.failed`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ qty, note: `qty changed to ${qty}; press Retry to send it to PACT`, updated_at: now }),
      });
      if (!r3.ok) return json({ ok: false, error: "unavailable" });
      return json({ ok: true, entry_id: entryId, qty, status: "failed" });
    }
    if (q) {
      // Only when the robot is not working on it (status filter), so an in-flight save is never raced.
      const r2 = await sb(`${QUEUE}?entry_id=eq.${entryId}&status=neq.processing`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ qty, status: "pending", note: q.pact_doc ? `edit ${q.pact_doc} to ${qty}` : "qty changed", updated_at: now }),
      });
      if (!r2.ok) return json({ ok: false, error: "unavailable" });
      if (gate && "used" in gate && gate.used) await gate.used();
    }
    return json({ ok: true, entry_id: entryId, qty, status: q ? "pending" : null });
  } catch {
    return json({ ok: false, error: "unavailable" });
  } finally {
    await txRetryEnd(gate);
  }
}
