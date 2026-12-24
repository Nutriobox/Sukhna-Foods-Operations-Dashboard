/**
 * Data of the separate Sukhna Purchase Invoice tool (own address, see src/lib/invoice-host.ts; own sign-in, see
 * src/lib/invoice-auth.ts). Signed-in people only.
 * POST { id } -> finishes the stamp check of that bill.
 * GET -> every bill of the dashboard with its status (owner 2026-12-23). Read-only: a bill is in the library as soon as it is in table `bills`, whichever way it came in.
 *   { ok, at, invoices: [{ id, received, vendor, gstin, invoice, date, taxable, gst, total, scan, status, reasons,
 *                          pactDocs, needsStamp, items }] }   newest first; needsStamp = the page should ask for the stamp check
 * Rules: src/lib/purchaseInvoice.ts. Nothing here touches PACT.
 */
import { POST as verifyStamp } from "@/app/api/verify-stamp/route";
import { rowToBill } from "@/lib/data";
import { keyOf, sameBillNo } from "@/lib/historyMatch";
import { signedIn } from "@/lib/invoice-auth";
import { isoDate, libraryStatus, nearInvoice } from "@/lib/purchaseInvoice";
import { withSiDetails } from "@/lib/siSnapshot";
import { matchSupplier } from "@/lib/suppliers";
import { BUYER_GST, validate } from "@/lib/validate";
import { cleanOff, stampSeen, stampsOn } from "@/lib/siChecks";
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Voucher = { doc_no: string; doc_date: string | null; vendor_key: string | null; bill_no: string | null };

async function all<T>(path: string): Promise<T[]> {
  const out: T[] = [];
  for (;;) { // Supabase returns at most 1000 rows a time
    const r = await sb(`${path}&limit=1000&offset=${out.length}`);
    if (!r.ok) throw new Error(`${path.split("?")[0]} HTTP ${r.status}`);
    const part = (await r.json()) as T[];
    out.push(...part);
    if (part.length < 1000) return out;
  }
}

