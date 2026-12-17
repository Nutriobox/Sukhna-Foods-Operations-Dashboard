/**
 * Lab register: the RM / FG that arrived at the factory, taken from PACT's Stock Inward
 * report. The EC2 worker syncs that report hourly into Supabase (`costing_snapshots`,
 * report = 'si': Doc No, Doc Date, Account Name, Product Code, Base Qty, ...), the same
 * snapshot the Costing dashboard reads.
 *
 *   GET /api/lab-arrivals?from=YYYY-MM-DD&to=YYYY-MM-DD   (default: today, India time)
 *     -> { ok, from, to, synced_at, items: [{ date, code, name, supplier, docNo, spec }] }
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
    const r = await sb(`costing_snapshots?select=data,synced_at&report=eq.si&status=eq.ok&order=id.desc&limit=1`);
    if (!r.ok) return json({ ok: false, error: "unavailable", items: [] });
    const snap = ((await r.json()) as { data: unknown[][]; synced_at: string }[])[0];
    if (!snap || !Array.isArray(snap.data) || !snap.data.length) return json({ ok: false, error: "no_snapshot", items: [] });
    const head = (snap.data[0] as unknown[]).map((h) => String(h).trim().toLowerCase());
    const col = (n: string) => head.indexOf(n);
    const iDoc = col("doc no"), iDate = col("doc date"), iAcc = col("account name"), iCode = col("product code");
    if (iDate < 0 || iCode < 0) return json({ ok: false, error: "unexpected_report_shape", items: [] });
    const seen = new Set<string>();
    const items: { date: string; code: string; name: string; supplier: string; docNo: string; spec: string | null }[] = [];
    for (const row of snap.data.slice(1)) {
      const date = String(row[iDate] ?? "").slice(0, 10);
      const code = String(row[iCode] ?? "").trim();
      if (!code || date < fromDay || date > toDay) continue;
      const key = date + "|" + code;
      if (seen.has(key)) continue;
      seen.add(key);
      const spec = SPEC_BY_CODE[code];
      items.push({
        date, code, name: NAME_BY_CODE.get(code) || code,
        supplier: iAcc >= 0 ? String(row[iAcc] ?? "") : "", docNo: iDoc >= 0 ? String(row[iDoc] ?? "") : "",
        spec: typeof spec === "string" ? spec : null,
      });
    }
    items.sort((a, b) => (a.date === b.date ? a.name.localeCompare(b.name) : a.date < b.date ? 1 : -1));
    return json({ ok: true, from: fromDay, to: toDay, synced_at: snap.synced_at, items });
  } catch {
    return json({ ok: false, error: "unavailable", items: [] });
  }
}
