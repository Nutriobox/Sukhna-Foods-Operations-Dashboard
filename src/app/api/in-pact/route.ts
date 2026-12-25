/**
 * GET /api/in-pact?vendor=&gst=&invoice=&date=YYYY-MM-DD -> { ok, vouchers: [{ docNo, date, supplier, billNo, value, lines }] }
 * PACT vouchers of this supplier with this bill number in the whole purchase history. /api/si-list only goes back a
 * few weeks: bill ZHPUP27-00066253 was posted again although it was STI-26-27/519 since June (2026-12-24).
 */
import { json } from "@/lib/wip-entries";
import { postedBefore } from "@/lib/stockHistory";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams, t = (k: string) => (q.get(k) || "").trim().slice(0, 120);
  if (!t("invoice")) return json({ ok: true, vouchers: [] });
  try {
    const vouchers = await postedBefore({ vendor: t("vendor"), vendorGst: t("gst"), invoice: t("invoice"), date: t("date") });
    return json(vouchers ? { ok: true, vouchers } : { ok: false, vouchers: [] });
  } catch (e) {
    console.error("in-pact:", String(e).slice(0, 200));
    return json({ ok: false, vouchers: [] });
  }
}
