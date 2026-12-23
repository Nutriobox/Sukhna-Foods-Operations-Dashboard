/**
 * Server-only. The vision model shrinks a tall phone photo until small print is unreadable and then
 * guesses it. These helpers cut the photo into overlapping zoomed-in sections to send with the page.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mupdfP: Promise<any> | null = null;
const mupdf = () => (mupdfP ||= import("mupdf"));

export type ScanImage = { b64: string; mt: string };
/** Degrees to turn a photo clockwise so the page is upright. */
export type Turn = 0 | 90 | 180 | 270;

const OVERLAP = 0.04;

/**
 * Whole page first, then rows x cols sections per grid (swapped for a wide page). rotate turns a sideways
 * scan upright, in degrees. Falls back to the original image alone.
 */
export async function scanSections(b64: string, mt: string, grids: Array<[number, number]>, rotate: Turn = 0): Promise<ScanImage[][]> {
  const original: ScanImage = { b64, mt };
  try {
    const m = await mupdf();
    const buf = Buffer.from(b64, "base64");
    const img = new m.Image(buf);
    const longPx = Math.max(img.getWidth(), img.getHeight());
    img.destroy();
    if (longPx < 1400 && !rotate) return grids.map(() => [original]);

    // Opening it as a document applies the phone's EXIF rotation.
    const doc = m.Document.openDocument(buf, mt);
    const page = doc.loadPage(0);
    const [px0, py0, px1, py1] = m.Rect.transform(page.getBounds(), m.Matrix.rotate(rotate));
    const pw = px1 - px0, ph = py1 - py0;
    // Small scans are enlarged up to 2x so the model keeps their small print.
    const full = Math.min(Math.max(longPx, Math.min(longPx * 2, 3200)), 4600) / Math.max(pw, ph);

    const cropped = grids.some((g) => g[0] * g[1] > 0);
    // Decoding a phone photo takes about a second, so the page is drawn once and the sections are copied out of it.
    const draw = (scale: number) => {
      const matrix = m.Matrix.concat(m.Matrix.rotate(rotate), [scale, 0, 0, scale, -px0 * scale, -py0 * scale]);
      const pm = new m.Pixmap(m.ColorSpace.DeviceRGB, [0, 0, Math.ceil(pw * scale), Math.ceil(ph * scale)], false);
      pm.clear(255);
      const dev = new m.DrawDevice(m.Matrix.identity, pm);
      page.run(dev, matrix);
      dev.close();
      dev.destroy();
      return pm;
    };
    const jpeg = (pm: { asJPEG: (q: number) => Uint8Array; destroy: () => void }): ScanImage => {
      const out = Buffer.from(pm.asJPEG(80)).toString("base64");
      pm.destroy();
      return { b64: out, mt: "image/jpeg" };
    };
    const big = cropped ? draw(full) : null;
    const render = (x0: number, y0: number, x1: number, y1: number): ScanImage => {
      const W = big.getWidth(), H = big.getHeight();
      const l = Math.floor(x0 * W), t = Math.floor(y0 * H), w = Math.min(W, Math.ceil(x1 * W)) - l, h = Math.min(H, Math.ceil(y1 * H)) - t;
      const part = new m.Pixmap(m.ColorSpace.DeviceRGB, [0, 0, w, h], false);
      const from: Uint8ClampedArray = big.getPixels(), to: Uint8ClampedArray = part.getPixels();
      const fs = big.getStride(), ts = part.getStride();
      for (let y = 0; y < h; y++) to.set(from.subarray((t + y) * fs + l * 3, (t + y) * fs + (l + w) * 3), y * ts);
      return jpeg(part);
    };

    const whole = jpeg(draw(Math.min(full, 2000 / Math.max(pw, ph))));
    const sets = grids.map((g) => {
      const [rows, cols] = pw > ph ? [g[1], g[0]] : g;
      const set = [whole];
      const padX = cols > 1 ? OVERLAP : 0, padY = rows > 1 ? OVERLAP : 0;
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++)
          set.push(render(Math.max(0, c / cols - padX), Math.max(0, r / rows - padY), Math.min(1, (c + 1) / cols + padX), Math.min(1, (r + 1) / rows + padY)));
      return set;
    });
    big?.destroy();
    page.destroy();
    doc.destroy();
    return sets;
  } catch (e) {
    console.warn("scanSections: sending the original image only:", String(e).slice(0, 200));
    return grids.map(() => [original]);
  }
}

/**
 * One page (from 1) of a scanned PDF as a JPEG, because the vision model only accepts images. digital: the page is the
 * supplier's computer-made PDF (typed text, no picture, nothing added on top), so no ink stamp can be on it.
 */
export async function pdfPageImage(b64: string, page: number): Promise<ScanImage & { pages: number; page: number; digital: boolean }> {
  const m = await mupdf();
  const doc = m.Document.openDocument(Buffer.from(b64, "base64"), "application/pdf");
  const pages: number = doc.countPages();
  const n = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const pg = doc.loadPage(n - 1);
  let digital = false;
  try {
    let pictures = pg.getAnnotations().length;
    const st = pg.toStructuredText("preserve-images");
    st.walk({ onImageBlock: () => { pictures++; } });
    digital = !pictures && st.asText().replace(/\s/g, "").length > 200;
    st.destroy();
  } catch { /* treated as a scan */ }
  const [x0, y0, x1, y1] = pg.getBounds();
  const scale = 3200 / Math.max(x1 - x0, y1 - y0);
  const pm = pg.toPixmap([scale, 0, 0, scale, 0, 0], m.ColorSpace.DeviceRGB, false);
  const out = Buffer.from(pm.asJPEG(88)).toString("base64");
  pm.destroy();
  pg.destroy();
  doc.destroy();
  return { b64: out, mt: "image/jpeg", pages, page: n, digital };
}

/** One page (from 1) of a PDF as a PDF of its own. A PDF with a single page is returned as it is. */
export async function pdfOnePage(bytes: Uint8Array, page: number): Promise<Uint8Array> {
  const m = await mupdf();
  const doc = m.Document.openDocument(bytes, "application/pdf");
  const out = new m.PDFDocument();
  try {
    const pages: number = doc.countPages();
    if (pages < 2) return bytes;
    out.graftPage(0, doc, Math.min(Math.max(1, page), pages) - 1);
    return Buffer.from(out.saveToBuffer("compress").asUint8Array());
  } finally { out.destroy(); doc.destroy(); }
}

// Phone photos are often taken sideways, and sideways digits are misread one by one. Asked first, on the small page.
export const TOP_PROMPT =
  "Look at this photo of a printed bill. Which edge of the IMAGE does the TOP of the printed page (letterhead, first line of text) point to? " +
  'Return ONLY JSON {"top":"up"|"right"|"down"|"left"}.';
const TURN: Record<string, Turn> = { up: 0, right: 270, down: 180, left: 90 };
/** The model's answer to TOP_PROMPT; undefined when it gave none. */
export const turnOf = (answer: unknown): Turn | undefined => TURN[(String(answer || "").match(/"top"\s*:\s*"(\w+)"/) || [])[1]];

export const SECTIONS_NOTE =
  "\n\nWhen several images are given, the first is the whole page and the others are zoomed-in, overlapping sections of the SAME page. " +
  "Read small text from the zoomed sections, and do not repeat an item that appears in two sections. ";

export { gstinValid } from "./buyer";
