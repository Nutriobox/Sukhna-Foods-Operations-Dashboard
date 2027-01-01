// Stock Inward posting in THIS Chrome, from the web app alone (owner 2026-12-16: "all settings in the web
// app only, not system to system"). PACT web is served under the dashboard's own address
// (/PACTALLUSUREWEB/, see next.config.mjs), so the PACT window opened here is the same site and this page
// can fill it with the same filler the robot used (public/extension/pact-filler.js).
// Nothing to install on any PC. PACT's login is remembered per Chrome (log in once, Remember me).
import type { LocalResult, PactSiList, PactSiVoucher } from "@/lib/pactExtension";

const PACT_PAGE = "/PACTALLUSUREWEB/index.html";

// Label layout (owner 2026-12-18): the same list as PACT's Actions > Barcode > Print Layout. What is
// picked in the web app is picked in PACT. Remembered per Chrome.
export const LABEL_LAYOUTS = ["Big Label", "Internal Label", "QCode", "RM Label", "Small Label"];
const LAYOUT_KEY = "si-label-layout";
export const getLabelLayout = () => { try { const v = localStorage.getItem(LAYOUT_KEY) || ""; return LABEL_LAYOUTS.includes(v) ? v : ""; } catch { return ""; } };
export const setLabelLayout = (v: string) => { try { localStorage.setItem(LAYOUT_KEY, v); } catch { /* ignore */ } };

