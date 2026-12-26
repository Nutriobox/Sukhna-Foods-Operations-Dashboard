// PACT's start page, served by the dashboard (owner 2026-12-19). On the Android screens (Sukhna Print app, Chrome)
// PACT sees "Android" in the browser identity and shows only "Please Use Mobile App" instead of its desktop
// screens, so Stock Inward could not be posted or its labels printed there. This page is PACT's own index.html with
// one script put first in <head>: on Android only, it presents the browser as desktop Chrome on Windows, so PACT
// opens its normal desktop screens (the screens are big touch screens). Everything else passes through unchanged
// (next.config.mjs rewrites /PACTALLUSUREWEB/* to PACT).
export const dynamic = "force-dynamic";
const ORIGIN = (process.env.PACT_ORIGIN || "http://140.245.255.130:8443").replace(/\/$/, "");

const DESKTOP = `<script>(function(){try{
  var ua = navigator.userAgent || "";
  window.__sukhnaRealUA = ua;
  if (!/Android|; wv\\)/i.test(ua)) return;
  var m = /Chrome\\/([0-9.]+)/.exec(ua), v = m ? m[1] : "131.0.0.0";
  var desk = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + v + " Safari/537.36";
  var def = function (o, k, val) { try { Object.defineProperty(o, k, { get: function () { return val; }, configurable: true }); } catch (e) {} };
  def(Navigator.prototype, "userAgent", desk);
  def(Navigator.prototype, "appVersion", desk.replace(/^Mozilla\\//, ""));
  def(Navigator.prototype, "platform", "Win32");
  def(Navigator.prototype, "vendor", "Google Inc.");
  if ("userAgentData" in navigator) def(Navigator.prototype, "userAgentData", { mobile: false, platform: "Windows", brands: [{ brand: "Chromium", version: v.split(".")[0] }],
    getHighEntropyValues: function () { return Promise.resolve({ mobile: false, platform: "Windows", platformVersion: "10.0.0", architecture: "x86", model: "", uaFullVersion: v }); } });
}catch(e){}})();</script>`;

// Android only: report PACT's errors and the status of its failed/login requests to /api/client-log, because
// nobody can open developer tools inside the Sukhna Print app. Only URLs, statuses and error texts; never bodies.
const REPORT = `<script>(function(){try{
  if (!/Android|; wv\\)/i.test(window.__sukhnaRealUA || "")) return;
  var q = [], t = null, src = /sukhna_device_v1/.test(Object.keys(localStorage).join(",")) ? "app" : "chrome";
  function flush(){ t = null; if (!q.length) return; var m = q.splice(0, 40);
    try { fetch("/api/client-log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ src: "pact-" + src, msgs: m }), keepalive: true }); } catch (e) {} }
  function log(s){ q.push(new Date().toISOString().slice(11, 19) + " " + s); if (!t) t = setTimeout(flush, 2500); }
  window.__sukhnaLog = log;
  var ce = console.error; console.error = function(){ try { log("console.error " + Array.prototype.map.call(arguments, function(a){ return a && a.message ? a.message : String(a); }).join(" ").slice(0, 600)); } catch (e) {} return ce.apply(console, arguments); };
  window.addEventListener("error", function(e){ log("error " + (e.message || "") + " @" + (e.filename || "").split("/").pop() + ":" + e.lineno); });
  window.addEventListener("unhandledrejection", function(e){ var r = e.reason; log("rejection " + String(r && (r.message || r.Message) || r).slice(0, 600)); });
  var path = function(u){ try { return new URL(u, location.href).pathname; } catch (e) { return String(u).slice(0, 120); } };
  var op = XMLHttpRequest.prototype.open, sd = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(m, u){ this.__sk = m + " " + path(u); return op.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function(){ var x = this, t0 = Date.now();
    x.addEventListener("loadend", function(){ var p = x.__sk || ""; if (x.status < 200 || x.status >= 300 || /login|authent|encrypt|decrypt|getinfo|validate/i.test(p)) log("xhr " + p + " -> " + x.status + " " + (Date.now() - t0) + "ms"); });
    return sd.apply(this, arguments); };
  var of = window.fetch; if (of) window.fetch = function(u, o){ var p = (o && o.method || "GET") + " " + path(u && u.url || u), t0 = Date.now();
    return of.apply(this, arguments).then(function(r){ if (!r.ok || /login|authent|encrypt|decrypt/i.test(p)) { if (!/client-log/.test(p)) log("fetch " + p + " -> " + r.status + " " + (Date.now() - t0) + "ms"); } return r; }, function(e){ log("fetch " + p + " failed " + e); throw e; }); };
  document.addEventListener("click", function(e){ var b = e.target && e.target.closest && e.target.closest("button"); if (b) log("click button '" + (b.innerText || "").trim().slice(0, 40) + "'"); }, true);
  log("pact page loaded, inFrame=" + (window.top !== window));
}catch(e){}})();</script>`;

