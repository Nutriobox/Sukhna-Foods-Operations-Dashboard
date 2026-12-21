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
 *   POST { cmd:"handover", module:"wip", to:"aws"|"office" } -> { ok, poster }
 *        WIP handover switch (owner 2026-12-12: "I should not need you or Supabase SQL"): sets
 *        wip_robot_settings.poster. Each robot claims a WIP challan only while poster names it, so
 *        only one robot ever posts; a challan already being posted is finished first.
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
const COMMANDS = ["restart", "update", "rollback", "explore", "dry", "calibrate"] as const;
// dry = test run (no save) of one challan; only modules whose robot has one (2026-12-11: wip, 2026-12-12: sp)
const DRY_REF: Record<string, RegExp> = { wip: /^DASH-WIP-\d+$/, sp: /^DASH-SP-\d+$/ };   // sp: 2026-12-12
const ONLINE_S = 90;
const POSTERS = ["office", "aws"] as const;
const SETTINGS = "wip_robot_settings";   // heartbeat every ~20 s

const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: h(), cache: "no-store" });
  if (!r.ok) return null;
  try { return (await r.json()) as Record<string, unknown>; } catch { return null; }
}

/** wip_robot_settings.poster now ("office" | "aws"); null when not readable. */
async function readPoster(): Promise<string | null> {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${SETTINGS}?select=poster&id=eq.1`, { headers: h(), cache: "no-store" });
    if (!r.ok) return null;
    const rows = (await r.json()) as { poster?: string }[];
    return rows[0]?.poster ? String(rows[0].poster) : "office";
  } catch { return null; }
}

async function handover(to: unknown) {
  const poster = String(to || "");
  if (!(POSTERS as readonly string[]).includes(poster)) return json({ ok: false, error: "bad_poster" }, 400);
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${SETTINGS}?id=eq.1`, {
    method: "PATCH",
    headers: h({ "content-type": "application/json", prefer: "return=representation" }),
    body: JSON.stringify({ poster }),
    cache: "no-store",
  });
  if (!r.ok) return json({ ok: false, error: "unavailable" });
  const rows = (await r.json().catch(() => [])) as { poster?: string }[];
  if (!rows.length) return json({ ok: false, error: "no_settings_row" });
  return json({ ok: true, poster: rows[0].poster });
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const module = modOf(new URL(req.url).searchParams.get("module"));
  try {
    const [status, command, poster] = await Promise.all([readJson(statusPath(module)), readJson(commandPath(module)),
      module === "wip" ? readPoster() : Promise.resolve(undefined)]);
    const seen = status && typeof status.last_seen === "string" ? Date.parse(status.last_seen) : NaN;
    const age_s = Number.isFinite(seen) ? Math.max(0, Math.round((Date.now() - seen) / 1000)) : null;
    return json({ ok: true, module, status, command, age_s, online: age_s !== null && age_s <= ONLINE_S, ...(module === "wip" ? { poster } : {}) });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: { cmd?: unknown; module?: unknown; ref?: unknown; to?: unknown; size?: unknown; device?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const cmd = String(body?.cmd || "");
  if (cmd === "handover") {
    if (String(body?.module || "") !== "wip") return json({ ok: false, error: "bad_module" }, 400);
    try { return await handover(body?.to); } catch { return json({ ok: false, error: "unavailable" }); }
  }
  if (!(COMMANDS as readonly string[]).includes(cmd)) return json({ ok: false, error: "bad_cmd" }, 400);
  const module = modOf(body?.module);
  const ref = String(body?.ref || "").trim();
  if (cmd === "dry" && !DRY_REF[module]?.test(ref)) return json({ ok: false, error: "bad_ref" }, 400);
  // owner 2026-12-21: calibrate = the sticker printer at the screen finds the gap again (small 50 x 50 / big 100 x 100)
  const size = String(body?.size || "");
  const device = String(body?.device || "").slice(0, 64);
  if (cmd === "calibrate" && (module !== "fg" || (size !== "small" && size !== "big"))) return json({ ok: false, error: "bad_size" }, 400);
  const command = { id: randomUUID(), cmd, at: new Date().toISOString(), by: `${module} page`, ...(cmd === "dry" ? { ref } : {}), ...(cmd === "calibrate" ? { size, device } : {}) };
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
