/**
 * FG sample stickers after posting (owner 2026-12-30). A per-screen ON / OFF switch on the FG page.
 *
 *   ON : the robot posts exactly the typed quantity in PACT (nothing changes there) and prints PACT's own stickers of
 *        that NEW receipt as one job, as always. That job is held at the screen jobs endpoint (/api/print-devices?jobs=1):
 *        its first stickers (2) print as the sample; after approval the WHOLE job prints (all N). 192 typed =
 *        192 in PACT, 2 sample + 192 production = 194 stickers, all from the same receipt (same batch, Mfg, Exp).
 *   OFF: exactly as before (the job prints in full at once).
 *
 * The ON / OFF of a challan is written when it is submitted (Storage _print/fgsample/tx/<ref>.json), before it is
 * queued, so a switch changed later (or a refresh) never changes a challan already on its way. Dashboard only: no
 * robot, PACT, printer, sticker-file or routing change; no table or column. States live in print_requests rows:
 *
 *   original job (queued)  -> status "cancelled", note "FGSAMPLE held|sample=<path>|n=<sample>+<all>"
 *   sample job (new row)   -> queued, note "FGSAMPLE sample of #<id>"            (same screen and printer)
 *   Approve                -> held note "FGSAMPLE approved by <who>|..." + the original file queued again in full
 *   Reject                 -> held note "FGSAMPLE rejected by <who>: <why>|..."; Print sample again -> held again
 *   file not understood    -> note "FGSAMPLE nosplit: <why>|..."; "Print all" queues the job as it is
 * A screen's answer clears a job's note, so a sample / full row is found by its FILE and id, never by its note.
 * A held row stays "cancelled", so nothing prints it by itself. Pure helpers only here (tests/fg-sample-check.test.mjs).
 */

export const SETTINGS_FILE = "_print/fgsample/settings.json";   // { devices: { "<device id>" | "web": true } }
/** Owner 2026-12-30 (second word): the existing Batch 1 sample step can be switched OFF per screen, next to its
 *  button. Screens listed here are OFF; a screen not listed keeps the step as before (ON). */
export const FIRST_OFF_FILE = "_print/fgsample/first-off.json";
export const TX_DIR = "_print/fgsample/tx";                    // <ref>.json = { on, device, at }
export const NOTE = "FGSAMPLE ";
export const SAMPLE_STICKERS = 2;

/** Pure. Storage path of one challan's ON / OFF record. */
export function txPath(ref: string): string | null {
  return /^DASH-FG-\d{1,9}$/.test(ref) ? `${TX_DIR}/${ref}.json` : null;
}
/** Pure. The switch key of a screen: its device id, or "web" for a browser with no screen chosen. */
export function switchKey(device: unknown): string {
  const d = String(device || "").toLowerCase();
  return /^[0-9a-f-]{36}$/.test(d) ? d : "web";
}
export function isOn(settings: unknown, key: string): boolean {
  const d = settings && typeof settings === "object" ? (settings as { devices?: unknown }).devices : null;
  return !!d && typeof d === "object" && (d as Record<string, unknown>)[key] === true;
}
export function setOn(settings: unknown, key: string, on: boolean): { devices: Record<string, true> } {
  const d = settings && typeof settings === "object" ? (settings as { devices?: unknown }).devices : null;
  const out: Record<string, true> = {};
  if (d && typeof d === "object") for (const [k, v] of Object.entries(d as Record<string, unknown>)) if (v === true && (k === "web" || /^[0-9a-f-]{36}$/i.test(k))) out[k.toLowerCase()] = true;
  if (on) out[key] = true; else delete out[key];
  return { devices: out };
}
/** Pure. A challan's record says ON? (anything else = OFF, printed as before) */
export function txOnOf(v: unknown): boolean { return !!v && typeof v === "object" && (v as { on?: unknown }).on === true; }

