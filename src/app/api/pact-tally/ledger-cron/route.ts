import { json, link, tick } from "@/lib/pactTally/server";
/**
 * 4:00 AM India time (vercel.json: 22:30 UTC). Makes the day's ledger synchronisation also when the Tally PC is off, so that the page can say why it has
 * not run. The run itself is done by the Windows connector, which also looks at the clock. Calling it twice changes nothing: one run per day.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const key = process.env.CRON_SECRET; if (key && req.headers.get("authorization") !== `Bearer ${key}`) return json({ error: "Not allowed." }, 401);
  try { const l = await link(), g = l.cfg?.company_guid; if (!g) return json({ ok: true }); const ok = l.status === "connected" && !!l.tally?.ok && l.tally.company.guid === g; await tick({ guid: g, ok, message: l.status !== "connected" ? `${l.message} ${l.next || ""}`.trim() : l.tally?.message || "Tally is not ready." }); return json({ ok: true }); }
  catch (e) { console.error("pact-tally ledger cron", (e as Error).message); return json({ error: "Server error." }, 500); }
}
