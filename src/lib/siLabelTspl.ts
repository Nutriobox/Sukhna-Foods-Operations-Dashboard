// PACT's Stock Inward label PDF -> TSPL for the sticker printer, on the server (owner 2026-12-19: "it took only
// 40 sec; just print. FG makes the PDF and sends it to the other system, then prints"). The screens used to draw
// every sticker themselves (~2 s a row on the Landi C20DS, 56 stickers ~60 s); now the screen only hands over
// PACT's PDF and the Sukhna Print app prints the result, like FG stickers. Same layout as /pact-labels.js:
// each label is found on PACT's page (one or more across), fitted into the sticker roll's label, one TSPL
// BITMAP per row of stickers, 203 dpi. MuPDF (WebAssembly) draws the pages.
/* eslint-disable @typescript-eslint/no-explicit-any */

export type Sheet = { w: number; h: number; across: number; gap: number; pad: number; dx: number; dy: number };
const DOTS = 8;                       // printer dots per mm (203 dpi)
const PT_DOTS = (DOTS * 25.4) / 72;   // printer dots per PDF point
type Gray = { w: number; h: number; px: Uint8Array };

let mupdfP: Promise<any> | null = null;
const mupdf = () => (mupdfP ||= import("mupdf"));

function render(m: any, page: any, scale: number): Gray {
  const pm = page.toPixmap(m.Matrix.scale(scale, scale), m.ColorSpace.DeviceGray, false, true);
  const w = pm.getWidth(), h = pm.getHeight(), stride = pm.getStride(), src = pm.getPixels();
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) px.set(src.subarray(y * stride, y * stride + w), y * w);
  try { pm.destroy(); } catch { /* old mupdf */ }
  return { w, h, px };
}
const INK = 235;
function inkBox(g: Gray) {
  let x0 = g.w, y0 = g.h, x1 = -1, y1 = -1;
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (g.px[y * g.w + x] < INK) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}
function crop(g: Gray, x: number, y: number, w: number, h: number): Gray {
  x = Math.max(0, x); y = Math.max(0, y); w = Math.min(g.w - x, w); h = Math.min(g.h - y, h);
  const px = new Uint8Array(w * h);
  for (let r = 0; r < h; r++) px.set(g.px.subarray((y + r) * g.w + x, (y + r) * g.w + x + w), r * w);
  return { w, h, px };
}
/** Same cut as splitPageIntoLabels in /pact-labels.js: blank column strips between labels across the page. */
function splitLabels(g: Gray): Gray[] {
  const b = inkBox(g); if (!b) return [];
  const colInk = new Uint32Array(g.w);
  for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) if (g.px[y * g.w + x] < INK) colInk[x]++;
  const quiet = Math.max(2, Math.round((b.y1 - b.y0 + 1) * 0.012)), minStrip = Math.max(6, Math.round((b.x1 - b.x0 + 1) * 0.025));
  let parts: [number, number][] = [], start = b.x0, run = 0;
  for (let x = b.x0; x <= b.x1 + 1; x++) {
    const blank = x <= b.x1 && colInk[x] <= quiet;
    if (blank) { run++; continue; }
    if (run >= minStrip && x <= b.x1) { parts.push([start, x - run - 1]); start = x; }
    run = 0;
  }
  parts.push([start, b.x1]);
  const widths = parts.map((p) => p[1] - p[0] + 1), widest = Math.max(...widths);
  if (parts.length > 1 && widths.some((w) => w < widest * 0.6)) parts = [[b.x0, b.x1]];
  const pad = 4, out: Gray[] = [];
  for (const [a, e] of parts) {
    let t = -1, btm = -1;
    for (let y = b.y0; y <= b.y1 && t < 0; y++) for (let x = a; x <= e; x++) if (g.px[y * g.w + x] < INK) { t = y; break; }
    for (let y = b.y1; y >= b.y0 && btm < 0; y--) for (let x = a; x <= e; x++) if (g.px[y * g.w + x] < INK) { btm = y; break; }
    if (t < 0) continue;
    out.push(crop(g, a - pad, t - pad, e - a + 1 + 2 * pad, btm - t + 1 + 2 * pad));
  }
  return out;
}
/** Area-average resize (or nearest when enlarging) of a grey picture. */
function resize(g: Gray, w: number, h: number): Gray {
  const px = new Uint8Array(w * h), fx = g.w / w, fy = g.h / h;
  if (fx <= 1 || fy <= 1) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = g.px[Math.min(g.h - 1, Math.floor(y * fy)) * g.w + Math.min(g.w - 1, Math.floor(x * fx))];
    return { w, h, px };
  }
  for (let y = 0; y < h; y++) {
    const sy0 = Math.floor(y * fy), sy1 = Math.max(sy0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < w; x++) {
      const sx0 = Math.floor(x * fx), sx1 = Math.max(sx0 + 1, Math.floor((x + 1) * fx));
      let sum = 0, n = 0;
      for (let yy = sy0; yy < sy1 && yy < g.h; yy++) for (let xx = sx0; xx < sx1 && xx < g.w; xx++) { sum += g.px[yy * g.w + xx]; n++; }
      px[y * w + x] = n ? sum / n : 255;
    }
  }
  return { w, h, px };
}
function rowTspl(labels: Gray[], s: Sheet): Uint8Array {
  const pageW = s.across * s.w + (s.across - 1) * s.gap;
  const W = Math.ceil((pageW * DOTS) / 8) * 8, H = Math.round(s.h * DOTS), wb = W / 8;
  const canvas = new Uint8Array(W * H).fill(255);
  labels.forEach((lab, i) => {
    const bx = (i * (s.w + s.gap) + s.pad + s.dx) * DOTS, by = (s.pad + s.dy) * DOTS, bw = (s.w - 2 * s.pad) * DOTS, bh = (s.h - 2 * s.pad) * DOTS;
    const k = Math.min(bw / lab.w, bh / lab.h), dw = Math.max(1, Math.round(lab.w * k)), dh = Math.max(1, Math.round(lab.h * k));
    const r = resize(lab, dw, dh), ox = Math.round(bx + (bw - dw) / 2), oy = Math.round(by + (bh - dh) / 2);
    for (let y = 0; y < dh; y++) { const ty = oy + y; if (ty < 0 || ty >= H) continue;
      for (let x = 0; x < dw; x++) { const tx = ox + x; if (tx >= 0 && tx < W) canvas[ty * W + tx] = r.px[y * dw + x]; } }
  });
  const bits = new Uint8Array(wb * H);   // TSPL: bit 1 = white, 0 = black dot
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (canvas[y * W + x] >= 150) bits[y * wb + (x >> 3)] |= 0x80 >> (x & 7);
  const enc = (t: string) => Uint8Array.from(t, (c) => c.charCodeAt(0) & 255);
  const head = enc(`SIZE ${pageW} mm,${s.h} mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 1\r\nREFERENCE 0,0\r\nCLS\r\nBITMAP 0,0,${wb},${H},0,`), tail = enc("\r\nPRINT 1,1\r\n");
  const out = new Uint8Array(head.length + bits.length + tail.length); out.set(head, 0); out.set(bits, head.length); out.set(tail, head.length + bits.length);
  return out;
}

