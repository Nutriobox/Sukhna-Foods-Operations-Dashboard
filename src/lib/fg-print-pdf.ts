/**
 * FG print files as PDF (owner 2026-12-11 "Preview ... as PDFs on the dashboard, so I can check the
 * layout without a printer"). Drawn from the same layouts the print program prints
 * (src/lib/fg-print.ts stickerLayout / slipLines), so preview and print match.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import QRCode from "qrcode";
import { SLIP_COLS, slipLines, stickerLayout, type PrintSettings, type Values } from "./fg-print";

const MM = 72 / 25.4;
const ascii = (s: string) => String(s ?? "").replace(/[^\x20-\x7e]/g, "?");

function drawQr(page: PDFPage, value: string, xMm: number, topMm: number, sizeMm: number, pageHmm: number) {
  const qr = QRCode.create(value || " ", { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const cell = (sizeMm * MM) / n;
  const x0 = xMm * MM, yTop = (pageHmm - topMm) * MM;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) page.drawRectangle({ x: x0 + c * cell, y: yTop - (r + 1) * cell, width: cell + 0.05, height: cell + 0.05, color: rgb(0, 0, 0) });
    }
  }
}

/** `count` identical sticker pages. guide = draw the label edge and a note (preview only). */
export async function stickerPdf(v: Values, s: PrintSettings, count: number, guide: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Stickers ${v.batch_no} x ${count}`);
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = s.sticker_w_mm, H = s.sticker_h_mm;
  const items = stickerLayout(v, s);
  const n = Math.max(1, Math.min(count, 5000));
  for (let i = 0; i < n; i++) {
    const page = doc.addPage([W * MM, H * MM]);
    if (guide) {
      page.drawRectangle({ x: 1.5 * MM, y: 1.5 * MM, width: (W - 3) * MM, height: (H - 3) * MM, borderColor: rgb(0.2, 0.62, 0.25), borderWidth: 2, opacity: 0, borderOpacity: 0.5 });
      page.drawText("Pre-printed sticker stock (logo, ingredients, address) is not drawn here", { x: 5 * MM, y: (H - 8) * MM, size: 6, font: reg, color: rgb(0.45, 0.45, 0.45) });
      page.drawText(`Preview - sticker ${i + 1} of ${n}`, { x: 5 * MM, y: 5 * MM, size: 6, font: reg, color: rgb(0.45, 0.45, 0.45) });
    }
    for (const it of items) {
      if (it.kind === "text") page.drawText(ascii(it.text), { x: it.x * MM, y: (H - it.y) * MM, size: it.pt, font: it.bold ? bold : reg, color: rgb(0, 0, 0) });
      else drawQr(page, it.value, it.x, it.y, it.size, H);
    }
  }
  return doc.save();
}

/** The 80 mm receipt slip, one page as long as the slip. */
export async function slipPdf(v: Values, guide: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Slip ${v.fgrn}`);
  const mono: PDFFont = await doc.embedFont(StandardFonts.Courier);
  const monoB: PDFFont = await doc.embedFont(StandardFonts.CourierBold);
  const lines = slipLines(v);
  const W = 80, margin = 4, cw = (W - 2 * margin) / SLIP_COLS;          // mm a character
  const pt = cw * MM / 0.6;                                                 // Courier is 0.6 em wide
  const lh = 3.7;
  const qrMm = 24;                                                          // Slip ID QR code (owner 1 Jan 2027): 29 modules x 6 dots at 8 dots/mm
  const H = margin * 2 + 6 + lines.reduce((h, l) => h + (l.qr ? qrMm : l.big ? lh * 1.6 : lh), 0) + 8;
  const page = doc.addPage([W * MM, H * MM]);
  if (guide) page.drawRectangle({ x: 0.5, y: 0.5, width: W * MM - 1, height: H * MM - 1, borderColor: rgb(0.75, 0.75, 0.75), borderWidth: 0.8, opacity: 0 });
  let y = margin + 4;
  for (const l of lines) {
    if (l.qr && l.sign) {   // compact slip (owner 2 Jan 2027): QR code left, MIS / Production right
      drawQr(page, v.slip_id || "", margin + 2, y + 3, 18, H);
      for (const [dy, t] of [[7, "MIS"], [16, "Production"]] as [number, string][]) {
        page.drawLine({ start: { x: (margin + 30) * MM, y: (H - y - dy) * MM }, end: { x: (W - margin - 2) * MM, y: (H - y - dy) * MM }, thickness: 0.6, color: rgb(0, 0, 0) });
        const tw = mono.widthOfTextAtSize(t, pt) / MM;
        page.drawText(t, { x: (margin + 30 + (W - 2 * margin - 32 - tw) / 2) * MM, y: (H - y - dy - 3.5) * MM, size: pt, font: mono, color: rgb(0, 0, 0) });
      }
      y += qrMm; continue;
    }
    if (l.qr) { drawQr(page, v.slip_id || "", (W - 18) / 2, y + 3, 18, H); y += qrMm; continue; }
    const size = l.big ? pt * 1.5 : pt;
    const f = l.bold ? monoB : mono;
    const text = ascii(l.text);
    const w = f.widthOfTextAtSize(text, size) / MM;
    const x = l.center ? Math.max(margin, (W - w) / 2) : margin;
    y += l.big ? lh * 1.6 : lh;
    page.drawText(text, { x: x * MM, y: (H - y) * MM, size, font: f, color: rgb(0, 0, 0) });
  }
  return doc.save();
}
