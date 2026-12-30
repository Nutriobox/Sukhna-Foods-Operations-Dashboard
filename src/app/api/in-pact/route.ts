/**
 * GET /api/in-pact?vendor=&gst=&invoice=&date=YYYY-MM-DD -> { ok, vouchers: [{ docNo, date, supplier, billNo, value, lines }] }
 * PACT vouchers of this supplier with this bill number in the whole purchase history. /api/si-list only goes back a
 * few weeks: bill ZHPUP27-00066253 was posted again although it was STI-26-27/519 since June (2026-12-24).
 * Since 2026-12-30 also the vouchers PACT sent itself, seconds after they were saved: the two reports are hours behind.
 * GET /api/in-pact?doc=STI-26-27/3028 -> that one voucher as PACT has it now, with units, quantities, batches and dates.
 */
import { json } from "@/lib/wip-entries";
import { postedBefore, voucherByNo } from "@/lib/stockHistory";
import { feedVoucher, feedVouchers } from "@/lib/pactVouchers";

export const dynamic = "force-dynamic";

const quiet = (what: string) => (e: unknown) => { console.error("in-pact " + what + ":", String(e).slice(0, 200)); return undefined; };

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams, t = (k: string) => (q.get(k) || "").trim().slice(0, 120);
  if (t("doc")) {
    if (!/^[\w-]+\/\d+$/.test(t("doc"))) return json({ ok: false, vouchers: [] }, 400);
    const live = await feedVoucher(t("doc")).catch(quiet("feed"));
    const v = live || await voucherByNo(t("doc")).catch(quiet("history"));
    return json({ ok: live !== undefined || !!v, vouchers: v ? [v] : [] });
  }
  if (!t("invoice")) return json({ ok: true, vouchers: [] });
  const bill = { vendor: t("vendor"), vendorGst: t("gst"), invoice: t("invoice"), date: t("date") };
  const [old, live] = await Promise.all([postedBefore(bill).catch(quiet("history")), feedVouchers(bill).catch(quiet("feed"))]);
  const vouchers = [...(live || []), ...(old || []).filter((v) => !(live || []).some((x) => x.docNo === v.docNo))];
  return json({ ok: !!old || !!live, vouchers });
}
