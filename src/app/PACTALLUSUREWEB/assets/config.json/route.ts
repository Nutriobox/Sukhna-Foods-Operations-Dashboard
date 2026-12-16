// PACT web opened INSIDE the dashboard's own address (owner 2026-12-16: "all settings in the web app
// only, not system to system"). next.config.mjs passes /PACTALLUSUREWEB/* and /PACTALLUSUREAPI/* through
// to the PACT server, so the PACT window the Stock Inward page opens belongs to the same site and the
// page can fill it (src/lib/pactInPage.ts): no extension, no helper program, no robot PC.
// PACT's own config.json names its API by full address; here it is pointed at the pass-through.
export const dynamic = "force-dynamic";
const ORIGIN = (process.env.PACT_ORIGIN || "http://140.245.255.130:8443").replace(/\/$/, "");

export async function GET() {
  try {
    const r = await fetch(`${ORIGIN}/PACTALLUSUREWEB/assets/config.json`, { cache: "no-store" });
    const txt = (await r.text()).replace(/^﻿/, "");
    const cfg = JSON.parse(txt);
    cfg.apiURL = "/PACTALLUSUREAPI/";
    return new Response(JSON.stringify(cfg), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return new Response(JSON.stringify({ error: "PACT is not reachable" }), { status: 502, headers: { "content-type": "application/json" } });
  }
}
