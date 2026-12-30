/**
 * The Tax Invoice exactly as TallyPrime prints it for the company (copied on 30 Dec 2026 from the print preview of AS/26-27/NOV259:
 * Letter paper, Arial 12 / 10 / 9 / 8 pt, positions in centimetres). One layout makes both the page on screen (SVG) and the PDF.
 * Pure. Only real values are drawn: a box whose value PACT and Tally do not have stays empty, as in Tally.
 */
export type Font = "R" | "B" | "I" | "BI";
export type Mark = { k: "t"; x: number; y: number; s: string; f: Font; z: number; a: "l" | "r" | "c" } | { k: "l"; x1: number; y1: number; x2: number; y2: number } | { k: "rs"; x: number; y: number; z: number };
export type Sheet = Mark[];
export type TaxLine = { name: string; hsn: string; qty: number; unit: string; amount: number; tax: number };
export type TaxDoc = { number: string; date: string; buyer: { name: string; gstin: string; state: string; code: string; addr: string[] }; terms: string; lines: TaxLine[]; cgst: number; sgst: number; igst: number; roundOff: number; total: number; names: { cgst: string; sgst: string; igst: string; round: string }; mark?: string };
export type Measure = (s: string, f: Font, z: number) => number;   // width in cm

/** Fixed text of the approved print. */
export const SELLER = { name: "Allsure Services Pvt Ltd", addr: ["Plot A-181, Sector 63, Noida", "Gautam Buddha Nagar,", "Uttar Pradesh, 201301"], gstin: "09AANCA9064A1ZL", state: "Uttar Pradesh", code: "09" };
const DECLARE = "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.";
const TERMS = ["Terms and Conditions:", "1.Interest @ 1% per month will be charged if the bill remains unpaid after the due date.", "2.All disputes/transactions are subject to Noida jurisdiction only."];
export const PAGE = { w: 21.59, h: 27.94 };
const L = 1.23, R = 17.79, MID = 9.66, COL2 = 13.71, C = [L, 1.75, 8.52, 10.2, 11.85, 13.52, 14.5, 15.37, R], BOTTOM = 26.4;

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const inr = (n: number) => Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const tallyDate = (d: string) => (d ? `${Number(d.slice(8))}-${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(d.slice(5, 7)) - 1]}-${d.slice(2, 4)}` : "");
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"], TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function whole(n: number): string {
  if (n < 20) return ONES[n]; if (n < 100) return (TENS[Math.floor(n / 10)] + " " + ONES[n % 10]).trim();
  for (const [v, w] of [[1e7, "Crore"], [1e5, "Lakh"], [1e3, "Thousand"], [100, "Hundred"]] as [number, string][]) if (n >= v) return `${whole(Math.floor(n / v))} ${w} ${whole(n % v)}`.trim();
  return "";
}
/** As Tally writes it: "INR Two Hundred Seventy One and Ninety Two paise Only". */
export function inWords(n: number): string { const p = Math.round(Math.abs(n) * 100), a = Math.floor(p / 100), b = p % 100; return `INR ${a ? whole(a) : b ? "" : "Zero"}${b ? `${a ? " and " : ""}${whole(b)} paise` : ""} Only`; }
const wrap = (s: string, w: number, f: Font, z: number, m: Measure) => { const out: string[] = []; let line = ""; for (const x of s.split(/\s+/)) { const t = line ? line + " " + x : x; if (line && m(t, f, z) > w) { out.push(line); line = x; } else line = t; } if (line) out.push(line); return out; };

