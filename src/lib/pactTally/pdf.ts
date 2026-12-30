/** Text widths and the PDF file for taxInvoice.ts (pdf-lib, already used by this dashboard). Helvetica has the same widths as Arial. */
import { PDFDocument, rgb, StandardFonts, type PDFFont } from "pdf-lib";
import { PAGE, type Font, type Measure, type Sheet } from "./taxInvoice";
const PT = 72 / 2.54;
/** Letters the PDF's standard font does not have are replaced, never dropped silently in the middle of a word. */
const safe = (f: PDFFont, s: string) => { try { f.encodeText(s); return s; } catch { return [...s].map((c) => { try { f.encodeText(c); return c; } catch { return "?"; } }).join(""); } };
export async function book() {
  const doc = await PDFDocument.create(), F: Record<Font, PDFFont> = { R: await doc.embedFont(StandardFonts.Helvetica), B: await doc.embedFont(StandardFonts.HelveticaBold), I: await doc.embedFont(StandardFonts.HelveticaOblique), BI: await doc.embedFont(StandardFonts.HelveticaBoldOblique) };
  const measure: Measure = (s, f, z) => F[f].widthOfTextAtSize(safe(F[f], s), z) / PT;
  const save = async (sheets: Sheet[], title: string) => {
    doc.setTitle(title);
    for (const s of sheets) {
      const g = doc.addPage([PAGE.w * PT, PAGE.h * PT]), Y = (y: number) => (PAGE.h - y) * PT;
      for (const m of s) {
        if (m.k === "l") g.drawLine({ start: { x: m.x1 * PT, y: Y(m.y1) }, end: { x: m.x2 * PT, y: Y(m.y2) }, thickness: 0.6, color: rgb(0, 0, 0) });
        else if (m.k === "t") { const t = safe(F[m.f], m.s), w = F[m.f].widthOfTextAtSize(t, m.z); g.drawText(t, { x: m.x * PT - (m.a === "r" ? w : m.a === "c" ? w / 2 : 0), y: Y(m.y), size: m.z, font: F[m.f] }); }
        else g.drawSvgPath(RUPEE, { x: m.x * PT, y: Y(m.y) + m.z * 0.72, scale: m.z / 100, borderColor: rgb(0, 0, 0), borderWidth: 11 });
      }
    }
    return doc.save();
  };
  return { measure, save };
}
/** The rupee sign, 58 x 72 units. */
export const RUPEE = "M4 6 H56 M4 24 H56 M4 6 H18 C46 6 46 42 18 42 H6 L42 72";
