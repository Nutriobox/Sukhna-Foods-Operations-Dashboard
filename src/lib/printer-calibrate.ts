/**
 * "Calibrate Printer" button of the FG and Secondary Packing pages (owner 2026-12-24). Pure helpers, used by
 * /api/printer-calibrate and tests/printer-calibrate.test.mjs. Nothing here touches PACT, the robots or WIP.
 *
 * The command goes through the screen's own print queue (print_requests), so only that screen's app gets it. The app
 * (1.0.1) can only send a sticker job to "the TSC printer" of its screen, it cannot pick one of several: a screen with
 * more than one connected TSC is refused, so a printer that was not chosen is never calibrated.
 */

/** Our sticker printers, as the owner named them (2026-12-24). The serial is the printer's own, read from it over USB
 *  that day (GETSETTING$ "SYSTEM","INFORMATION","SERIAL"); its USB serial is "000001" on every TSC. */
export const PRINTERS = [
  { name: "TSC 1", model: "TE244", serial: "TEAT26160179" },
  { name: "TSC 2", model: "TE210", serial: "TEAT26240463" },
  { name: "TSC 3", model: "TE244", serial: "TEAT26164491" },
] as const;
export const NAMES_FILE = "_print/printer-names.json";   // { <where a printer is plugged in>: <serial> }
export const WAIT_S = 60;             // a screen that has not answered by then: the request is withdrawn
export const REF_PREFIX = "CALIBRATE-";

/** TSPL. GAPDETECT with no numbers = "the printer will calibrate and determine the paper length and gap size
 *  automatically" (TSPL/TSPL2 manual, GAPDETECT). No SIZE / GAP line on purpose: the same manual says it does not work
 *  properly when given sizes conflict with the loaded roll. Every sticker job carries its own SIZE, so prints are
 *  not affected. The first line break ends anything half-sent before it. */
export const CALIBRATE_TSPL = "\r\nGAPDETECT\r\n";

export type Reported = { name: string; connected: boolean; detail?: string; maker?: string };
export type Screen = { id: string; name: string; kind: string; last_seen: string | null; printers: unknown };
/** One of our printers; key / screen = where it is connected now ("" = not connected). */
export type CalPrinter = { serial: string; name: string; model: string; key: string; device_id: string; screen: string; can: boolean; why: string };
/** A connected printer nobody has said yet which of ours it is. fits = the serials of its model not connected elsewhere. */
export type Unnamed = { key: string; device_id: string; screen: string; model: string; fits: string[]; why: string };
export type Names = Record<string, string>;

const list = (v: unknown): Reported[] => (Array.isArray(v) ? v.filter((p) => p && typeof p === "object" && (p as Reported).name) : []) as Reported[];
/** Sticker printers only (TSC); slip printers have no gap to find. */
const isSticker = (p: Reported) => /TSC/i.test(p.maker || "") || /^TSC/i.test(p.name);

/** Pure, tested. What a printer is remembered by: its screen, name and (Android) USB model number. */
export function printerKey(screen: { id: string; kind: string }, p: Reported): string {
  return [screen.id, p.name, screen.kind === "android" ? p.detail || "" : ""].join("|");
}

/** Pure, tested. The model a screen reports: in the name on Windows, as the USB number on Android. "" = not known. */
export function modelOf(p: Reported): string {
  const t = p.name + " " + (p.detail || "");
  return /TE244|1203:0272/i.test(t) ? "TE244" : /TE210|1203:0274/i.test(t) ? "TE210" : "";
}

/** Pure, tested. Saved names: our own printers only. */
export function cleanNames(v: unknown): Names {
  const out: Names = {};
  if (v && typeof v === "object" && !Array.isArray(v))
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) if (PRINTERS.some((p) => p.serial === n)) out[k] = String(n);
  return out;
}

/** Pure, tested. Our printers with where they are connected now (screens heard from within `onlineS` seconds), and the
 *  connected ones not named yet. The screen apps do not report a printer's serial, so a name is never guessed: it is
 *  what a person said about the printer at that screen, and only while the model still fits. */
export function calPrinters(screens: Screen[], names: Names, now: number, onlineS: number): { printers: CalPrinter[]; unnamed: Unnamed[] } {
  const printers: CalPrinter[] = PRINTERS.map((p) => ({ ...p, key: "", device_id: "", screen: "", can: false, why: "" }));
  const unnamed: Unnamed[] = [];
  for (const s of screens) {
    if (!s.last_seen || !(now - Date.parse(s.last_seen) < onlineS * 1000)) continue;
    const all = list(s.printers), mine = all.filter((p) => p.connected === true && isSticker(p));
    const keys = mine.map((p) => printerKey(s, p));
    const bridge = all.find((p) => /print bridge/i.test(p.name));
    const why = mine.length > 1 ? "This screen has " + mine.length + " sticker printers. Its app cannot send to only one of them yet."
      : s.kind === "android" && !(bridge && bridge.connected === true) ? "Sukhna Print Bridge is not running on this screen. Open it once." : "";
    mine.forEach((p, i) => {
      const twin = keys.indexOf(keys[i]) !== keys.lastIndexOf(keys[i]);   // two that look the same cannot be named
      const model = modelOf(p), at = { device_id: s.id, screen: s.name };
      const known = twin ? undefined : printers.find((x) => x.serial === names[keys[i]] && !x.key && (!model || x.model === model));
      if (known) Object.assign(known, at, { key: keys[i], can: !why, why });
      else unnamed.push({ ...at, key: twin ? keys[i] + "|" + i : keys[i], model, why, fits: twin ? [] : PRINTERS.filter((x) => !model || x.model === model).map((x) => x.serial) });
    });
  }
  for (const u of unnamed) u.fits = u.fits.filter((n) => !printers.some((p) => p.serial === n && p.key));
  return { printers, unnamed };
}

/** Pure, tested. Says which of our printers is plugged in at `key`; a printer is in one place only. "" = not known. */
export function setName(names: Names, key: string, serial: string): Names {
  const out: Names = {};
  for (const [k, n] of Object.entries(names)) if (k !== key && n !== serial) out[k] = n;
  if (serial) out[key] = serial;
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
