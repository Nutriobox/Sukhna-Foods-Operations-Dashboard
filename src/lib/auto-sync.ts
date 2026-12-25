/**
 * Automatic sync between WIP, FG and Secondary Packing (owner 2026-12-25: "within 15 seconds, no manual refresh").
 * Pure functions only; used by /api/wip-changes and /api/sp-jobs. Nothing here touches PACT or any queue row.
 *
 *  1. version stamps: the page asks /api/wip-changes every few seconds and reloads its lists only when the stamp
 *     of something it shows has changed.
 *  2. an FG challan the FG robot POSTED (queue row done + PACT's document number + PACT's quantity) counts as
 *     "FG passed" for its carton job at once, until PACT's own FG receipts report lists it. Same matching rule
 *     as the report (src/lib/sp-fg-lot.ts): same date in the name, same batch number, same first three words,
 *     not a carton job. Never a lot: the lot comes from PACT's data only.
 *  3. after such a post, one read of PACT's reports is asked for (the existing queue and its 2-minute limit).
 */
// the same word rule as src/lib/sp-fg-lot.ts (kept here so this file has no imports; tests/auto-sync checks they agree)
const AI_PREFIX = /^\s*created\s+by\s+ai\s*-\s*/i;
export const words = (t: unknown) => String(t ?? "").replace(AI_PREFIX, "").toUpperCase().split(/[^A-Z]+/).filter(Boolean);

export type Stamps = { wip: string; fg: string; sp: string; pact: string };
/** What each page shows: a change in one of these reloads it. */
export const WATCH: Record<"wip" | "fg" | "sp", (keyof Stamps)[]> = { wip: ["wip", "pact"], fg: ["wip", "fg", "pact"], sp: ["fg", "sp", "pact"] };

/** Newest of some ISO times ("" when none). Compared as times, not as text (different zone spellings). */
export function newest(...t: (string | null | undefined)[]): string {
  let best = "", at = -1;
  for (const x of t) { const n = x ? Date.parse(x) : NaN; if (isFinite(n) && n > at) { at = n; best = new Date(n).toISOString(); } }
  return best;
}

export type FgDone = { job_name: string | null; batch: number | string | null; status: string | null; pact_doc: string | null; pact_qty: number | string | null; finished_at: string | null; kind?: string | null };
export type PostedFg = { doc: string; qty: number; at: string | null; job_name: string };

const DATE_IN_NAME = /(\d{2})-(\d{2})-(\d{4})/;
const CARTON_OR_SECOND = /CARTON|SECOND|\bCART\b/i;
const DOC = /^(?:FGRN-)?(\d{2}-\d{2}\/\d+)$/i;

/** Is this queue row a challan PACT really has? done + PACT's document number + PACT's own quantity above 0. */
export function postedOk(r: FgDone): boolean {
  return !!r && r.status === "done" && (r.kind == null || r.kind === "fg") && DOC.test(String(r.pact_doc || "").trim())
    && Number(r.pact_qty) > 0 && Number.isInteger(Number(r.batch)) && Number(r.batch) > 0;
}

/**
 * Carton job + batch -> the FG challans the robot posted for the packs inside it; null when there is none, or when
 * the posted challans belong to more than one FG job (nothing is guessed).
 */
export function postedFgFor(cartonJob: string, batch: number, rows: FgDone[]): PostedFg[] | null {
  const m = String(cartonJob || "").match(DATE_IN_NAME);
  if (!m || !Number.isInteger(Number(batch))) return null;
  const key = words(cartonJob).slice(0, 3).join(" ");
  if (!key) return null;
  const hits = (rows || []).filter((r) => {
    const name = String(r.job_name || "");
    return postedOk(r) && Number(r.batch) === Number(batch) && name.includes(m[0]) && !CARTON_OR_SECOND.test(name)
      && words(name).slice(0, 3).join(" ") === key;
  });
  if (!hits.length) return null;
  if (new Set(hits.map((h) => String(h.job_name).trim().toUpperCase())).size > 1) return null;
  return hits.map((h) => ({ doc: "FGRN-" + String(h.pact_doc).trim().replace(/^FGRN-/i, ""), qty: Number(h.pact_qty), at: h.finished_at, job_name: String(h.job_name) }));
}

/** The lot answer for a carton batch PACT's report does not list yet but the robot has posted. No lot, no code. */
export function postedLot(p: PostedFg[]) {
  const docs = Array.from(new Set(p.map((x) => x.doc))).sort();
  return {
    status: "none" as const, fg_code: null, fg_name: null, fgrn: docs, lots: [],
    note: `FG receipt ${docs.join(", ")} posted in PACT by the FG robot; PACT's stock report is not read yet, the lot shows after the next read`,
    posted_by_robot: true,
  };
}

export type SyncReq = { status: string; requested_at: string; finished_at?: string | null } | null;
/** Ask for one PACT read? Only when a robot post is newer than the last read asked for, none is open, and the
 *  last one was asked at least `gapMs` ago. `stuckMs`: an open request older than this is treated as abandoned. */
export function needPactRead(newestPost: string, last: SyncReq, now: number, gapMs = 2 * 60 * 1000, stuckMs = 30 * 60 * 1000): boolean {
  const post = newestPost ? Date.parse(newestPost) : NaN;
  if (!isFinite(post) || now - post > 6 * 60 * 60 * 1000) return false;   // an old post never starts a read
  if (!last) return true;
  const asked = Date.parse(last.requested_at);
  if (!isFinite(asked)) return true;
  const open = last.status === "queued" || last.status === "running";
  if (open) return now - asked >= stuckMs;
  return post > asked && now - asked >= gapMs;
}

/** Owner 2026-12-25 ("i want auto sync", "No clicking Sync from PACT"): while a screen is open, PACT is read again
 *  by itself. One read takes about 100 seconds and cannot be made shorter from our side, so "every 15 second"
 *  (owner, same day) = the next read is asked `everyMs` (15 s) after the last one ENDED, never while one is open,
 *  and only in working hours (06:30 to 22:30 IST). */
export function needRegularRead(last: SyncReq, now: number, everyMs = 15 * 1000, stuckMs = 30 * 60 * 1000): boolean {
  const ist = new Date(now + 5.5 * 3600 * 1000), mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  if (mins < 6 * 60 + 30 || mins > 22 * 60 + 30) return false;
  if (!last) return true;
  const asked = Date.parse(last.requested_at);
  if (!isFinite(asked)) return true;
  const open = last.status === "queued" || last.status === "running";
  if (open) return now - asked >= stuckMs;
  const ended = Date.parse(String(last.finished_at || ""));
  return now - (isFinite(ended) ? Math.max(ended, asked) : asked) >= everyMs;
}
