/**
 * WIP PACT robot switch (owner 2026-12-04): "while I submit, open Chrome so I can see where the PACT
 * entry goes wrong and fix it; and an option to turn that off".
 *   GET               -> { ok, show }            show = robot works in a visible Chrome window
 *   POST { show: bool } -> { ok, show }
 * Stored in public.wip_robot_settings (sql/wip_robot_settings.sql); the robot on the owner's PC
 * (pact-worker/wip_agent.py) reads it before each challan. Nothing here touches PACT.
 */
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
const TABLE = "wip_robot_settings";

export async function GET() {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const r = await sb(`${TABLE}?id=eq.1&select=show_window`);
    if (!r.ok) return json({ ok: false, error: "unavailable" });
    const rows = (await r.json()) as { show_window: boolean }[];
    return json({ ok: true, show: !!(rows[0] && rows[0].show_window) });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: { show?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  if (typeof body?.show !== "boolean") return json({ ok: false, error: "bad_show" }, 400);
  try {
    const r = await sb(`${TABLE}?on_conflict=id`, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id: 1, show_window: body.show, updated_at: new Date().toISOString(), updated_by: "wip page" }),
    });
    if (!r.ok) return json({ ok: false, error: "unavailable" });
    return json({ ok: true, show: body.show });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
