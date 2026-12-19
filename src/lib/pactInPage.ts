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
  if (W.SukhnaPactLabels) return W.SukhnaPactLabels;
  await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "/pact-labels.js"; s.onload = res; s.onerror = () => rej(new Error("label printer code did not load")); document.head.appendChild(s); });
  return W.SukhnaPactLabels;
}
/** Opens Chrome's print box with PACT's labels laid out for the chosen sticker roll. Returns how many stickers. */
export async function printLabelPdf(url: string, ref = "", onStep?: (s: string) => void): Promise<{ path: string; labels: number; via: string; error?: string }> {
  let path = url;
  try { const u = new URL(url, location.origin); path = u.pathname.replace(/^.*?(\/PACTALLUSUREAPI\/)/, "$1") + u.search; } catch { /* keep */ }
  try { const r = await (await labelsLib()).printPdfEx(path, ref, onStep); return { path, labels: r.labels, via: r.via, error: r.error || undefined }; }
  catch { window.open(path, "_blank"); return { path, labels: -1, via: "box" }; }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/* eslint-disable @typescript-eslint/no-explicit-any */

/** Opens the PACT window. Call it straight from the click (before any await) or Chrome blocks it. */
// PACT in a panel inside the page on the screens / Android (owner 2026-12-19): see /pact-labels.js. Same code here.
// Same panel as /pact-labels.js (owner 2026-12-19): PACT hidden, screen paused with a timer, "Show PACT" to see it.
/* eslint-disable no-var */
  function pactInPanel(): boolean {
    var ua = navigator.userAgent || "";
    var app = false; try { app = !!localStorage.getItem("sukhna_device_v1"); } catch (e) { /* no storage */ }
    return app || /Android|; wv\)|Mobile/i.test(ua);
  }
  function openPactPanel(url: string, title?: string): Window {
    var FONT = "system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif";
    var wrap = document.createElement("div");
    wrap.setAttribute("data-pact-panel", "1");
    wrap.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:rgba(10,25,14,.62);touch-action:none";
    var box = document.createElement("div");
    box.style.cssText = "position:absolute;inset:3vh 3vw;background:#fff;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.45);display:flex;flex-direction:column;overflow:hidden;opacity:0;pointer-events:none";
    var bar = document.createElement("div");
    bar.style.cssText = "display:flex;align-items:center;gap:10px;padding:8px 12px;background:#1E4221;color:#fff;font:600 14px " + FONT;
    var barText = document.createElement("span"); barText.style.cssText = "flex:1"; barText.textContent = "PACT";
    var barTime = document.createElement("span"); barTime.style.cssText = "font-variant-numeric:tabular-nums;opacity:.85";
    var hideBtn = document.createElement("button");
    hideBtn.textContent = "Hide PACT"; hideBtn.style.cssText = "border:0;border-radius:7px;padding:6px 12px;font:600 13px " + FONT + ";cursor:pointer";
    bar.appendChild(barText); bar.appendChild(barTime); bar.appendChild(hideBtn);
    var f = document.createElement("iframe");
    f.style.cssText = "flex:1;border:0;width:100%;background:#fff";
    f.src = url;
    box.appendChild(bar); box.appendChild(f);
    var card = document.createElement("div");
    card.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(440px,90vw);background:#fff;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.4);padding:26px 24px 20px;text-align:center;font:14px " + FONT + ";color:#1f2937";
    card.innerHTML =
      '<style>@keyframes sk-spin{to{transform:rotate(360deg)}}</style>' +
      '<div style="width:46px;height:46px;margin:0 auto 14px;border-radius:50%;border:4px solid #d9e8dc;border-top-color:#1E4221;animation:sk-spin 1s linear infinite"></div>' +
      '<div data-k="title" style="font-weight:700;font-size:17px;color:#1E4221"></div>' +
      '<div data-k="time" style="font:700 40px ' + FONT + ';font-variant-numeric:tabular-nums;margin:10px 0 4px;color:#111">0:00</div>' +
      '<div data-k="step" style="min-height:38px;color:#4b5563;line-height:1.4"></div>' +
      '<div style="font-size:12px;color:#9ca3af;margin:6px 0 16px">Please wait. The screen is paused until this finishes.</div>' +
      '<div style="display:flex;gap:10px;justify-content:center">' +
      '<button data-k="show" style="border:1px solid #1E4221;background:#fff;color:#1E4221;border-radius:9px;padding:9px 16px;font:600 14px ' + FONT + ';cursor:pointer">Show PACT</button>' +
      '<button data-k="cancel" style="border:0;background:#fee2e2;color:#b91c1c;border-radius:9px;padding:9px 16px;font:600 14px ' + FONT + ';cursor:pointer">Cancel</button></div>';
    var q = function (k: string) { return card.querySelector('[data-k="' + k + '"]') as HTMLElement; };
    q("title").textContent = title || "Working in PACT";
    q("step").textContent = "Opening PACT\u2026";
    wrap.appendChild(box); wrap.appendChild(card);
    document.body.appendChild(wrap);
    var t0 = Date.now();
    var fmt = function () { var s = Math.floor((Date.now() - t0) / 1000); return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2); };
    var tick = setInterval(function () { var t = fmt(); q("time").textContent = t; barTime.textContent = t; }, 1000);
    var show = function (why?: string) { try { (f.contentWindow as any).__sukhnaSetKbd(true); } catch (e) { /* not loaded */ } box.style.opacity = "1"; box.style.pointerEvents = "auto"; card.style.display = "none"; barText.textContent = why || "PACT"; };
    var hide = function () { try { (f.contentWindow as any).__sukhnaSetKbd(false); } catch (e) { /* not loaded */ } box.style.opacity = "0"; box.style.pointerEvents = "none"; card.style.display = "block"; };
    var gone = false;
    var close = function () { gone = true; clearInterval(tick); try { wrap.remove(); } catch (e) { /* gone */ } };
    q("show").onclick = function () { show(); };
    hideBtn.onclick = hide;
    q("cancel").onclick = close;
    var api: Record<string, unknown> = {
      __isPanel: true, __panelShow: show, __panelHide: hide,
      __panelStep: function (t: string) { if (t) q("step").textContent = String(t); },
      __panelTitle: function (t: string) { if (t) q("title").textContent = String(t); },
    };
    return new Proxy({}, {
      get: function (_t: object, k: string | symbol) {
        if (k === "closed") return gone || !wrap.isConnected;
        if (k === "close") return close;
        if (Object.prototype.hasOwnProperty.call(api, k)) return api[k as string];
        var w = f.contentWindow as unknown as Record<string | symbol, unknown> | null;
        if (!w) return undefined;
        var v = w[k];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(w) : v;
      },
      set: function (_t: object, k: string | symbol, v: unknown) { const w = f.contentWindow as unknown as Record<string | symbol, unknown> | null; if (w) w[k] = v; return true; },
    }) as unknown as Window;
  }

