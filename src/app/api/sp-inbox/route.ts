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

export const dynamic = "force-dynamic";

type QRow = { entry_id: number; status: string; pact_doc: string | null; note: string | null; qty: number; attempts: number };

export async function GET(req: Request) {
  const date = new URL(req.url).searchParams.get("date") || "";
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

  const date = typeof body?.date === "string" ? body.date : "";
  if (!dateAllowed(date)) return json({ ok: false, error: "bad_date" }, 400);
  const raw = Array.isArray(body?.entries) ? (body.entries as (InEntry & { device_id?: unknown; printer?: unknown })[]) : [];
  const rows = toRows(date, "sp", raw);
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
  const queued = spQueueOn() ? await queueSpEntries(saved, tx && !tx.loose ? tx.servers : servers || await loadServers(raw.map((e) => screenIdOf(e?.device_id)), sb)) : false;
  return json({
    ok: true, saved: true, count: saved.length, queued,
    items: saved.map((r) => ({ id: r.id, ref: spRefFor(r.id), at: isoAt(r.client_at), qty: Number(r.qty), k: `${r.job_key}|${r.batch}` })),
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
