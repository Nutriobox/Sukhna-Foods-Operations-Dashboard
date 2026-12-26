/**
 * Production Tracking: pause, resume, screen lock and the 5-minute limit (owner 2026-12-26, approved plan
 * "Pause, resume, screen lock and 5-minute timeout"). WIP, FG and Secondary.
 *
 * What it adds, all in the dashboard and its backend (no robot, no PACT, no printing change):
 *   1. One key per challan line at Submit. The same key sent again returns the SAME saved challan, so a lost
 *      answer or a page opened again can never save (and post) a challan twice.
 *   2. One record per challan line (table production_transactions, sql/production_transactions.sql): the key, the
 *      screen, the AWS server of that screen, when it was submitted, the timeout, and what MIS decided.
 *   3. What a challan IS at any moment is worked out from that record + the robot's own queue row (txView): the
 *      queue row stays the one truth about posting. The dashboard never changes a row the robot is working on.
 *   4. A challan whose result is not known ("POSTED? check PACT", robot stopped mid-run) is blocked: no Retry
 *      until the robot's own result arrives or MIS decides with an email code. A missing PACT report line is
 *      never read as "not posted".
 *
 * Switch (Vercel): PRODUCTION_TX_MODE = off (default) | watch | on, per module with PRODUCTION_TX_MODE_WIP /
 * _FG / _SP; PRODUCTION_TX_SCREENS = the device ids it applies to (comma list). A screen that is not listed, a
 * plain browser, a module that is off, or a database without the SQL = exactly as before.
 *   watch: the key is honoured and the record is kept, nothing is refused and the page shows nothing new.
 *   on:    the page shows the status words, the timer and the 5-minute limit; the refusals below are real.
 *
 * Pure helpers only (tests/production-tx.test.mjs). The database and the mail: production-tx-server.ts.
 */

export const TX_TABLE = "production_transactions";
export const TX_CODES = "production_tx_codes";
export const TX_LIMIT_S = 300;       // owner: at most 5 minutes from Submit
export const TX_CLAIM_S = 60;        // a key taken but not tied to a challan yet: the first request may still be running
export const TX_STUCK_MIN = 20;      // "processing" this long is no longer an active save (a robot run is cut at 7 min)
export const TX_SAME_HOURS = 24;     // an identical challan is looked for this far back

export type TxModule = "wip" | "fg" | "sp";
export type TxMode = "off" | "watch" | "on";
export const TX_MODULES: TxModule[] = ["wip", "fg", "sp"];
export const moduleOf = (v: unknown): TxModule | null => (v === "wip" || v === "fg" || v === "sp" ? v : null);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A key or a device id as the page sends it -> lower-case id, or null. Never throws. */
export const keyOf = (v: unknown): string | null => { const s = typeof v === "string" ? v.trim() : ""; return UUID_RE.test(s) ? s.toLowerCase() : null; };

type Env = Record<string, string | undefined>;
const modeWord = (v: unknown): TxMode | null => { const s = String(v ?? "").trim().toLowerCase(); return s === "on" || s === "watch" || s === "off" ? s : null; };
/** The switch of one module: its own setting when there is one, else the common one, else off. */
export function txModeOf(env: Env, module: string): TxMode {
  const m = moduleOf(module);
  if (!m) return "off";
  return modeWord(env[`PRODUCTION_TX_MODE_${m.toUpperCase()}`]) ?? modeWord(env.PRODUCTION_TX_MODE) ?? "off";
}
/** The screens it applies to. */
export const txScreens = (env: Env): string[] =>
  Array.from(new Set(String(env.PRODUCTION_TX_SCREENS || "").split(/[\s,;]+/).map(keyOf).filter((x): x is string => !!x)));
/** The switch for one request: off unless the module is switched on AND the asking screen is listed. */
export function txFor(env: Env, module: string, device: unknown): TxMode {
  const mode = txModeOf(env, module), id = keyOf(device);
  return mode !== "off" && id && txScreens(env).includes(id) ? mode : "off";
}

/** The robot's note says it does not know whether PACT took the voucher. Only these two families: every other
 *  failure note says what stopped it before Post (and those keep their Retry exactly as before). */
export const uncertainNote = (note: unknown): boolean => /POSTED\?/.test(String(note ?? "")) || /stopped mid-?\s?(run|way)/i.test(String(note ?? ""));

