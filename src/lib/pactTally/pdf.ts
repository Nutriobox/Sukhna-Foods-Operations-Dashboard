/** Text widths and the PDF file for paper.ts (pdf-lib, already used by this dashboard). Helvetica has the same widths as Arial. */
import { PDFDocument, rgb, StandardFonts, type PDFFont } from "pdf-lib";
import { ART, LOGO_FILE, PAGE, type Font, type Measure, type Sheet } from "./paper";
import { SHAPES } from "./paperArt";
const PT = 72 / 2.54, col = (h = "#000000") => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
/** Letters the PDF's standard font does not have are replaced, never dropped silently in the middle of a word. */
const safe = (f: PDFFont, s: string) => { try { f.encodeText(s); return s; } catch { return [...s].map((c) => { try { f.encodeText(c); return c; } catch { return "?"; } }).join(""); } };
export async function book() {
  const doc = await PDFDocument.create(), F: Record<Font, PDFFont> = { R: await doc.embedFont(StandardFonts.Helvetica), B: await doc.embedFont(StandardFonts.HelveticaBold) };
  const measure: Measure = (s, f, z) => F[f].widthOfTextAtSize(safe(F[f], s), z) / PT;
  const save = async (sheets: Sheet[], title: string) => {
    doc.setTitle(title); const pic = sheets.some((s) => s.some((m) => m.k === "i")) ? await doc.embedJpg(await fetch(LOGO_FILE).then((x) => { if (!x.ok) throw new Error("logo"); return x.arrayBuffer(); })) : null;
    for (const s of sheets) {
      const g = doc.addPage([PAGE.w * PT, PAGE.h * PT]), Y = (y: number) => (PAGE.h - y) * PT;
      for (const m of s) {
        if (m.k === "l") g.drawLine({ start: { x: m.x1 * PT, y: Y(m.y1) }, end: { x: m.x2 * PT, y: Y(m.y2) }, thickness: 0.72, color: col(m.c) });
        else if (m.k === "i") g.drawImage(pic!, { x: m.x * PT, y: Y(m.y + m.h), width: m.w * PT, height: m.h * PT });
        else if (m.k === "b") g.drawRectangle({ x: m.x * PT, y: Y(m.y + m.h), width: m.w * PT, height: m.h * PT, color: col(m.c) });
        else if (m.k === "p") for (const d of SHAPES[m.art]) g.drawSvgPath(d, { x: m.x * PT, y: Y(m.y), scale: ART * PT, color: col(m.c), borderWidth: 0 });
        else { const t = safe(F[m.f], m.s), w = F[m.f].widthOfTextAtSize(t, m.z); g.drawText(t, { x: m.x * PT - (m.a === "r" ? w : m.a === "c" ? w / 2 : 0), y: Y(m.y), size: m.z, font: F[m.f], color: col(m.c) }); }
      }
    }
    return doc.save();
  };
  return { measure, save };
}
