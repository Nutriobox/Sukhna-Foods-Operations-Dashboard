/**
 * The two approved PACT prints (owner, 31 Dec 2026): "Sales Invoice" and "Stock Outward to Outlet", on A4 portrait. Positions were measured on the
 * photos of FSIV-AF/26-27/1392 and SOT-AF/26-27/5246 and are written here in the pixels of those pictures after straightening them (X and Y turn them
 * into centimetres). One layout makes the page on screen (SVG), the print and the PDF. Pure, tested in tests/pact-tally-paper.test.mjs.
 * Only real values are drawn. What PACT does not send stays empty: a missing price is never printed as 0.
 */
export type Font = "R" | "B";
export type Art = "logoBlack" | "logoOrange" | "company" | "sales" | "outward";   // drawn from paperArt.ts
export type Mark = { k: "t"; x: number; y: number; s: string; f: Font; z: number; a: "l" | "r" | "c"; c?: string } | { k: "l"; x1: number; y1: number; x2: number; y2: number } | { k: "b"; x: number; y: number; w: number; h: number; c: string } | { k: "p"; x: number; y: number; art: Art; c: string };
export type Sheet = Mark[];
export type Measure = (s: string, f: Font, z: number) => number;   // width in cm
export const PAGE = { w: 21, h: 29.7 };
/** Shapes of paperArt.ts are in 1/100 cm. */
export const ART = 0.01;

