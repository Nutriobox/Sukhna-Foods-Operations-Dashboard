/**
 * Sticker verification (owner 2026-12-25): on a screen where it is switched on, an FG or Secondary sticker job
 * prints only a 2-sticker sample first; the rest waits until a supervisor approves the sample on the dashboard.
 *
 * Everything happens on the dashboard, between the print queue and the screen's app (/api/print-devices?jobs=1):
 * the robots, PACT, the Sukhna Print app, sticker files and printer choice are not changed. No table or column
 * is added: the states live in the existing print_requests rows (status + note) and the split files sit next to
 * the job's own file in Storage.
 *
 *   original job (queued)  -> status "cancelled", note "VERIFY held|sample=<path>|rest=<path>|n=<a>+<b>"
 *   sample job (new row)   -> queued, note "VERIFY sample of #<id>"          (2 stickers, same screen and printer)
 *   (a screen's answer clears a job's note, so a sample / rest row is found again by its FILE, never by its note)
 *   Approve                -> held note "VERIFY approved by <who>|..." + rest job queued, note "VERIFY rest of #<id>"
 *   Reject                 -> held note "VERIFY rejected by <who>: <why>|..."; Print sample again -> held again
 *   file not understood    -> note "VERIFY nosplit: <why>|all=<path>"; "Print all" (supervisor) queues the job as is
 * A held row stays "cancelled", so nothing ever prints it by itself, even with this feature switched off.
 * Pure helpers only here (tested in tests/sticker-verify.test.mjs).
 */

export const VERIFY_FILE = "_print/verify/settings.json";   // { devices: { "<device id>": true } }
export const NOTE = "VERIFY ";

/** Pure. Jobs that get a sample first: a challan's FG or Secondary stickers (DASH-FG-n, DASH-SP-n) and, owner
 *  2026-12-25 ("I print 10 stickers, it prints directly"), "Reprint stickers" of a receipt or voucher entered in PACT
 *  by hand (FGRN-n, SSP-n). Never slips, Stock Inward labels, calibration, or a challan's own Reprint (its stickers
 *  were already checked). */
export function inScope(job: { ref?: string | null; size?: string; note?: string | null; status?: string; attempts?: number }): boolean {
  const ref = String(job.ref || "");
  if (!/^(DASH-(FG|SP)-\d{1,9}|FGRN-\d{1,9}|SSP-\d{1,9})$/.test(ref)) return false;
  if (job.size !== "big" && job.size !== "small") return false;
  if (job.status !== "queued" || (Number(job.attempts) || 0) > 0) return false;
  const note = String(job.note || "");
  return !note.startsWith(NOTE) && !/reprint/i.test(note);
}

/** Pure. Is verification switched on for this screen? */
export function isOn(settings: unknown, device: string): boolean {
  const d = settings && typeof settings === "object" ? (settings as { devices?: unknown }).devices : null;
  return !!d && typeof d === "object" && (d as Record<string, unknown>)[device] === true;
}
export function setOn(settings: unknown, device: string, on: boolean): { devices: Record<string, true> } {
  const d = settings && typeof settings === "object" ? (settings as { devices?: unknown }).devices : null;
  const out: Record<string, true> = {};
  if (d && typeof d === "object") for (const [k, v] of Object.entries(d as Record<string, unknown>)) if (v === true && /^[0-9a-f-]{36}$/i.test(k)) out[k.toLowerCase()] = true;
  if (on) out[device.toLowerCase()] = true; else delete out[device.toLowerCase()];
  return { devices: out };
}

/* ---- Splitting PACT's sticker job --------------------------------------------------------------------------------
   The job the robot queues is TSPL: a few set-up lines (SIZE, GAP, DIRECTION ...), then one block per printed label,
   "CLS ... BITMAP x,y,w,h,m,<w*h bytes> ... PRINT 1,1". A big label = 1 sticker; a small label (100 x 50 mm) = one
   row of 2 stickers. The BITMAP picture is binary and skipped by its own length, so bytes inside a picture are never
   read as a command. Anything not clearly understood -> no split (the job is never printed on a guess). */

type Seg = { start: number; end: number };
export type Split =
  | { ok: true; sample: Uint8Array; rest: Uint8Array | null; sampleLabels: number; restLabels: number; labels: number }
  | { ok: false; why: string };

const enc = (s: string) => new TextEncoder().encode(s);
function lineAt(b: Uint8Array, i: number): { text: string; next: number } {
  let j = i;
  while (j < b.length && b[j] !== 0x0a) j++;
  const next = j < b.length ? j + 1 : j;
  let text = "";
  for (let k = i; k < Math.min(j, i + 200); k++) text += String.fromCharCode(b[k]);
  return { text: text.replace(/\r$/, ""), next };
}

