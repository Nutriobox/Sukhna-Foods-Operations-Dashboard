import { PDFDocument, degrees } from "pdf-lib";
import { jpegOrientation } from "./billDrive";

/** A bill scan as a PDF: a photo becomes one A4 page (upright), page N of a scanned PDF becomes a PDF of its own. */
export async function scanPdf(bytes: Uint8Array, page?: number): Promise<Uint8Array> {
  const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50;
  if (isPdf && !page) return bytes;
  const out = await PDFDocument.create();
  if (isPdf) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    out.addPage((await out.copyPages(src, [page! - 1]))[0]);
    return out.save();
  }
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8, png = bytes[0] === 0x89 && bytes[1] === 0x50;
  if (!jpg && !png) throw new Error("The scan is not a JPG, PNG or PDF.");
  const img = jpg ? await out.embedJpg(bytes) : await out.embedPng(bytes);
  const k = Math.min(1, 842 / Math.max(img.width, img.height)), w = img.width * k, h = img.height * k;
  const p = out.addPage([w, h]);
  p.drawImage(img, { x: 0, y: 0, width: w, height: h });
  const turn = jpg ? ({ 3: 180, 6: 90, 8: 270 } as Record<number, number>)[jpegOrientation(bytes)] : 0;
  if (turn) p.setRotation(degrees(turn));
  return out.save();
}
