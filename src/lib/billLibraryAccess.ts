/**
 * Who may open the Google Drive files of the Online Bill Library (owner 2026-12-28: no code, no login, no approval of
 * devices). The dashboard has no sign-in of its own, so the server goes by the network: any phone or PC on the factory's
 * internet connection. Which connection that is nobody types in. The registered factory screens prove themselves with
 * their own key every few seconds, and the middleware writes down the address they come from (production-edge.ts,
 * noteScreenApp). When the internet provider gives the factory a new address, the screens carry it over by themselves.
 * Asked on every request. Server only. Test: tests/bill-library-access.test.mjs
 *
 * Also let in: a person signed in to the dashboard tools (Factory Costing sign-in), and BILL_LIBRARY_NETWORKS, an
 * optional list of further fixed addresses. The writing down needs PRODUCTION_AUTH_MODE to be watch, admin or on.
 */
import { ipKey, SEEN_TABLE } from "./production-gate";
import { readToolsCookie, verifyToolsSession } from "./tools-session";

/** An address counts this long after a screen was last there: a night or a weekend with the screens switched off. */
export const NETWORK_HOURS = 72;

/** The address a request came from. Vercel writes this header itself; what a visitor puts in it is thrown away. */
export const addressOf = (req: Request) => ipKey((req.headers.get("x-forwarded-for") || "").split(",")[0]);

export async function mayOpenBills(req: Request): Promise<boolean> {
  // The copy on a person's own computer. By the address too: a missing hosting setting must never open the live site.
  if (!process.env.VERCEL && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.get("host") || "")) return true;
  if (await verifyToolsSession(readToolsCookie(req.headers.get("cookie")))) return true;
  const ip = addressOf(req);
  if (!ip) return false;
  if ((process.env.BILL_LIBRARY_NETWORKS || "").split(",").some((x) => x.trim() && ipKey(x) === ip)) return true;
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, ""), key = process.env.SUPABASE_SERVICE_KEY || "";
  if (!url || !key) return false;
  try {
    const get = async (path: string) => {
      const r = await fetch(`${url}/rest/v1/${path}`, { cache: "no-store", signal: AbortSignal.timeout(5000), headers: { apikey: key, authorization: `Bearer ${key}` } });
      const rows = r.ok ? await r.json() : null;
      return Array.isArray(rows) ? rows : [];
    };
    const since = new Date(Date.now() - NETWORK_HOURS * 3600000).toISOString();
    const ids = (await get(`${SEEN_TABLE}?select=device_id&ip=eq.${encodeURIComponent(ip)}&at=gt.${since}&limit=50`)).map((x: { device_id: string }) => x.device_id).filter((x) => /^[\w-]{1,60}$/.test(x));
    // Only screens that are still registered count: one that was removed opens nothing any more.
    return ids.length > 0 && (await get(`print_devices?select=id&active=eq.true&id=in.(${ids.join(",")})&limit=1`)).length > 0;
  } catch { return false; }   // not readable now: no, never yes
}