// PACT's label PDF -> one label per 50 x 50 mm page and Chrome's print box: done by /pact-labels.js
// (shared with the Closing Stock batch report).
export async function labelsLib(): Promise<any> {
  const W = window as any;
  W.SUKHNA_LABELS_IN_CHROME = true;   // Stock Inward on a PC: Chrome's own print box, never the in-house app's printers (owner 2026-12-25)
  if (W.SukhnaPactLabels) return W.SukhnaPactLabels;
  await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "/pact-labels.js"; s.onload = res; s.onerror = () => rej(new Error("label printer code did not load")); document.head.appendChild(s); });
  return W.SukhnaPactLabels;
}
/** Opens Chrome's print box with PACT's labels laid out for the chosen sticker roll. Returns how many stickers. */
export async function printLabelPdf(url: string, ref = "", onStep?: (s: string) => void): Promise<{ path: string; labels: number; via: string; to?: string; error?: string }> {
  let path = url;
  try { const u = new URL(url, location.origin); path = u.pathname.replace(/^.*?(\/PACTALLUSUREAPI\/)/, "$1") + u.search; } catch { /* keep */ }
  try { const r = await (await labelsLib()).printPdfEx(path, ref, onStep); return { path, labels: r.labels, via: r.via, to: r.to || undefined, error: r.error || undefined }; }
  catch { window.open(path, "_blank"); return { path, labels: -1, via: "box" }; }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/* eslint-disable @typescript-eslint/no-explicit-any */

/** Opens the PACT window. Call it straight from the click (before any await) or Chrome blocks it. */
// PACT in a panel inside the page on the screens / Android (owner 2026-12-19): see /pact-labels.js. Same code here.
// PACT in a panel on the screens / Android: one kept, logged-in PACT (public/pact-panel.js, loaded by the layout).
function panel(): any { return (window as any).SukhnaPactPanel; }
function pactInPanel(): boolean { return !!(panel() && panel().inPanel()); }
/** Starts the kept PACT in the background on the screens, so the first print does not wait for PACT to load. */
export function warmPact() { try { panel()?.warm(); } catch { /* not on a screen */ } }

export function openPactWindow(title?: string, limit?: number, post = false): Window | null {
  // On every PC too (owner 2026-12-24: "I don't want to see this page, I want time counting"): PACT works hidden
  // behind a card with a timer and Cancel, shown only for the login. The separate window is only for when the panel did not load.
  // A bill is never posted into a PACT that has sat idle for minutes: its session may have ended meanwhile.
  if (panel()) { try { if (post) panel().fresh?.(5 * 60000); } catch { /* an older panel script */ } return panel().begin(title || "Working in PACT", limit); }
  const n = Math.floor(Math.random() * 6);
  return window.open(PACT_PAGE, `pact-si-${Date.now()}`, `popup=yes,width=1480,height=1000,left=${20 + n * 40},top=${10 + n * 30}`);
}

const vis = (e: Element | null | undefined) => !!e && (e as HTMLElement).getBoundingClientRect().width > 0;

// PACT keeps the saved password itself (Remember me); the box can look empty. Saved user + Remember me ticked
// is enough to press Log in (2026-12-19). If the press does not log in, the person is asked as before.
const rememberBox = (d: Document) => [...d.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].filter((c) => vis(c) && /remember/i.test(((c.closest("label") || c.parentElement)?.textContent) || ""));
function rememberOn(d: Document): boolean { return [...d.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].some((c) => c.checked && /remember/i.test(((c.closest("label") || c.parentElement)?.textContent) || "")); }

/**
 * Has PACT kept a login in this browser? PACT does that itself when somebody logs in with "Remember Me" ticked, in every browser
 * separately (Edge knows nothing of Chrome's). The tick is off by default, a login without it wipes the kept one, and the PACT user
 * "admin" is never kept: then every posting stopped at PACT's login (Edge laptop, 2027-01-01). Only whether there is one is
 * looked at, never what it is. null = this browser does not say.
 */
export function pactRemembered(): boolean | null { try { const v = localStorage.getItem("RegistryValues"); return !!v && v !== '""' && v !== "null"; } catch { return null; } }
export const NOT_KEPT = 'PACT did not keep this login. Log in with "Remember Me" ticked; PACT never keeps the user "admin".';

/**
 * Waits until PACT is open and logged in. Root causes of "the login is filled but nothing happens" (2026-12-25):
 * PACT's page pressed Log in only twice and then waited 5 minutes for a person; it did not press at all when PACT
 * showed its login over tabs still in the page; and PACT's own address answered 404 after its session ended.
 * Now, in the panel, the dashboard presses Log in itself when PACT's page has not logged in after 25 s (never at the
 * same moment as PACT's page), reloads a PACT that is not PACT any more, and shows PACT to a person only when PACT
 * asks something or refuses the saved login. Nothing is typed, here or there: the login is the one PACT has saved.
 */
async function login(w: Window, onStep: (s: string) => void) {
  const t0 = Date.now(), isPanel = !!(w as any).__isPanel;
  let ticked = false;
  let pressed = 0, asked = false, lastPress = 0, loginSince = 0, boxSince = 0, reloaded = false, said = "";
  const notes: string[] = [];
  const note = (t: string) => { if (notes.length < 30) notes.push(`${Math.round((Date.now() - t0) / 1000)}s ${t}`); };
  // What happened, for the next time it is slow or fails (never anything that was typed): read with SQL on client_logs.
  const report = (how: string) => { try { fetch("/api/client-log", { method: "POST", headers: { "content-type": "application/json" }, keepalive: true, body: JSON.stringify({ src: "si-login", msgs: [`${how} after ${Math.round((Date.now() - t0) / 1000)} s${isPanel ? "" : " (window)"}: ${notes.join("; ")}`] }) }).catch(() => {}); } catch { /* only a note */ } };
  const ask = (text: string) => { if (!asked && isPanel) (w as any).__panelShow(text); asked = true; onStep(text); };
  for (;;) {
    await sleep(500);
    if (w.closed) {
      const by = isPanel ? String((w as any).__endedBy || "") : "";
      report("stopped" + (by ? " (" + by + ")" : ""));
      throw new Error(by === "cancel" ? "Cancel was pressed while PACT was logging in" : by === "another" ? "another PACT job started on this page and took PACT over" : "the PACT window was closed");
    }
    let st: { ready: boolean; login: boolean; filled: boolean; box: string; dead: boolean } | null = null;
    try {
      const d = w.document;
      const u = [...d.querySelectorAll<HTMLInputElement>("#txtUserName")].find(vis);
      const p = [...d.querySelectorAll<HTMLInputElement>("#txtPassword")].find(vis);
      const box = [...d.querySelectorAll<HTMLElement>("modal-container")].find(vis);
      st = {
        ready: [...d.querySelectorAll(".PACTTabItemTitle")].some(vis) && !box, login: !!u || /#\/login/i.test(w.location.hash),
        filled: !!(u && u.value.trim() && p && (p.value || rememberOn(d))), box: box ? (box.innerText || "").replace(/\s+/g, " ").trim().slice(0, 160) : "",
        // PACT's scripts are gone: an error page is in its place (PACT not reachable, or an address PACT went to by itself)
        dead: d.readyState === "complete" && !d.querySelector('script[src^="main."]'),
      };
    } catch { /* the window is still loading */ }
    const since = Date.now() - t0;
    if (st && st.ready && !st.login) { note("PACT open"); if (since > 30000) report("slow"); if (asked && isPanel) (w as any).__panelHide(); await sleep(1200); return; }
    if (st && st.dead && since > 6000 && !reloaded) { reloaded = true; note("not PACT (" + w.location.pathname + "): loading PACT again"); try { w.location.replace(PACT_PAGE); } catch { /* next round */ } continue; }
    if (st && st.login) { if (!loginSince) { loginSince = Date.now(); note("login page" + (st.filled ? ", saved login filled" : ", no saved login")); } } else loginSince = 0;
    if (st && st.box && st.box !== said) { said = st.box; note("PACT says: " + said); }
    boxSince = st && st.box ? boxSince || Date.now() : 0;
    const onLogin = loginSince ? Date.now() - loginSince : 0;
    // Nobody has logged in on this computer yet: tick Remember Me, so that it is asked once and not for every bill. What is typed is the person's.
    if (st && st.login && !st.filled && !ticked && onLogin > 1500) { try { const box = rememberBox(w.document); if (box.length) { ticked = true; for (const c of box) if (!c.checked) c.click(); note("Remember me ticked"); } } catch { /* next round */ } }
    if (st && st.login && since > 2000) {
      const A = isPanel ? ((w as any).__sukhnaAuto as { tries: number; last: number } | undefined) : undefined;
      const quiet = Date.now() - Math.max(lastPress, A?.last || 0);   // since anybody last pressed Log in
      const press = () => {
        pressed++; lastPress = Date.now(); if (A) A.last = lastPress;
        onStep("Logging in to PACT…"); note("dashboard pressed Log in (" + pressed + ")");
        try { const b = [...w.document.querySelectorAll("button")].find((x) => /^\s*log\s*in\s*$/i.test(x.innerText || "") && vis(x)); if (b) b.click(); } catch { /* retry */ }
      };
      if (isPanel) {
        // PACT's own page presses Log in first (see /PACTALLUSUREWEB/index.html); pressing at the same moment raced it
        // and PACT answered 500 (2026-12-19). So: only after 25 s on the login, and 12 s after anybody's last press.
        const known = /InitLoginSession|UserLoginCheck/i.test(st.box);   // PACT's page closes this one itself and presses again
        if (st.box && !known && Date.now() - boxSince > 6000) ask(`PACT asks: "${st.box.slice(0, 90)}". Answer it in PACT. It continues by itself.`);
        else if (st.filled && !st.box && !asked && onLogin > 25000 && pressed < 3 && quiet > 12000) press();
        else if (!asked && onLogin > (st.filled || pactInPanel() ? 70000 : pactRemembered() === false ? 2500 : 15000)) ask(st.filled ? "PACT did not accept its saved login. Press Log in in PACT. It continues by itself." : pactRemembered() === false ? "Only once on this computer: log in to PACT and leave Remember Me ticked. It continues by itself." : "Log in to PACT (leave Remember Me ticked). It continues by itself.");
      } else if (st.filled && pressed < 3 && Date.now() - lastPress > 6000 && !asked) press();
      else if (!st.filled || pressed >= 3) { asked = true; onStep("Log in to PACT in the window that opened (tick Remember me). It continues by itself."); }
    }
    if (since > (asked ? 5 * 60000 : 90000)) {
      report("gave up");
      throw new Error((asked ? "nobody logged in to PACT within 5 minutes" : st && st.dead ? "PACT is not reachable from this PC right now" : "PACT did not open within 90 s") + (said ? ` (PACT said: ${said})` : ""));
    }
  }
}

/** Logs this computer in to PACT once, before any bill is posted. "" when PACT keeps the login, else what to do. */
export async function setUpPact(onStep: (s: string) => void = () => {}): Promise<string> {
  const w = openPactWindow("Logging in to PACT on this computer");
  if (!w) return "Chrome blocked the PACT window. Allow pop-ups for this site and press it again.";
  let ok = false;
  try { await login(w, (s) => { try { if ((w as any).__isPanel) (w as any).__panelStep(s); } catch { /* closed */ } onStep(s); }); ok = true; return pactRemembered() === false ? NOT_KEPT : ""; }
  catch (e) { return String((e as Error).message || e); }
  finally { try { if ((w as any).__isPanel) (w as any).__keep(ok); } catch { /* closed */ } try { w.close(); } catch { /* closed */ } }
}

/** Posts a Stock Inward (or job.mode "labels": Save & Barcode on a saved voucher) in the PACT window.
 *  beforeSave runs once, when the filled form has passed every check: "" lets PACT save, a text stops it with that reason. */
export async function runInPact(w: Window, job: object, step0: (s: string) => void, beforeSave?: () => Promise<string>): Promise<LocalResult> {
  const onStep = (t: string) => { try { if ((w as any).__isPanel) (w as any).__panelStep(t); } catch { /* closed */ } step0(t); };
  let onMsg: ((e: MessageEvent) => void) | null = null;
  let stop: (r: LocalResult) => void = () => {}, asked = false;
  const stopped = new Promise<LocalResult>((res) => { stop = res; });
  let pressedSave = false;   // before that nothing can be in PACT
  let L: any = null;   // /pact-labels.js: speed record + test mode
  try {
    try { L = await labelsLib(); L.speedStart(((job as { mode?: string }).mode === "labels" ? "SI labels " : "SI post ") + String((job as { docNo?: string }).docNo || "")); } catch { L = null; }
    onStep("Opening PACT in this Chrome…");
    await login(w, onStep);
    L?.speedMark("PACT ready");
    const code = await (await fetch("/extension/pact-filler.js", { cache: "no-store" })).text();
    const s = w.document.createElement("script"); s.textContent = code; w.document.head.appendChild(s);
    onMsg = (e: MessageEvent) => { if (e.data && e.data.sukhnaPactStep && e.data.sukhnaPactStep.text) { if (/^Saving/.test(e.data.sukhnaPactStep.text)) pressedSave = true; onStep(e.data.sukhnaPactStep.text); if (e.data.sukhnaPactStep.lastCheck) void lastCheck(); } };
    // No Save button (owner 2026-12-29): the last look is done here and PACT saves at once.
    const lastCheck = async () => {
      if (asked) return; asked = true;
      let why = "";
      try { why = beforeSave ? await beforeSave() : ""; } catch (e) { why = "the last check before saving failed: " + String((e as Error).message || e); }
      if (w.closed) return;                       // Cancel was pressed meanwhile: nothing is saved
      if (why) { stop({ ok: false, error: why }); return; }
      pressedSave = true;
      try { (w as any).__panelNoCancel?.(); } catch { /* an older card */ }   // from here a Cancel could leave a voucher nobody knows about
      try { (w as any).__sukhnaGo = true; } catch { pressedSave = false; stop({ ok: false, error: "PACT was closed before saving (nothing posted)" }); }
    };
    w.addEventListener("message", onMsg);
    const fill = (w as any).sukhnaFillStockInward;
    if (typeof fill !== "function") throw new Error("could not start the PACT filler in that window");
    const posting = (job as { mode?: string }).mode !== "labels", mins = posting ? 9 : 4;
    const res: LocalResult = await Promise.race([
      fill({ ...(job as object), autoSave: posting, labelLayout: (job as { labelLayout?: string }).labelLayout || getLabelLayout() }) as Promise<LocalResult>,
      stopped,
      sleep(mins * 60000).then(() => ({ ok: false, unsure: pressedSave, error: `PACT took more than ${mins} minutes; check PACT for this bill before trying again` })),
      (async () => { while (!w.closed) await sleep(1000); return pressedSave ? { ok: false, unsure: true, error: "the PACT window was closed while it was saving" } : { ok: false, error: "it was cancelled before saving (nothing posted)" }; })(),
    ]);
    L?.speedMark("PACT label file");
    if (res && res.labelUrl) {
      const lay = (job as { labelLayout?: string }).labelLayout || getLabelLayout();
      const pr = await printLabelPdf(res.labelUrl, String((job as { docNo?: string }).docNo || res.docNo || ""), onStep);
      res.labelUrl = pr.path;
      res.labelVia = pr.via; res.labelTo = pr.to; res.labelCount = pr.labels;
      if (pr.labels === 0) res.labels = `not printed: PACT made an empty label for layout "${lay}" on this voucher (try another layout)`;
      else if (pr.error) res.labels = "not printed: " + pr.error;
    }
    const took = L ? L.speedEnd(!!(res && res.ok) && !String(res.labels || "").startsWith("not printed"), res && (res.error || res.labels)) : "";
    if (res) (res as any).took = took;
    if (L && L.noPrint() && (job as { mode?: string }).mode === "labels" && res && res.ok) res.labels = `speed test, nothing sent to the printer: ${took}`;
    // The logged-in PACT is kept for the next bill (owner 2027-01-01: "do not create a fresh session for every bill"). After a posting only when
    // the filler has closed the voucher and PACT shows nothing else; otherwise the next bill starts from a clean PACT.
    try {
      if ((w as any).__isPanel) {
        const d = w.document, clean = () => ![...d.querySelectorAll(".PACTTabItemTitle")].some((x) => vis(x) && /stock\s*inward|STI-/i.test(x.textContent || "")) && ![...d.querySelectorAll("modal-container")].some(vis);
        let keep = !!(res && res.ok);
        if (keep && posting) { for (let i = 0; i < 8 && !clean(); i++) await sleep(250); keep = clean(); }
        (w as any).__keep(keep);
      }
    } catch { /* closed */ }
    return res;
  } catch (e) {
    return { ok: false, error: String((e as Error).message || e) + " (nothing posted)" };
  } finally {
    try { if (onMsg) w.removeEventListener("message", onMsg); } catch { /* closed */ }
    try { w.close(); } catch { /* already closed */ }
  }
}

const LIST_COLS = ["docNo", "docDate", "supplier", "billNo", "billDate", "deliveryDate", "code", "name", "warehouse", "hsn", "level", "unit", "qty", "rejectedQty", "baseQty", "baseUnit", "rate", "batch", "mfg", "exp", "printLevel", "packUnit", "packSize", "labels", "labelQty", "netWeight", "value"];

/** Reads PACT's "List Of Stock Inward Reports Detailed" (financial year to date) in the PACT window. Read only. */
export async function listInPact(w: Window, step0: (s: string) => void): Promise<PactSiList> {
  const onStep = (t: string) => { try { if ((w as any).__isPanel) (w as any).__panelStep(t); } catch { /* closed */ } step0(t); };
  try {
    onStep("Opening PACT in this Chrome…");
    await login(w, onStep);
    onStep("Opening PACT’s List Of Stock Inward…");
    const W = w as any;
    W.__siCap = [];
    const o = W.XMLHttpRequest.prototype.open, sd = W.XMLHttpRequest.prototype.send;
    W.XMLHttpRequest.prototype.open = function (m: string, u: string) { this.__u = u; return o.apply(this, arguments); };
    W.XMLHttpRequest.prototype.send = function () { const x = this; if (/ReportDataSet/i.test(x.__u || "")) x.addEventListener("load", () => W.__siCap.push(x.responseText)); return sd.apply(this, arguments); };
    const d = w.document;
    const until = async (f: () => boolean, ms: number, what: string) => { const t = Date.now(); while (!f()) { if (w.closed) throw new Error("the PACT window was closed"); if (Date.now() - t > ms) throw new Error("PACT: no " + what); await sleep(400); } };
    const link = () => [...d.querySelectorAll<HTMLElement>(".dashfavbtn a")].find((e) => /List Of Stock\s*Inward\s*Reports/i.test(e.textContent || ""));
    await until(() => !!link(), 30000, "“List Of Stock Inward Reports” in Flows for this user");
    link()!.click();
    const ok = () => [...d.querySelectorAll<HTMLElement>("button")].find((b) => vis(b) && b.innerText.trim() === "OK");
    await until(() => !!ok() && !!d.querySelector("#dbcol_dt3"), 30000, "report date box");
    const range = `${(d.querySelector("#dbcol_dt3") as HTMLInputElement).value} to ${((d.querySelector("#dbcol_dt4") as HTMLInputElement) || {}).value}`;
    W.__siCap.length = 0;
    ok()!.click();
    onStep(`Reading Stock Inward ${range} from PACT…`);
    let T: any[] | null = null, C: string[] = [];
    await until(() => {
      for (const txt of W.__siCap as string[]) {
        if (txt.length < 1000) continue;
        try { const j = JSON.parse(txt); if (j.Tables && Array.isArray(j.Tables[0]) && j.Tables[0].length) { T = j.Tables[0]; C = (Array.isArray(j.Columns) && j.Columns[0]) || Object.keys(j.Tables[0][0]); return true; } } catch { /* not this one */ }
      }
      return false;
    }, 180000, "answer for the Stock Inward list within 3 minutes");
    const keys = C.filter((k) => !/Ver$/.test(k));
    const day = (v: unknown) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || "")); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v || ""); };
    const docs = new Map<string, PactSiVoucher>();
    for (const r of T!) {
      const x: any = {}; LIST_COLS.forEach((c, i) => { x[c] = r[keys[i]]; });
      if (!x.docNo) continue;
      let v = docs.get(x.docNo);
      if (!v) { v = { docNo: x.docNo, docDate: day(x.docDate), supplier: x.supplier, billNo: String(x.billNo ?? ""), billDate: day(x.billDate), deliveryDate: day(x.deliveryDate), value: 0, labels: 0, lines: [] }; docs.set(x.docNo, v); }
      v.value += Number(x.value) || 0; v.labels += Number(x.labels) || 0;
      v.lines.push({ code: x.code, name: x.name, level: x.level, unit: x.unit, qty: Number(x.qty) || 0, baseQty: Number(x.baseQty) || 0, baseUnit: x.baseUnit, batch: x.batch, mfg: day(x.mfg), exp: day(x.exp), packUnit: x.packUnit, labels: Number(x.labels) || 0, value: Number(x.value) || 0 });
    }
    const num = (s: string) => Number(String(s).replace(/^.*\//, "")) || 0;
    return { ok: true, range, rows: T!.length, vouchers: [...docs.values()].sort((a, b) => num(b.docNo) - num(a.docNo)) };
  } catch (e) {
    return { ok: false, error: String((e as Error).message || e) };
  } finally {
    try { w.close(); } catch { /* already closed */ }
  }
}
