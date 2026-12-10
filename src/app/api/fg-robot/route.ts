/**
 * FG desktop robot status + controls (owner 2026-12-10: "add these to the Sukhna dashboard, so I don't
 * need Claude's CloudShell or RDP for normal work": online status with last-seen time and version,
 * Restart, Update from GitHub, auto-fix).
 *
 * The robot's watcher on the Lightsail box (pact-worker/fg-desktop/fg_watch.py + robot_admin.py) writes
 * _robot/status.json in the private Storage bucket "fg-robot" every ~20 s and reads _robot/command.json
 * between challans. Each command runs once (by its id).
 *
 *   GET                       -> { ok, status, online, age_s, command }
 *   POST { cmd }              -> { ok, command }   cmd = restart | update | rollback
 * Nothing here touches PACT; the robot decides when it is safe (never in the middle of a challan).
 */
import { randomUUID } from "crypto";
import { SERVICE_KEY, SUPABASE_URL, json } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";

const BUCKET = "fg-robot";
const STATUS = "_robot/status.json";
const COMMAND = "_robot/command.json";
const COMMANDS = ["restart", "update", "rollback"] as const;
const ONLINE_S = 90;   // heartbeat every ~20 s

const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: h(), cache: "no-store" });
  if (!r.ok) return null;
  try { return (await r.json()) as Record<string, unknown>; } catch { return null; }
}

export async function GET() {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const [status, command] = await Promise.all([readJson(STATUS), readJson(COMMAND)]);
    const seen = status && typeof status.last_seen === "string" ? Date.parse(status.last_seen) : NaN;
    const age_s = Number.isFinite(seen) ? Math.max(0, Math.round((Date.now() - seen) / 1000)) : null;
    return json({ ok: true, status, command, age_s, online: age_s !== null && age_s <= ONLINE_S });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: { cmd?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const cmd = String(body?.cmd || "");
  if (!(COMMANDS as readonly string[]).includes(cmd)) return json({ ok: false, error: "bad_cmd" }, 400);
  const command = { id: randomUUID(), cmd, at: new Date().toISOString(), by: "fg page" };
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${COMMAND}`, {
      method: "POST",
      headers: h({ "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }),
      body: JSON.stringify(command),
      cache: "no-store",
    });
    if (!r.ok) return json({ ok: false, error: "unavailable" });
    return json({ ok: true, command });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
