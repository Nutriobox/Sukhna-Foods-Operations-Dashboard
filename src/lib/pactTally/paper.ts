/**
 * The approved PACT prints (owner, 31 Dec 2026) on A4 portrait. "Sales Invoice": measured on the photo of FSIV-AF/26-27/1392, in the pixels of that
 * picture after straightening it (X and Y turn them into centimetres). "Stock Outward to Outlet": without price (SOT-AF/26-27/5246) and with price
 * (SOT-AF/26-27/5250), read from the owner's two original PDFs, in their own points. One layout makes the page on screen (SVG), the print and the PDF. Pure, tested in tests/pact-tally-paper.test.mjs.
 * Only real values are drawn. What PACT does not send stays empty: a missing price is never printed as 0.
 */
export type Font = "R" | "B";
export type Art = "logoBlack" | "logoOrange" | "company" | "sales" | "stockCompany" | "stockTitle";   // drawn from paperArt.ts
export type Mark = { k: "t"; x: number; y: number; s: string; f: Font; z: number; a: "l" | "r" | "c"; c?: string } | { k: "l"; x1: number; y1: number; x2: number; y2: number; c?: string } | { k: "b"; x: number; y: number; w: number; h: number; c: string } | { k: "p"; x: number; y: number; art: Art; c: string } | { k: "i"; x: number; y: number; w: number; h: number };   // i = the logo picture of the Stock Outward prints (LOGO_FILE)
export type Sheet = Mark[];
export type Measure = (s: string, f: Font, z: number) => number;   // width in cm
export const PAGE = { w: 21, h: 29.7 };
/** Shapes of paperArt.ts are in 1/100 cm. */
export const ART = 0.01;
export const LOGO_FILE = "/pact-print/sukhna-logo.jpg";