// PACT's Stock Inward vouchers: the imported history plus the hourly report (newer ones). Reused for 5 minutes.
let cache: { at: number; rows: Voucher[] } | null = null;
async function vouchers(): Promise<Voucher[]> {
  if (cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.rows;
  const byDoc = new Map<string, Voucher>();
  for (const v of await all<Voucher>("stock_inward_vouchers?select=*&order=doc_no")) byDoc.set(v.doc_no, v);
  const r = await sb("costing_snapshots?select=data&report=eq.si&row_count=gt.0&order=synced_at.desc&limit=1");
  const latest = r.ok ? ((await r.json()) as { data: unknown[][] }[])[0]?.data : null;
  const data = Array.isArray(latest) ? await withSiDetails(latest, sb) : null;
  if (Array.isArray(data) && data.length) {
    const head = data[0].map((h) => String(h).trim().toLowerCase());
    const [d, t, a, b] = ["doc no", "doc date", "account name", "bill no"].map((n) => head.indexOf(n));
    if (d >= 0 && t >= 0 && a >= 0 && b >= 0) for (const row of data.slice(1)) {
      const doc = String(row[d] ?? "").trim(), no = String(row[b] ?? "").trim();
      if (doc && no) byDoc.set(doc, { doc_no: doc, doc_date: String(row[t] ?? "").slice(0, 10), vendor_key: keyOf(row[a]), bill_no: no });
    }
  }
  cache = { at: Date.now(), rows: Array.from(byDoc.values()) };
  return cache.rows;
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "The database is not connected." }, 503);
  try {
    const me = await signedIn(req);
    if (!me) return json({ ok: false, error: "Sign in to continue." }, 401);
    // The dashboard's validation switches apply here too (src/lib/siChecks.ts); unreadable = every check on.
    const offKeys = cleanOff(await sb("si_check_settings?select=key&enabled=eq.false").then(async (x) => (x.ok ? ((await x.json()) as { key: string }[]).map((k) => k.key) : [])).catch(() => []));
    const on = (k: string) => !offKeys.includes(k);
    const [rows, stamps, queue, inPact] = await Promise.all([
      all<Record<string, unknown>>("bills?select=*&order=id.desc"),
      all<{ scan_url: string; gate_no: boolean; store_checked: boolean }>("bill_stamp_checks?select=scan_url,gate_no,store_checked&order=scan_url"),
      all<{ bill_id: number }>("si_pact_queue?select=bill_id&status=in.(pending,processing)&order=bill_id"),
      vouchers(),
    ]);
    const stampOf = new Map(stamps.map((s) => [s.scan_url, { gateNo: s.gate_no, storeChecked: s.store_checked }]));
    const posting = new Set(queue.map((q) => Number(q.bill_id)));
    const list = rows.map((r) => {
      const b = rowToBill(r);
      const docs = Array.from(new Set(b.items.map((i) => i.pactDocNo || "").filter(Boolean)));
      return { b, received: String(r.created_at || ""), docs, uploaded: b.items.length > 0 && b.items.every((i) => i.uploaded),
        vendorKey: keyOf(matchSupplier(b.vendorGst, b.vendor).supplier?.name || b.vendor) };
    });
    const byVendor = new Map<string, Voucher[]>();
    for (const v of inPact) if (v.vendor_key && v.bill_no) byVendor.set(v.vendor_key, [...(byVendor.get(v.vendor_key) || []), v]);

    const invoices = list.map((x) => {
      const { b } = x, date = isoDate(b.dateFull);
      const seen = b.scanUrl ? stampOf.get(b.scanUrl) || null : null;
      const stamp = !stampsOn(on) ? { gateNo: true, storeChecked: true } : seen && stampSeen(seen, on);
      const failed = validate(b, on).checks.filter((c) => c.status === "fail").map((c) => ({ label: c.label, detail: c.detail }));
      if (keyOf(b.vendorGst) === keyOf(BUYER_GST)) failed.push({ label: "Vendor GSTIN", detail: "this is our own GSTIN, so the vendor was probably misread" });
      const same = (no: unknown) => keyOf(no) === keyOf(b.invoice);
      const { status, reasons } = libraryStatus({
        voided: b.voided, uploaded: x.uploaded, pactDocs: x.docs, failed, hasScan: !!b.scanUrl || !stampsOn(on), stamp, posting: posting.has(b.id),
        sameBills: on("duplicate") && keyOf(b.invoice) ? list.filter((o) => o.b.id !== b.id && o.vendorKey === x.vendorKey && (o.uploaded || !o.b.voided)
          && (same(o.b.invoice) || (sameBillNo(o.b.invoice, b.invoice) && isoDate(o.b.dateFull) === date)))
          .map((o) => ({ id: o.b.id, inPact: o.uploaded })) : [],
        alreadyInPact: on("inPact") && keyOf(b.invoice) ? (byVendor.get(x.vendorKey) || []).filter((v) => same(v.bill_no) || (sameBillNo(v.bill_no, b.invoice) && nearInvoice(date, v.doc_date || "")))
          .map((v) => v.doc_no) : [],
      });
      return {
        id: b.id, received: x.received, vendor: b.vendor, gstin: b.vendorGst, invoice: b.invoice, date, taxable: b.taxable, gst: b.gstTotal,
        total: b.grandTotal, scan: b.scanUrl ? (b.scanUrl.startsWith("/") ? "https://opsdashboard.sukhnafoods.com" + b.scanUrl : b.scanUrl) : "", status, reasons, pactDocs: x.docs, needsStamp: status === "pending" && !!b.scanUrl && !stamp && !posting.has(b.id),
        items: b.items.map((i) => ({ name: i.name, hsn: i.hsn, qty: i.qty, uom: i.uom, price: i.price, net: i.net, taxRate: i.taxRate })),
      };
    });
    return json({ ok: true, at: new Date().toISOString(), me: { email: me.email, admin: me.is_admin }, invoices });
  } catch (e) {
    console.error("purchase-invoices:", String(e).slice(0, 200));
    return json({ ok: false, error: "The bills could not be loaded. Try again in a minute." }, 502);
  }
}

export async function POST(req: Request) {
  if (!(await signedIn(req).catch(() => null))) return json({ ok: false, error: "Sign in to continue." }, 401);
  const id = Number((await req.json().catch(() => ({})))?.id);
  if (!Number.isInteger(id)) return json({ ok: false, error: "bad request" }, 400);
  const r = await sb(`bills?select=scan_url&id=eq.${id}`);
  const scan = r.ok ? ((await r.json()) as { scan_url: string | null }[])[0]?.scan_url : null;
  if (!scan) return json({ ok: false, error: "No scan." }, 404);
  // The dashboard's own address: this tool's address does not serve the old /scans/ pictures.
  const done = await verifyStamp(new Request("https://opsdashboard.sukhnafoods.com/api/verify-stamp", { method: "POST", body: JSON.stringify({ imageUrl: scan }) }));
  return json({ ok: !!(await done.json())?.ok });
}
