/**
 * GET /api/shelf-life?codes=RM0480,RM0043 -> { ok, life: { RM0480: { usual: 364, typed: 180 } } }
 * Days between manufactured and expiry date in past PACT purchases, to fill the expiry date in Upload to PACT.
 */
import { json } from "@/lib/wip-entries";
import { shelfLives } from "@/lib/stockHistory";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const codes = Array.from(new Set((new URL(req.url).searchParams.get("codes") || "").split(",").map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z0-9_-]{2,20}$/.test(c)))).slice(0, 150);
  try {
    return json({ ok: true, life: await shelfLives(codes) });
  } catch (e) {
    console.error("shelf life:", String(e).slice(0, 200));
    return json({ ok: false, life: {} });
  }
}