export function openPactWindow(title?: string): Window | null {
  if (pactInPanel()) return openPactPanel(PACT_PAGE, title || "Working in PACT");
  const n = Math.floor(Math.random() * 6);
  return window.open(PACT_PAGE, `pact-si-${Date.now()}`, `popup=yes,width=1480,height=1000,left=${20 + n * 40},top=${10 + n * 30}`);
}

const vis = (e: Element | null | undefined) => !!e && (e as HTMLElement).getBoundingClientRect().width > 0;

// PACT keeps the saved password itself (Remember me); the box can look empty. Saved user + Remember me ticked
// is enough to press Log in (2026-12-19). If the press does not log in, the person is asked as before.
function rememberOn(d: Document): boolean { return [...d.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].some((c) => c.checked && /remember/i.test(((c.closest("label") || c.parentElement)?.textContent) || "")); }

async function login(w: Window, onStep: (s: string) => void) {
  const t0 = Date.now();
  let pressed = 0, asked = false, lastPress = 0;
  for (;;) {
    await sleep(500);
    if (w.closed) throw new Error("the PACT window was closed");
    let st: { ready: boolean; login: boolean; filled: boolean } | null = null;
    try {
      const d = w.document;
      const u = [...d.querySelectorAll<HTMLInputElement>("#txtUserName")].find(vis);
      const p = [...d.querySelectorAll<HTMLInputElement>("#txtPassword")].find(vis);
      st = { ready: [...d.querySelectorAll(".PACTTabItemTitle")].some(vis), login: !!u || /#\/login/i.test(w.location.hash), filled: !!(u && u.value.trim() && p && (p.value || rememberOn(d))) };
    } catch { /* the window is still loading */ }
    const since = Date.now() - t0;
    if (st && st.ready && !st.login) { if (asked && (w as any).__isPanel) (w as any).__panelHide(); await sleep(1200); return; }
    if (st && st.login && since > 2000) {
      // In the screens' panel, PACT's own page presses Log in (see /PACTALLUSUREWEB/index.html); pressing here too
      // raced it and PACT answered 500 (2026-12-19). Wait for it, then ask a person if still on the login.
      if ((w as any).__isPanel && since < 60000) { /* PACT's page is logging in */ }
      else if (st.filled && !(w as any).__isPanel && pressed < 3 && Date.now() - lastPress > 6000 && !asked) {
        pressed++; lastPress = Date.now();
        onStep("Logging in to PACT…");
        try { const b = [...w.document.querySelectorAll("button")].find((x) => /^\s*log\s*in\s*$/i.test(x.innerText || "") && vis(x)); if (b) b.click(); } catch { /* retry */ }
      } else if (!st.filled || pressed >= 3 || (w as any).__isPanel) {
        if (!asked && (w as any).__isPanel) (w as any).__panelShow("Log in to PACT (tick Remember me). It continues by itself.");
        asked = true;
        onStep("Log in to PACT in the window that opened (tick Remember me). It continues by itself.");
      }
    }
    if (since > (asked ? 5 * 60000 : 90000)) throw new Error(asked ? "nobody logged in to PACT within 5 minutes" : "PACT did not open within 90 s");
  }
}

/** Posts a Stock Inward (or job.mode "labels": Save & Barcode on a saved voucher) in the PACT window. */
export async function runInPact(w: Window, job: object, step0: (s: string) => void): Promise<LocalResult> {
  const onStep = (t: string) => { try { if ((w as any).__isPanel) (w as any).__panelStep(t); } catch { /* closed */ } step0(t); };
  try {
    onStep("Opening PACT in this Chrome…");
    await login(w, onStep);
    const code = await (await fetch("/extension/pact-filler.js", { cache: "no-store" })).text();
    const s = w.document.createElement("script"); s.textContent = code; w.document.head.appendChild(s);
    w.addEventListener("message", (e: MessageEvent) => { if (e.data && e.data.sukhnaPactStep && e.data.sukhnaPactStep.text) onStep(e.data.sukhnaPactStep.text); });
    const fill = (w as any).sukhnaFillStockInward;
    if (typeof fill !== "function") throw new Error("could not start the PACT filler in that window");
    const res: LocalResult = await Promise.race([
      fill({ ...(job as object), labelLayout: (job as { labelLayout?: string }).labelLayout || getLabelLayout() }) as Promise<LocalResult>,
      sleep(4 * 60000).then(() => ({ ok: false, error: "PACT took more than 4 minutes; check PACT for this bill before trying again" })),
      (async () => { while (!w.closed) await sleep(1000); return { ok: false, error: "the PACT window was closed before it finished: check PACT for this bill before trying again" }; })(),
    ]);
    if (res && res.labelUrl) {
      const lay = (job as { labelLayout?: string }).labelLayout || getLabelLayout();
      const pr = await printLabelPdf(res.labelUrl, String((job as { docNo?: string }).docNo || res.docNo || ""), onStep);
      res.labelUrl = pr.path;
      res.labelVia = pr.via;
      if (pr.labels === 0) res.labels = `not printed: PACT made an empty label for layout "${lay}" on this voucher (try another layout)`;
      else if (pr.error) res.labels = "not printed: " + pr.error;
    }
    return res;
  } catch (e) {
    return { ok: false, error: String((e as Error).message || e) + " (nothing posted)" };
  } finally {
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