export type TxRow = {
  id?: number; client_key: string; module: string; device_id: string | null; server: string | null; production_date: string;
  job_key: string; job_name?: string | null; batch: number; qty: number; client_at?: string | null; entry_id: number | null; ref: string | null;
  submitted_at: string; timed_out_at?: string | null; timeout_reason?: string | null; resolution?: string | null; resolved_doc?: string | null;
  created_at?: string;
};
export type TxQueueRow = { entry_id?: number; status: string; note?: string | null; pact_doc?: string | null; started_at?: string | null; updated_at?: string | null };
export type TxState = "processing" | "completed" | "failed" | "timed_out" | "uncertain" | "confirmed_posted";
export type TxSub = "" | "not_saved" | "not_queued" | "in_line" | "working";
export type TxView = { view: TxState; sub: TxSub; blocked: boolean; age_s: number; stuck: boolean };

/** Pure, tested. What a challan is right now. `q` = its row in the module's robot queue (null: none yet). */
export function txView(tx: Pick<TxRow, "submitted_at" | "entry_id" | "resolution">, q: TxQueueRow | null | undefined, now: number): TxView {
  const t0 = Date.parse(tx.submitted_at), age_s = Number.isFinite(t0) ? Math.max(0, Math.floor((now - t0) / 1000)) : 0;
  const out = (view: TxState, sub: TxSub = "", stuck = false): TxView => ({ view, sub, blocked: view === "uncertain" || view === "confirmed_posted", age_s, stuck });
  if (q && q.status === "done") return out("completed");                 // the robot's own result always wins
  if (tx.resolution === "posted") return out("confirmed_posted");
  if (q && q.status === "failed") return out(uncertainNote(q.note) && tx.resolution !== "not_posted" ? "uncertain" : "failed");
  const sub: TxSub = !tx.entry_id ? "not_saved" : !q ? "not_queued" : q.status === "processing" ? "working" : "in_line";
  const started = Date.parse(String(q?.started_at || q?.updated_at || "")), stuck = sub === "working" && Number.isFinite(started) && now - started > TX_STUCK_MIN * 60000;
  return out(age_s >= TX_LIMIT_S ? "timed_out" : "processing", sub, stuck);
}
/** Would a NEW challan with the same job, batch and quantity be a second copy of this one? */
export const txStillOpen = (v: TxView) => v.view === "processing" || v.view === "timed_out" || v.view === "uncertain";

/** The reason written on the record when the 5 minutes are over. */
export function timeoutReason(v: TxView, q: TxQueueRow | null | undefined): string {
  const mins = Math.round(TX_LIMIT_S / 60);
  if (v.sub === "not_saved") return `not saved on the server ${mins} min after Submit (no answer reached the screen)`;
  if (v.sub === "not_queued") return `saved, but not in the robot queue ${mins} min after Submit`;
  if (v.sub === "working") return `the robot was still entering it in PACT ${mins} min after Submit (left to finish; nothing was stopped)`;
  const note = String(q?.note || "").replace(/\s+/g, " ").trim().slice(0, 160);
  return `still waiting in the robot queue ${mins} min after Submit` + (note ? ` (${note})` : "");
}

const num = (v: unknown) => Math.round(Number(v) * 1000) / 1000;
/** Same job + batch + quantity on the same production date (the page's "k" is job_key|batch). */
export const sameChallan = (a: Pick<TxRow, "production_date" | "job_key" | "batch" | "qty">, b: Pick<TxRow, "production_date" | "job_key" | "batch" | "qty">) =>
  a.production_date === b.production_date && a.job_key === b.job_key && Number(a.batch) === Number(b.batch) && num(a.qty) === num(b.qty);

/** MIS may decide only when the result is not known: a blocked "uncertain" challan, or a row the robot left on
 *  "processing" long after any run could still be saving. */
export const txCanResolve = (v: TxView) => v.view === "uncertain" || (v.view === "timed_out" && v.stuck);

export type TxItem = TxView & {
  key: string; entry_id: number | null; ref: string | null; k: string; qty: number; date: string; status: string | null; note: string | null;
  pact_doc: string | null; server: string | null; device_id: string | null; submitted_at: string; timed_out_at: string | null; resolution: string | null; can_resolve: boolean;
};
/** What the page gets for one challan. */
export function txItem(tx: TxRow, q: TxQueueRow | null | undefined, now: number): TxItem {
  const v = txView(tx, q, now);
  return {
    ...v, key: tx.client_key, entry_id: tx.entry_id, ref: tx.ref, k: `${tx.job_key}|${tx.batch}`, qty: Number(tx.qty), date: tx.production_date,
    status: q ? q.status : null, note: q?.note ?? null, pact_doc: q?.pact_doc || tx.resolved_doc || null, server: tx.server, device_id: tx.device_id,
    submitted_at: tx.submitted_at, timed_out_at: tx.timed_out_at || null, resolution: tx.resolution || null, can_resolve: txCanResolve(v),
  };
}