/** Pure. Labels of the job, and the bytes before the first one (set-up). */
export function labelBlocks(b: Uint8Array): { head: Seg; blocks: Seg[]; tail: Seg } | { why: string } {
  const blocks: Seg[] = [];
  let i = 0, blockStart = -1, headEnd = -1, lastPrintEnd = 0;
  while (i < b.length) {
    const { text, next } = lineAt(b, i);
    const t = text.trim().toUpperCase();
    if (/^(DOWNLOAD|PUTBMP|PUTPCX|EOP)\b/.test(t)) return { why: "the job stores a file in the printer (" + t.split(/\s/)[0] + ")" };
    const bm = /^\s*BITMAP\s+(-?\d+)\s*,\s*(-?\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/i.exec(text);
    if (bm) {
      // the picture starts right after the 5th comma of the line
      let commas = 0, p = i;
      while (p < b.length && commas < 5) { if (b[p] === 0x2c) commas++; p++; }
      const len = Number(bm[3]) * Number(bm[4]);
      if (!(len > 0) || p + len > b.length) return { why: "a picture in the job is cut short" };
      i = p + len;
      continue;
    }
    if (t === "CLS") {
      if (blockStart >= 0) return { why: "a label has no PRINT before the next CLS" };
      if (headEnd < 0) headEnd = i;
      blockStart = lastPrintEnd === 0 ? i : lastPrintEnd;   // set-up lines between labels stay with their label
    } else if (/^PRINT\s+\d/.test(t)) {
      if (blockStart < 0) return { why: "a PRINT without its CLS" };
      const m = /^PRINT\s+(\d+)\s*(?:,\s*(\d+))?\s*$/.exec(t);
      if (!m || Number(m[1]) !== 1 || (m[2] !== undefined && Number(m[2]) !== 1)) return { why: "a label prints more than once (" + t + ")" };
      blocks.push({ start: blockStart, end: next });
      blockStart = -1;
      lastPrintEnd = next;
    }
    i = next;
  }
  if (blockStart >= 0) return { why: "the last label has no PRINT" };
  if (!blocks.length || headEnd < 0) return { why: "no label found in the job" };
  return { head: { start: 0, end: headEnd }, blocks, tail: { start: lastPrintEnd, end: b.length } };
}

/** Pure. Splits the job into a sample of 2 stickers (big: 2 labels, small: 1 label = 2 stickers) and the rest.
 *  The rest gets the job's set-up lines again, so it prints the same way on its own. */
export function splitJob(b: Uint8Array, size: string): Split {
  const r = labelBlocks(b);
  if ("why" in r) return { ok: false, why: r.why };
  const per = size === "small" ? 1 : 2;   // labels in the sample
  const take = Math.min(per, r.blocks.length);
  const cat = (parts: Seg[]) => {
    const n = parts.reduce((a, s) => a + (s.end - s.start), 0), out = new Uint8Array(n);
    let o = 0;
    for (const s of parts) { out.set(b.subarray(s.start, s.end), o); o += s.end - s.start; }
    return out;
  };
  const head = r.head, tail = r.tail, blocks = r.blocks;   // the first label starts at the job's first CLS
  const sample = cat([head, ...blocks.slice(0, take), tail]);
  const restBlocks = blocks.slice(take);
  const rest = restBlocks.length ? cat([head, ...restBlocks, tail]) : null;
  return { ok: true, sample, rest, sampleLabels: take, restLabels: restBlocks.length, labels: r.blocks.length };
}

/** Pure. Stickers in a number of labels of this size. */
export function stickers(labels: number, size: string): number { return size === "small" ? labels * 2 : labels; }

/* ---- Notes ---- */
export type Held = { state: "held" | "approved" | "rejected" | "nosplit"; by: string; why: string; sample: string; rest: string; all: string; n: string };
/** Pure. Reads a held row's note; null when the row is not a verification hold. */
export function readNote(note: string | null | undefined): Held | null {
  const s = String(note || "");
  if (!s.startsWith(NOTE)) return null;
  const [first, ...kv] = s.slice(NOTE.length).split("|");
  const f: Record<string, string> = {};
  for (const p of kv) { const k = p.indexOf("="); if (k > 0) f[p.slice(0, k)] = p.slice(k + 1); }
  const base = { sample: f.sample || "", rest: f.rest || "", all: f.all || "", n: f.n || "" };
  let m: RegExpExecArray | null;
  if (first === "held") return { state: "held", by: "", why: "", ...base };
  if ((m = /^approved by (.*)$/.exec(first))) return { state: "approved", by: m[1], why: "", ...base };
  if ((m = /^rejected by ([^:]*): ?(.*)$/.exec(first))) return { state: "rejected", by: m[1], why: m[2], ...base };
  if ((m = /^nosplit: ?(.*)$/.exec(first))) return { state: "nosplit", by: "", why: m[1], ...base };
  return null;
}
const clean = (t: unknown, max: number) => String(t == null ? "" : t).replace(/[|\r\n]+/g, " ").trim().slice(0, max);
export function noteOf(h: { state: Held["state"]; by?: string; why?: string; sample?: string; rest?: string; all?: string; n?: string }): string {
  const first = h.state === "held" ? "held" : h.state === "approved" ? "approved by " + clean(h.by, 40)
    : h.state === "rejected" ? "rejected by " + clean(h.by, 40) + ": " + clean(h.why, 160) : "nosplit: " + clean(h.why, 160);
  const kv = (["sample", "rest", "all", "n"] as const).filter((k) => h[k]).map((k) => k + "=" + clean(h[k], 300));
  return NOTE + [first, ...kv].join("|");
}
export const sampleNote = (id: number) => NOTE + "sample of #" + id;
export const restNote = (id: number) => NOTE + "rest of #" + id;
export const allNote = (id: number) => NOTE + "all of #" + id;
/** Pure. The held row a sample / rest / all row belongs to. */
export function heldIdOf(note: string | null | undefined): number | null {
  const m = /^VERIFY (?:sample|rest|all) of #(\d+)$/.exec(String(note || ""));
  return m ? Number(m[1]) : null;
}
export const cleanWho = (t: unknown) => clean(t, 40);
export const cleanWhy = (t: unknown) => clean(t, 160);
/** Pure. Same PIN? (constant time). No PIN set on the server = none asked. */
export function pinOk(given: unknown, want: string | undefined): boolean {
  const w = String(want || "");
  if (!w) return true;
  const g = String(given == null ? "" : given);
  let d = g.length ^ w.length;
  for (let i = 0; i < w.length; i++) d |= w.charCodeAt(i) ^ (g.charCodeAt(i % (g.length || 1)) || 0);
  return d === 0;
}
export { enc as _enc };