/** Fixed text of the approved prints. */
export const SELLER = { name: "Allsure Services Pvt. Ltd.", addr: "Plot A-181, Sector 63, Gautam Buddha Nagar, Noida -201301, Uttar Pradesh", phone: "Ph No:9555958959, Email Id: purchase@sukhnafoods.com", web: "www.sukhnafoods.com", gstin: "GST No: 09AANCA9064A1ZL" };
const W = 1400, S = 19.4 / W, L = 0.8, T0 = 0.8, X = (n: number) => L + n * S;

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const inr = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const dmy = (d: string) => (/^\d{4}-\d{2}-\d{2}/.test(d || "") ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
const q3 = (n: number | null) => (n === null ? "" : n.toLocaleString("en-IN", { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"], TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function whole(n: number): string {
  if (n < 20) return ONES[n]; if (n < 100) return (TENS[Math.floor(n / 10)] + " " + ONES[n % 10]).trim();
  for (const [v, w] of [[1e7, "Crore"], [1e5, "Lakh"], [1e3, "Thousand"], [100, "Hundred"]] as [number, string][]) if (n >= v) return `${whole(Math.floor(n / v))} ${w} ${whole(n % v)}`.trim();
  return "";
}
export function inWords(n: number): string { const p = Math.round(Math.abs(n) * 100), a = Math.floor(p / 100), b = p % 100; return `Rupees ${a ? whole(a) : b ? "" : "Zero"}${b ? `${a ? " and " : ""}${whole(b)} Paise` : ""} Only`; }
/** Lines that fit. A word that is too long alone is cut, so nothing runs into the next column. */
export function wrap(s: string, w: number, f: Font, z: number, m: Measure, hyphen = false): string[] {
  const out: string[] = []; let line = "";
  for (let x of s.split(/\s+/).filter(Boolean)) {
    if (line && m(line + " " + x, f, z) <= w) { line += " " + x; continue; }
    if (line && hyphen) for (let n = x.lastIndexOf("-", x.length - 2); n > 0; n = x.lastIndexOf("-", n - 1)) if (m(line + " " + x.slice(0, n + 1), f, z) <= w) { line += " " + x.slice(0, n + 1); x = x.slice(n + 1); break; }
    if (line) out.push(line);
    while (m(x, f, z) > w && x.length > 1) { let n = x.length - 1; while (n > 1 && m(x.slice(0, n), f, z) > w) n--; const dash = x.slice(0, n).lastIndexOf("-"); if (dash > 2) n = dash + 1; out.push(x.slice(0, n)); x = x.slice(n); } line = x;
  }
  if (line) out.push(line); return out;
}
/** Pen for one document. y is in centimetres here; Y scales the picture's rows. */
function pen(m: Measure) {
  let p: Sheet = []; const pages: Sheet[] = [];
  const T = (x: number, y: number, s: string, f: Font = "R", z = 8.5, a: "l" | "r" | "c" = "l", c?: string) => { if (s) p.push({ k: "t", x, y, s, f, z, a, ...(c ? { c } : {}) }); };
  /** Smaller letters when the value is wider than its column. */
  const N = (x: number, y: number, s: string, w: number, a: "l" | "r" | "c" = "r", f: Font = "R", z = 8.5) => { while (z > 4.5 && m(s, f, z) > w) z -= 0.25; T(x, y, s, f, z, a); };
  const H = (y: number, a = L, b = X(W)) => p.push({ k: "l", x1: a, y1: y, x2: b, y2: y }), V = (x: number, a: number, b: number) => p.push({ k: "l", x1: x, y1: a, x2: x, y2: b });
  const box = (x: number, y: number, w: number, h: number, c: string) => p.push({ k: "b", x, y, w, h, c }), art = (x: number, y: number, a: Art, c = "#000000") => p.push({ k: "p", x, y, art: a, c });
  const logo = (y: number) => { box(X(6), y - 0.18, 268 * S, 2.68, "#f0efef"); art(X(20), y, "logoBlack", "#17130f"); art(X(20), y, "logoOrange", "#d98324"); T(X(20), y + 2.2, "A unit of Allsure Services Pvt. Ltd.", "B", 5.85); };
  return { T, N, H, V, box, art, logo, turn: () => { pages.push(p); p = []; }, pages, get n() { return pages.length; }, back: (k: number, f: () => void) => { const keep = p; p = pages[k]; f(); p = keep; } };
}

// ---- Sales Invoice ---------------------------------------------------------------------------------------
export type SalesLine = { name: string; batch: string; hsn: string; unit: string; qty: number; amount: number; tax: number };
export type SalesDoc = { number: string; date: string; due: string; location: string; so: string; po: string; party: { name: string; addr: string[]; gstin: string; phone: string }; lines: SalesLine[]; remarks: string; cgst: number; sgst: number; igst: number; freight: number | null; roundOff: number; total: number | null; /** licence and bank lines, kept in the database because the code is public */ foot: string[] };
export function salesPaper(d: SalesDoc, m: Measure): Sheet[] {
  const P = pen(m), { T, N, H, V } = P, K = 26.9 / 2000, Y = (n: number) => T0 + n * K, C = [0, 54, 566, 673, 778, 853, 940, 1062, 1139, 1263, W].map(X), MID = X(681), LAST = 1960, FOOTER = 1480;
  const head = () => {
    P.logo(Y(28)); P.art(X(460), Y(56), "company"); T(X(1385), Y(27), "ORIGINAL", "R", 8.5, "r"); T(X(781), Y(110), SELLER.addr, "R", 8.5, "c"); T(X(829), Y(152), SELLER.phone, "R", 8.5, "c"); T(X(779), Y(192), SELLER.gstin, "R", 8.5, "c"); P.art(X(640), Y(240), "sales"); H(Y(247));
    const f = (x: number, c: number, y: number, a: string, b: string, w: number) => { T(X(x), Y(y), a); T(X(c), Y(y), ":"); N(X(c + 17), Y(y), b, w * S, "l"); };
    f(9, 273, 273, "Invoice No.", d.number, 380); f(9, 273, 306, "Invoice Date", dmy(d.date), 380); f(9, 273, 339, "Due Date", dmy(d.due), 380);
    f(690, 904, 275, "Location", d.location, 470); f(690, 904, 309, "Sale Order No", d.so, 470); f(690, 904, 343, "Purchase Order No", d.po, 470);
    H(Y(355)); T(X(9), Y(379), "Details of Receiver (Billed to) :", "B"); T(X(690), Y(379), "Shipping Details :", "B"); H(Y(392));
    for (const x of [9, 690]) {   // PACT sends one party for both sides, as on the print
      let y = 417, z = 8.5; const name = wrap(d.party.name, 660 * S, "B", 8.5, m).slice(0, 2); for (const s of name) { T(X(x), Y(y), s, "B"); y += 26; } y += 4;
      let a = d.party.addr.flatMap((s) => wrap(s, 655 * S, "R", z, m)); const room = Math.floor((575 - y) / 26) + 1; if (a.length > room) { z = 7; a = d.party.addr.flatMap((s) => wrap(s, 655 * S, "R", z, m)); }
      const step = Math.min(26, (578 - y) / Math.max(1, a.length - 1)); for (const s of a) { T(X(x), Y(y), s, "R", z); y += step; }
      T(X(x), Y(604), "GST No :"); T(X(x + 108), Y(604), d.party.gstin); T(X(x), Y(637), "Phone :"); T(X(x + 108), Y(637), d.party.phone);
    }
    V(MID, Y(247), Y(655)); H(Y(655));
    const c = (k: number, y: number, s: string) => T((C[k] + C[k + 1]) / 2, Y(y), s, "R", 8.2, "c");
    c(0, 686, "S.N"); c(0, 712, "o"); c(1, 697, "Name of Product / Service"); c(2, 703, "HSN"); c(3, 703, "UOM"); c(4, 703, "Qty"); c(5, 703, "Rate"); c(6, 692, "Taxable"); c(6, 717, "Value"); T((C[7] + C[9]) / 2, Y(679), "GST", "R", 8.2, "c"); H(Y(688), C[7], C[9]); N((C[7] + C[8]) / 2, Y(714), "Tax(%)", 70 * S, "c", "R", 8.2); c(8, 714, "Amount"); c(9, 704, "Net Amount"); H(Y(746));
  };
  const frame = (end: number) => { C.forEach((x, k) => k && k < 10 && V(x, k === 8 ? Y(688) : Y(655), Y(end))); };
  const close = (end: number) => { H(Y(0)); V(L, Y(0), Y(end)); V(X(W), Y(0), Y(end)); H(Y(end)); T(X(715), Y(end) + 0.62, "Thank you for your Business!", "R", 8.5, "c"); };
  head(); let y = 769;
  d.lines.forEach((l, k) => {
    const n = [...wrap(l.name.toUpperCase(), 490 * S, "R", 7.2, m), ...(l.batch ? wrap(l.batch, 490 * S, "R", 7.2, m) : [])], h = n.length * 23 + 5;
    if (y + h > LAST || (k === d.lines.length - 1 && y + h > FOOTER && y > 769)) {   // the last row stays with the totals
      frame(LAST + 40); close(LAST + 40); P.turn(); head(); y = 769; }
    n.forEach((s, i) => T(X(63), Y(y + i * 23), s, "R", 7.2)); const v = Y(y + (n.length - 1) * 11.5), right = (c: number, s: string) => N(C[c] - 0.06, v, s, C[c] - C[c - 1] - 0.12, "r", "R", 7.8);
    N((C[0] + C[1]) / 2, v, String(k + 1), 46 * S, "c", "R", 7.8); N((C[2] + C[3]) / 2, v, /\d/.test(l.hsn) ? l.hsn : "-", 100 * S, "c", "R", 7.8); N(C[3] + 0.09, v, l.unit, 98 * S, "l", "R", 7.8); right(5, l.qty.toLocaleString("en-IN"));
    if (l.amount) { right(6, inr(l.qty ? l.amount / l.qty : 0)); right(7, inr(l.amount)); right(8, String(Math.round((l.tax / l.amount) * 1000) / 10)); right(9, inr(l.tax)); right(10, inr(r2(l.amount + l.tax))); }
    y += h;
  });
  if (y > FOOTER) { frame(LAST + 40); close(LAST + 40); P.turn(); head(); }
  // totals, words, bank and signature: once, on the last page
  frame(FOOTER); H(Y(FOOTER)); const CX = X(941), VX = X(1218), taxable = r2(d.lines.reduce((s, l) => s + l.amount, 0)), priced = taxable > 0;
  T(X(7), Y(1502), "Remarks :"); wrap(d.remarks, 780 * S, "R", 8.5, m).slice(0, 2).forEach((s, k) => T(X(135), Y(1502 + k * 26), s)); H(Y(1543), L, CX); T(X(7), Y(1573), "Invoice Value (In Words):"); H(Y(1586), L, CX);
  if (priced && d.total !== null) wrap(inWords(d.total), 915 * S, "R", 8.5, m).slice(0, 4).forEach((s, k) => T(X(7), Y(1613 + k * 27), s));
  const rows: [string, string, Font?][] = [["Total Taxable Amt", priced ? inr(taxable) : ""], ...((d.igst ? [["IGST", inr(d.igst)], ["", ""]] : d.cgst || d.sgst ? [["CGST", inr(d.cgst)], ["SGST", inr(d.sgst)]] : [["", ""], ["", ""]]) as [string, string][]), ["Freight", d.freight === null ? "" : inr(d.freight)], ["Roff Amount", d.roundOff ? inr(d.roundOff) : ""], ["Total Amount", priced && d.total !== null ? inr(d.total) : "", "B"]];
  const at = [FOOTER, 1519, 1554, 1591, 1628, 1666, 1711]; rows.forEach(([a, b, f], k) => { const b0 = Y(at[k + 1] - 13); T(X(946), b0, a, f || "R"); T(X(1196), b0, ":"); N(X(1384), b0, b, 158 * S, "r", f || "R"); H(Y(at[k + 1]), k === 5 ? L : CX); }); V(VX, Y(FOOTER), Y(1711));
  V(CX, Y(FOOTER), Y(2000)); d.foot.slice(0, 8).forEach((s, k) => T(X(7), Y(1738 + k * 27.2), s)); T(X(991), Y(1740), "For,"); T(X(1054), Y(1740), SELLER.name); T(X(1168), Y(1971), "Authorised Signatory", "R", 8.5, "c");
  close(2000); P.turn();
  for (let k = 0; k < P.n; k++) P.back(k, () => T(X(W) - 0.1, Y(2000) + 0.62, `Page ${k + 1} of ${P.n}`, "R", 8.5, "r"));
  return P.pages;
}

// ---- Stock Outward to Outlet ------------------------------------------------------------------------------
export type StockFormat = "plain" | "price";
export type StockLine = { name: string; hsn: string; unit: string; qty: number; rate: number; amount: number; tax: number };
export type OutLine = { name: string; unit: string; req: number | null; out: number; pend: number | null };
export type OutDoc = { number: string; date: string; crate: string; tote: string; omr: string; issue: string; location: string; to: string; narration: string; warehouse: string; lines: StockLine[]; req: OutLine[] };
const PT = 2.54 / 72, BASE = 8.28, LABEL = 7.8, CELL = 6.96, X0 = 28.8, X1 = 550.1, TOP = 199.44, BODY = 595.4, FOOT_Y = 727.2;
/** PACT prints whole numbers without decimals and all others with two. */
export const pactNum = (n: number) => n.toLocaleString("en-IN", Number.isInteger(n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** The same pen in points of the original PDFs. */
function points(m: Measure) {
  let p: Sheet = []; const pages: Sheet[] = [], w = (s: string, f: Font, z: number) => m(s, f, z) / PT;
  const T = (x: number, y: number, s: string, z = BASE, f: Font = "R", a: "l" | "r" | "c" = "l", c?: string) => { if (s) p.push({ k: "t", x: x * PT, y: y * PT, s, f, z, a, ...(c ? { c } : {}) }); };
  const N = (x: number, y: number, s: string, max: number, z = CELL, a: "l" | "r" | "c" = "r", f: Font = "R") => { while (z > 4 && w(s, f, z) > max) z -= 0.2; T(x, y, s, z, f, a); };
  const L = (x1: number, y1: number, x2: number, y2: number, c?: string) => p.push({ k: "l", x1: x1 * PT, y1: y1 * PT, x2: x2 * PT, y2: y2 * PT, ...(c ? { c } : {}) });
  const cut = (s: string, max: number, z: number, hyphen = false) => wrap(s, max * PT, "R", z, m, hyphen);
  /** A text that must stay in its place: as many lines as fit, smaller letters when it is longer. */
  const block = (x: number, y: number, s: string, max: number, lines: number, step = 9.48) => { let z = BASE, n = cut(s, max, z, true); while (n.length > Math.floor((lines * step + 0.1) / (step * z / BASE)) && z > 4.5) { z -= 0.25; n = cut(s, max, z, true); } n.forEach((t, k) => T(x, y + (k * step * z) / BASE, t, z)); };
  return { T, N, L, cut, block, raw: (k: Mark) => p.push(k), turn: () => { pages.push(p); p = []; }, pages, onPage: (k: number, f: () => void) => { const keep = p; p = pages[k]; f(); p = keep; } };
}
type Points = ReturnType<typeof points>;
function stockHead(P: Points, d: OutDoc, dy: number, price: boolean, req: boolean) {
  const { T, N, L, raw } = P, y = (n: number) => n + dy, colon = (x: number, b: number) => T(x + 0.5, y(b), ":", BASE, "B");
  raw({ k: "i", x: 31 * PT, y: y(32.4) * PT, w: 102.2 * PT, h: 73.4 * PT }); raw({ k: "p", x: 194.04 * PT, y: y(48.24) * PT, art: "stockCompany", c: "#000000" }); raw({ k: "p", x: 203.28 * PT, y: y(107.52) * PT, art: "stockTitle", c: "#000000" });
  T(504.72, y(39), "ORIGINAL"); T(162.36, y(59.16), SELLER.addr); T(247.68, y(91.56), SELLER.gstin); if (price) { T(184.56, y(72.24), SELLER.phone + ","); T(234, y(81.72), "WebSite: " + SELLER.web); } else { T(174.48, y(72.24), SELLER.phone + ", Web Site:"); T(261, y(81.72), SELLER.web); }
  const left: [string, number, number, number, string][] = [["Order No.", 31.56, 122.4, 121.92, d.number], ["Order Date", 31.56, 135.36, 135.12, dmy(d.date)], ["Perforated Big Crate No", 31.56, 146.16, 146.8, d.crate], ["60L Tote Box no", 30.84, 157.68, 157.7, d.tote], ...(req ? [["Outlet ReqNo", 30.84, 170.64, 170.76, d.omr] as [string, number, number, number, string]] : [])];
  const right: [string, number, number, number, string][] = [["Outlet Issue Type", 290.76, 122.4, 122.64, d.issue], ["Location", 290.76, 135.36, 135.12, d.location], ["Location Transfer", 290.04, 147.6, 148.08, d.to]];
  for (const [s, x, a, b, v] of left) { T(x, y(a), s, LABEL, "B"); colon(130.92, a + 0.45); N(138.12, y(b), v, 146, BASE, "l"); } for (const [s, x, a, b, v] of right) { T(x, y(a), s, LABEL, "B"); colon(371.4, a + 0.45); N(380.04, y(b), v, 167, BASE, "l"); }
  if (req) { T(289.32, y(159.48), "Narration", LABEL, "B"); colon(370.68, 160.1); P.block(380.04, y(159.36), d.narration, 145, 3); }
  L(X0, y(29.5), X1, y(29.5)); L(X0, y(113.8), X1, y(113.8));
}
/** Page 1 of both prints. */
function stockItems(d: OutDoc, m: Measure, price: boolean): Sheet[] {
  const P = points(m), { T, N, L, cut } = P, C = price ? [48.2, 206.6, 247.7, 288, 316.8, 352.8, 406.8, 442.1, 496.8] : [48.2, 287.3, 339.8, 404.6, 466.6]; let y = TOP;
  const head = () => {
    stockHead(P, d, 0, price, false); L(287.3, 113.8, 287.3, 165.6); L(X0, 165.6, X1, 165.6); for (const x of C) L(x, x === 442.1 ? 177.1 : 165.6, x, TOP); L(X0, TOP, X1, TOP); const B = (x: number, b: number, s: string) => T(x, b, s, LABEL, "B");
    B(32.4, 177.72, "S.N"); B(36.48, 186.72, "o"); B(75.96, 181.08, "Name of Product / Service");
    if (price) { B(216, 181.8, "HSN"); B(256.44, 181.8, "UOM"); B(294.96, 181.44, "Qty"); B(328.44, 182.16, "Rate"); B(365.16, 178.44, "Taxable"); B(369.24, 187.44, "Value"); B(443.04, 173.52, "GST"); L(411.1, 177.1, 488.2, 177.1); B(413.16, 186.84, "Tax(%)"); B(452.28, 188.28, "Amount"); B(502.44, 182.52, "NetAmount"); }
    else { B(292.2, 180.36, "Warehouse"); B(362.16, 181.8, "HSN"); B(424.2, 181.8, "UOM"); B(499.8, 181.44, "Qty"); } y = TOP;
  };
  const close = (body: number) => { for (const x of C) L(x, y, x, body); L(X0, body, X1, body); L(X0, 29.5, X0, FOOT_Y); L(X1, 29.5, X1, FOOT_Y); L(X0, FOOT_Y, X1, FOOT_Y); T(215.88, 735.96, "Thank you for your Business!"); };
  head();
  d.lines.forEach((l, k) => {
    const n = cut(l.name.toUpperCase(), price ? 153 : 233, CELL), wh = price ? [] : cut(d.warehouse, 47, CELL), rows = Math.max(n.length, wh.length, 1), h = rows === 1 ? 10.8 : 17.28 + (rows - 2) * 8.64;
    if (y + h > FOOT_Y || (k === d.lines.length - 1 && y + h > BODY && y > TOP)) { close(FOOT_Y); P.turn(); head(); }
    const mid = y + (rows === 1 ? 8.52 : h / 2 + 4.2), first = (c: number) => (c === 1 ? mid : mid - (c - 1) * 4.32 - (c === 2 ? 0.72 : 0)); n.forEach((s, i) => T(50.88, first(n.length) + i * 8.64, s, CELL)); wh.forEach((s, i) => T(289.92, first(wh.length) + i * 8.64, s, CELL));
    N(39.25, mid, String(k + 1), 17, CELL, "c"); N(price ? 227.9 : 373, mid, l.hsn, price ? 38 : 60, CELL, "c"); N(price ? 250.32 : 407.28, mid, l.unit, price ? 36 : 57, CELL, "l"); N(price ? 315.63 : 548.91, mid, pactNum(l.qty), price ? 26 : 78);
    if (price && l.amount) { N(351.62, mid, pactNum(l.rate), 33); N(405.7, mid, pactNum(l.amount), 51); N(440.91, mid, String(Math.round((l.tax / l.amount) * 1000) / 10), 32); if (l.tax) N(494.6, mid, pactNum(l.tax), 50); N(548.8, mid + 0.1, pactNum(r2(l.amount + l.tax)), 50, 8.04); }
    for (const x of C) L(x, y, x, y + h); y += h; L(X0, y, X1, y);
  });
  close(BODY); T(30.12, 603.36, "Remarks :", LABEL, "B"); P.block(78.36, 602.88, d.narration, price ? 324 : 322, price ? 2 : 3); L(X0, 635, X1, 635);
  if (price) {
    const priced = d.lines.some((l) => l.amount), total = Math.round(r2(d.lines.reduce((s, l) => s + l.amount + l.tax, 0)));   // PACT prints the total in whole rupees
    L(406.8, BODY, 406.8, 635); L(496.8, BODY, 496.8, 635); L(X0, 619.2, 406.8, 619.2); T(408.84, 604.8, "Total Amount", BASE, "B"); T(472.2, 604.32, ":"); T(30.12, 628.92, "Order Value (In Words):", LABEL, "B"); if (priced) { N(548.09, 605.16, inr(total), 50, BASE, "r", "B"); P.block(135.24, 629.04, "Indian " + inWords(total), 268, 1); }
  } else { L(404.6, BODY, 404.6, 635); L(466.6, BODY, 466.6, 635); }
  T(408.12, 647.76, "For,"); T(432.6, 647.4, SELLER.name); T(432.72, 721.2, "Authorised Signatory"); P.turn();
  P.pages.forEach((_, k) => P.onPage(k, () => T(524.66, 736.08, `Page ${k + 1} of ${P.pages.length}`, 9.25, "R", "r"))); return P.pages;
}
/** Page 2 of the print with price: what the outlet asked for. The original runs over the edge of the paper; here SNO, ReqQty and Outlet Qty are narrower, so the last column is complete. */
function stockRequest(d: OutDoc, m: Measure): Sheet[] {
  const P = points(m), { T, N, L, cut } = P, C = [X0, 58.8, 236.7, 288.5, 350.5, 412.5, 469.4, X1], G = "#808080", H = 15.84, END = 800; let y = 0; const mid = (k: number) => (C[k] + C[k + 1]) / 2;
  const head = () => { stockHead(P, d, -H, false, true); L(X0, 13.7, X0, 175); L(X1, 13.7, X1, 175); L(287.3, 97.9, 287.3, 172.8); P.raw({ k: "b", x: X0 * PT, y: 174.96 * PT, w: (X1 - X0) * PT, h: 21.6 * PT, c: "#4682b4" }); ["SNO", "Product Name", "Units", "ReqQty", "Outlet Qty", "PEND QTY", "Outlet ReqNo"].forEach((s, k) => T(mid(k), 188.4, s, 9, "B", "c", "#ffffff")); for (const x of C) L(x, 174.96, x, 196.56, G); L(X0, 174.96, X1, 174.96, G); y = 196.56; L(X0, y, X1, y, G); };
  const num = (k: number, b: number, n: number | null, f: Font = "R", z = 8.04) => N(C[k + 1] - 2.75, b, q3(n), C[k + 1] - C[k] - 4, z, "r", f);
  head();
  d.req.forEach((l, k) => { const n = cut(l.name, 172, 8.04), h = H + (n.length - 1) * 9.6; if (y + h > END) { P.turn(); head(); } const b = y + 13.08; T(C[0] + 2.76, b, String(k + 1), 8.04); n.forEach((s, i) => T(C[1] + 2.8, b + i * 9.6, s, 8.04)); N(C[2] + 2.74, b, l.unit, 47, 8.04, "l"); num(3, b, l.req); num(4, b, l.out); num(5, b, l.pend); N(C[6] + 2.74, b, d.omr, 76, 8.04, "l"); for (const x of C) L(x, y, x, y + h, G); y += h; L(X0, y, X1, y, G); });
  if (y + H > END) { P.turn(); head(); } const sum = (f: (l: OutLine) => number | null) => { const v = d.req.map(f).filter((x): x is number => x !== null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) * 1000) / 1000 : null; };
  T(31.68, y + 12.96, "REPORT TOTAL", 9, "B"); num(3, y + 12.96, sum((l) => l.req), "B", 9); num(4, y + 12.96, sum((l) => l.out), "B", 9); num(5, y + 12.96, sum((l) => l.pend), "B", 9); for (const x of [C[0], C[3], C[4], C[5], C[6], C[7]]) L(x, y, x, y + H, G); y += H; L(X0, y, X1, y, G); P.turn(); return P.pages;
}
export const stockPaper = (d: OutDoc, m: Measure, f: StockFormat): Sheet[] => (f === "price" ? [...stockItems(d, m, true), ...stockRequest(d, m)] : stockItems(d, m, false));

// ---- what PACT sent -> the document -------------------------------------------------------------------------
const key = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
/** One row per product and batch, as on the print. */
export function salesDoc(d: any): SalesDoc {
  const i = d.invoice, b = d.buyer, lines: SalesLine[] = [];
  for (const l of i.lines) for (const s of l.split?.length ? l.split : [{ batch: (l.batchNos || []).join(", "), qty: l.qty, amount: l.amount, tax: r2(l.cgst + l.sgst + l.igst) }]) lines.push({ name: l.name, batch: s.batch, hsn: l.hsn || "", unit: l.unit, qty: s.qty, amount: s.amount, tax: s.tax });
  return { number: i.documentId, date: i.date, due: "", location: i.company || "", so: d.paper?.so || "", po: "", party: { name: i.party.name, addr: b ? [...b.addr, ...(b.pin && !b.addr.some((x: string) => x.includes(b.pin)) ? [b.pin] : [])] : [], gstin: i.party.gstin || "", phone: "" }, lines, remarks: "", cgst: i.cgst, sgst: i.sgst, igst: i.igst, freight: null, roundOff: d.roundOff || 0, total: i.lines.some((l: any) => l.amount) ? d.row.total : null, foot: d.paper?.foot || [] };
}
/** An older invoice from PACT's list: products and quantities (grams, ml or pieces), no price, GST, HSN or batch. */
export const pastDoc = (p: any, foot: string[] = []): SalesDoc => ({ number: p.id, date: p.date, due: "", location: "", so: "", po: "", party: { name: p.party, addr: [], gstin: "", phone: "" }, lines: p.items.map((l: any) => ({ name: l.name, batch: "", hsn: "", unit: "g/ml/pcs", qty: Number(l.qty), amount: 0, tax: 0 })), remarks: "", cgst: 0, sgst: 0, igst: 0, freight: null, roundOff: 0, total: null, foot });
/** Requested and pending come from the outlet's requisition in PACT; the pending quantity only when this is its one dispatch. hsn: product name -> code ("-" = PACT has none). */
export type Req = { issue: string; narration: string; omr: string; only: boolean; items: { name: string; unit: string; ordered: number }[] | null; hsn?: Record<string, string> };
export function outDoc(inv: any, q: Req | null, f: StockFormat): OutDoc {
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }), got = new Map<string, { name: string; unit: string; out: number }>(), rows = new Map<string, StockLine>();
  for (const l of inv.lines) {
    const k = key(l.name), g = got.get(k), rk = [k, key(l.unit || ""), f === "price" ? l.rate : ""].join("|"), r = rows.get(rk), tax = r2((l.cgst || 0) + (l.sgst || 0) + (l.igst || 0)), add = (a: number, b: number) => Math.round((a + b) * 1e4) / 1e4;
    if (g) g.out = add(g.out, l.qty); else got.set(k, { name: l.name, unit: l.unit, out: l.qty });
    if (r) { r.qty = add(r.qty, l.qty); r.amount = r2(r.amount + l.amount); r.tax = r2(r.tax + tax); } else rows.set(rk, { name: l.name, hsn: q?.hsn?.[k] || "", unit: l.unit || "", qty: l.qty, rate: l.rate || 0, amount: l.amount || 0, tax });
  }
  const req: OutLine[] = [], ask = new Map<string, { name: string; unit: string; ordered: number }>(); for (const r of q?.items || []) { const k = key(r.name), a = ask.get(k); if (a) a.ordered += r.ordered; else ask.set(k, { ...r }); }
  for (const [k, r] of ask) { const g = got.get(k), out = g?.out || 0, left = Math.round((r.ordered - out) * 1000) / 1000; got.delete(k); req.push({ name: r.name, unit: r.unit || g?.unit || "", req: r.ordered, out, pend: q!.only && left >= 0 ? left : null }); }
  for (const g of got.values()) req.push({ name: g.name, unit: g.unit, req: null, out: g.out, pend: null });
  return { number: inv.documentId, date: inv.date, crate: "", tote: "", omr: q?.omr || "", issue: q?.issue || "", location: inv.company || "", to: inv.party.name, narration: q?.narration || "", warehouse: inv.warehouse || "", lines: [...rows.values()].sort(byName), req: req.sort(byName) };
}

/** Registers without an approved format (stock inward, returns): a plain list. */
export type Plain = { title: string; note: string; facts: [string, string][]; head: [string, string, string]; rows: [string, string, string][] };
export function plain(d: Plain, m: Measure): Sheet[] {
  const P = pen(m), { T } = P, x = [L, 13, 16.4, X(W)]; let y = 0; const H = () => P.H(y);
  const start = () => { y = 1.7; T(x[0], y, SELLER.name, "B", 12); T(x[3], y, d.title, "B", 12, "r"); y += 0.5; T(x[0], y, d.note, "R", 9); if (P.n) T(x[3], y, `Page ${P.n + 1}`, "R", 9, "r"); y += 0.35; H(); y += 0.5; for (const [a, b] of d.facts) { T(x[0], y, a, "R", 9); wrap(b || "-", 13, "B", 10, m).forEach((t) => { T(x[0] + 3.6, y, t, "B", 10); y += 0.45; }); } H(); y += 0.45; d.head.forEach((h, k) => T(k ? x[k + 1] - 0.1 : x[0] + 0.1, y, h, "B", 9, k ? "r" : "l")); y += 0.2; H(); y += 0.45; };
  start(); for (const r of d.rows) { const n = wrap(r[0], x[1] - x[0] - 0.3, "R", 10, m); if (y + n.length * 0.42 > PAGE.h - 1.6) { P.turn(); start(); } T(x[2] - 0.1, y, r[1], "R", 10, "r"); T(x[3] - 0.1, y, r[2], "R", 10, "r"); for (const t of n) { T(x[0] + 0.1, y, t, "R", 10); y += 0.42; } y += 0.08; }
  y -= 0.2; H(); P.turn(); return P.pages;
}
