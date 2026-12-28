import path from "node:path";
import { SUPABASE_URL, json } from "@/lib/wip-entries";
import { billPath, storeBill } from "@/lib/billFiles";
import { mayOpenBills } from "@/lib/billLibraryAccess";
import { isQa, saveInDrive } from "@/lib/billDriveFolder";
import { pdfOnePage } from "@/lib/scanSections";

/**
 * Called when a bill is added: copies its scan into BILL_INVOICE_ROOT_LOCATION (see lib/billFiles.ts).
 * POST { scanUrl, vendor, date: "yyyy-mm-dd", invoice, posted } -> { ok, file, added }; posted: the bill is in PACT
 * Also saved in Google Drive when BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE is set: { drive: { ok, url, error } }.
 * The PC folder works where the app runs on a computer with that folder; a cloud server (Vercel) has no such folder.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const EXT: Record<string, string> = { pdf: ".pdf", jpg: ".jpg", jpeg: ".jpg", png: ".png", webp: ".webp" };

function problem(e: unknown, root: string): string {
  const code = (e as NodeJS.ErrnoException)?.code;
  return code === "ENOENT" || code === "EPERM" || code === "EACCES" || code === "EROFS" ? `Cannot write in ${root}. Check that the folder or drive exists and is not read-only.` : String((e as Error)?.message || e).slice(0, 200);
}

/** Is Google Drive set up here, and does it save in the test folder? No address or secret is given out. */
export async function GET(req: Request) {
  if (!(await mayOpenBills(req))) return json({ ok: true, drive: false, qa: false }); // a page on the factory internet saves the copy
  return json({ ok: true, drive: !!(process.env.BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE || "").trim() && !!(process.env.GOOGLE_DRIVE_SCRIPT_URL || "").trim() && !!process.env.INGEST_SECRET, qa: isQa(process.env) });
}

export async function POST(req: Request) {
  if (!(await mayOpenBills(req))) return json({ ok: false, reason: "network" });
  const root = (process.env.BILL_INVOICE_ROOT_LOCATION || "").trim();
  const toDrive = !!(process.env.BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE || "").trim();
  if (!root && process.env.VERCEL && !toDrive) return json({ ok: false, reason: "cloud" }); // no folders there: nothing to report
  if (!root && !toDrive) return json({ ok: false, error: "BILL_INVOICE_ROOT_LOCATION is not set in .env.local." });
  // In double quotes "\n" of C:\new is read as a new line.
  if (root && (/[\u0000-\u001f]/.test(root) || !path.isAbsolute(root))) return json({ ok: false, error: "BILL_INVOICE_ROOT_LOCATION must be a full folder path without quotes, like D:/Bills." });

  const b = await req.json().catch(() => null);
  const where = billPath(String(b?.vendor || ""), String(b?.date || ""), String(b?.invoice || ""));
  const scanUrl = String(b?.scanUrl || ""), given = scanUrl.split("#")[0];
  // The first bills have their photo in the app itself (public/scans/1.jpg).
  const url = /^\/scans\/\d+\.\w+$/.test(given) ? new URL(given, req.url).href : given;
  const ext = EXT[(/\.(\w+)$/.exec(url)?.[1] || "").toLowerCase()];
  // Only files from the dashboard's own scan storage are ever written to disk.
  if (!where || !ext || (url === given && (!SUPABASE_URL || !url.startsWith(SUPABASE_URL + "/storage/v1/object/public/scans/")))) return json({ ok: false, error: "bad request" }, 400);
  try {
    const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30000) });
    if (!r.ok) return json({ ok: false, error: "The scan could not be read back (HTTP " + r.status + ")." }, 502);
    let bytes: Uint8Array = Buffer.from(await r.arrayBuffer());
    const page = Number(/#page=(\d+)/.exec(scanUrl)?.[1]);
    if (ext === ".pdf" && page) bytes = await pdfOnePage(bytes, page); // one PDF, several bills
    // Both at once; a problem with one never stops the other.
    const [pc, drive] = await Promise.all([
      root ? storeBill(path.normalize(root), where, ext, bytes).then((x) => ({ ok: true, ...x }), (e) => ({ ok: false, error: problem(e, root) })) : { ok: true },
      saveInDrive(process.env, where, ext, bytes, b?.posted === true),
    ]);
    return json({ ...pc, ...(drive ? { drive } : {}) }, pc.ok ? 200 : 500);
  } catch (e) {
    return json({ ok: false, error: problem(e, root) }, 500);
  }
}