export function layout(d: TaxDoc, m: Measure): Sheet[] {
  const pages: Sheet[] = []; let p: Sheet = [];
  const T = (x: number, y: number, s: string, f: Font = "R", z = 10, a: "l" | "r" | "c" = "l") => { if (s) p.push({ k: "t", x, y, s, f, z, a }); }, N = (x: number, y: number, s: string, f: Font, z: number, w: number, a: "l" | "r" = "r") => { while (z > 5 && m(s, f, z) > w) z -= 0.5; T(x, y, s, f, z, a); }, H = (y: number, a = L, b = R) => p.push({ k: "l", x1: a, y1: y, x2: b, y2: y }), V = (x: number, a: number, b: number) => p.push({ k: "l", x1: x, y1: a, x2: x, y2: b });
  const inter = !!d.igst || !(d.cgst || d.sgst);

  const head = () => {
    T(7.22, 1.05, "Tax Invoice", "B", 12, "c"); if (d.mark) T(R, 1.05, d.mark, "I", 8, "r"); if (pages.length) T(R, 1.45, `Page ${pages.length + 1}`, "R", 8, "r");
    const top = 1.6; H(top); let y = top + 0.36;
    T(L + 0.1, y, SELLER.name, "B"); for (const x of SELLER.addr) T(L + 0.1, (y += 0.403), x); T(L + 0.1, (y += 0.403), `GSTIN/UIN: ${SELLER.gstin}`); T(L + 0.1, (y += 0.403), `State Name :  ${SELLER.state}, Code : ${SELLER.code}`);
    // Tally prints the consignee and the buyer. PACT sends no separate delivery address, so both are the party's own.
    const block = (title: string) => { y += 0.12; H(y, L, MID); y += 0.29; T(L + 0.1, y, title, "R", 9); y += 0.44;
      for (const x of wrap(d.buyer.name, MID - L - 0.2, "B", 10, m)) { T(L + 0.1, y, x, "B"); y += 0.4; } for (const a of d.buyer.addr) for (const x of wrap(a, MID - L - 0.2, "R", 10, m)) { T(L + 0.1, y, x); y += 0.4; }
      const row = (a: string, b: string) => { T(L + 0.1, y, a); T(L + 2.85, y, ":"); T(L + 3.1, y, b); y += 0.4; }; row("GSTIN/UIN", d.buyer.gstin); row("State Name", d.buyer.state ? `${d.buyer.state}${d.buyer.code ? `, Code : ${d.buyer.code}` : ""}` : ""); y -= 0.4; };
    block("Consignee (Ship to)"); block("Buyer (Bill to)"); y += 0.12;
    const cells: [string, string, string, string][] = [["Invoice No.", d.number, "Dated", tallyDate(d.date)], ["Delivery Note", "", "Mode/Terms of Payment", d.terms], ["Reference No. & Date.", "", "Other References", ""], ["Buyer's Order No.", "", "Dated", ""], ["Dispatch Doc No.", "", "Delivery Note Date", ""], ["Dispatched through", "", "Destination", ""]];
    let c = top; for (const [a, b, e, f] of cells) { T(MID + 0.07, c + 0.3, a, "R", 9); T(MID + 0.07, c + 0.74, b, "B"); T(COL2 + 0.08, c + 0.3, e, "R", 9); T(COL2 + 0.08, c + 0.74, f, "B"); c += 0.895; H(c, MID, R); }
    T(MID + 0.07, c + 0.3, "Terms of Delivery", "R", 9); const end = Math.max(y, c + 0.6); V(COL2, top, c); V(MID, top, end); H(end);
    V(L, top, end); V(R, top, end); return end;
  };
  const cols = (y: number) => {
    T((C[0] + C[1]) / 2, y + 0.3, "Sl", "R", 9, "c"); T((C[0] + C[1]) / 2, y + 0.68, "No.", "R", 8, "c");
    ([["Description of Goods", 1], ["HSN/SAC", 2], ["Quantity", 3], ["Rate", 4], ["per", 5], ["Amount", 7]] as [string, number][]).forEach(([s, k]) => T((C[k] + C[k + 1]) / 2, y + 0.3, s, "R", 9, "c")); N(C[7] - 0.04, y + 0.3, "Disc. %", "R", 9, 0.8); H(y + 0.81); return y + 0.81;
  };
  const box = (a: number, b: number) => { for (const x of C) V(x, a, b); };
  let top = head(), y = cols(top); y += 0.5;
  const turn = () => { T(C[2] - 0.1, y, "continued ...", "I", 9, "r"); y += 0.25; box(top, y); H(y); pages.push(p); p = []; top = head(); y = cols(top) + 0.5; };
  d.lines.forEach((l, k) => {
    const n = wrap(l.name, C[2] - C[1] - 0.2, "B", 10, m); if (y + n.length * 0.42 > BOTTOM - 1) turn();
    N(C[1] - 0.09, y, String(k + 1), "R", 10, 0.38); N(C[3] - 0.1, y, /\d/.test(l.hsn) ? l.hsn : "", "R", 9, 1.5); N(C[4] - 0.09, y, `${l.qty.toLocaleString("en-IN")} ${l.unit}`, "B", 10, 1.48); if (l.amount) { N(C[5] - 0.09, y, inr(l.qty ? l.amount / l.qty : 0), "R", 10, 1.5); N(C[5] + 0.07, y, l.unit, "R", 10, 0.87, "l"); N(C[8] - 0.1, y, inr(l.amount), "B", 10, 2.25); }
    for (const x of n) { T(C[1] + 0.09, y, x, "B"); y += 0.42; }
  });
  const taxable = r2(d.lines.reduce((s, l) => s + l.amount, 0)), extra = ([[d.names.cgst || "CGST", d.cgst], [d.names.sgst || "SGST", d.sgst], [d.names.igst || "IGST", d.igst], [d.names.round || "Round Off", d.roundOff]] as [string, number][]).filter((x) => x[1]);
  if (y + 1.6 + extra.length * 0.42 > BOTTOM) turn();
  if (extra.length) { p.push({ k: "l", x1: C[7] + 0.1, y1: y - 0.1, x2: R - 0.1, y2: y - 0.1 }); y += 0.35; T(C[8] - 0.1, y, inr(taxable), "R", 10, "r"); y += 0.58; for (const [n, a] of extra) { T(C[2] - 0.07, y, n, "BI", 10, "r"); if (a < 0) T(C[1] + 0.09, y, "Less :", "I", 9); T(C[8] - 0.1, y, (a < 0 ? "(-)" : "") + inr(a), "B", 10, "r"); y += 0.42; } }
  y -= 0.14; H(y); const units = [...new Set(d.lines.map((l) => l.unit))];
  T(C[2] - 0.1, y + 0.32, "Total", "R", 9, "r"); if (units.length === 1) N(C[4] - 0.09, y + 0.32, `${r2(d.lines.reduce((s, l) => s + l.qty, 0)).toLocaleString("en-IN")} ${units[0]}`, "B", 10, 1.48);
  let tz = 12; while (tz > 6 && m(inr(d.total), "B", tz) > 1.85) tz -= 0.5; T(C[8] - 0.1, y + 0.37, inr(d.total), "B", tz, "r"); p.push({ k: "rs", x: C[8] - 0.1 - m(inr(d.total), "B", tz) - 0.031 * tz, y: y + 0.37, z: tz }); y += 0.5; box(top, y); H(y);

  // words, tax by HSN, declaration and signature stay together
  const by = new Map<string, { v: number; t: number }>(); for (const l of d.lines) { const k = `${l.hsn}|${l.amount ? Math.round((l.tax / l.amount) * 1000) / 10 : 0}`, o = by.get(k) || { v: 0, t: 0 }; o.v += l.amount; o.t += l.tax; by.set(k, o); }
  const need = 1 + 1.2 + by.size * 0.4 + 0.4 + 4; let start = y; if (y + need > PAGE.h - 1.2) { T((L + R) / 2, y + 0.5, "continued ...", "I", 9, "c"); pages.push(p); p = []; T(7.22, 1.05, "Tax Invoice", "B", 12, "c"); T(R, 1.45, `Page ${pages.length + 1}`, "R", 8, "r"); y = start = 1.6; H(y); }
  T(L + 0.08, y + 0.27, "Amount Chargeable (in words)", "R", 8); T(R - 0.08, y + 0.27, "E. & O.E", "I", 9, "r"); y += 0.74; for (const x of wrap(inWords(d.total), R - L - 0.3, "B", 10, m)) { T(L + 0.08, y, x, "B"); y += 0.4; } y -= 0.18; H(y);
  const q = inter ? { v: 11.1, a: 12.95, ar: 14.07, b: 0, br: 0, t: 15.92 } : { v: 8.2, a: 10.05, ar: 11.1, b: 12.95, br: 14.0, t: 15.92 }, a0 = y, mid = (a: number, b: number) => (a + b) / 2;
  T(mid(L, q.v), y + 0.3, "HSN/SAC", "R", 9, "c"); T(mid(q.v, q.a), y + 0.3, "Taxable", "R", 9, "c"); T(mid(q.v, q.a), y + 0.68, "Value", "R", 9, "c"); T(mid(q.t, R), y + 0.3, "Total", "R", 9, "c"); T(mid(q.t, R), y + 0.68, "Tax Amount", "R", 9, "c");
  const part = (n: string, x: number, xr: number, xe: number) => { T(mid(x, xe), y + 0.3, n, "R", 9, "c"); T(mid(x, xr), y + 0.72, "Rate", "R", 9, "c"); T(mid(xr, xe), y + 0.72, "Amount", "R", 9, "c"); };
  if (inter) part("IGST", q.a, q.ar, q.t); else { part("CGST", q.a, q.ar, q.b); part("SGST/UTGST", q.b, q.br, q.t); } H(y + 0.39, q.a, q.t); y += 0.81; H(y);
  let tv = 0, tt = 0; const show = (label: string, v: number, t: number, pct: number | null, f: Font) => { T(label === "Total" ? q.v - 0.1 : L + 0.08, y + 0.31, label, f, 9, label === "Total" ? "r" : "l"); N(q.a - 0.08, y + 0.31, inr(v), f, 9, q.a - q.v - 0.14); const half = inter ? t : r2(t / 2), P = pct === null ? "" : `${inter ? pct : pct / 2}%`; T(q.ar - 0.08, y + 0.31, P, f, 9, "r"); T((inter ? q.t : q.b) - 0.08, y + 0.31, inr(half), f, 9, "r"); if (!inter) { T(q.br - 0.08, y + 0.31, P, f, 9, "r"); T(q.t - 0.08, y + 0.31, inr(r2(t - half)), f, 9, "r"); } T(R - 0.08, y + 0.31, inr(t), f, 9, "r"); y += 0.4; H(y); };
  for (const [k, o] of by) { const [h, pct] = k.split("|"); show(h, r2(o.v), r2(o.t), Number(pct), "R"); tv += o.v; tt += o.t; } show("Total", r2(tv), r2(tt), null, "B");
  for (const x of [q.v, q.a, q.t, ...(inter ? [] : [q.b])]) V(x, a0, y); V(q.ar, a0 + 0.39, y); if (!inter) V(q.br, a0 + 0.39, y);
  y += 0.42; T(L + 0.08, y, "Tax Amount (in words)  :", "R", 9); wrap(inWords(r2(tt)), R - L - 4, "B", 10, m).forEach((x, k) => T(L + 3.75, y + k * 0.4, x, "B")); y += 0.75 + (m(inWords(r2(tt)), "B", 10) > R - L - 4 ? 0.4 : 0);
  const decl = y - 0.3; T(L + 0.08, y, "Declaration", "R", 9); p.push({ k: "l", x1: L + 0.08, y1: y + 0.05, x2: L + 0.08 + m("Declaration", "R", 9), y2: y + 0.05 }); y += 0.36; for (const s of [DECLARE, ...TERMS]) for (const x of wrap(s, 8.1, "R", 9, m)) { T(L + 0.08, y, x, "R", 9); y += 0.36; }
  const end = Math.max(y - 0.2, decl + 2), sx = 9.5; H(end - 1.48, sx, R); V(sx, end - 1.48, end); T(R - 0.08, end - 1.16, `for ${SELLER.name}`, "B", 9, "r"); T(R - 0.08, end - 0.1, "Authorised Signatory", "R", 9, "r"); H(end); V(L, start, end); V(R, start, end);
  T((L + R) / 2, end + 0.42, "This is a Computer Generated Invoice", "R", 9, "c"); pages.push(p); return pages;
}

