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

export async function GET() {
  try {
    const r = await fetch(`${ORIGIN}/PACTALLUSUREWEB/index.html`, { cache: "no-store" });
    const html = await r.text();
    const out = /<head[^>]*>/i.test(html) ? html.replace(/<head([^>]*)>/i, (h) => h + DESKTOP) : DESKTOP + html;
    return new Response(out, { status: r.status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  } catch {
    return new Response("PACT is not reachable", { status: 502 });
  }
}
