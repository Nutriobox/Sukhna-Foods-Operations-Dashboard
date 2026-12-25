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
/** Which printer of a screen prints which sticker size: { <screen id>: { big?: <serial>, small?: <serial> } }.
 *  Only for a screen whose app tells each printer's serial (Sukhna Print 1.1.0 + Print Bridge 4.0, owner 2026-12-24). */
export const USE_FILE = "_print/screen-printers.json";
export const SIZES = ["big", "small"] as const;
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
export type CalPrinter = { serial: string; name: string; model: string; key: string; device_id: string; screen: string; can: boolean; why: string;
  told: boolean };   // told = the screen's app read the serial from the printer itself: nobody had to say which one it is
/** A connected printer nobody has said yet which of ours it is. fits = the serials of its model not connected elsewhere. */
export type Unnamed = { key: string; device_id: string; screen: string; model: string; fits: string[]; why: string; serial: string };
export type Names = Record<string, string>;
export type Use = Record<string, { big?: string; small?: string }>;
const SERIAL = "[A-Za-z0-9_-]{3,40}";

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

/** Pure, tested. The printer's own serial when the screen's app reports it ("USB 1203:0272 serial TEAT26160179"), else "". */
export function serialOf(p: Reported): string {
  const m = new RegExp("\\bserial (" + SERIAL + ")$").exec(String(p.detail || "").trim());
  return m ? m[1] : "";
}
/** Does this screen's app report serials at all (also "serial not read")? */
const tellsSerials = (all: Reported[]) => all.some((p) => isSticker(p) && /\bserial /.test(p.detail || ""));

/** Pure, tested. Saved names: our own printers only. */
export function cleanNames(v: unknown): Names {
  const out: Names = {};
  if (v && typeof v === "object" && !Array.isArray(v))
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) if (PRINTERS.some((p) => p.serial === n)) out[k] = String(n);
  return out;
}

/** Pure, tested. Our printers with where they are connected now (screens heard from within `onlineS` seconds), and the
 *  connected ones that are not placed. A screen whose app reads the serial from the printer itself is believed first:
 *  any number of printers can sit on such a screen. On the other screens the app does not report a serial, so a name is
 *  never guessed: it is what a person said about the printer at that screen, and only while the model still fits. */
export function calPrinters(screens: Screen[], names: Names, now: number, onlineS: number): { printers: CalPrinter[]; unnamed: Unnamed[] } {
  const printers: CalPrinter[] = PRINTERS.map((p) => ({ ...p, key: "", device_id: "", screen: "", can: false, why: "", told: false }));
  const unnamed: Unnamed[] = [];
  const online = screens.filter((s) => s.last_seen && now - Date.parse(s.last_seen) < onlineS * 1000);
  const stickers = (s: Screen) => list(s.printers).filter((p) => p.connected === true && isSticker(p));
  for (const s of online) {
    for (const p of stickers(s)) {
      const serial = serialOf(p), at = { device_id: s.id, screen: s.name };
      if (!serial) continue;
      const mine = printers.find((x) => x.serial === serial);
      if (mine && !mine.key) Object.assign(mine, at, { key: printerKey(s, p), can: true, told: true });
      // owner 2026-12-24 ("only physically present printer show, just like printing option"): a connected printer
      // that told its own serial is listed and can be calibrated, also when it is not one of the three above
      else if (!mine && !printers.some((x) => x.serial === serial))
        printers.push({ name: "TSC " + (modelOf(p) || "printer"), model: modelOf(p), serial, ...at, key: printerKey(s, p), can: true, why: "", told: true });
      else unnamed.push({ ...at, key: printerKey(s, p), model: modelOf(p), fits: [], serial,
        why: "Another connected printer also says serial " + serial + "." });
    }
  }
  for (const s of online) {
    const all = list(s.printers), tells = tellsSerials(all), mine = stickers(s).filter((p) => !serialOf(p));
    const keys = mine.map((p) => printerKey(s, p));
    const bridge = all.find((p) => /print bridge/i.test(p.name));
    const why = tells ? "Its serial number was not read. Is the printer switched on?"
      : stickers(s).length > 1 ? "This screen has " + stickers(s).length + " sticker printers. Its app cannot send to only one of them yet."
      : s.kind === "android" && !(bridge && bridge.connected === true) ? "Sukhna Print Bridge is not running on this screen. Open it once." : "";
    mine.forEach((p, i) => {
      const twin = tells || keys.indexOf(keys[i]) !== keys.lastIndexOf(keys[i]);   // cannot be named by a person
      const model = modelOf(p), at = { device_id: s.id, screen: s.name };
      const known = twin ? undefined : printers.find((x) => x.serial === names[keys[i]] && !x.key && (!model || x.model === model));
      if (known) Object.assign(known, at, { key: keys[i], can: !why, why });
      else unnamed.push({ ...at, key: twin ? keys[i] + "|" + i : keys[i], model, why, serial: "", fits: twin ? [] : PRINTERS.filter((x) => !model || x.model === model).map((x) => x.serial) });
    });
  }
  for (const u of unnamed) u.fits = u.fits.filter((n) => !printers.some((p) => p.serial === n && p.key));
  return { printers, unnamed };
}

