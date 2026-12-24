/**
 * PACT's Stock Inward report is saved in `costing_snapshots` by two syncs. The hourly one may still run the older
 * script (7 columns); the GitHub one saves all 13 (Bill No, Product Name, UOM, Approve Qty, Batch, Labels).
 * The newest copy decides which vouchers exist; its missing details come from the newest full copy. The older script also
 * goes back only about 10 days: vouchers dated before its first day are kept from the full copy.
 */
const DETAILS = ["Bill No", "Product Name", "Purchase Units", "Approve Qty", "Batch No", "No Of Labels"];
const FULL = "costing_snapshots?select=data&report=eq.si&row_count=gt.0&data->0->>7=eq.Bill%20No&order=synced_at.desc&limit=1";

type Table = unknown[][];
const text = (v: unknown) => String(v ?? "").trim();
const finder = (t: Table) => { const h = t[0].map((x) => text(x).toLowerCase()); return (n: string) => h.indexOf(n.toLowerCase()); };

export const hasBillNo = (t: Table) => finder(t)("Bill No") >= 0;

/** `latest` with the detail columns added from `full`. Unknown details stay empty; a changed quantity is not given old batch or label counts. */
export function fillSiDetails(latest: Table, full: Table | null | undefined): Table {
  if (!latest.length || hasBillNo(latest) || !full?.length || !hasBillNo(full)) return latest;
  const f = finder(full), l = finder(latest);
  const at = DETAILS.map(f);
  const line = (r: unknown[], c: (n: string) => number) => [text(r[c("Doc No")]), text(r[c("Product Code")]), Number(r[c("Base Qty")])].join("|");
  const bills = new Map<string, string>(), lines = new Map<string, unknown[][]>();
  for (const r of full.slice(1)) {
    const no = text(r[at[0]]);
    if (no) bills.set(text(r[f("Doc No")]), no);
    const k = line(r, f);
    lines.set(k, [...(lines.get(k) || []), r]);
  }
  const day = (r: unknown[], c: (n: string) => number) => text(r[c("Doc Date")]).slice(0, 10);
  const first = latest.slice(1).map((r) => day(r, l)).filter(Boolean).sort()[0] || "";
  const cols = [...latest[0].map((h) => f(text(h))), ...at];
  const earlier = full.slice(1).filter((r) => day(r, f) && day(r, f) < first).map((r) => cols.map((i) => (i >= 0 ? r[i] : "")));
  return [[...latest[0], ...DETAILS], ...earlier, ...latest.slice(1).map((r) => {
    const m = lines.get(line(r, l))?.shift();   // the same product twice on a voucher: taken in order
    return [...r, bills.get(text(r[l("Doc No")])) || "", ...at.slice(1).map((i) => (m && i >= 0 ? m[i] : ""))];
  })];
}

/** Reads the full copy only when the newest one lacks the details; on any problem the newest copy is used as it is. */
export async function withSiDetails(latest: Table, sb: (path: string) => Promise<Response>): Promise<Table> {
  if (!latest.length || hasBillNo(latest)) return latest;
  try {
    const r = await sb(FULL);
    return r.ok ? fillSiDetails(latest, ((await r.json()) as { data: Table }[])[0]?.data) : latest;
  } catch { return latest; }
}
