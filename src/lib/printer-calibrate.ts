/**
 * "Calibrate Printer" button of the FG and Secondary Packing pages (owner 2026-12-24). Pure helpers, used by
 * /api/printer-calibrate and tests/printer-calibrate.test.mjs. Nothing here touches PACT, the robots or WIP.
 *
 * The command goes through the screen's own print queue (print_requests), so only that screen's app gets it. The app
 * (1.0.1) can only send a sticker job to "the TSC printer" of its screen, it cannot pick one of several: a screen with
 * more than one connected TSC is refused, so a printer that was not chosen is never calibrated.
 */

export const ROLES = ["Small Red", "Big Red", "Small Green", "Big Green"] as const;
export const ROLES_FILE = "_print/printer-roles.json";
export const WAIT_S = 60;             // a screen that has not answered by then: the request is withdrawn
export const REF_PREFIX = "CALIBRATE-";

/** TSPL. GAPDETECT with no numbers = "the printer will calibrate and determine the paper length and gap size
 *  automatically" (TSPL/TSPL2 manual, GAPDETECT). No SIZE / GAP line on purpose: the same manual says it does not work
 *  properly when given sizes conflict with the loaded roll. Every sticker job carries its own SIZE, so prints are
 *  not affected. The first line break ends anything half-sent before it. */
export const CALIBRATE_TSPL = "\r\nGAPDETECT\r\n";

export type Reported = { name: string; connected: boolean; detail?: string; maker?: string };
export type Screen = { id: string; name: string; kind: string; last_seen: string | null; printers: unknown };
export type CalPrinter = {
  key: string; device_id: string; screen: string; name: string; detail: string; role: string | null;
  can: boolean; why: string;
};
export type Roles = Record<string, string>;

const list = (v: unknown): Reported[] => (Array.isArray(v) ? v.filter((p) => p && typeof p === "object" && (p as Reported).name) : []) as Reported[];
/** Sticker printers only (TSC); slip printers have no gap to find. */
const isSticker = (p: Reported) => /TSC/i.test(p.maker || "") || /^TSC/i.test(p.name);

/** Pure, tested. What a printer is remembered by: its screen, name and (Android) USB model number. */
export function printerKey(screen: { id: string; kind: string }, p: Reported): string {
  return [screen.id, p.name, screen.kind === "android" ? p.detail || "" : ""].join("|");
}

/** Pure, tested. Saved roles: known roles only. */
export function cleanRoles(v: unknown): Roles {
  const out: Roles = {};
  if (v && typeof v === "object" && !Array.isArray(v))
    for (const [k, r] of Object.entries(v as Record<string, unknown>)) if ((ROLES as readonly string[]).includes(String(r))) out[k] = String(r);
  return out;
}

/** Pure, tested. The sticker printers connected now, on the screens heard from within `onlineS` seconds. */
export function calPrinters(screens: Screen[], roles: Roles, now: number, onlineS: number): CalPrinter[] {
  const out: CalPrinter[] = [];
  for (const s of screens) {
    if (!s.last_seen || !(now - Date.parse(s.last_seen) < onlineS * 1000)) continue;
    const all = list(s.printers), mine = all.filter((p) => p.connected === true && isSticker(p));
    const keys = mine.map((p) => printerKey(s, p));
    const bridge = all.find((p) => /print bridge/i.test(p.name));
    const why = mine.length > 1 ? "This screen has " + mine.length + " sticker printers. Its app cannot send to only one of them yet."
      : s.kind === "android" && !(bridge && bridge.connected === true) ? "Sukhna Print Bridge is not running on this screen. Open it once." : "";
    mine.forEach((p, i) => {
      const twin = keys.indexOf(keys[i]) !== keys.lastIndexOf(keys[i]);   // two that look the same: no role can be told
      out.push({ key: twin ? keys[i] + "|" + i : keys[i], device_id: s.id, screen: s.name, name: p.name, detail: String(p.detail || ""),
        role: (!twin && roles[keys[i]]) || null, can: !why, why });
    });
  }
  return out;
}

/** Pure, tested. A role belongs to one printer of a screen: giving it to another moves it. "" = no role. */
export function setRole(roles: Roles, key: string, role: string): Roles {
  const out = { ...roles }, screen = key.split("|")[0];
  delete out[key];
  if (!role) return out;
  for (const k of Object.keys(out)) if (out[k] === role && k.split("|")[0] === screen) delete out[k];
  out[key] = role;
  return out;
}

export type Answer = { status: "waiting" | "done" | "failed"; note: string; withdraw: boolean };
/** Pure, tested. What the page is told about a request, and whether it must be withdrawn (so that a screen that
 *  wakes up later never feeds labels by itself). */
export function answerFor(row: { status: string; note: string | null; created_at: string }, now: number): Answer {
  if (row.status === "printed") return { status: "done", note: "", withdraw: false };
  if (row.status === "failed" || row.status === "cancelled") return { status: "failed", note: row.note || "the screen did not send it", withdraw: false };
  if (now - Date.parse(row.created_at) <= WAIT_S * 1000) return { status: "waiting", note: "", withdraw: false };
  return { status: "failed", withdraw: true, note: row.status === "sending"
    ? "the screen took the command but did not answer. Look at the printer before trying again"
    : "the screen did not take the command in " + WAIT_S + " seconds. It was withdrawn, nothing was sent to the printer" };
}