// Android only: while PACT works hidden behind the paused screen it puts the cursor in its own boxes, which raised
// the screen keyboard over the page and swallowed every tap (2026-12-19). Boxes get inputmode=none unless the panel
// is showing PACT (window.__sukhnaKbd, set by the panel), so the keyboard comes up only when someone types in PACT.
const KEYBOARD = `<script>(function(){try{
  if (!/Android|; wv\\)/i.test(window.__sukhnaRealUA || "")) return;
  var edit = function(el){ return el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable); };
  document.addEventListener("focusin", function(e){ var el = e.target; if (!edit(el)) return;
    if (window.__sukhnaKbd) { if (el.getAttribute("data-sk-im") === "1") { el.removeAttribute("inputmode"); el.removeAttribute("data-sk-im"); } }
    else if (!el.hasAttribute("inputmode")) { el.setAttribute("inputmode", "none"); el.setAttribute("data-sk-im", "1"); } }, true);
  window.__sukhnaSetKbd = function(on){ window.__sukhnaKbd = !!on; var a = document.activeElement;
    if (edit(a)) { try { a.blur(); } catch (e) {} } };
}catch(e){}})();</script>`;

// Android, inside the dashboard's PACT panel only: PACT keeps the saved login (Remember me) and fills the user,
// but nothing pressed Log in, so every print waited for a person (2026-12-19). Here PACT itself presses Log in once
// the saved user is filled and Remember me is ticked (at most twice, then again after 5 minutes). It never types anything.
const AUTOLOGIN = `<script>(function(){try{
  // Only inside the dashboards' PACT panel (an iframe): the screens' label prints and, since 2026-12-19, PMR posting
  // from any PC. A PACT opened on its own is left for the person to log in.
  if (window.top === window) return;
  // A.tries / A.last are shared with the dashboard (src/lib/pactInPage.ts login), which presses Log in itself when this
  // has not logged in, and must not press at the same moment (two presses at once made PACT answer 500).
  var A = window.__sukhnaAuto = { tries: 0, last: 0 }, log = function(s){ try { window.__sukhnaLog && window.__sukhnaLog(s); } catch (e) {} };
  var vis = function(e){ return e && e.getBoundingClientRect().width > 0; };
  // PACT's first login after the screen's app was closed while logged in answers 500 at InitLoginSession and leaves
  // an "Error! ... InitLoginSession ..." box on PACT's screen, which stopped the print (2026-12-19). The second
  // login works. So that box is closed here and Log in is pressed again soon after.
  var loginErr = function(){ return Array.prototype.find.call(document.querySelectorAll("modal-container"), function(m){ return vis(m) && /InitLoginSession|UserLoginCheck/i.test(m.innerText || ""); }); };
  var iv = setInterval(function(){
    try {
      var em = loginErr();
      if (em) { var ok = Array.prototype.find.call(em.querySelectorAll("button"), function(x){ return vis(x); });
        log("autologin: closing PACT's login error box"); if (ok) ok.click(); A.last = Date.now() - 9000; return; }
      // PACT is open: keep watching (the screens keep one PACT all day; if its session ends, log in again).
      // The visible login box decides: PACT can show its login again over tabs that are still in the page (session ended).
      var u = Array.prototype.find.call(document.querySelectorAll("#txtUserName"), vis);
      if (!u) { if (Array.prototype.some.call(document.querySelectorAll(".PACTTabItemTitle"), vis)) { if (A.tries) log("autologin: PACT open after " + A.tries + " press(es)"); A.tries = 0; } return; }
      var rem = Array.prototype.some.call(document.querySelectorAll("input[type=checkbox]"), function(c){ var l = c.closest("label") || c.parentElement; return vis(c) && c.checked && /remember/i.test((l && l.textContent) || ""); });
      if (!u.value.trim() || !rem) return;
      if (A.tries >= 2 || Date.now() - A.last < 12000) { if (A.tries >= 2 && Date.now() - A.last > 300000) A.tries = 0; return; }
      var b = Array.prototype.find.call(document.querySelectorAll("button"), function(x){ return /^\\s*log\\s*in\\s*$/i.test(x.innerText || "") && vis(x); });
      if (!b) return;
      A.tries++; A.last = Date.now(); log("autologin: pressing Log in (" + A.tries + ")"); b.click();
    } catch (e) { log("autologin error " + e); }
  }, 1500);
}catch(e){}})();</script>`;