/** Pure. Jobs that may be held: a challan's own first sticker job (DASH-FG-n), never a reprint, a slip, Secondary,
 *  WIP, a receipt reprint (FGRN-n) or a job made by this feature. */
export function inScope(job: { ref?: string | null; size?: string; note?: string | null; status?: string; attempts?: number }): boolean {
  if (!/^DASH-FG-\d{1,9}$/.test(String(job.ref || ""))) return false;
  if (job.size !== "big" && job.size !== "small") return false;
  if (job.status !== "queued" || (Number(job.attempts) || 0) > 0) return false;
  const note = String(job.note || "");
  return !note.startsWith(NOTE) && !/reprint/i.test(note);
}

/* ---- Splitting PACT's sticker job (the same reader that split 16 real jobs on 25-26 Dec) -------------------------
   The job is TSPL: set-up lines (SIZE, GAP, DIRECTION ...), then one block per printed label,
   "CLS ... BITMAP x,y,w,h,m,<w*h bytes> ... PRINT 1,1". The BITMAP picture is binary and skipped by its own length.
   Anything not clearly understood -> no split (never printed on a guess). */
type Seg = { start: number; end: number };
function lineAt(b: Uint8Array, i: number): { text: string; next: number } {
  let j = i;
  while (j < b.length && b[j] !== 0x0a) j++;
  const next = j < b.length ? j + 1 : j;
  let text = "";
  for (let k = i; k < Math.min(j, i + 200); k++) text += String.fromCharCode(b[k]);
  return { text: text.replace(/\r$/, ""), next };
}
export function labelBlocks(b: Uint8Array): { head: Seg; blocks: Seg[]; tail: Seg } | { why: string } {
  const blocks: Seg[] = [];
  let i = 0, blockStart = -1, headEnd = -1, lastPrintEnd = 0;
  while (i < b.length) {
    const { text, next } = lineAt(b, i);
    const t = text.trim().toUpperCase();
    if (/^(DOWNLOAD|PUTBMP|PUTPCX|EOP)\b/.test(t)) return { why: "the job stores a file in the printer (" + t.split(/\s/)[0] + ")" };
    const bm = /^\s*BITMAP\s+(-?\d+)\s*,\s*(-?\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/i.exec(text);
    if (bm) {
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
      blockStart = lastPrintEnd === 0 ? i : lastPrintEnd;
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

/** Pure. Stickers on one printed label: from the challan's sticker count and the labels in the job when both are
 *  known (a 50 x 50 roll two across = 2), else 2 for a small job and 1 for a big one (the 25-26 Dec rule). */
export function perLabel(labels: number, stickers: number | null, size: string): number {
  if (stickers && stickers > 0 && labels > 0) {
    const r = stickers / labels;
    if (r <= 1) return 1;
    const n = Math.round(r);
    if (n >= 1 && n <= 4 && Math.abs(r - n) <= 0.5) return n;
  }
  return size === "small" ? 2 : 1;
}

export type Split = { ok: true; sample: Uint8Array; sampleLabels: number; sampleStickers: number; labels: number; stickers: number } | { ok: false; why: string };
/** Pure. The sample = the job's set-up + its first labels holding 2 stickers. The full job itself is not changed:
 *  after approval it prints as the robot made it. */
export function sampleOf(b: Uint8Array, size: string, stickers: number | null): Split {
  const r = labelBlocks(b);
  if ("why" in r) return { ok: false, why: r.why };
  const per = perLabel(r.blocks.length, stickers, size);
  const take = Math.min(Math.max(1, Math.ceil(SAMPLE_STICKERS / per)), r.blocks.length);
  const parts = [r.head, ...r.blocks.slice(0, take), r.tail];
  const n = parts.reduce((a, s) => a + (s.end - s.start), 0), out = new Uint8Array(n);
  let o = 0;
  for (const s of parts) { out.set(b.subarray(s.start, s.end), o); o += s.end - s.start; }
  const all = stickers && stickers > 0 ? stickers : r.blocks.length * per;
  return { ok: true, sample: out, sampleLabels: take, sampleStickers: Math.min(take * per, all), labels: r.blocks.length, stickers: all };
}

/* ---- Notes ---- */
export type Held = { state: "held" | "approved" | "rejected" | "nosplit"; by: string; why: string; sample: string; n: string };
const clean = (t: unknown, max: number) => String(t == null ? "" : t).replace(/[|\r\n]+/g, " ").trim().slice(0, max);
export function readNote(note: string | null | undefined): Held | null {
  const s = String(note || "");
  if (!s.startsWith(NOTE)) return null;
  const [first, ...kv] = s.slice(NOTE.length).split("|");
  const f: Record<string, string> = {};
  for (const p of kv) { const k = p.indexOf("="); if (k > 0) f[p.slice(0, k)] = p.slice(k + 1); }
  const base = { sample: f.sample || "", n: f.n || "" };
  let m: RegExpExecArray | null;
  if (first === "held") return { state: "held", by: "", why: "", ...base };
  if ((m = /^approved by (.*)$/.exec(first))) return { state: "approved", by: m[1], why: "", ...base };
  if ((m = /^rejected by ([^:]*): ?(.*)$/.exec(first))) return { state: "rejected", by: m[1], why: m[2], ...base };
  if ((m = /^nosplit: ?(.*)$/.exec(first))) return { state: "nosplit", by: "", why: m[1], ...base };
  return null;
}
export function noteOf(h: { state: Held["state"]; by?: string; why?: string; sample?: string; n?: string }): string {
  const first = h.state === "held" ? "held" : h.state === "approved" ? "approved by " + clean(h.by || "supervisor", 40)
    : h.state === "rejected" ? "rejected by " + clean(h.by || "supervisor", 40) + ": " + clean(h.why, 160) : "nosplit: " + clean(h.why, 160);
  const kv = (["sample", "n"] as const).filter((k) => h[k]).map((k) => k + "=" + clean(h[k], 300));
  return NOTE + [first, ...kv].join("|");
}
export const sampleNote = (id: number) => NOTE + "sample of #" + id;
export const fullNote = (id: number) => NOTE + "full of #" + id;
/** Pure. The held row a sample / full row belongs to (while its note is still there). */
export function heldIdOf(note: string | null | undefined): number | null {
  const m = /^FGSAMPLE (?:sample|full) of #(\d+)$/.exec(String(note || ""));
  return m ? Number(m[1]) : null;
}
export const cleanWho = (t: unknown) => clean(t, 40) || "supervisor";
export const cleanWhy = (t: unknown) => clean(t, 160);
/** Pure. "2+192" -> { sample: 2, all: 192 } */
export function countsOf(n: string): { sample: number; all: number } {
  const m = /^(\d+)\+(\d+)$/.exec(String(n || ""));
  return m ? { sample: Number(m[1]), all: Number(m[2]) } : { sample: SAMPLE_STICKERS, all: 0 };
}
/** Pure. The sample file's path beside the job's own file. */
export const samplePath = (path: string) => path.replace(/(\.prn)?$/i, "-sample.prn");

/** Pure. What the FG page shows for one challan (from the held row and the newest sample / full rows). */
export type View = "sample_printing" | "sample_failed" | "awaiting" | "rejected" | "nosplit" | "full_printing" | "full_failed" | "done";
export function viewOf(state: Held["state"], sample: { status: string } | null, full: { status: string } | null): View {
  if (state === "nosplit") return full ? (full.status === "printed" ? "done" : full.status === "failed" ? "full_failed" : "full_printing") : "nosplit";
  if (state === "approved") return !full ? "full_printing" : full.status === "printed" ? "done" : full.status === "failed" ? "full_failed" : "full_printing";
  if (state === "rejected") return "rejected";
  if (!sample || sample.status === "queued" || sample.status === "sending") return "sample_printing";
  return sample.status === "printed" ? "awaiting" : "sample_failed";
}
