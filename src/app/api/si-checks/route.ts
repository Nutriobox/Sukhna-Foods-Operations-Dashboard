/**
 * The Stock Inward validation switches, one setting for every PC (src/lib/siChecks.ts, table `si_check_settings`).
 *   GET                  -> { ok, off: [keys of the checks that are switched off], changed: { key: time } }
 *   POST { key, on }     -> the same, after the change
 */
import { cleanOff, SI_CHECKS } from "@/lib/siChecks";
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";

async function state() {
  const r = await sb("si_check_settings?select=key,enabled,updated_at");
  if (!r.ok) throw new Error("settings HTTP " + r.status);
  const rows = (await r.json()) as { key: string; enabled: boolean; updated_at: string }[];
  return { ok: true, off: cleanOff(rows.filter((x) => !x.enabled).map((x) => x.key)), changed: Object.fromEntries(rows.map((x) => [x.key, x.updated_at])) };
}

export async function GET() {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected", off: [] });
  try { return json(await state()); } catch { return json({ ok: false, error: "unavailable", off: [] }, 502); }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "The database is not connected on this PC, so the switch could not be saved." }, 503);
  const b = await req.json().catch(() => null);
  if (!SI_CHECKS.some((c) => c.key === b?.key) || typeof b.on !== "boolean") return json({ ok: false, error: "bad request" }, 400);
  try {
    const r = await sb("si_check_settings?on_conflict=key", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ key: b.key, enabled: b.on, updated_at: new Date().toISOString() }) });
    if (!r.ok) throw new Error("save HTTP " + r.status);
    return json(await state());
  } catch { return json({ ok: false, error: "The switch could not be saved. Try again." }, 502); }
}
