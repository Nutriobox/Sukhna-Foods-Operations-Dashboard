/** GET /api/vendor-products?vendor=&gst= -> { ok, products: [{ code, rate }] }: what PACT has bought from this supplier, with the latest rate of one base unit. Read only. */
import { json } from "@/lib/wip-entries";
import { boughtFrom } from "@/lib/stockHistory";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams, t = (k: string) => (q.get(k) || "").trim().slice(0, 120);
  try { return json({ ok: true, products: await boughtFrom({ vendor: t("vendor"), vendorGst: t("gst") }) }); }
  catch (e) { console.error("vendor-products:", String(e).slice(0, 200)); return json({ ok: false, products: [] }); }
}
