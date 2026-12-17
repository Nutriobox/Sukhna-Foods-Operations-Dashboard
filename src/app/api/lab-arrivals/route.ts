/**
 * Lab register: the RM / FG that arrived at the factory, taken from PACT's Stock Inward
 * report. The EC2 worker syncs that report hourly into Supabase (`costing_snapshots`,
 * report = 'si': Doc No, Doc Date, Account Name, Product Code, Base Qty, ...), the same
 * snapshot the Costing dashboard reads.
 *
 *   GET /api/lab-arrivals?from=YYYY-MM-DD&to=YYYY-MM-DD   (default: today, India time)
 *     -> { ok, from, to, synced_at, items: [{ date, code, name, supplier, docNo, invoice, spec }] }
 *
 * `invoice` is the supplier's invoice / bill number. PACT's synced report does not carry it,
 * so it is filled only for inwards that were entered through this dashboard's Stock Inward
 * page (table `bills`, matched on the PACT Doc No); otherwise it is "".
 *
 * `spec` is the item's name in the lab QC spec list when the PACT product is mapped to one
 * (src/lib/lab-pact-map.json), else null. One entry per product per day. Read-only.
 */
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
import catalog from "@/lib/pact-catalog.json";
import labMap from "@/lib/lab-pact-map.json";

export const dynamic = "force-dynamic";

const NAME_BY_CODE = new Map<string, string>();
for (const p of catalog as { code?: string; name?: string }[]) if (p.code && p.name) NAME_BY_CODE.set(p.code, p.name);
const SPEC_BY_CODE = labMap as Record<string, string>;

// The PACT snapshot only changes hourly, so one read is reused for a minute across requests.
type Snap = { data: unknown[][]; synced_at: string };
let snapCache: { at: number; snap: Snap; invoices: Map<string, string> } | null = null;
const TTL_MS = 60 * 1000;

function todayIst(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected", items: [] });
  const sp = new URL(req.url).searchParams;
  const ok = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  let toDay = ok(sp.get("to")) || ok(sp.get("date")) || todayIst();
  let fromDay = ok(sp.get("from")) || ok(sp.get("date")) || toDay;
  if (fromDay > toDay) [fromDay, toDay] = [toDay, fromDay];
  try {
    if (!snapCache || Date.now() - snapCache.at > TTL_MS) {
      const [r, b] = await Promise.all([
        sb(`costing_snapshots?select=data,synced_at&report=eq.si&status=eq.ok&order=id.desc&limit=1`),
        // Supplier invoice numbers known to the dashboard (last 45 days), by PACT Doc No.
        sb(`bills?select=invoice,items&created_at=gte.${encodeURIComponent(new Date(Date.now() - 45 * 24 * 3600 * 1000).toISOString())}`).catch(() => null),
      ]);
      if (!r.ok) return json({ ok: false, error: "unavailable", items: [] });
      const s0 = ((await r.json()) as Snap[])[0];
      if (!s0 || !Array.isArray(s0.data) || !s0.data.length) return json({ ok: false, error: "no_snapshot", items: [] });
      const invoices = new Map<string, string>();
      try {
        if (b && b.ok) for (const bill of (await b.json()) as { invoice: string | null; items: { pactDocNo?: string }[] | null }[]) {
          const inv = String(bill.invoice || "").trim();
          if (inv) for (const it of bill.items || []) if (it && it.pactDocNo) invoices.set(String(it.pactDocNo).trim(), inv);
        }
      } catch { /* invoice numbers are optional */ }
      snapCache = { at: Date.now(), snap: s0, invoices };
    }
    const snap = snapCache.snap, invoiceByDoc = snapCache.invoices;
    const head = (snap.data[0] as unknown[]).map((h) => String(h).trim().toLowerCase());
    const col = (n: string) => head.indexOf(n);
    const iDoc = col("doc no"), iDate = col("doc date"), iAcc = col("account name"), iCode = col("product code");
    if (iDate < 0 || iCode < 0) return json({ ok: false, error: "unexpected_report_shape", items: [] });
    const seen = new Set<string>();
    const items: { date: string; code: string; name: string; supplier: string; docNo: string; invoice: string; spec: string | null }[] = [];
    for (const row of snap.data.slice(1)) {
      const date = String(row[iDate] ?? "").slice(0, 10);
      const code = String(row[iCode] ?? "").trim();
      if (!code || date < fromDay || date > toDay) continue;
      const key = date + "|" + code;
      if (seen.has(key)) continue;
      seen.add(key);
      const spec = SPEC_BY_CODE[code];
      const docNo = iDoc >= 0 ? String(row[iDoc] ?? "").trim() : "";
      items.push({
        date, code, name: NAME_BY_CODE.get(code) || code, invoice: invoiceByDoc.get(docNo) || "",
        supplier: iAcc >= 0 ? String(row[iAcc] ?? "") : "", docNo,
        spec: typeof spec === "string" ? spec : null,
      });
    }
    items.sort((a, b) => (a.date === b.date ? a.name.localeCompare(b.name) : a.date < b.date ? 1 : -1));
    return json({ ok: true, from: fromDay, to: toDay, synced_at: snap.synced_at, items });
  } catch {
    return json({ ok: false, error: "unavailable", items: [] });
  }
}