/** Fixed text of the approved prints. */
export const SELLER = { name: "Allsure Services Pvt. Ltd.", addr: "Plot A-181, Sector 63, Gautam Buddha Nagar, Noida -201301, Uttar Pradesh", phone: "Ph No:9555958959, Email Id: purchase@sukhnafoods.com", web: "www.sukhnafoods.com", gstin: "GST No: 09AANCA9064A1ZL" };
const FOOT = ["FSSAI Lic No: 10021041000052", "Account Details:", "Bank Name: ICICI BANK", "Account Name: ALLSURE SERVICES PRIVATE LIMITED", "Account Number : 629805023258", "IFSC Code: ICIC0004167"];
const BLUE = "#004b7f", W = 1400, S = 19.4 / W, L = 0.8, T0 = 0.8, X = (n: number) => L + n * S;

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
export function wrap(s: string, w: number, f: Font, z: number, m: Measure): string[] {
  const out: string[] = []; let line = "";
  for (let x of s.split(/\s+/).filter(Boolean)) {
    if (line && m(line + " " + x, f, z) <= w) { line += " " + x; continue; } if (line) out.push(line);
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
export type SalesDoc = { number: string; date: string; due: string; location: string; so: string; po: string; party: { name: string; addr: string[]; gstin: string; phone: string }; lines: SalesLine[]; remarks: string; cgst: number; sgst: number; igst: number; freight: number | null; roundOff: number; total: number | null };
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
  V(CX, Y(FOOTER), Y(2000)); FOOT.forEach((s, k) => T(X(7), Y(1738 + k * 27.2), s)); T(X(991), Y(1740), "For,"); T(X(1054), Y(1740), SELLER.name); T(X(1168), Y(1971), "Authorised Signatory", "R", 8.5, "c");
  close(2000); P.turn();
  for (let k = 0; k < P.n; k++) P.back(k, () => T(X(W) - 0.1, Y(2000) + 0.62, `Page ${k + 1} of ${P.n}`, "R", 8.5, "r"));
  return P.pages;
}

// ---- Stock Outward to Outlet ------------------------------------------------------------------------------
export type OutLine = { name: string; unit: string; req: number | null; out: number; pend: number | null };
export type OutDoc = { number: string; date: string; crate: string; tote: string; omr: string; issue: string; location: string; to: string; narration: string; lines: OutLine[] };
export function outwardPaper(d: OutDoc, m: Measure): Sheet[] {
  const P = pen(m), { T, N, H, V } = P, K = 23.6 / 1700, Y = (n: number) => T0 + n * K, C = [0, 130, 612, 742, 895, 1048, 1190, W].map(X), HEAD = ["SNO", "Product Name", "Units", "ReqQty", "Outlet Qty", "PEND QTY", "Outlet ReqNo"], END = 28.3, ROW = 0.588; let y = 0;
  const head = () => {
    P.logo(Y(35)); P.art(X(444), Y(57), "company"); T(X(1385), Y(32), "ORIGINAL", "R", 8.5, "r"); T(X(736), Y(88), SELLER.addr, "R", 8.6, "c"); T(X(736), Y(119), SELLER.phone + ", Web Site:", "R", 8.6, "c"); T(X(736), Y(152), SELLER.web, "R", 8.6, "c"); T(X(736), Y(180), SELLER.gstin, "R", 8.6, "c"); P.art(X(470), Y(224), "outward"); H(Y(0)); H(Y(234));
    const a: [string, string][] = [["Order No.", d.number], ["Order Date", dmy(d.date)], ["Perforated Big Crate No", d.crate], ["60L Tote Box no", d.tote], ["Outlet ReqNo", d.omr]]; a.forEach(([s, v], k) => { const b = Y(262 + k * 32); T(X(7), b, s, "B", 8.3); T(X(278), b, ":"); N(X(295), b, v, 385 * S, "l"); });
    let b = 262; for (const [s, v] of [["Outlet Issue Type", d.issue], ["Location", d.location], ["Location Transfer", d.to], ["Narration", d.narration]]) { T(X(702), Y(b), s, "B", 8.3); T(X(918), Y(b), ":"); const n = wrap(v, 450 * S, "R", 8.5, m), z = n.length > 3 ? 6.5 : 8.5, w = z < 8 ? wrap(v, 450 * S, "R", z, m) : n; w.slice(0, 5).forEach((t, k) => T(X(939), Y(b + k * (z < 8 ? 19 : 26)), t, "R", z)); b += 34; }
    V(X(693), Y(234), Y(440)); y = Y(440); P.box(L, y, 19.4, 0.8, BLUE); HEAD.forEach((s, k) => T((C[k] + C[k + 1]) / 2, y + 0.51, s, "B", 9.3, "c", "#ffffff")); C.slice(1, 7).forEach((x) => V(x, y, y + 0.8)); y += 0.8;
  };
  const sides = () => { V(L, Y(0), y); V(X(W), Y(0), y); }; const num = (c: number, s: string, f: Font = "R", z = 8.5) => N(C[c] - 0.08, y + 0.4, s, C[c] - C[c - 1] - 0.16, "r", f, z);
  head();
  d.lines.forEach((l, k) => {
    const n = wrap(l.name, C[2] - C[1] - 0.2, "R", 8.4, m), h = ROW + (n.length - 1) * 0.36; if (y + h > END) { sides(); P.turn(); head(); }
    N(L + 0.09, y + 0.4, String(k + 1), 110 * S, "l"); n.forEach((s, i) => T(C[1] + 0.09, y + 0.4 + i * 0.36, s, "R", 8.4)); N(C[2] + 0.09, y + 0.4, l.unit, 118 * S, "l"); num(4, q3(l.req)); num(5, q3(l.out)); num(6, q3(l.pend)); N(C[6] + 0.07, y + 0.4, d.omr, C[7] - C[6] - 0.14, "l"); C.slice(1, 7).forEach((x) => V(x, y, y + h)); y += h; H(y);
  });
  if (y + 0.64 > END) { sides(); P.turn(); head(); } const sum = (f: (l: OutLine) => number | null) => { const v = d.lines.map(f).filter((x): x is number => x !== null); return v.length ? q3(Math.round(v.reduce((a, b) => a + b, 0) * 1000) / 1000) : ""; };
  T(L + 0.09, y + 0.42, "REPORT TOTAL", "B", 10); num(4, sum((l) => l.req), "B", 10); num(5, sum((l) => l.out), "B", 10); num(6, sum((l) => l.pend), "B", 10); C.slice(3, 7).forEach((x) => V(x, y, y + 0.64)); y += 0.64; H(y); sides(); P.turn();
  if (P.n > 1) for (let k = 0; k < P.n; k++) P.back(k, () => T(X(W), 29.1, `Page ${k + 1} of ${P.n}`, "R", 8, "r"));
  return P.pages;
}

// ---- what PACT sent -> the document -------------------------------------------------------------------------
const key = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
/** One row per product and batch, as on the print. */
export function salesDoc(d: any): SalesDoc {
  const i = d.invoice, b = d.buyer, lines: SalesLine[] = [];
  for (const l of i.lines) for (const s of l.split?.length ? l.split : [{ batch: (l.batchNos || []).join(", "), qty: l.qty, amount: l.amount, tax: r2(l.cgst + l.sgst + l.igst) }]) lines.push({ name: l.name, batch: s.batch, hsn: l.hsn || "", unit: l.unit, qty: s.qty, amount: s.amount, tax: s.tax });
  return { number: i.documentId, date: i.date, due: "", location: i.company || "", so: d.paper?.so || "", po: "", party: { name: i.party.name, addr: b ? [...b.addr, ...(b.pin && !b.addr.some((x: string) => x.includes(b.pin)) ? [b.pin] : [])] : [], gstin: i.party.gstin || "", phone: "" }, lines, remarks: "", cgst: i.cgst, sgst: i.sgst, igst: i.igst, freight: null, roundOff: d.roundOff || 0, total: i.lines.some((l: any) => l.amount) ? d.row.total : null };
}
/** An older invoice from PACT's list: products and quantities (grams, ml or pieces), no price, GST, HSN or batch. */
export const pastDoc = (p: any): SalesDoc => ({ number: p.id, date: p.date, due: "", location: "", so: "", po: "", party: { name: p.party, addr: [], gstin: "", phone: "" }, lines: p.items.map((l: any) => ({ name: l.name, batch: "", hsn: "", unit: "g/ml/pcs", qty: Number(l.qty), amount: 0, tax: 0 })), remarks: "", cgst: 0, sgst: 0, igst: 0, freight: null, roundOff: 0, total: null });
/** Requested and pending come from the outlet's requisition in PACT; the pending quantity only when this is its one dispatch. */
export type Req = { issue: string; narration: string; omr: string; only: boolean; items: { name: string; unit: string; ordered: number }[] | null };
export function outDoc(inv: any, q: Req | null): { doc: OutDoc; units: string[] } {
  const got = new Map<string, { name: string; unit: string; out: number }>(); for (const l of inv.lines) { const k = key(l.name), g = got.get(k); if (g) g.out = Math.round((g.out + l.qty) * 1e4) / 1e4; else got.set(k, { name: l.name, unit: l.unit, out: l.qty }); }
  const lines: OutLine[] = [], units: string[] = [], ask = new Map<string, { name: string; unit: string; ordered: number }>(); for (const r of q?.items || []) { const k = key(r.name), a = ask.get(k); if (a) a.ordered += r.ordered; else ask.set(k, { ...r }); }
  for (const [k, r] of ask) { const g = got.get(k), out = g?.out || 0, left = Math.round((r.ordered - out) * 1000) / 1000; got.delete(k); if (g && g.unit && r.unit && key(g.unit) !== key(r.unit)) units.push(`${r.name}: ordered in ${r.unit}, dispatched in ${g.unit}`); lines.push({ name: r.name, unit: r.unit || g?.unit || "", req: r.ordered, out, pend: q!.only && left >= 0 ? left : null }); }
  for (const g of got.values()) lines.push({ name: g.name, unit: g.unit, req: null, out: g.out, pend: null });
  lines.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  return { units, doc: { number: inv.documentId, date: inv.date, crate: "", tote: "", omr: q?.omr || "", issue: q?.issue || "", location: inv.company || "", to: inv.party.name, narration: q?.narration || "", lines } };
}

/** Registers without an approved format (stock inward, returns): a plain list. */
export type Plain = { title: string; note: string; facts: [string, string][]; head: [string, string, string]; rows: [string, string, string][] };
export function plain(d: Plain, m: Measure): Sheet[] {
  const P = pen(m), { T } = P, x = [L, 13, 16.4, X(W)]; let y = 0; const H = () => P.H(y);
  const start = () => { y = 1.7; T(x[0], y, SELLER.name, "B", 12); T(x[3], y, d.title, "B", 12, "r"); y += 0.5; T(x[0], y, d.note, "R", 9); if (P.n) T(x[3], y, `Page ${P.n + 1}`, "R", 9, "r"); y += 0.35; H(); y += 0.5; for (const [a, b] of d.facts) { T(x[0], y, a, "R", 9); wrap(b || "-", 13, "B", 10, m).forEach((t) => { T(x[0] + 3.6, y, t, "B", 10); y += 0.45; }); } H(); y += 0.45; d.head.forEach((h, k) => T(k ? x[k + 1] - 0.1 : x[0] + 0.1, y, h, "B", 9, k ? "r" : "l")); y += 0.2; H(); y += 0.45; };
  start(); for (const r of d.rows) { const n = wrap(r[0], x[1] - x[0] - 0.3, "R", 10, m); if (y + n.length * 0.42 > PAGE.h - 1.6) { P.turn(); start(); } T(x[2] - 0.1, y, r[1], "R", 10, "r"); T(x[3] - 0.1, y, r[2], "R", 10, "r"); for (const t of n) { T(x[0] + 0.1, y, t, "R", 10); y += 0.42; } y += 0.08; }
  y -= 0.2; H(); P.turn(); return P.pages;
}
