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
 *   POST { cmd:"pause" | "resume", module:"fg" | "sp" }  (owner 2026-12-23 "Stop robot, safe pause, with Start";
 *        Secondary Packing too, same day)
 *        -> a command like the others; the robot runs it between challans (the one being posted is finished
 *        first). Refused with needs_update while the box runs a watcher that does not know it (its status has
 *        no "paused" field), so the page never says "stopped" when it is not.
 *   POST { cmd:"clear_queue", module:"fg" | "sp" }             -> { ok, rows }   challans waiting (pending), read only
 *   POST { cmd:"clear_queue", module:"fg" | "sp", refs:[...] } -> { ok, cleared, refs }   (each module only its own queue)
 *        (owner 2026-12-23 "Clear pending queue, with confirmation, no hard delete"): only the refs the person saw
 *        and confirmed, and only while still pending, become failed with a "Cleared from the robot queue" note.
 *        Nothing is deleted; the challan keeps its Retry button. A challan being posted is never touched.
 * Nothing here touches PACT; the robot decides when it is safe (never in the middle of a challan).
 */
import { randomUUID } from "crypto";
import { FG_QUEUE, SP_QUEUE, SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
import { loadServers, robotScope, screenIdOf, type RobotScope } from "@/lib/screen-servers";

export const dynamic = "force-dynamic";

const BUCKET = "fg-robot";
const MODULES = ["fg", "sp", "mr", "wip"] as const;   // wip: 2026-12-11 (pact-worker/fg-desktop/WIP-ROBOT-PLAN.md)
const modOf = (v: unknown) => ((MODULES as readonly string[]).includes(String(v || "")) ? String(v) : "fg");
const statusPath = (m: string) => `_robot/${m}/status.json`;
const commandPath = (m: string) => `_robot/${m}/command.json`;
const SERVERS_CONF = "_robot/servers.json";
/** Owner 2026-12-23 (stage 4): the robot of the asking screen's own server. `device` = the screen's device id as
 *  the page knows it. No servers.json, switch off, no device or an unmapped one -> the module's robot and the whole
 *  queue, exactly as before. Any trouble reading -> as before too. */
async function scopeFor(module: string, device: unknown): Promise<RobotScope> {
  const legacy = robotScope(null, module, null);
  try {
    const conf = await readJson(SERVERS_CONF);
    if (!conf) return legacy;
    const id = screenIdOf(device);
    const server = id ? (await loadServers([id], sb))[0] : null;
    return robotScope(conf, module, server);
  } catch { return legacy; }
}
const COMMANDS = ["restart", "update", "rollback", "explore", "dry", "calibrate", "pause", "resume"] as const;
const STOP_CMDS = ["pause", "resume"];   // Stop / Start robot
// Stop / Start and Clear pending queue: FG and Secondary Packing pages (owner 2026-12-23), each on its own queue only.
// The challan list shows a row whose note starts with "Cleared from the robot queue" as Cleared, not Failed.
const STOPPABLE: Record<string, { queue: string; ref: RegExp; page: string }> = {
  fg: { queue: FG_QUEUE, ref: /^DASH-FG-\d{1,9}$/, page: "FG" },
  sp: { queue: SP_QUEUE, ref: /^DASH-SP-\d{1,9}$/, page: "Secondary Packing" },
};

type Pending = { ref: string; job_name: string | null; batch: number | null; qty: number | null; created_at: string | null };

/** Owner 2026-12-23 "Clear pending queue (with confirmation, no hard delete)". */
async function clearQueue(module: string, refsIn: unknown, own = "") {
  const M = STOPPABLE[module];
  if (refsIn === undefined) {
    const r = await sb(`${M.queue}?select=ref,job_name,batch,qty,created_at&status=eq.pending&order=id.asc&limit=200${own}`);
    if (!r.ok) return json({ ok: false, error: "unavailable" });
    return json({ ok: true, rows: (await r.json()) as Pending[] });
  }
  if (!Array.isArray(refsIn) || refsIn.length < 1 || refsIn.length > 200) return json({ ok: false, error: "bad_refs" }, 400);
  const refs = [...new Set(refsIn.map((x) => String(x || "").trim().toUpperCase()))];
  if (!refs.every((x) => M.ref.test(x))) return json({ ok: false, error: "bad_refs" }, 400);
  const stamp = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  // status=eq.pending in the filter: a challan the robot has just taken (processing) or finished is not touched
  // `own` (stage 4): with segregation on, only this screen's server's challans can be cleared from this screen
  const r = await sb(`${M.queue}?ref=in.(${refs.map(encodeURIComponent).join(",")})&status=eq.pending${own}`, {
    method: "PATCH",
    headers: { prefer: "return=representation" },
    body: JSON.stringify({ status: "failed", note: `Cleared from the robot queue on the ${M.page} page (${stamp}): not sent to PACT. Press Retry to send it.`, updated_at: new Date().toISOString() }),
  });
  if (!r.ok) return json({ ok: false, error: "unavailable" });
  const done = ((await r.json().catch(() => [])) as { ref: string }[]).map((x) => x.ref);
  return json({ ok: true, cleared: done.length, refs: done, skipped: refs.filter((x) => !done.includes(x)) });
}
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
    const dir = (await scopeFor(module, new URL(req.url).searchParams.get("device"))).dir;
    const [status, command, poster] = await Promise.all([readJson(statusPath(dir)), readJson(commandPath(dir)),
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
  if (cmd === "clear_queue") {
    const m = String(body?.module || "");
    if (!STOPPABLE[m]) return json({ ok: false, error: "bad_module" }, 400);
    try { return await clearQueue(m, (body as { refs?: unknown }).refs, (await scopeFor(m, body?.device)).filter); } catch { return json({ ok: false, error: "unavailable" }); }
  }
  if (!(COMMANDS as readonly string[]).includes(cmd)) return json({ ok: false, error: "bad_cmd" }, 400);
  if (STOP_CMDS.includes(cmd) && !STOPPABLE[String(body?.module || "")]) return json({ ok: false, error: "bad_module" }, 400);
  const module = modOf(body?.module);
  const dir = (await scopeFor(module, body?.device)).dir;   // this screen's own server's robot (stage 4)
  if (STOP_CMDS.includes(cmd)) {
    const st = await readJson(statusPath(dir)).catch(() => null);
    if (!st || typeof st.paused !== "boolean") return json({ ok: false, error: "needs_update" });
  }
  const ref = String(body?.ref || "").trim();
  if (cmd === "dry" && !DRY_REF[module]?.test(ref)) return json({ ok: false, error: "bad_ref" }, 400);
  // owner 2026-12-21: calibrate = the sticker printer at the screen finds the gap again (small 50 x 50 / big 100 x 100)
  const size = String(body?.size || "");
  const device = String(body?.device || "").slice(0, 64);
  if (cmd === "calibrate" && (module !== "fg" || (size !== "small" && size !== "big"))) return json({ ok: false, error: "bad_size" }, 400);
  const command = { id: randomUUID(), cmd, at: new Date().toISOString(), by: `${module} page`, ...(cmd === "dry" ? { ref } : {}), ...(cmd === "calibrate" ? { size, device } : {}) };
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${commandPath(dir)}`, {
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
