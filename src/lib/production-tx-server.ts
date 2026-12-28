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
 * Nothing here touches PACT or a robot. The only writes to a robot queue row are in txResolve, after MIS typed an
 * email code: on a row left on "processing" for more than TX_STUCK_MIN minutes, and (owner 2026-12-28) on a row no
 * robot took from the line in that time (set to failed, so it is out of the line until a person presses Retry).
 */
import { createHash } from "node:crypto";
import {
  OTP_MAX_TRIES, OTP_MINUTES, newOtp, otpClean, otpHash, otpLive, otpMask, otpShape, otpTo, otpVerdict, otpWaitS, type OtpRow,
} from "@/lib/reprint-otp";
import {
  TX_CLAIM_S, TX_CODES, TX_LIMIT_S, TX_MODULES, TX_SAME_HOURS, TX_STUCK_MIN, TX_TABLE, keyOf, sameChallan, timeoutReason, txCanResolve, txFor, txItem, txModeOf,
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

/* ------------------------------------------------- one command per screen (owner 2026-12-28) -------------- */

/** The challans that keep this screen locked right now (txHolds), oldest first: sent from it, still with the robot
 *  or with a PACT result nobody knows. Only modules that are on for this screen. `skip`: the challans the asking
 *  request is itself about. Worked out from the records and the robots' queue rows each time; nothing is stored. */
async function screenHeld(device: string, now: number, skip: { keys?: (string | null)[]; entryId?: number } = {}): Promise<TxItem[] | "missing" | "down"> {
  const got = await read<TxRow>(`${TX_TABLE}?select=${TX_COLS}&device_id=eq.${device}&order=updated_at.desc&limit=40`);
  if (got === "missing" || got === "down") return got;
  const mine = got.rows.filter((t) => txFor(env(), t.module, device) === "on" && !(skip.keys || []).includes(String(t.client_key).toLowerCase())
    && !(skip.entryId && Number(t.entry_id) === skip.entryId));
  const out: TxItem[] = [];
  for (const m of TX_MODULES) {
    const part = mine.filter((t) => t.module === m);
    if (!part.length) continue;
    const q = await queueRows(m, part.map((t) => Number(t.entry_id)).filter(Boolean));
    if (!q) return "down";
    for (const t of part) { const it = txItem(t, t.entry_id ? q.get(Number(t.entry_id)) || null : null, now); if (it.holds) out.push(it); }
  }
  return out.sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at));
}
const busyStop = (held: TxItem[]) => ({ stop: json({ ok: false, error: "screen_busy",
  busy: held.slice(0, 5).map((h) => ({ module: h.module, ref: h.ref, key: h.key, k: h.k, qty: h.qty, date: h.date, view: h.view, sub: h.sub })) }, 409) });

/* "Is this screen free?" and the write that follows are done by ONE request at a time per screen, so two requests
   sent at the same moment (two tabs, a script) can not both find it free. The turn is one row of the record table
   under a key made from the screen's id (no screen, no date, never listed); it is taken away when the request
   ends, and a turn left behind by a request that died is taken over after TURN_S seconds. */
