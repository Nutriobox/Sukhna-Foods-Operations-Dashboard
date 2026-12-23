/**
 * Keeps a copy of every added bill on this computer (server only), in BILL_INVOICE_ROOT_LOCATION:
 *   <root>\<Vendor>\FY 2026-27\December\18-12-2026_PFPJIN27-12340.pdf
 * An existing file is never overwritten. Test: node --test tests/bill-files.test.mjs
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Text as one folder or file name: Windows refuses \ / : * ? " < > |, a dot or space at the end, and names like CON. */
export function safeName(text: string): string {
  const s = String(text || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 100).replace(/^[. ]+|[. ]+$/g, "");
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? "_" + s : s;
}

/** Folders and file name (without extension) for a bill. date is yyyy-mm-dd; the financial year runs April to March. */
export function billPath(vendor: string, date: string, invoice: string): { folders: string[]; name: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), v = safeName(vendor), inv = safeName(invoice);
  if (!m || +m[2] < 1 || +m[2] > 12 || !v || !inv) return null;
  const start = +m[2] >= 4 ? +m[1] : +m[1] - 1;
  return { folders: [v, `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`, MONTHS[+m[2] - 1]], name: `${m[3]}-${m[2]}-${m[1]}_${inv}` };
}

/** Writes the file. The same file again is left alone; a different one for the same bill gets " (2)" after its name. */
export async function storeBill(root: string, where: { folders: string[]; name: string }, ext: string, bytes: Uint8Array): Promise<{ file: string; added: boolean }> {
  const dir = path.join(root, ...where.folders);
  await mkdir(dir, { recursive: true });
  for (let n = 1; n < 100; n++) {
    const file = path.join(dir, where.name + (n > 1 ? ` (${n})` : "") + ext);
    try {
      await writeFile(file, bytes, { flag: "wx" }); // fails if it is there already
      return { file, added: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (Buffer.compare(await readFile(file), bytes) === 0) return { file, added: false };
    }
  }
  throw new Error("There are already 99 files for this bill.");
}