/** PACT label PDF -> printer jobs, yielded as they are made (owner 2026-12-19: Ananda Dairy STI-26-27/2900 has
 *  558 stickers): the first job is 2 rows, so the printer starts within seconds while the rest are still being
 *  made; then up to 60 rows (~2.5 MB) a job. Pages are drawn one by one, never all at once. */
export async function* pdfToTsplJobs(pdf: Uint8Array, s: Sheet): AsyncGenerator<{ rows: number; labels: number; bytes: Uint8Array }> {
  const m = await mupdf();
  const doc = m.Document.openDocument(pdf, "application/pdf");
  const n = doc.countPages();
  let box: { x: number; y: number; w: number; h: number } | null = null;
  for (let i = 0; i < Math.min(n, 3) && !box; i++) {
    const g = render(m, doc.loadPage(i), 2), b = inkBox(g);
    if (b) box = { x: b.x0 / 2, y: b.y0 / 2, w: (b.x1 - b.x0) / 2, h: (b.y1 - b.y0) / 2 };
  }
  if (!box) return;
  box = { x: Math.max(0, box.x - 3), y: Math.max(0, box.y - 3), w: box.w + 6, h: box.h + 6 };
  const scale = PT_DOTS * 2;   // twice the printer's dots: sharp after the fit, still quick
  let pending: Gray[] = [], rows: Uint8Array[] = [], size = 0, labels = 0, first = true;
  const cut = () => { const all = new Uint8Array(size); let o = 0; for (const r of rows) { all.set(r, o); o += r.length; } const job = { rows: rows.length, labels, bytes: all }; rows = []; size = 0; labels = 0; first = false; return job; };
  for (let i = 0; i < n; i++) {
    const g = render(m, doc.loadPage(i), scale);
    pending.push(...splitLabels(crop(g, Math.floor(box.x * scale), Math.floor(box.y * scale), Math.ceil(box.w * scale), Math.ceil(box.h * scale))));
    while (pending.length >= s.across) {
      const row = rowTspl(pending.splice(0, s.across), s);
      if (size + row.length > 2600000) yield cut();
      rows.push(row); size += row.length; labels += s.across;
      if ((first && rows.length >= 2) || rows.length >= 60) yield cut();
    }
  }
  if (pending.length) { const row = rowTspl(pending, s); rows.push(row); size += row.length; labels += pending.length; }
  if (rows.length) yield cut();
}