/** What the invoice needs, taken from what PACT sent and the party's Tally ledger. */
export function taxDoc(d: any, STATES: Record<string, string>): TaxDoc {
  const i = d.invoice, b = d.buyer, st = i.party.gstin && /^\d{2}/.test(i.party.gstin) ? i.party.gstin.slice(0, 2) : "";
  return { number: i.documentId, date: i.date, buyer: { name: i.party.name, gstin: i.party.gstin, state: STATES[st] || b?.state || "", code: st || Object.keys(STATES).find((k) => STATES[k].toLowerCase() === String(b?.state || "").toLowerCase()) || "", addr: b ? [...b.addr, ...(b.pin && !b.addr.some((x: string) => x.includes(b.pin)) ? [b.pin] : [])] : [] }, terms: b?.terms || "",
    lines: i.lines.map((l: any) => ({ name: l.name, hsn: l.hsn, qty: l.qty, unit: l.unit, amount: l.amount, tax: r2(l.cgst + l.sgst + l.igst) })), cgst: i.cgst, sgst: i.sgst, igst: i.igst, roundOff: d.roundOff || 0, total: d.row.total, names: d.taxNames, mark: d.green ? undefined : "Not verified in Tally yet" };
}

/** Papers PACT sends without prices (stock movements, and invoices from before 27 Oct 2026): a plain list, never called a tax invoice. */
export type Plain = { title: string; note: string; facts: [string, string][]; head: [string, string, string]; rows: [string, string, string][] };
export function plain(d: Plain, m: Measure): Sheet[] {
  const pages: Sheet[] = [], X = [1.23, 13.2, 16.6, 20.36]; let p: Sheet = [], y = 0;
  const T = (x: number, y: number, s: string, f: Font = "R", z = 10, a: "l" | "r" = "l") => { if (s) p.push({ k: "t", x, y, s, f, z, a }); }, H = (y: number) => p.push({ k: "l", x1: X[0], y1: y, x2: X[3], y2: y });
  const start = () => { y = 1.7; T(X[0], y, SELLER.name, "B", 12); T(X[3], y, d.title, "B", 12, "r"); y += 0.5; T(X[0], y, d.note, "R", 9); if (pages.length) T(X[3], y, `Page ${pages.length + 1}`, "R", 9, "r"); y += 0.35; H(y); y += 0.5; for (const [a, b] of d.facts) { T(X[0], y, a, "R", 9); wrap(b || "-", 13, "B", 10, m).forEach((t) => { T(X[0] + 3.6, y, t, "B"); y += 0.45; }); } H(y); y += 0.45; d.head.forEach((h, k) => T(k ? X[k + 1] - 0.1 : X[0] + 0.1, y, h, "B", 9, k ? "r" : "l")); y += 0.2; H(y); y += 0.45; };
  start();
  for (const r of d.rows) { const n = wrap(r[0], X[1] - X[0] - 0.3, "R", 10, m); if (y + n.length * 0.42 > PAGE.h - 1.6) { pages.push(p); p = []; start(); } T(X[2] - 0.1, y, r[1], "R", 10, "r"); T(X[3] - 0.1, y, r[2], "R", 10, "r"); for (const t of n) { T(X[0] + 0.1, y, t); y += 0.42; } y += 0.08; }
  H(y - 0.2); pages.push(p); return pages;
}