/** Pure, tested. Saved "which printer prints which size": known sizes, serial-shaped values. */
export function cleanUse(v: unknown): Use {
  const out: Use = {}, ok = new RegExp("^" + SERIAL + "$");
  if (v && typeof v === "object" && !Array.isArray(v))
    for (const [id, u] of Object.entries(v as Record<string, unknown>)) {
      const q = (u && typeof u === "object" ? u : {}) as Record<string, unknown>, one: { big?: string; small?: string } = {};
      for (const z of SIZES) if (typeof q[z] === "string" && ok.test(q[z] as string)) one[z] = q[z] as string;
      if (one.big || one.small) out[id] = one;
    }
  return out;
}
/** Pure, tested. Sets (serial) or clears ("") the printer of one sticker size on one screen. */
export function setUse(use: Use, device: string, size: "big" | "small", serial: string): Use {
  const out: Use = { ...use }, one = { ...(use[device] || {}) };
  if (serial) one[size] = serial; else delete one[size];
  if (one.big || one.small) out[device] = one; else delete out[device];
  return out;
}
/** Pure, tested. Screens that tell serials, with their connected printers of ours and the printer chosen per size. */
export function calScreens(printers: CalPrinter[], use: Use): { device_id: string; name: string; serials: string[]; big: string; small: string }[] {
  const ids = [...new Set(printers.filter((p) => p.told).map((p) => p.device_id))];
  return ids.map((id) => {
    const mine = printers.filter((p) => p.told && p.device_id === id);
    return { device_id: id, name: mine[0].screen, serials: mine.map((p) => p.serial), big: use[id]?.big || "", small: use[id]?.small || "" };
  });
}
/** Pure, tested. The printer a job is for, "" = not said: the one named in a calibration's ref, else the printer
 *  chosen for the job's sticker size on its screen. Slips name none. */
export function printerForJob(job: { ref: string | null; size: string; device_id: string }, use: Use): string {
  const m = new RegExp("^" + REF_PREFIX + "\\d+@(" + SERIAL + ")$").exec(String(job.ref || ""));
  if (m) return m[1];
  return job.size === "big" || job.size === "small" ? use[job.device_id]?.[job.size] || "" : "";
}
/** Pure, tested. Stock Inward / PACT labels (owner 2026-12-25): the printer chosen on the page is in the job's own file
 *  name, so every part of a print goes to that printer and two prints of one voucher never mix. "" or wrong = no part. */
export const printerPart = (serial: unknown): string => (typeof serial === "string" && new RegExp("^" + SERIAL + "$").test(serial) ? "--" + serial : "");
export function printerInPath(path: string | null | undefined): string {
  const m = new RegExp("/si-\\d+-[a-z0-9]+--(" + SERIAL + ")\\.prn$").exec(String(path || ""));
  return m ? m[1] : "";
}
/** Pure, tested. Does this screen's app tell its printers' serials (so jobs for it may name a printer)? */
export function screenTells(printers: unknown): boolean { return tellsSerials(list(printers)); }

/* ---- Naming a screen's printers and choosing one for a sticker (owner 2026-12-24: "when staff submit one sort pop up
   come and choose the printer", "show only which is physically connected on that screen only"). Only a screen whose
   app can send to one named printer asks (Sukhna Print 1.1.0 on Android); every other screen prints as before. ---- */

export const LABELS_FILE = "_print/screen-printer-names.json";   // { <screen id>: { <serial or USB id>: <name> } }
export const CHOICE_DIR = "_print/choices";                      // <ref>.json = { device_id, serial, at }
export const CHOICE_MAX_MS = 7 * 86400_000;                      // an older choice is not used any more
export type Labels = Record<string, Record<string, string>>;
export type Pick = { device_id: string; serial: string };
export type Choice = Pick & { at: string };
export type ScreenPrinter = { key: string; serial: string; model: string; name: string; custom: boolean; connected: boolean;
  can_name: boolean; why: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[^|<>"'\\\u0000-\u001f]{1,80}$/;

/** Pure, tested. Can this screen's app send a job to one named printer? */
export function canChoose(s: { kind?: string | null; app_version?: string | null }): boolean {
  const m = /(\d+)\.(\d+)/.exec(String(s.app_version || ""));   // the apps report "android 1.1.0"
  return s.kind === "android" && !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 1));
}

