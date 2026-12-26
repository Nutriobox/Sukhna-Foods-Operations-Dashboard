/**
 * Production Tracking transactions: the database side. Rules, switch and wording: production-tx.ts.
 *
 * Used by /api/wip-inbox, /api/fg-inbox, /api/sp-inbox (Submit, Retry, Edit) and /api/production-tx (status, the
 * 5-minute stamp, the MIS step). A record table that is NOT THERE or not usable (SQL not run, a column or a right
 * missing) = the caller does exactly what it did before this file existed: a challan is never refused because of
 * the record. A database that does not ANSWER (network, 5xx) = "not connected", as a Submit always said then: the
 * screen keeps the challan and sends the same key again, so one Submit can not become two challans.
 * A refusal is only ever given on something positively read from the database.
 *
 * Nothing here touches PACT or a robot. The only write to a robot queue row is in txResolve, on a row that has been
 * "processing" for more than TX_STUCK_MIN minutes, after MIS typed an email code.
 */
import { createHash } from "node:crypto";
import {
  OTP_MAX_TRIES, OTP_MINUTES, newOtp, otpClean, otpHash, otpLive, otpMask, otpShape, otpTo, otpVerdict, otpWaitS, type OtpRow,
} from "@/lib/reprint-otp";
import {
  TX_CLAIM_S, TX_CODES, TX_LIMIT_S, TX_SAME_HOURS, TX_STUCK_MIN, TX_TABLE, keyOf, sameChallan, timeoutReason, txCanResolve, txFor, txItem, txModeOf,
  txStillOpen, txView, type TxItem, type TxMode, type TxModule, type TxQueueRow, type TxRow,
} from "@/lib/production-tx";
import { ENTRIES, FG_QUEUE, QUEUE, SERVICE_KEY, SP_QUEUE, insertEntries, json, sb, type EntryRow } from "@/lib/wip-entries";

type Saved = EntryRow & { id: number };
const TX_COLS = "id,client_key,module,device_id,server,production_date,job_key,job_name,batch,qty,client_at,entry_id,ref,submitted_at,timed_out_at,timeout_reason,resolution,resolved_doc,created_at";
const Q_COLS = "entry_id,status,note,pact_doc,started_at,updated_at";
export const queueOf = (m: TxModule) => (m === "fg" ? FG_QUEUE : m === "sp" ? SP_QUEUE : QUEUE);
const refOf = (m: TxModule, id: number) => `DASH-${m.toUpperCase()}-${id}`;
const enc = encodeURIComponent;
const env = () => process.env as Record<string, string | undefined>;

async function rows<T>(path: string): Promise<T[] | null> {
  try { const r = await sb(path); return r.ok ? ((await r.json()) as T[]) : null; } catch { return null; }
}
/** An answer that says the table (or a column, or the right to use it) is not there: the SQL was not run, or not
 *  all of it. Anything else that is not ok (no answer, 5xx, too busy) is a database that is not reachable now. */
const notThere = (status: number) => status === 400 || status === 401 || status === 403 || status === 404;
type Read<T> = { rows: T[] } | "missing" | "down";
async function read<T>(path: string): Promise<Read<T>> {
  try {
    const r = await sb(path);
    if (r.ok) return { rows: (await r.json()) as T[] };
    return notThere(r.status) ? "missing" : "down";
  } catch { return "down"; }
}
const notConnected = () => ({ stop: json({ ok: true, saved: false, source: "not_connected" }) });
async function patch(path: string, doc: Record<string, unknown>, prefer = "return=minimal") {
  try { return await sb(path, { method: "PATCH", headers: { Prefer: prefer }, body: JSON.stringify({ ...doc, updated_at: new Date().toISOString() }) }); } catch { return null; }
}
async function queueRows(m: TxModule, ids: number[]): Promise<Map<number, TxQueueRow> | null> {
  const want = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)));
  if (!want.length) return new Map();
  const got = await rows<TxQueueRow & { entry_id: number }>(`${queueOf(m)}?select=${Q_COLS}&entry_id=in.(${want.join(",")})`);
  return got ? new Map(got.map((q) => [Number(q.entry_id), q])) : null;
}

/* ---------------------------------------------------------------- Submit ---------------------------------- */

