/**
 * Pure rules of WIP posted on the screen that entered it (owner 2026-12-30). No imports, so they are tested directly
 * (tests/wip-screen-post.test.mjs). The database / storage side is src/lib/wip-screen-post.ts.
 */

/** print_devices.id -> name of the screens that post their own WIP challans. EMPTY = off: every challan goes to the
 *  office robot exactly as before. Go-live for Momo (after its no-save test passes and the owner watches the first post):
 *  "b7cd0ab9-ce0c-4e9e-aa5e-a85f5cb8e075": "Momo Area" */
// owner 2026-12-30 "I WANT HIT SAME THE MOMO SCREEN NOT IN ME Screen": Momo Area ON
export const SCREEN_POSTERS: Record<string, string> = { "b7cd0ab9-ce0c-4e9e-aa5e-a85f5cb8e075": "Momo Area" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const screenTag = (name: string) => `screen:${name}`;

/** The screen's name when this device posts its own WIP challans, else null. */
export function screenOf(device: unknown, posters: Record<string, string> = SCREEN_POSTERS): string | null {
  const s = String(device ?? "").trim().toLowerCase();
  return UUID_RE.test(s) && Object.prototype.hasOwnProperty.call(posters, s) ? posters[s] : null;
}

type Slip = Record<string, string>;
export type Readback = { writes: string[]; log: string[]; slip: Slip };
const str = (v: unknown, n: number) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").slice(0, n);
/** What the screen sends about its post, kept to the shape the office robot writes. null = not acceptable. */
export function cleanReadback(v: unknown): Readback | null {
  const o = (v && typeof v === "object" ? v : null) as Record<string, unknown> | null;
  if (!o) return null;
  const writes = (Array.isArray(o.writes) ? o.writes : []).slice(0, 5).map((x) => str(x, 100));
  if (!writes.includes("post")) return null;
  const log = (Array.isArray(o.log) ? o.log : []).slice(0, 20).map((x) => str(x, 600));
  const s = (o.slip && typeof o.slip === "object" ? o.slip : {}) as Record<string, unknown>;
  const slip: Slip = {};
  for (const k of ["product", "code", "uom", "qty", "lot", "mfg", "exp", "batch_alloc", "narration"]) slip[k] = str(s[k], 200);
  return { writes, log, slip };
}
/** "RFP-26-27/12123" only. */
export const docOk = (doc: unknown) => typeof doc === "string" && /^RFP-\d{2}-\d{2}\/\d{3,7}$/.test(doc);