/** Pure, tested. The USB model number a screen reports, "1203:0272"; "" = not said. */
export function usbOf(p: Reported): string {
  const m = /\bUSB ([0-9a-f]{4}:[0-9a-f]{4})\b/i.exec(String(p.detail || ""));
  return m ? m[1].toLowerCase() : "";
}

/** Pure, tested. A printer name a person typed: at most 30 characters, none that could break the page. */
export function labelName(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u001f<>"'`\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 30).trim();
}

/** Pure, tested. The saved names, per screen. */
export function cleanLabels(v: unknown): Labels {
  const out: Labels = {};
  if (v && typeof v === "object" && !Array.isArray(v))
    for (const [id, m] of Object.entries(v as Record<string, unknown>)) {
      if (!m || typeof m !== "object" || Array.isArray(m)) continue;
      const one: Record<string, string> = {};
      for (const [k, n] of Object.entries(m as Record<string, unknown>)) if (KEY.test(k) && labelName(n)) one[k] = labelName(n);
      if (Object.keys(one).length) out[id] = one;
    }
  return out;
}

/** Pure, tested. Names (or, with "", un-names) one printer of one screen. Other screens are not touched. */
export function setLabel(labels: Labels, device: string, key: string, name: string): Labels {
  const out: Labels = { ...labels }, one = { ...(labels[device] || {}) };
  if (labelName(name)) one[key] = labelName(name); else delete one[key];
  if (Object.keys(one).length) out[device] = one; else delete out[device];
  return out;
}

/** Pure, tested. The name given to a printer of a screen, "" = none. A name given before the app told serials is kept
 *  by the USB model number, and counts only while one connected printer of that screen has that number. */
export function labelFor(labels: Labels, device: string, p: Reported, all: unknown): string {
  const mine = labels[device] || {}, serial = serialOf(p), usb = usbOf(p);
  if (serial && mine[serial]) return mine[serial];
  if (usb && mine[usb] && list(all).filter((x) => isSticker(x) && x.connected === true && usbOf(x) === usb).length <= 1) return mine[usb];
  if (!serial && !usb && mine[p.name]) return mine[p.name];
  return "";
}

/** Pure, tested. The sticker printers one screen reports, with their names. */
export function screenPrinters(screen: { id: string; printers: unknown }, labels: Labels): ScreenPrinter[] {
  const stickers = list(screen.printers).filter(isSticker);
  return stickers.map((p) => {
    const serial = serialOf(p), usb = usbOf(p), model = modelOf(p), key = serial || usb || p.name;
    const given = labelFor(labels, screen.id, p, screen.printers);
    const known = PRINTERS.find((x) => x.serial === serial);
    return { key, serial, model, custom: !!given, connected: p.connected === true,
      name: given || known?.name || (model ? "TSC " + model : p.name),
      can_name: !!serial || stickers.filter((x) => (usbOf(x) || x.name) === (usb || p.name)).length === 1,
      why: serial ? "" : /not allowed yet/i.test(p.detail || "") ? "not allowed yet: tap OK on the box on the screen"
        : "serial number not read: is the printer switched on?" };
  });
}

/** Pure, tested. The printer the page's popup chose: { device_id, serial }, else null. */
export function cleanPick(v: unknown): Pick | null {
  const q = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const device_id = String(q.device_id || ""), serial = String(q.serial || "");
  return UUID.test(device_id) && new RegExp("^" + SERIAL + "$").test(serial) ? { device_id: device_id.toLowerCase(), serial } : null;
}
export function cleanChoice(v: unknown): Choice | null {
  const pick = cleanPick(v), at = String((v as { at?: unknown } | null)?.at || "");
  return pick && Number.isFinite(Date.parse(at)) ? { ...pick, at } : null;
}
export const choicePath = (ref: string) => CHOICE_DIR + "/" + String(ref).replace(/[^A-Za-z0-9-]/g, "_") + ".json";
/** Pure, tested. A job that is a sticker of a challan or receipt. Slips, calibrations and SI labels are not. */
export function isStickerRef(ref: string | null | undefined): boolean {
  return /^(DASH-(FG|SP)-\d+|FGRN-\d+|SSP-\d+)$/.test(String(ref || ""));
}
/** Pure, tested. Was this choice made for this print job (made before it, and not long ago)? */
export function choiceFits(c: Choice, job: { created_at?: string | null }): boolean {
  const made = Date.parse(String(job.created_at || "")), at = Date.parse(c.at);
  return Number.isFinite(made) && Number.isFinite(at) && made >= at - 30000 && made - at <= CHOICE_MAX_MS;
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
