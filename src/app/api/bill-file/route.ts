import path from "node:path";
import { SUPABASE_URL, json } from "@/lib/wip-entries";
import { billPath, storeBill } from "@/lib/billFiles";
import { pdfOnePage } from "@/lib/scanSections";

/**
 * Called when a bill is added: copies its scan into BILL_INVOICE_ROOT_LOCATION (see lib/billFiles.ts).
 * POST { scanUrl, vendor, date: "yyyy-mm-dd", invoice } -> { ok, file, added }
 * Works where the app runs on a computer with that folder; a cloud server (Vercel) has no such folder.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const EXT: Record<string, string> = { pdf: ".pdf", jpg: ".jpg", jpeg: ".jpg", png: ".png", webp: ".webp" };

export async function POST(req: Request) {
  const root = (process.env.BILL_INVOICE_ROOT_LOCATION || "").trim();
  if (!root && process.env.VERCEL) return json({ ok: false, reason: "cloud" }); // no folders there: nothing to report
  if (!root) return json({ ok: false, error: "BILL_INVOICE_ROOT_LOCATION is not set in .env.local." });
  // In double quotes "\n" of C:\new is read as a new line.
  if (/[\u0000-\u001f]/.test(root) || !path.isAbsolute(root)) return json({ ok: false, error: "BILL_INVOICE_ROOT_LOCATION must be a full folder path without quotes, like D:/Bills." });

  const b = await req.json().catch(() => null);
  const where = billPath(String(b?.vendor || ""), String(b?.date || ""), String(b?.invoice || ""));
  const scanUrl = String(b?.scanUrl || ""), url = scanUrl.split("#")[0];
  const ext = EXT[(/\.(\w+)$/.exec(url)?.[1] || "").toLowerCase()];
  // Only files from the dashboard's own scan storage are ever written to disk.
  if (!where || !ext || !SUPABASE_URL || !url.startsWith(SUPABASE_URL + "/storage/v1/object/public/scans/")) return json({ ok: false, error: "bad request" }, 400);
  try {
    const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30000) });
    if (!r.ok) return json({ ok: false, error: "The scan could not be read back (HTTP " + r.status + ")." }, 502);
    let bytes: Uint8Array = Buffer.from(await r.arrayBuffer());
    const page = Number(/#page=(\d+)/.exec(scanUrl)?.[1]);
    if (ext === ".pdf" && page) bytes = await pdfOnePage(bytes, page); // one PDF, several bills
    return json({ ok: true, ...(await storeBill(path.normalize(root), where, ext, bytes)) });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    return json({ ok: false, error: code === "ENOENT" || code === "EPERM" || code === "EACCES" || code === "EROFS" ? `Cannot write in ${root}. Check that the folder or drive exists and is not read-only.` : String((e as Error)?.message || e).slice(0, 200) }, 500);
  }
}
