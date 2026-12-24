/**
 * For the Google script that copies bills into the Drive folder "Sukhna Purchase" (drive/bill-drive.gs). No secret is
 * shared: the script sends Google's signed proof of who runs it, and only the folder's owner is accepted, from the first
 * script that called. That account gets nothing else here.
 *   POST { action: "list" }                      -> { ok, jobs }   bills to copy or rename (src/lib/billDrive.ts)
 *   POST { action: "data" }                      -> { ok, head, rows }   the bills' items, for the Google Sheet
 *   POST { action: "file", id }                  -> the bill's scan as a PDF
 *   POST { action: "saved", id, fileId, name, folder }
 */
import { rowToBill } from "@/lib/data";
import { DATA_HEAD, DRIVE_FROM, driveJobs, driveRows, type Saved } from "@/lib/billDrive";
import { keyOf } from "@/lib/historyMatch";
import { scanPdf } from "@/lib/scanPdf";
import { matchSupplier } from "@/lib/suppliers";
import { SUPABASE_URL, json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const OWNER = "shayali@nutriobox.com";

async function allowed(req: Request): Promise<boolean> {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  if (token.split(".").length !== 3) return false;
  const r = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(token), { cache: "no-store" });
  if (!r.ok) return false;
  const t = (await r.json()) as { iss?: string; aud?: string; email?: string; email_verified?: string; exp?: string };
  if (!/^(https:\/\/)?accounts\.google\.com$/.test(t.iss || "") || t.email !== OWNER || String(t.email_verified) !== "true" || !t.aud || Number(t.exp) * 1000 < Date.now()) return false;
  await sb("bill_drive_client?on_conflict=email", { method: "POST", headers: { prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ email: OWNER, aud: t.aud }) });
  const c = await sb(`bill_drive_client?select=aud&email=eq.${OWNER}`);
  return c.ok && ((await c.json()) as { aud: string }[])[0]?.aud === t.aud;
}

export async function POST(req: Request) {
  try {
    if (!(await allowed(req))) return json({ ok: false, error: "Not allowed." }, 401);
    const b = await req.json().catch(() => ({}));
    if (b?.action === "list" || b?.action === "data") {
      const [bills, saved] = await Promise.all([
        sb(`bills?select=*&created_at=gte.${encodeURIComponent(DRIVE_FROM + "T00:00:00+05:30")}&order=id.desc&limit=1000`),
        sb("bill_drive_files?select=bill_id,file_id,name&order=bill_id.desc&limit=1000"),
      ]);
      if (!bills.ok || !saved.ok) throw new Error("database");
      const rows = ((await bills.json()) as Record<string, unknown>[]).map((r) => {
        const x = rowToBill(r);
        return { id: x.id, received: String(r.created_at), vendor: x.vendor, vendorKey: keyOf(matchSupplier(x.vendorGst, x.vendor).supplier?.name || x.vendor), invoice: x.invoice || "", voided: !!x.voided, hasScan: !!x.scanUrl, bill: x };
      });
      const files = (await saved.json()) as Saved[];
      return json(b.action === "data" ? { ok: true, head: DATA_HEAD, rows: driveRows(rows, files) } : { ok: true, jobs: driveJobs(rows, files) });
    }
    const id = Number(b?.id);
    if (!Number.isInteger(id)) return json({ ok: false, error: "bad request" }, 400);
    if (b.action === "saved") {
      const [file_id, name, folder] = [b.fileId, b.name, b.folder].map((v) => String(v || "").slice(0, 300));
      if (!file_id || !name) return json({ ok: false, error: "bad request" }, 400);
      const r = await sb("bill_drive_files?on_conflict=bill_id", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ bill_id: id, file_id, name, folder }) });
      return json({ ok: r.ok }, r.ok ? 200 : 502);
    }
    if (b.action !== "file") return json({ ok: false, error: "bad request" }, 400);
    const row = ((await (await sb(`bills?select=scan_url&id=eq.${id}`)).json()) as { scan_url: string }[])[0];
    const [url, hash] = String(row?.scan_url || "").split("#");
    if (!url.startsWith(SUPABASE_URL + "/storage/v1/object/public/scans/")) return json({ ok: false, error: "No scan." }, 404);
    const scan = await fetch(url, { cache: "no-store" });
    if (!scan.ok) return json({ ok: false, error: "Scan HTTP " + scan.status }, 502);
    const pdf = await scanPdf(new Uint8Array(await scan.arrayBuffer()), Number(/page=(\d+)/.exec(hash || "")?.[1]) || undefined);
    // Sent as a stream: Vercel refuses a plain answer above 4.5 MB, and phone photos can be larger.
    let at = 0;
    const body = new ReadableStream<Uint8Array>({ pull(c) { if (at >= pdf.length) return c.close(); c.enqueue(pdf.slice(at, (at += 262144))); } });
    return new Response(body, { headers: { "content-type": "application/pdf", "cache-control": "no-store" } });
  } catch (e) {
    console.error("bill drive:", String(e).slice(0, 200));
    return json({ ok: false, error: "The server could not do this now." }, 502);
  }
}
