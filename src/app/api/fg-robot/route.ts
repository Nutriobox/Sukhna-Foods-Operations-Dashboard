/**
 * FG desktop robot status + controls (owner 2026-12-10: "add these to the Sukhna dashboard, so I don't
 * need Claude's CloudShell or RDP for normal work": online status with last-seen time and version,
 * Restart, Update from GitHub, auto-fix).
 *
 * One Lightsail box per module (owner 2026-12-10): fg = FG receipts, sp = Secondary Packing,
 * mr = Material Return to Store. Each box's watcher (pact-worker/fg-desktop/fg_watch.py + robot_admin.py)
 * writes _robot/<module>/status.json in the private Storage bucket "fg-robot" every ~20 s and reads
 * _robot/<module>/command.json between challans. Each command runs once (by its id).
 *
 *   GET  ?module=fg              -> { ok, module, status, online, age_s, command }
 *   POST { cmd, module }         -> { ok, command }   cmd = restart | update | rollback | explore
 *        explore = read-only walk of the module's PACT screen (pact_explore.py), uploaded to _robot/<module>/explore/
 * Nothing here touches PACT; the robot decides when it is safe (never in the middle of a challan).
 */
import { randomUUID } from "crypto";
import { SERVICE_KEY, SUPABASE_URL, json } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";

const BUCKET = "fg-robot";
const MODULES = ["fg", "sp", "mr", "wip"] as const;   // wip: 2026-12-11 (pact-worker/fg-desktop/WIP-ROBOT-PLAN.md)
const modOf = (v: unknown) => ((MODULES as readonly string[]).includes(String(v || "")) ? String(v) : "fg");
const statusPath = (m: string) => `_robot/${m}/status.json`;
const commandPath = (m: string) => `_robot/${m}/command.json`;
const COMMANDS = ["restart", "update", "rollback", "explore", "dry"] as const;
// dry = test run (no save) of one challan; only modules whose robot has one (2026-12-11: wip)
const DRY_REF: Record<string, RegExp> = { wip: /^DASH-WIP-\d+$/ };
const ONLINE_S = 90;   // heartbeat every ~20 s

const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: h(), cache: "no-store" });
  if (!r.ok) return null;
  try { return (await r.json()) as Record<string, unknown>; } catch { return null; }
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const module = modOf(new URL(req.url).searchParams.get("module"));
  try {
    const [status, command] = await Promise.all([readJson(statusPath(module)), readJson(commandPath(module))]);
    const seen = status && typeof status.last_seen === "string" ? Date.parse(status.last_seen) : NaN;
    const age_s = Number.isFinite(seen) ? Math.max(0, Math.round((Date.now() - seen) / 1000)) : null;
    return json({ ok: true, module, status, command, age_s, online: age_s !== null && age_s <= ONLINE_S });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: { cmd?: unknown; module?: unknown; ref?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const cmd = String(body?.cmd || "");
  if (!(COMMANDS as readonly string[]).includes(cmd)) return json({ ok: false, error: "bad_cmd" }, 400);
  const module = modOf(body?.module);
  const ref = String(body?.ref || "").trim();
  if (cmd === "dry" && !DRY_REF[module]?.test(ref)) return json({ ok: false, error: "bad_ref" }, 400);
  const command = { id: randomUUID(), cmd, at: new Date().toISOString(), by: `${module} page`, ...(cmd === "dry" ? { ref } : {}) };
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${commandPath(module)}`, {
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
