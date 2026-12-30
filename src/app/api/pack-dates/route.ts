/** POST /api/pack-dates { image: "data:image/jpeg;base64,..." } -> { ok, dates: { mfg, exp, ... } } : the dates on a photo of the pack. Nothing is stored. */
import { json } from "@/lib/wip-entries";
import { deepseekRead, visionKey } from "@/lib/deepseek";
import { PACK_PROMPT, packDates, parsePack } from "@/lib/packDates";
import { scanSections, SECTIONS_NOTE } from "@/lib/scanSections";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const key = visionKey();
  if (!key) return json({ ok: false, error: "The photo reader is not set up." });
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String((await req.json().catch(() => null))?.image || ""));
  if (!m || m[2].length > 6_000_000) return json({ ok: false, error: "Choose a photo (JPG or PNG)." }, 400);
  const sets = await scanSections(m[2].replace(/\s+/g, ""), m[1], [[2, 1], [2, 2]]);
  const reads = await Promise.all(sets.map((im) => deepseekRead(key, im, PACK_PROMPT + SECTIONS_NOTE)));
  if (!reads.some((r) => r.ok)) return json({ ok: false, error: "The photo could not be read now. Try again." });
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);   // India
  return json({ ok: true, dates: packDates(reads.map((r) => (r.ok ? parsePack(r.data.text) : null)), today) });
}