const TURN_S = 20, TURN_JOB = "#screen-turn";
type Turn = { id: number };
const turnKey = (device: string) => { const h = createHash("sha256").update(`screen-turn:${device}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
async function turnTake(device: string): Promise<Turn | "busy" | "down" | "missing"> {
  const key = turnKey(device);
  const once = async (): Promise<Turn | "busy" | "down" | "missing"> => {
    try {
      const r = await sb(`${TX_TABLE}?on_conflict=client_key`, { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
        body: JSON.stringify([{ client_key: key, module: "wip", device_id: null, production_date: "1970-01-01", job_key: TURN_JOB, batch: 0, qty: 0 }]) });
      if (!r.ok) return notThere(r.status) ? "missing" : "down";
      const got = (await r.json()) as { id: number }[];
      return got.length === 1 ? { id: Number(got[0].id) } : "busy";
    } catch { return "down"; }
  };
  const first = await once();
  if (first !== "busy") return first;
  try {
    const cut = enc(new Date(Date.now() - TURN_S * 1000).toISOString());
    const r = await sb(`${TX_TABLE}?client_key=eq.${key}&job_key=eq.${enc(TURN_JOB)}&created_at=lt.${cut}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    if (!r.ok) return "busy";
  } catch { return "down"; }
  return once();
}
async function turnGive(t: Turn | null) {
  if (!t) return;
  try { await sb(`${TX_TABLE}?id=eq.${t.id}&job_key=eq.${enc(TURN_JOB)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }); } catch { /* taken over after TURN_S seconds */ }
}
const waitStop = () => ({ stop: json({ ok: false, error: "in_progress", retry_s: 3 }, 409) });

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
  if (mode !== "on" || !device) return txSaveIn(m, mode, device, rowsIn, raw, servers);
  // owner 2026-12-28: one command per screen. One request at a time per screen looks and saves.
  const turn = await turnTake(device);
  if (turn === "down") return notConnected();
  if (turn === "busy") return waitStop();
  try { return await txSaveIn(m, mode, device, rowsIn, raw, servers); } finally { await turnGive(turn === "missing" ? null : turn); }
}
async function txSaveIn(m: TxModule, mode: TxMode, device: string | null, rowsIn: EntryRow[], raw: RawIn[], servers: (string | null)[]): Promise<null | { stop: Response } | TxSaved> {
  // owner 2026-12-28: a line with no key (an old page, a script) from a listed screen gets a key made here, so it
  // has a record and locks its screen like every other challan
  const oneScreen = !raw.some((e) => keyOf(e?.device_id) !== device);
  const keys = raw.map((e) => keyOf(e?.client_key) || (mode === "on" && device && oneScreen ? crypto.randomUUID() : null));
  if (keys.some((k) => !k) || new Set(keys).size !== keys.length || !oneScreen) {
    // no usable key (an old page): saved as before, but never while this screen is locked by another challan
    if (mode === "on" && device) {
      const held = await screenHeld(device, Date.now(), { keys });
      if (held === "down") return notConnected();
      if (held !== "missing" && held.length) return busyStop(held);
    }
    return null;
  }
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

  // owner 2026-12-28: this screen still has a challan with the robot (or one whose PACT result is not known):
  // nothing new is taken from it. The same Submit sent again (same keys) is not "new" and went through above.
  if (mode === "on" && device && (toClaim.length || toInsert.length)) {
    const held = await screenHeld(device, now, { keys });
    if (held === "down") return notConnected();
    if (held !== "missing" && held.length) return busyStop(held);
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
    let unsure = false;
    await Promise.all(toClaim.map(async (i) => {
      const found = await entryLike(m, rowsIn[i]);
      if (found === 0) return;
      if (found === null) { unsure = true; return; }                       // could not look: never save on a guess
      if (await link(m, keys[i] as string, found)) { out[i] = { ...rowsIn[i], id: found }; return; }
      // the challan already has its record under another key (made at a Retry, or by a line sent with no key). It
      // is never saved a second time: the empty record of this key goes, and the challan's own record gets this key.
      let moved = false;
      try {
        const del = await sb(`${TX_TABLE}?id=eq.${ids[i]}&entry_id=is.null`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
        const r = del.ok ? await patch(`${TX_TABLE}?entry_id=eq.${found}&module=eq.${m}`, { client_key: keys[i] }, "return=representation") : null;
        moved = !!r && r.ok && ((await r.json()) as unknown[]).length === 1;
      } catch { moved = false; }
      if (moved) out[i] = { ...rowsIn[i], id: found }; else unsure = true;
    }));
    if (unsure) return { stop: json({ ok: false, error: "in_progress", retry_s: 5 }, 409) };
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

export type RetryGate = { stop: Response } | { server: string | null | undefined; used?: () => Promise<unknown>; key?: string | null; end?: () => Promise<void> };
/** The route calls this when its Retry is over, whatever happened: the screen's turn is given back. */
export async function txRetryEnd(gate: unknown) { const g = gate as { end?: () => Promise<void> } | null; if (g && typeof g.end === "function") await g.end(); }

/** Before a Retry (or a first Send of a saved challan). `q` = its queue row as the route read it (null: none).
 *  Blocked when the result is not known and nobody decided, or when MIS confirmed it IS in PACT. Returns the
 *  server recorded at Submit, so a challan that was never queued goes to its own server's robot. */
export async function txRetryGate(m: TxModule, entryId: number, q: TxQueueRow | null, deviceIn?: unknown): Promise<RetryGate> {
  const mode: TxMode = txModeOf(env(), m);
  if (mode === "off") return { server: undefined };
  // owner 2026-12-28: a Retry is a command of the screen that presses it. One command per screen (mode on, a listed
  // screen): refused while that screen has another challan with the robot; once sent, this challan is that screen's.
  // Sent from a browser that is not a listed screen (or with no screen id): it is a command of the challan's own screen.
  const listed = (d: string | null) => !!d && txFor(env(), m, d) === "on";
  let device = keyOf(deviceIn);
  if (mode === "on" && !listed(device)) {
    const pre = await rows<TxRow>(`${TX_TABLE}?select=device_id&entry_id=eq.${entryId}&limit=1`);
    if (!pre) return { stop: json({ ok: false, error: "unavailable" }) };
    const own = keyOf(pre[0]?.device_id);
    if (listed(own)) device = own;
  }
  const lock = listed(device);
  let turn: Turn | null = null;
  if (lock) {
    const t = await turnTake(device as string);
    if (t === "busy") return waitStop();
    if (t === "down") return { stop: json({ ok: false, error: "unavailable" }) };
    turn = t === "missing" ? null : t;
  }
  const end = async () => { const t = turn; turn = null; await turnGive(t); };
  try {
    if (lock) {
      const held = await screenHeld(device as string, Date.now(), { entryId });
      if (held === "down") { await end(); return { stop: json({ ok: false, error: "unavailable" }) }; }
      if (held !== "missing" && held.length) { await end(); return busyStop(held); }
    }
    const got = await rows<TxRow>(`${TX_TABLE}?select=${TX_COLS}&entry_id=eq.${entryId}&limit=1`);
    const tx = got && got[0];
    if (!tx) {
      if (!lock) return { server: undefined, end };
      // a challan from before the record was in use: it gets its record now, so this screen is locked by it too
      const key = crypto.randomUUID(), at = new Date().toISOString();
      const used = async () => {
        const e = await rows<EntryRow & { id: number }>(`${ENTRIES}?select=id,production_date,kind,job_key,job_name,batch,qty,client_at&id=eq.${entryId}&kind=eq.${m}&limit=1`);
        if (!e || !e[0]) return;
        try {
          await sb(`${TX_TABLE}?on_conflict=entry_id`, { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
            body: JSON.stringify([{ client_key: key, module: m, device_id: device, server: null, production_date: e[0].production_date, job_key: e[0].job_key, job_name: e[0].job_name,
              batch: e[0].batch, qty: e[0].qty, client_at: e[0].client_at, entry_id: entryId, ref: refOf(m, entryId), submitted_at: at, history: `record made at a Retry from screen ${device} at ${at}` }]) });
        } catch { /* no record: the page waits the old way */ }
      };
      return { server: undefined, used, key, end };
    }
    const v = txView(tx, q, Date.now());
    if (v.blocked) {
      if (mode === "on") { await end(); return { stop: json({ ok: false, error: "blocked", view: v.view, why: v.view === "confirmed_posted" ? "MIS confirmed this challan is in PACT" : "PACT result not known: MIS must check PACT first" }, 409) }; }
      await patch(`${TX_TABLE}?id=eq.${tx.id}`, { watch_note: `watch: Retry at ${new Date().toISOString()} while ${v.view}; mode on would refuse it` });
    }
    // "not posted" was decided for the failure it was decided on: once sent again, the next unknown result needs MIS
    // again. Used up only AFTER the Retry really went into the robot's line (used(), called by the route).
    const spent = tx.resolution === "not_posted" && !!q && q.status === "failed";
    const used = spent || lock ? async () => {
      const at = new Date().toISOString();
      if (spent) await patch(`${TX_TABLE}?id=eq.${tx.id}&resolution=eq.not_posted`, { resolution: null, history: `MIS "not posted" decision used by a Retry at ${at}` });
      // the command now belongs to the screen that sent it again, from now (the robot box recorded at Submit stays)
      if (lock) await patch(`${TX_TABLE}?id=eq.${tx.id}`, { device_id: device, submitted_at: at,
        history: `${spent ? 'MIS "not posted" decision used by a ' : ""}Retry from screen ${device} at ${at}; first submitted ${tx.submitted_at}${tx.device_id && tx.device_id !== device ? ` from screen ${tx.device_id}` : ""}` });
    } : undefined;
    return { server: tx.server || null, used, key: tx.client_key, end };
  } catch (e) { await end(); throw e; }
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
export async function txStatus(m: TxModule, device: unknown, keys: string[], date: string | null, active = false) {
  const mode = txFor(env(), m, device), now = Date.now();
  const base = { ok: true, mode, now: new Date(now).toISOString(), limit_s: TX_LIMIT_S };
  if (mode !== "on") return json(base);
  if (active) {
    // owner 2026-12-28: what keeps this screen locked right now, from the server's own records (any module)
    const held = await screenHeld(keyOf(device) as string, now);
    if (held === "missing") return json({ ...base, items: {}, active: [], missing: true });
    if (held === "down") return json({ ...base, ok: false, error: "unavailable" });
    return json({ ...base, items: {}, active: held });
  }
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
  // still in the robot's line: "it is in PACT" would leave it there to be posted again, so only "not posted" (taken out)
  if (verdict === "posted" && q && q.status === "pending") return no("in_line", 409);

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

  if (verdict === "not_posted" && q && (q.status === "processing" || q.status === "pending")) {
    // only a row no robot run can still be saving: left on "processing" for more than TX_STUCK_MIN minutes; or
    // (owner 2026-12-28) one no robot has taken from the line in that time. If the robot takes it at this very
    // moment the row is no longer "pending" and nothing is changed here.
    const cut = enc(new Date(now - TX_STUCK_MIN * 60000).toISOString());
    const r = q.status === "pending"
      ? await patch(`${queueOf(m)}?entry_id=eq.${entryId}&status=eq.pending&updated_at=lt.${cut}`,
        { status: "failed", note: q.pact_doc
          ? `MIS took this quantity change out of the robot's line after a long wait (email code, ${new Date(now).toISOString()}). ${q.pact_doc} is in PACT with its OLD quantity. Press Retry to send the change again.`
          : `MIS took it out of the robot's line after a long wait: NOT posted (email code, ${new Date(now).toISOString()}). Press Retry to send it again.` }, "return=representation")
      : await patch(`${queueOf(m)}?entry_id=eq.${entryId}&status=eq.processing&or=(started_at.lt.${cut},and(started_at.is.null,updated_at.lt.${cut}))`,
      { status: "failed", note: `MIS checked PACT: NOT posted (email code, ${new Date(now).toISOString()}). Press Retry to send it again.` }, "return=representation");
    const moved = r && r.ok ? ((await r.json().catch(() => [])) as unknown[]) : null;
    if (!moved || moved.length !== 1) { await giveBack("the robot row changed meanwhile"); return no("busy", 409); }
  }
  // a quantity change of a voucher that IS in PACT, taken out of the line: the record does not say "not posted"
  const editOut = verdict === "not_posted" && !!q && q.status === "pending" && !!q.pact_doc;
  const done = await patch(`${TX_TABLE}?id=eq.${tx.id}`, { resolution: editOut ? null : verdict, resolved_at: new Date(now).toISOString(), resolved_doc: verdict === "posted" ? doc : null, resolved_code: id,
    history: editOut ? `MIS took the quantity change of ${q!.pact_doc} out of the robot's line at ${new Date(now).toISOString()}`
      : `MIS decided "${verdict}"${doc ? ` (${doc})` : ""} at ${new Date(now).toISOString()} on ${v.view}${v.stuck ? " (row left on processing)" : ""}` });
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
  const says = verdict === "posted" ? `IS in PACT as ${doc}` : /^edit /.test(note) ? "is still waiting in the robot's line (a quantity change) and should be taken out of it" : "is NOT in PACT";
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
