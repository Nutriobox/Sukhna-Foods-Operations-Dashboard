/**
 * Saves an added bill in Google Drive too (server only), in the folder of BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE (its
 * share link). Google does not accept a user name and password for Drive, so a small script of the Google account does
 * the saving (gmail/bill-folder.gs); GOOGLE_DRIVE_SCRIPT_URL is its web app address. Test: tests/bill-drive-folder.test.mjs
 */
export type DriveResult = { ok: boolean; qa?: boolean; added?: boolean; url?: string; error?: string };

/** The folder's id from its share link (or the id itself). */
export function folderId(link: string): string {
  const s = String(link || "").trim().replace(/^["']|["']$/g, "");
  return /\/folders\/([\w-]{10,})/.exec(s)?.[1] || /[?&]id=([\w-]{10,})/.exec(s)?.[1] || (/^[\w-]{20,}$/.test(s) ? s : "");
}

const TYPE: Record<string, string> = { ".pdf": "application/pdf", ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

/** IS_INVOICE_QA_TEST_DATA=YES: bills are only tests and go to this folder inside the Drive folder, not among the real ones. */
export const QA_FOLDER = "QA_TESTING_DATA";
export const isQa = (env: Record<string, string | undefined>) => /^(yes|y|true|1)$/i.test((env.IS_INVOICE_QA_TEST_DATA || "").trim().replace(/^["']|["']$/g, ""));

/** posted: the script puts a green mark before the file's name (in PACT), else a red one. */
/** null = Drive is not set up here, so there is nothing to report. */
export async function saveInDrive(env: Record<string, string | undefined>, where: { folders: string[]; name: string }, ext: string, bytes: Uint8Array, posted = false): Promise<DriveResult | null> {
  const link = (env.BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE || "").trim(), url = (env.GOOGLE_DRIVE_SCRIPT_URL || "").trim();
  if (!link) return null;
  const folder = folderId(link);
  if (!folder) return { ok: false, error: "BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE must be the folder's share link." };
  if (!/^https?:\/\//.test(url)) return { ok: false, error: "GOOGLE_DRIVE_SCRIPT_URL is not set in .env.local yet." };
  const qa = isQa(env), folders = qa ? [QA_FOLDER, ...where.folders] : where.folders;
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(50000),
      body: JSON.stringify({ secret: env.INGEST_SECRET, folder, folders, name: where.name + ext, posted, type: TYPE[ext], data: Buffer.from(bytes).toString("base64") }) });
    const text = await r.text();
    try { return { ...(JSON.parse(text) as DriveResult), qa }; }
    catch { return { ok: false, error: "The Google script did not answer. Check GOOGLE_DRIVE_SCRIPT_URL, and that it is deployed with access for Anyone." }; }
  } catch (e) { return { ok: false, error: "Google Drive could not be reached: " + String((e as Error)?.message || e).slice(0, 120) }; }
}
