/**
 * Which AWS robot box a factory screen belongs to (owner 2026-12-23: "MIS Screen -> sukhna-dev-1-ls,
 * Cold Section -> sukhna-dev-2-ls ... routing must be based on the originating screen's unique device ID,
 * not the transaction type"). Table screen_servers + column `server` on fg_pact_queue / sp_pact_queue
 * (sql/screen_servers.sql).
 *
 * STAGE 1: record only. When a challan is saved, the queue row gets the server of the screen that submitted
 * it. No robot reads it yet, so posting is exactly as before. A screen that is not mapped, a plain browser,
 * or a database without the SQL yet = no server recorded, and the challan is saved exactly as it always was.
 * WIP is not part of this (owner: "Keep WIP as is").
 *
 * No imports on purpose: wip-entries.ts uses withServer, and the tests load this file on its own.
 */

export const SERVERS = ["sukhna-dev-1-ls", "sukhna-dev-2-ls"] as const;
export const SCREEN_SERVERS = "screen_servers";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pure, tested. A device id as the page sends it -> lower-case id, or null (none / not an id). Never throws:
 *  a challan is never refused because of this tag. */
export function screenIdOf(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return UUID_RE.test(s) ? s.toLowerCase() : null;
}

/** Pure, tested. screen_servers rows -> { device id: server }; a row with an unknown server is left out. */
export function serverMap(rows: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = screenIdOf((r as { device_id?: unknown })?.device_id);
    const server = String((r as { server?: unknown })?.server || "");
    if (id && (SERVERS as readonly string[]).includes(server)) out[id] = server;
  }
  return out;
}

/** Pure, tested. The server of each submitting device, in the same order; null = none recorded. */
export function serversFor(map: Record<string, string>, devices: (string | null | undefined)[]): (string | null)[] {
  return devices.map((d) => { const id = screenIdOf(d); return id ? map[id] || null : null; });
}

/** Pure, tested. Queue rows + their servers -> the rows to insert. `server` is added to a row only when it has
 *  one; with none at all the rows are returned untouched, i.e. the insert is byte for byte what it was. */
export function withServer<T extends object>(rows: T[], servers: (string | null | undefined)[] = []): (T & { server?: string })[] {
  if (!servers.some(Boolean)) return rows;
  // PostgREST wants the same keys in every row of one insert: rows without a server say null (= as before)
  return rows.map((r, i) => ({ ...r, server: servers[i] || null })) as (T & { server?: string })[];
}

/** The servers of these devices from screen_servers. Any problem (table not there yet, network) = none.
 *  `sb` = the caller's database fetch (wip-entries.sb). */
export async function loadServers(devices: (string | null | undefined)[],
  sb: (path: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>): Promise<(string | null)[]> {
  const ids = [...new Set(devices.map(screenIdOf).filter((x): x is string => !!x))];
  if (!ids.length) return devices.map(() => null);
  try {
    const r = await sb(`${SCREEN_SERVERS}?select=device_id,server&device_id=in.(${ids.join(",")})`);
    if (!r.ok) return devices.map(() => null);
    return serversFor(serverMap(await r.json()), devices);
  } catch {
    return devices.map(() => null);
  }
}

/* ---- Stage 4 (owner 2026-12-23): the robot bar and its commands go to the robot of the screen's own server ----
   _robot/servers.json (private bucket; the robots read the same file, robot_admin.scope_of):
     { hosts: { <Windows name>: <server> }, home: { fg: "sukhna-dev-1-ls", sp: "sukhna-dev-2-ls" }, enforce: false | true | { fg, sp } }
   Same rules as the robots: no file, switch off, or a screen that is not mapped = the module's home robot and
   the whole queue, exactly as before. Switch on + mapped screen = that server's robot and that server's rows. */
export type RobotScope = { dir: string; filter: string; server: string | null; home: boolean };

/** Pure, tested. servers.json + module + the asking screen's server -> the robot folder under _robot/ and the
 *  PostgREST filter on `server` for that robot's part of the queue ("" = the whole queue, as before). */
export function robotScope(conf: unknown, module: string, server: string | null | undefined): RobotScope {
  const legacy: RobotScope = { dir: module, filter: "", server: null, home: true };
  const c = (conf && typeof conf === "object" ? conf : {}) as { home?: unknown; enforce?: unknown };
  const enf = c.enforce;
  const on = enf && typeof enf === "object" ? (enf as Record<string, unknown>)[module] === true : enf === true;
  const homes = (c.home && typeof c.home === "object" ? c.home : {}) as Record<string, unknown>;
  const homeServer = (SERVERS as readonly string[]).includes(String(homes[module])) ? String(homes[module]) : null;
  if (!on || !homeServer) return legacy;
  const mine = (SERVERS as readonly string[]).includes(String(server)) ? String(server) : homeServer;   // not mapped: the home robot
  return mine === homeServer
    ? { dir: module, filter: `&or=(server.eq.${mine},server.is.null)`, server: mine, home: true }
    : { dir: `${module}@${mine}`, filter: `&server=eq.${mine}`, server: mine, home: false };
}
