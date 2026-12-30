import { dailyTurn, watch } from "@/lib/pactTally/daily";
import { feedReady, json } from "@/lib/pactTally/server";
/** Every 5 minutes (vercel.json): looks at PACT, the PACT reader, the connector and Tally, and moves the daily run on. Reads and starts existing jobs only; calling it more often changes nothing. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(req: Request) {
  const key = process.env.CRON_SECRET; if (key && req.headers.get("authorization") !== `Bearer ${key}`) return json({ error: "Not allowed." }, 401);
  if (!feedReady()) return json({ ok: true, skipped: "not this project" });   // the same repository also runs the outlet portals, whose project has no PACT feed
  const out: Record<string, unknown> = { ok: true };
  try { out.watch = (await watch()).filter((x) => !x.ok).length; } catch (e) { console.error("pact-tally watch", (e as Error).message); out.ok = false; }
  try { out.daily = !!(await dailyTurn()); } catch (e) { console.error("pact-tally daily", (e as Error).message); out.ok = false; }
  return json(out, out.ok ? 200 : 500);
}