// Timers for a covered window (owner 26-12-2026: "4 screen but still speed is very slow").
// Chrome slows the timers of a covered or minimised window to one a second; measured on the owner's Chrome on
// 24-12 and 26-12-2026: a page's timers fall from 20 a second to 1, a worker's stay at 20. The PMR page's extra PACT
// windows are covered most of the time (the main page, Excel, anything in front), so steps of seconds took minutes.
// Only where the page that holds PACT asks for it (window.parent.__sukhnaWorkerTimers === true, set by
// /pmr/lane.html), and only while that window is hidden, setTimeout and setInterval are timed by a worker instead of
// the page. It is put first in <head>, before PACT's own scripts, so PACT's framework wraps these functions like the
// browser's. A visible window, a PACT opened on its own and every other tool keep the browser's own timers.
const TIMERS = `<script>(function(){try{
  if (window.top === window) return;
  var on = false; try { on = window.parent.__sukhnaWorkerTimers === true; } catch (e) {}
  if (!on || !window.Worker || !window.Blob || !window.URL) return;
  var src = "var T={};onmessage=function(e){var d=e.data;if(d.c){clearTimeout(T[d.id]);clearInterval(T[d.id]);delete T[d.id];return;}T[d.id]=d.r?setInterval(function(){postMessage(d.id)},d.ms):setTimeout(function(){delete T[d.id];postMessage(d.id)},d.ms);};";
  var wk = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
  var cb = {}, n = 1000000000, nST = window.setTimeout, nSI = window.setInterval, nCT = window.clearTimeout, nCI = window.clearInterval;
  var S = window.__sukhnaWT = { on: true, viaWorker: 0, viaBrowser: 0 };
  wk.onmessage = function (e) { var id = e.data, f = cb[id]; if (!f) return; if (!f.r) delete cb[id];
    try { if (typeof f.fn === "function") f.fn.apply(window, f.a); else (0, eval)(String(f.fn)); } catch (err) { nST(function () { throw err; }, 0); } };
  wk.onerror = function () { S.on = false; };
  var add = function (r, fn, ms, a) { var id = ++n; cb[id] = { fn: fn, a: a, r: r }; S.viaWorker++; wk.postMessage({ id: id, r: r, ms: Math.max(4, +ms || 0) }); return id; };
  window.setTimeout = function (fn, ms) { if (!S.on || !document.hidden) { S.viaBrowser++; return nST.apply(window, arguments); } return add(0, fn, ms, Array.prototype.slice.call(arguments, 2)); };
  window.setInterval = function (fn, ms) { if (!S.on || !document.hidden) { S.viaBrowser++; return nSI.apply(window, arguments); } return add(1, fn, ms, Array.prototype.slice.call(arguments, 2)); };
  window.clearTimeout = window.clearInterval = function (id) { if (cb[id]) { delete cb[id]; wk.postMessage({ id: id, c: 1 }); return; } nCT.call(window, id); nCI.call(window, id); };
}catch(e){}})();</script>`;

export async function GET() {
  try {
    const r = await fetch(`${ORIGIN}/PACTALLUSUREWEB/index.html`, { cache: "no-store" });
    const html = await r.text();
    const out = /<head[^>]*>/i.test(html) ? html.replace(/<head([^>]*)>/i, (h) => h + TIMERS + DESKTOP + REPORT + KEYBOARD + AUTOLOGIN) : DESKTOP + html;
    return new Response(out, { status: r.status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  } catch {
    return new Response("PACT is not reachable", { status: 502 });
  }
}
