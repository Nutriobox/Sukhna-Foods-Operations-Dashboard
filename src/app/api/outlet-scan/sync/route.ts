import { NextResponse } from "next/server";
import { POST as queue } from "@/app/api/sync-inventory/route";

/**
 * "Sync inventory from PACT" of Outlet Stock Receiving & Scanning. Reading only, by the one shared PACT worker: when a read is already
 * waiting or running this page simply waits for it, so the second module never adds a second job.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, ""), key = process.env.SUPABASE_SERVICE_KEY || "";
  const since = encodeURIComponent(new Date(Date.now() - 10 * 60e3).toISOString());   // an older one is stuck: ask again
  try {
    const r = await fetch(`${url}/rest/v1/pact_jobs?select=id&invoice=eq.sync%3Ainventory&status=in.(queued,processing)&created_at=gte.${since}&limit=1`, { cache: "no-store", headers: { apikey: key, Authorization: `Bearer ${key}` } });
    const [job] = r.ok ? ((await r.json()) as { id: string }[]) : [];
    if (job) return NextResponse.json({ ok: true, jobId: job.id, joined: true });
  } catch { /* not readable: ask as the first module does */ }
  return queue();
}