export type TxSaved = { saved: Saved[]; fresh: boolean[]; servers: (string | null)[]; loose?: boolean };
/** Is the record in use for this Submit at all? (false = the route does not even look.) */
export const txApplies = (m: TxModule, raw: { device_id?: unknown }[]) => txFor(env(), m, raw[0]?.device_id) !== "off";
/** The answer to give instead of going on (tsconfig here is not strict: `in` does not narrow, a guard does). */
export const txStopped = (x: unknown): x is { stop: Response } => !!x && typeof x === "object" && "stop" in (x as object);
type RawIn = { client_key?: unknown; device_id?: unknown };

/**
 * Save the challan lines of one Submit, once. Returns
 *   null            -> not in use for this request (switch off, screen not listed, no key, table not there): the
 *                      caller saves exactly as before;
 *   { stop }        -> answer this (the same Submit is still being saved; or an identical challan is still open);
 *   { saved, ... }  -> the challans, in the order sent: those this request saved (fresh) and those an earlier
 *                      request with the same key had already saved (returned, NOT saved again).
 */
export async function txSave(m: TxModule, rowsIn: EntryRow[], raw: RawIn[], servers: (string | null)[] = []): Promise<null | { stop: Response } | TxSaved> {
  const mode = txFor(env(), m, raw[0]?.device_id);
  if (mode === "off") return knownOnly(m, rowsIn, raw);
  const device = keyOf(raw[0]?.device_id);
  const keys = raw.map((e) => keyOf(e?.client_key));
  if (keys.some((k) => !k) || new Set(keys).size !== keys.length || raw.some((e) => keyOf(e?.device_id) !== device)) return null;
  const got = await read<TxRow>(`${TX_TABLE}?select=${TX_COLS}&client_key=in.(${keys.join(",")})`);
  if (got === "missing") return null;                                      // no record table: as before
  if (got === "down") return notConnected();                               // may already be saved under this key: never save blind
  const byKey = new Map(got.rows.map((t) => [t.client_key.toLowerCase(), t]));
  const now = Date.now(), nowIso = new Date(now).toISOString();

  const out: (Saved | null)[] = rowsIn.map(() => null), fresh = rowsIn.map(() => false), srv: (string | null)[] = rowsIn.map((_, i) => servers[i] || null);
  const toClaim: number[] = [], toInsert: number[] = [], ids: Record<number, number> = {};
  for (let i = 0; i < rowsIn.length; i++) {
    const t = byKey.get(keys[i] as string), r = rowsIn[i];
    if (!t) { toClaim.push(i); continue; }
    if (t.module !== m || !sameChallan(t, r)) return { stop: json({ ok: false, error: "key_mismatch" }, 409) };   // a key is one challan line, for ever
    srv[i] = t.server || null;                                             // the server recorded at the first Submit stays
    if (t.entry_id) { out[i] = { ...r, id: Number(t.entry_id) }; continue; }
    const found = await entryLike(m, r);                                   // saved, but the tie to the key was lost
    if (found) { await link(m, t.client_key, found); out[i] = { ...r, id: found }; continue; }   // (not tied this time either: found again next time)
    if (found === null || now - Date.parse(String(t.created_at || t.submitted_at)) < TX_CLAIM_S * 1000) return { stop: json({ ok: false, error: "in_progress", retry_s: 5 }, 409) };
    toInsert.push(i); ids[i] = Number(t.id);                               // the first request died before it saved: this one saves it
  }

  // an identical challan (same job, batch, quantity) that is still open: a second one would be a duplicate
  const dup: { k: string; ref: string | null }[] = [], watch: Record<number, string> = {};
  for (const i of [...toClaim, ...toInsert]) {
    const twin = await openTwin(m, rowsIn[i], keys[i] as string, now);
    if (twin === undefined) continue;
    if (mode === "on") dup.push({ k: `${rowsIn[i].job_key}|${rowsIn[i].batch}`, ref: twin });
    else watch[i] = `watch: same job, batch and quantity as ${twin || "a challan still being saved"}, which is still open; mode on would refuse it`;
  }
  if (dup.length) return { stop: json({ ok: false, error: "duplicate_open", dup: dup.map((d) => d.k), refs: dup.map((d) => d.ref) }, 409) };

  if (toClaim.length) {
    let mine: { id: number; client_key: string }[] | null = null, gone = false;
    try {
      const r = await sb(`${TX_TABLE}?on_conflict=client_key`, {
        method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
        body: JSON.stringify(toClaim.map((i) => ({
          client_key: keys[i], module: m, device_id: device, server: srv[i], production_date: rowsIn[i].production_date, job_key: rowsIn[i].job_key,
          job_name: rowsIn[i].job_name, batch: rowsIn[i].batch, qty: rowsIn[i].qty, client_at: rowsIn[i].client_at, submitted_at: nowIso, watch_note: watch[i] || null,
        }))),
      });
      mine = r.ok ? ((await r.json()) as { id: number; client_key: string }[]) : null;
      gone = !r.ok && notThere(r.status);
    } catch { mine = null; }
    if (!mine) {
      if (!gone) return notConnected();                                    // no answer: the key may be taken; the screen sends it again
      return out.some(Boolean) || toInsert.length ? { stop: json({ ok: false, error: "in_progress", retry_s: 5 }, 409) } : null;   // record not usable, nothing known: as before
    }
    const took = new Map(mine.map((x) => [String(x.client_key).toLowerCase(), Number(x.id)]));
    if (toClaim.some((i) => !took.has(keys[i] as string))) {
      // another request took one of these keys at the same moment: it saves that line; this one must not
      return { stop: json({ ok: false, error: "in_progress", retry_s: 5 }, 409) };
    }
    for (const i of toClaim) ids[i] = took.get(keys[i] as string) as number;
    // two screens, the identical challan, the same moment: both passed the look above. The one that took its key
    // first goes on; the later one is refused and its key is given back (nothing was saved under it).
    if (mode === "on") {
      const late: { k: string; ref: string | null }[] = [];
      for (const i of toClaim) {
        const twin = await openTwin(m, rowsIn[i], keys[i] as string, now, ids[i]);
        if (twin !== undefined) late.push({ k: `${rowsIn[i].job_key}|${rowsIn[i].batch}`, ref: twin });
      }
      if (late.length) {
        try { await sb(`${TX_TABLE}?client_key=in.(${toClaim.map((i) => keys[i]).join(",")})&entry_id=is.null`, { method: "DELETE", headers: { Prefer: "return=minimal" } }); } catch { /* it ages out in a minute */ }
        return { stop: json({ ok: false, error: "duplicate_open", dup: late.map((d) => d.k), refs: late.map((d) => d.ref) }, 409) };
      }
    }
    // saved before under no key (the record was not in use then, or the answer to an older page was lost):
    // the same line (same job, batch and typing time) is taken over, not saved a second time
    await Promise.all(toClaim.map(async (i) => {
      const found = await entryLike(m, rowsIn[i]);
      if (found && (await link(m, keys[i] as string, found))) out[i] = { ...rowsIn[i], id: found };
    }));
  }
  const ins = [...toClaim, ...toInsert].filter((i) => !out[i]).sort((a, b) => a - b);
  if (ins.length) {
    const saved = await insertEntries(ins.map((i) => rowsIn[i]));
    if (!saved || saved.length !== ins.length) return notConnected();      // the keys stay taken; the same Submit sent again saves them
    await Promise.all(ins.map(async (i, n) => {
      out[i] = saved[n]; fresh[i] = true;
      if (await link(m, keys[i] as string, saved[n].id)) return;
      // the key got its challan from another request meanwhile (this one was held up for over a minute): that one
      // stays; the row this request made a moment ago, which nobody has queued, is taken back
      const other = await rows<TxRow>(`${TX_TABLE}?select=${TX_COLS}&client_key=eq.${keys[i]}&limit=1`);
      const theirs = other && other[0] && other[0].entry_id ? Number(other[0].entry_id) : 0;
      if (!theirs || theirs === saved[n].id) return;
      try { await sb(`${ENTRIES}?id=eq.${saved[n].id}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }); } catch { /* left: shows as "Not sent" */ }
      out[i] = { ...rowsIn[i], id: theirs }; fresh[i] = false;
    }));
  }
  return { saved: out as Saved[], fresh, servers: srv };
}

/**
 * Switch off, or a screen that is not listed (any more). Nothing is recorded or refused, exactly as before, with one
 * exception: a challan line whose key the record already ties to a saved challan is not saved a second time. This is
 * for a screen that kept a challan while the switch was on (its answer was lost) and sends it after the switch went
 * off. One read; a missing table or no answer = as before.
 */
async function knownOnly(m: TxModule, rowsIn: EntryRow[], raw: RawIn[]): Promise<null | { stop: Response } | TxSaved> {
  const keys = raw.map((e) => keyOf(e?.client_key));
  if (!keys.length || keys.some((k) => !k) || new Set(keys).size !== keys.length) return null;
  const got = await rows<TxRow>(`${TX_TABLE}?select=client_key,module,entry_id,server,production_date,job_key,batch,qty&client_key=in.(${keys.join(",")})&entry_id=not.is.null`);
  if (!got || !got.length) return null;
  const byKey = new Map(got.filter((t) => t.module === m).map((t) => [t.client_key.toLowerCase(), t]));
  const out: (Saved | null)[] = rowsIn.map((r, i) => { const t = byKey.get(keys[i] as string); return t && sameChallan(t, r) ? { ...r, id: Number(t.entry_id) } : null; });
  if (!out.some(Boolean)) return null;
  const rest = rowsIn.map((_, i) => i).filter((i) => !out[i]), fresh = rowsIn.map((_, i) => !out[i]);
  if (rest.length) {
    const saved = await insertEntries(rest.map((i) => rowsIn[i]));
    if (!saved || saved.length !== rest.length) return notConnected();
    rest.forEach((i, n) => { out[i] = saved[n]; });
  }
  return { saved: out as Saved[], fresh, servers: rowsIn.map(() => null), loose: true };
}

/** The challan this exact line became, when it was saved but never tied to its key. 0 = none; null = could not look. */
async function entryLike(m: TxModule, r: EntryRow): Promise<number | 0 | null> {
  if (!r.client_at) return 0;
  const got = await rows<{ id: number; qty: number }>(`${ENTRIES}?select=id,qty&kind=eq.${m}&production_date=eq.${r.production_date}&batch=eq.${r.batch}`
    + `&job_key=eq.${enc(r.job_key)}&client_at=eq.${enc(r.client_at)}&order=id.asc&limit=5`);
  if (!got) return null;
  // one line = one job + batch + typing time (to the millisecond). The quantity may have been changed with Edit since.
  const hit = got.find((e) => Math.round(Number(e.qty) * 1000) === Math.round(Number(r.qty) * 1000)) || got[0];
  return hit ? Number(hit.id) : 0;
}
/** Tie the key to its challan. true only when THIS call tied it (a challan belongs to one key, a key to one challan). */
async function link(m: TxModule, key: string, entryId: number): Promise<boolean> {
  const r = await patch(`${TX_TABLE}?client_key=eq.${key}&entry_id=is.null`, { entry_id: entryId, ref: refOf(m, entryId) }, "return=representation");
  if (!r || !r.ok) return false;
  try { return ((await r.json()) as unknown[]).length === 1; } catch { return false; }
}

/** The ref of another record with the same job, batch and quantity that is not finished ("" = one still being
 *  saved); undefined = none (or could not look: no refusal on a guess). */
async function openTwin(m: TxModule, r: EntryRow, key: string, now: number, beforeId?: number): Promise<string | null | undefined> {
  const since = new Date(now - TX_SAME_HOURS * 3600000).toISOString();
  const near = await rows<TxRow>(`${TX_TABLE}?select=${TX_COLS}&module=eq.${m}&production_date=eq.${r.production_date}&batch=eq.${r.batch}`
    + `&job_key=eq.${enc(r.job_key)}&client_key=neq.${key}&submitted_at=gte.${enc(since)}${beforeId ? `&id=lt.${beforeId}` : ""}&order=id.desc&limit=20`);
  const same = (near || []).filter((t) => sameChallan(t, r));
  if (!same.length) return undefined;
  const q = await queueRows(m, same.map((t) => Number(t.entry_id)).filter(Boolean));
  if (!q) return undefined;
  const open = same.find((t) => (t.entry_id ? txStillOpen(txView(t, q.get(Number(t.entry_id)) || null, now)) : now - Date.parse(String(t.created_at || t.submitted_at)) < TX_CLAIM_S * 1000));
  return open ? open.ref || null : undefined;
}

/* ---------------------------------------------------------------- Retry ----------------------------------- */

export type RetryGate = { stop: Response } | { server: string | null | undefined; used?: () => Promise<unknown> };

/** Before a Retry (or a first Send of a saved challan). `q` = its queue row as the route read it (null: none).
 *  Blocked when the result is not known and nobody decided, or when MIS confirmed it IS in PACT. Returns the
 *  server recorded at Submit, so a challan that was never queued goes to its own server's robot. */
export async function txRetryGate(m: TxModule, entryId: number, q: TxQueueRow | null): Promise<RetryGate> {
  const mode: TxMode = txModeOf(env(), m);
  if (mode === "off") return { server: undefined };
  const got = await rows<TxRow>(`${TX_TABLE}?select=${TX_COLS}&entry_id=eq.${entryId}&limit=1`);
  const tx = got && got[0];
  if (!tx) return { server: undefined };
  const v = txView(tx, q, Date.now());
  if (v.blocked) {
    if (mode === "on") return { stop: json({ ok: false, error: "blocked", view: v.view, why: v.view === "confirmed_posted" ? "MIS confirmed this challan is in PACT" : "PACT result not known: MIS must check PACT first" }, 409) };
    await patch(`${TX_TABLE}?id=eq.${tx.id}`, { watch_note: `watch: Retry at ${new Date().toISOString()} while ${v.view}; mode on would refuse it` });
  }
  // "not posted" was decided for the failure it was decided on: once sent again, the next unknown result needs MIS
  // again. Used up only AFTER the Retry really went into the robot's line (used(), called by the route).
  const used = tx.resolution === "not_posted" && q && q.status === "failed"
    ? () => patch(`${TX_TABLE}?id=eq.${tx.id}&resolution=eq.not_posted`, { resolution: null, history: `MIS "not posted" decision used by a Retry at ${new Date().toISOString()}` })
    : undefined;
  return { server: tx.server || null, used };
}

/** Before an Edit (quantity change) of a failed challan. Edit rewrites the robot's note, and the note is what says
 *  "the PACT result is not known": so a blocked challan can not be edited either, from any screen or browser. */
export async function txEditGate(m: TxModule, entryId: number, q: TxQueueRow | null): Promise<Response | null> {
  const mode: TxMode = txModeOf(env(), m);
  if (mode === "off" || !q || q.status !== "failed") return null;
  const got = await rows<TxRow>(`${TX_TABLE}?select=${TX_COLS}&entry_id=eq.${entryId}&limit=1`);
  const tx = got && got[0];
  if (!tx) return null;
  const v = txView(tx, q, Date.now());
  if (!v.blocked) return null;
  if (mode === "on") return json({ ok: false, error: "blocked", view: v.view, why: v.view === "confirmed_posted" ? "MIS confirmed this challan is in PACT" : "PACT result not known: MIS must check PACT first" }, 409);
  await patch(`${TX_TABLE}?id=eq.${tx.id}`, { watch_note: `watch: Edit at ${new Date().toISOString()} while ${v.view}; mode on would refuse it` });
  return null;
}

/* ---------------------------------------------------------------- Status ---------------------------------- */

/** The page's question. keys: the challans one screen is waiting for; date: every record of that day. */
export async function txStatus(m: TxModule, device: unknown, keys: string[], date: string | null) {
  const mode = txFor(env(), m, device), now = Date.now();
  const base = { ok: true, mode, now: new Date(now).toISOString(), limit_s: TX_LIMIT_S };
  if (mode !== "on") return json(base);
  const filter = keys.length ? `client_key=in.(${keys.join(",")})` : date ? `production_date=eq.${date}` : "";
  if (!filter) return json({ ...base, items: {} });
  const got = await read<TxRow>(`${TX_TABLE}?select=${TX_COLS}&module=eq.${m}&${filter}&order=id.asc&limit=1000`);
  if (got === "missing") return json({ ...base, items: {}, missing: true });   // SQL not run: Submit works the old way
  if (got === "down") return json({ ...base, ok: false, error: "unavailable" });
  const txs = got.rows;
  const q = await queueRows(m, txs.map((t) => Number(t.entry_id)).filter(Boolean));
  if (!q) return json({ ...base, ok: false, error: "unavailable" });
  const items: Record<string, TxItem> = {}, late: Promise<unknown>[] = [];
  for (const t of txs) {
    const row = t.entry_id ? q.get(Number(t.entry_id)) || null : null, it = txItem(t, row, now);
    // the 5 minutes are over and nobody wrote it down yet: once, with the reason as the server sees it
    if (it.view === "timed_out" && !t.timed_out_at) {
      const at = new Date(Date.parse(t.submitted_at) + TX_LIMIT_S * 1000).toISOString();
      late.push(patch(`${TX_TABLE}?id=eq.${t.id}&timed_out_at=is.null`, { timed_out_at: at, timeout_reason: timeoutReason(it, row) }));
      it.timed_out_at = at;
    }
    if (keys.length) items[t.client_key] = it; else if (t.entry_id) items[String(t.entry_id)] = it;
  }
  await Promise.all(late);
  return json({ ...base, items });
}

/** The screen says its wait ended at the limit, and why as it saw it (offline, no answer ...). Kept beside the
 *  server's own reason; never overwrites one. Changes nothing else. */
export async function txTimeout(m: TxModule, device: unknown, keys: string[], reason: unknown) {
  if (txFor(env(), m, device) !== "on" || !keys.length) return json({ ok: true, noted: 0 });
  const txs = await rows<TxRow>(`${TX_TABLE}?select=${TX_COLS}&module=eq.${m}&client_key=in.(${keys.join(",")})`);
  if (!txs) return json({ ok: false, error: "unavailable" });
  const q = await queueRows(m, txs.map((t) => Number(t.entry_id)).filter(Boolean));
  if (!q) return json({ ok: false, error: "unavailable" });
  const now = Date.now(), seen = otpClean(reason, 160);
  let noted = 0;
  for (const t of txs) {
    const row = t.entry_id ? q.get(Number(t.entry_id)) || null : null, v = txView(t, row, now);
    if (v.view !== "timed_out" || t.timed_out_at) continue;
    const r = await patch(`${TX_TABLE}?id=eq.${t.id}&timed_out_at=is.null`, {
      timed_out_at: new Date(Date.parse(t.submitted_at) + TX_LIMIT_S * 1000).toISOString(),
      timeout_reason: timeoutReason(v, row) + (seen ? ` | screen: ${seen}` : ""),
    });
    if (r && r.ok) noted++;
  }
  return json({ ok: true, noted });
}

/* ---------------------------------------------------------------- MIS step -------------------------------- */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_ROW = "id,bind,code_hash,expires_at,attempts,used_at,created_at";
const secret = () => (process.env.PRODUCTION_TX_OTP_SECRET || process.env.STICKER_REPRINT_OTP_SECRET || "").trim()
  || (SERVICE_KEY ? createHash("sha256").update(`production-tx-otp:${SERVICE_KEY}`).digest("hex") : "");
const no = (error: string, status = 403, extra: Record<string, unknown> = {}) => json({ ok: false, error, ...extra }, status);

/**
 * MIS decides a challan whose PACT result is not known, with a code mailed to the MIS mailbox (owner: "Only
 * authorized MIS users should be allowed to resolve uncertain posting results using OTP verification").
 *   otp: "send"                  -> mail a fresh code for exactly this decision; change nothing
 *   otp_id + otp_code            -> the decision:
 *        posted      the record says "confirmed in PACT" with the PACT number typed; no Retry ever; the robot
 *                    queue row is left as it is
 *        not_posted  Retry is allowed again (pressed by a person, same queue, same server). A row left on
 *                    "processing" for more than TX_STUCK_MIN minutes is set to failed first, so it can be retried.
 * Always needs the code: there is no switch that lets this through without one.
 */
export async function txResolve(m: TxModule, b: Record<string, unknown>) {
  if (txModeOf(env(), m) !== "on") return no("disabled", 400);
  const entryId = Number(b?.entry_id), verdict = b?.verdict === "posted" ? "posted" : b?.verdict === "not_posted" ? "not_posted" : null;
  if (!Number.isInteger(entryId) || entryId < 1 || !verdict) return no("bad_input", 400);
  const doc = otpClean(b?.pact_doc, 40);
  if (verdict === "posted" && !doc) return no("doc_needed", 400);
  const got = await rows<TxRow>(`${TX_TABLE}?select=${TX_COLS}&entry_id=eq.${entryId}&module=eq.${m}&limit=1`);
  if (!got) return no("unavailable", 503);
  const tx = got[0];
  if (!tx) return no("not_found", 404);
  const qm = await queueRows(m, [entryId]);
  if (!qm) return no("unavailable", 503);
  const q = qm.get(entryId) || null, now = Date.now(), v = txView(tx, q, now);
  if (!txCanResolve(v)) return no("not_needed", 409, { view: v.view });

  const key = secret(), to = otpTo(process.env.PRODUCTION_TX_OTP_TO || process.env.STICKER_REPRINT_OTP_TO);
  const mailKey = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM;
  if (!key || !to || !mailKey || !from) return no("otp_setup", 503);
  const origin = keyOf(b?.origin) || "", ref = tx.ref || refOf(m, entryId);
  const bind = createHash("sha256").update(["tx-resolve", m, entryId, verdict, doc.toUpperCase(), origin].join("|")).digest("hex");
  const codes = async <T>(query: string) => rows<T>(`${TX_CODES}?${query}`);

  if (b?.otp === "send") {
    // the gap between two mails is per challan (whatever decision, screen or PACT number is typed)
    const prev = await codes<OtpRow & { bind: string }>(`select=${CODE_ROW}&module=eq.${m}&entry_id=eq.${entryId}&order=created_at.desc&limit=1`);
    if (!prev) return no("otp_setup", 503);
    const wait = otpWaitS(prev[0]?.created_at, now);
    if (wait > 0) {
      if (prev[0].bind === bind && otpLive(prev[0], now)) return json({ ok: true, otp_id: prev[0].id, valid_s: Math.max(0, Math.floor((Date.parse(prev[0].expires_at) - now) / 1000)), to: otpMask(to), again_in: wait, same: true });
      return no("otp_wait", 429, { wait_s: wait });
    }
    const recent = await codes<{ id: string; module: string; entry_id: number }>(`select=id,module,entry_id&created_at=gte.${enc(new Date(now - 10 * 60000).toISOString())}&limit=41`);
    if (!recent) return no("otp_setup", 503);
    if (recent.filter((c) => c.module === m && Number(c.entry_id) === entryId).length >= 5 || recent.length >= 40) return no("otp_busy", 429);
    const id = crypto.randomUUID(), code = newOtp(), at = new Date(now).toISOString();
    const screen = await screenName(origin);
    let ins: Response | null = null;
    try {
      ins = await sb(TX_CODES, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
        id, created_at: at, updated_at: at, module: m, entry_id: entryId, ref, verdict, doc: doc || null, device_id: origin || null, screen: screen || null,
        operator: otpClean(b?.operator, 40) || null, bind, code_hash: otpHash(key, id, bind, code), expires_at: new Date(now + OTP_MINUTES * 60000).toISOString(), attempts: 0, status: "sent",
      }) });
    } catch { ins = null; }
    if (!ins || !ins.ok) return no("otp_setup", 503);
    await patch(`${TX_CODES}?bind=eq.${bind}&id=neq.${id}&used_at=is.null&status=eq.sent`, { status: "replaced", expires_at: at });
    const mail = resolveMail(m, tx, ref, verdict, doc, screen, otpClean(b?.operator, 40), code, q?.note || "", new Date(now));
    const sent = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${mailKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject: mail.subject, html: mail.html }),
    }).catch(() => null);
    if (!sent || !sent.ok) { await patch(`${TX_CODES}?id=eq.${id}`, { status: "mail_failed", expires_at: at }); return no("otp_mail", 502); }
    return json({ ok: true, otp_id: id, valid_s: OTP_MINUTES * 60, to: otpMask(to), again_in: otpWaitS(at, now) });
  }

  const id = String(b?.otp_id || "").toLowerCase(), code = otpShape(b?.otp_code);
  if (!UUID_RE.test(id) || !code) return no("otp_needed");
  const row = ((await codes<OtpRow>(`select=${CODE_ROW}&id=eq.${id}`)) || [null])[0];
  const verdictOf = otpVerdict(row, bind, row ? otpHash(key, row.id, bind, code) : "", now);
  if (verdictOf === "mismatch") return no("otp_mismatch");
  if (verdictOf === "used") return no("otp_used");
  if (verdictOf === "blocked") return no("otp_blocked");
  if (verdictOf === "expired") { await patch(`${TX_CODES}?id=eq.${id}&status=eq.sent`, { status: "expired" }); return no("otp_expired"); }
  // every guess takes one of the tries BEFORE it is looked at, in one step: guesses sent side by side can not share a try
  const n = row!.attempts + 1, left = Math.max(0, OTP_MAX_TRIES - n);
  const took = await patch(`${TX_CODES}?id=eq.${id}&attempts=eq.${row!.attempts}&used_at=is.null`, { attempts: n }, "return=representation");
  const tookRows = took && took.ok ? ((await took.json().catch(() => [])) as unknown[]) : null;
  if (!tookRows) return no("otp_setup", 503);
  if (tookRows.length !== 1) return no("otp_again", 409);                  // another guess was being checked at this moment
  if (verdictOf === "wrong") {
    if (!left) await patch(`${TX_CODES}?id=eq.${id}`, { status: "blocked" });
    return left ? no("otp_wrong", 403, { left }) : no("otp_blocked");
  }
  // the code is used up in one step: of two requests with the same code only one gets a row back
  const used = await patch(`${TX_CODES}?id=eq.${id}&used_at=is.null&attempts=lte.${OTP_MAX_TRIES}&expires_at=gt.${enc(new Date(now).toISOString())}`,
    { used_at: new Date(now).toISOString(), status: "approved" }, "return=representation");
  const mine = used && used.ok ? ((await used.json().catch(() => [])) as unknown[]) : null;
  if (!mine) return no("otp_setup", 503);
  if (mine.length !== 1) return no("otp_used");
  const giveBack = async (why: string) => { await patch(`${TX_CODES}?id=eq.${id}&status=eq.approved`, { used_at: null, status: "sent", result: `not applied: ${why}` }); };

  if (verdict === "not_posted" && q && q.status === "processing") {
    // only a row no robot run can still be saving: left on "processing" for more than TX_STUCK_MIN minutes
    const cut = enc(new Date(now - TX_STUCK_MIN * 60000).toISOString());
    const r = await patch(`${queueOf(m)}?entry_id=eq.${entryId}&status=eq.processing&or=(started_at.lt.${cut},and(started_at.is.null,updated_at.lt.${cut}))`,
      { status: "failed", note: `MIS checked PACT: NOT posted (email code, ${new Date(now).toISOString()}). Press Retry to send it again.` }, "return=representation");
    const moved = r && r.ok ? ((await r.json().catch(() => [])) as unknown[]) : null;
    if (!moved || moved.length !== 1) { await giveBack("the robot row changed meanwhile"); return no("busy", 409); }
  }
  const done = await patch(`${TX_TABLE}?id=eq.${tx.id}`, { resolution: verdict, resolved_at: new Date(now).toISOString(), resolved_doc: verdict === "posted" ? doc : null, resolved_code: id,
    history: `MIS decided "${verdict}"${doc ? ` (${doc})` : ""} at ${new Date(now).toISOString()} on ${v.view}${v.stuck ? " (row left on processing)" : ""}` });
  if (!done || !done.ok) { await giveBack("the record could not be written"); return no("unavailable", 503); }
  await patch(`${TX_CODES}?id=eq.${id}`, { result: verdict === "posted" ? `confirmed posted ${doc}` : "confirmed not posted: Retry allowed" });
  return json({ ok: true, entry_id: entryId, resolution: verdict });
}

async function screenName(id: string): Promise<string> {
  if (!UUID_RE.test(id)) return "";
  const got = await rows<{ name: string }>(`print_devices?select=name&id=eq.${id}&limit=1`);
  return got && got[0] ? otpClean(got[0].name, 60) : "";
}
const esc = (t: unknown) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const MODULE_TEXT: Record<TxModule, string> = { wip: "WIP receipt", fg: "FG receipt", sp: "Secondary Packing" };
function resolveMail(m: TxModule, tx: TxRow, ref: string, verdict: string, doc: string, screen: string, operator: string, code: string, note: string, at: Date) {
  const when = at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
  const row = (k: string, v: string) => `<tr><td style="padding:2px 14px 2px 0;color:#555">${k}</td><td style="padding:2px 0"><b>${esc(v)}</b></td></tr>`;
  const says = verdict === "posted" ? `IS in PACT as ${doc}` : "is NOT in PACT";
  return {
    subject: `PACT check code: ${ref} ${verdict === "posted" ? "is posted" : "is NOT posted"}`,
    html:
      `<p>On <b>Sukhna Production Tracking</b> the PACT result of a challan is <b>not known</b>. Someone says it <b>${esc(says)}</b>. ` +
      `Open PACT and check it yourself. Give this code only if that is right:</p>` +
      `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace">${code}</p>` +
      `<table style="border-collapse:collapse;font-size:14px">` +
      row("Challan", ref) + row("Type", MODULE_TEXT[m]) + row("Product / job", otpClean(tx.job_name || tx.job_key, 120)) + row("Batch", String(tx.batch)) + row("Quantity", String(Number(tx.qty))) +
      row("Production date", tx.production_date) + row("AWS server", tx.server || "-") + row("Robot said", otpClean(note, 200) || "-") +
      row("Decision asked", verdict === "posted" ? `Posted in PACT as ${doc}: never send it again` : "Not posted in PACT: allow Retry") +
      row("Screen", screen || "-") + row("Operator", operator || "-") + row("Asked at", when) +
      `</table>` +
      `<p>The code works once, for ${OTP_MINUTES} minutes, and only for this decision. A wrong "not posted" makes a second voucher in PACT. If nobody asked you, do not share it.</p>`,
  };
}