/** PACT label PDF -> { labels, rows, jobs }: jobs are TSPL byte blocks of at most ~2.6 MB (several rows each). */
export async function pdfToTspl(pdf: Uint8Array, s: Sheet): Promise<{ labels: number; rows: number; jobs: { rows: number; bytes: Uint8Array }[] }> {
  const m = await mupdf();
  const doc = m.Document.openDocument(pdf, "application/pdf");
  const n = doc.countPages();
  // printed area found on the first pages (all pages share PACT's layout), in PDF points
  let box: { x: number; y: number; w: number; h: number } | null = null;
  for (let i = 0; i < Math.min(n, 3) && !box; i++) {
    const g = render(m, doc.loadPage(i), 2), b = inkBox(g);
    if (b) box = { x: b.x0 / 2, y: b.y0 / 2, w: (b.x1 - b.x0) / 2, h: (b.y1 - b.y0) / 2 };
  }
  if (!box) return { labels: 0, rows: 0, jobs: [] };
  box = { x: Math.max(0, box.x - 3), y: Math.max(0, box.y - 3), w: box.w + 6, h: box.h + 6 };
  const scale = PT_DOTS * 2;   // twice the printer's dots: sharp after the fit, still quick
  const labels: Gray[] = [];
  for (let i = 0; i < n; i++) {
    const g = render(m, doc.loadPage(i), scale);
    labels.push(...splitLabels(crop(g, Math.floor(box.x * scale), Math.floor(box.y * scale), Math.ceil(box.w * scale), Math.ceil(box.h * scale))));
  }
  const rowBytes: Uint8Array[] = [];
  for (let i = 0; i < labels.length; i += s.across) rowBytes.push(rowTspl(labels.slice(i, i + s.across), s));
  const jobs: { rows: number; bytes: Uint8Array }[] = [];
  let cur: Uint8Array[] = [], size = 0;
  const push = () => { if (!cur.length) return; const all = new Uint8Array(size); let o = 0; for (const c of cur) { all.set(c, o); o += c.length; } jobs.push({ rows: cur.length, bytes: all }); cur = []; size = 0; };
  for (const r of rowBytes) { if (size + r.length > 2600000) push(); cur.push(r); size += r.length; }
  push();
  return { labels: labels.length, rows: rowBytes.length, jobs };
}
