/**
 * PACT to Tally, Sales: from the stored PACT posts to invoices, and every check before an invoice may be approved.
 * Pure (no network, no database) so tests/pact-tally.test.mjs can run every rule.
 *
 * What PACT sends for FACTORY_SALE_INVOICE (read from the stored posts, Dec 2026): one line per carton with qty, unit_name,
 * base_qty (grams), rate PER BASE UNIT, amount = rate x base_qty (before tax) and cgst / sgst / igst amounts.
 * It does NOT send: an invoice total, discount, round-off, a posted / cancelled status, or an id other than voucher_no.
 * Nothing missing is ever filled in by guessing: it becomes a written reason on the invoice.
 */
export type Line = { code: string; name: string; hsn: string; unit: string; qty: number; baseQty: number; rate: number; amount: number; cgst: number; sgst: number; igst: number; cartons: number; batches: number; batchNos: string[]; /** the same line per batch, for the printed document only */ split?: { batch: string; qty: number; amount: number; tax: number }[] };
export type Invoice = {
  documentId: string; branch: string; financialYear: string; company: string; register: "sales" | "outward"; date: string; rawDate: string;
  party: { code: string; name: string; gstin: string }; warehouse: string; lines: Line[]; sourceLines: number;
  taxable: number; cgst: number; sgst: number; igst: number; total: number;
  receivedAt: string; timesSent: number; authentic: boolean; badRows: string[]; amountErrors: string[];
  /** From the one current record (hits.ts): hold = why it is not proven finished; how = the proof; content = what was sent, to notice a correction. */
  hold?: string; how?: string; content?: string; log?: { id: number; at: string; n: number; kind: string }[];
};
export type Issue = { code: string; message: string; action?: "party" | "item" | "role" | "choice" | "reference" };
export type Masters = { ledgers: { name: string; parent: string; gstin: string; state: string; addr?: string[]; pin?: string; terms?: string }[]; items: { name: string; unit: string; gst: number | null; /** PACT product and unit, only on the items made in "All PACT New Data" */ key?: string }[]; voucherTypes: { name: string; parent: string; numbering: string; /** "Allow zero-valued transactions" is on */ zero?: boolean }[]; units: string[] };
export type TallyVoucher = { guid: string; masterId: string; date: string; type: string; number: string; party: string; amount: number; optional: boolean; cancelled: boolean; tagRegister: string; tagDoc: string; udfDoc: string; udfKind: string };
import type { MapRow } from "./ledgerMap";
import type { Recovery } from "./recover";
import { PACT_GROUP, pactKey, pactLinks, type NewItem } from "./pactItems.ts";
export type Settings = Record<string, any>;
export type Posted = { docs: Map<string, { party: string; date: string; items: number }>; from: string; to: string; syncedAt: string } | null;
export type Ctx = { masters: Masters | null; settings: Settings; vouchers: TallyVoucher[] | null; vouchersFrom?: string; vouchersTo?: string; posted: Posted; dest: { name: string; guid: string } | null; companyState: string; approver?: string; testMode?: boolean; parties?: Map<string, MapRow> | null; /** PACT's own pack sizes and batch costs (recover.ts) */ recover?: Recovery | null; /** Sales Invoice in the TEST company: items come from PACT (pactItems.ts) */ pactItems?: boolean;
  /** Sales Invoice in PACT Test Company: what is missing in PACT or Tally makes it an Optional voucher instead of stopping it (owner, 2 Jan 2027) */ optional?: boolean; /** PACT's own HSN list: code or name -> HSN */ hsn?: Record<string, string>;
  /** Books that people also fill by hand: what the comparison (books.ts) says about each sales invoice. Missing for the TEST company, whose vouchers all carry a PACT number. */
  book?: Map<string, { stop: string; in?: { type: string; number: string; date: string; amount: number; party: string; guid: string; how: string } }> };
export type Voucher = { register: "sales" | "outward"; src?: string; docNo: string; date: string; voucherType: string; number: string; party: string; gstin: string; state: string; entry: "inventory" | "accounting"; lines: { item: string; qty: number; unit: string; amount: number; ledger: string; free?: boolean }[]; ledgers: { ledger: string; amount: number; role: string }[]; total: number; newItems?: NewItem[]; approvedBy: string; testNote?: string; /** saved as Optional: these points are for Accounts to verify */ optional?: boolean; verify?: string[] };
export type Status = "ready" | "review" | "in_tally";
export type Checked = { status: Status; issues: Issue[]; notes: string[]; voucher: Voucher | null; supply: "intra" | "inter" | ""; roundOff: number; total: number; inTally: TallyVoucher | null; /** what Tally should hold, also when it is there already */ proposal?: Voucher; /** what Accounts has to verify; then the voucher is an Optional one */ verify?: string[] };

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const txt = (v: unknown) => { const s = String(v ?? "").replace(/\s+/g, " ").trim(); return s === "-" ? "" : s; };
const norm = (s: string) => txt(s).toLowerCase();
const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const STATES: Record<string, string> = { "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra & Nagar Haveli and Daman & Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman & Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh" };

/** GSTIN format and its check digit. */
export function gstinOk(g: string): boolean {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  const A = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"; let s = 0;
  for (let i = 0; i < 14; i++) { const p = A.indexOf(g[i]) * (i % 2 ? 2 : 1); s += Math.floor(p / 36) + (p % 36); }
  return A[(36 - (s % 36)) % 36] === g[14];
}

/** PACT sends "2026-12-07" and, once so far, "27/10/2026" (day first). Anything else is refused. */
export function parseDate(v: unknown): string {
  const s = txt(v); let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); let y = "", mo = "", d = "";
  if (m) [, y, mo, d] = m; else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) { d = m[1].padStart(2, "0"); mo = m[2].padStart(2, "0"); y = m[3]; } else return "";
  const t = new Date(`${y}-${mo}-${d}T00:00:00Z`);
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === `${y}-${mo}-${d}` ? `${y}-${mo}-${d}` : "";
}
export function financialYear(iso: string): string {
  const y = Number(iso.slice(0, 4)), a = Number(iso.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(a).slice(2)}-${String(a + 1).slice(2)}`;
}
/** "FSIV-AF/26-27/1388" -> branch AF, year 26-27. */
export function readDocId(id: string): { branch: string; fy: string } {
  const m = /^(?:FSIV|SOT)-([A-Z0-9]+)\/(\d{2}-\d{2})\/\d+$/.exec(id);
  return m ? { branch: m[1], fy: m[2] } : { branch: "", fy: "" };
}

export type Post = { voucher_no: string; received_at: string; token_ok: boolean; raw: any; times?: number };
/** One stored post -> one invoice, its carton lines grouped by item, unit and rate. */
export function toInvoice(p: Post, register: Invoice["register"] = "sales"): Invoice {
  const raw = p.raw || {}, id = txt(raw.voucher_no || p.voucher_no), doc = readDocId(id);
  const by = new Map<string, Line & { b: Set<string>; s: Map<string, { batch: string; qty: number; amount: number; tax: number }> }>(), badRows: string[] = [], amountErrors: string[] = [];
  const items: any[] = Array.isArray(raw.items) ? raw.items : [];
  let taxable = 0, cgst = 0, sgst = 0, igst = 0;
  items.forEach((it, i) => {
    const name = txt(it?.name), code = txt(it?.code), qty = num(it?.qty), baseQty = num(it?.base_qty), rate = num(it?.rate), amount = num(it?.amount);
    if (!name || !(qty > 0)) badRows.push(`line ${i + 1}${name ? " " + name : ""}: ${!name ? "no product name" : "quantity is 0"}`);
    if (Math.abs(rate * baseQty - amount) > Math.max(0.05, amount * 0.001)) amountErrors.push(`line ${i + 1} ${name}`);
    const k = [code, name, txt(it?.unit_name), rate, qty ? baseQty / qty : 0].join("\u0001");
    let g = by.get(k);
    if (!g) by.set(k, (g = { code, name, hsn: txt(it?.hsn), unit: txt(it?.unit_name), qty: 0, baseQty: 0, rate, amount: 0, cgst: 0, sgst: 0, igst: 0, cartons: 0, batches: 0, batchNos: [], b: new Set(), s: new Map() }));
    g.qty += qty; g.baseQty += baseQty; g.amount += amount; g.cgst += num(it?.cgsttax_amount); g.sgst += num(it?.sgsttax_amount); g.igst += num(it?.igsttax_amount); g.cartons++; if (txt(it?.batch_no)) g.b.add(txt(it?.batch_no));
    const bn = txt(it?.batch_no), o = g.s.get(bn) || { batch: bn, qty: 0, amount: 0, tax: 0 }; o.qty += qty; o.amount += amount; o.tax += num(it?.cgsttax_amount) + num(it?.sgsttax_amount) + num(it?.igsttax_amount); g.s.set(bn, o);
  });
  const lines = [...by.values()].map(({ b, s, ...l }) => ({ ...l, qty: Math.round(l.qty * 1e4) / 1e4, amount: r2(l.amount), cgst: r2(l.cgst), sgst: r2(l.sgst), igst: r2(l.igst), batches: b.size, batchNos: [...b], split: [...s.values()].map((x) => ({ batch: x.batch, qty: Math.round(x.qty * 1e4) / 1e4, amount: r2(x.amount), tax: r2(x.tax) })) }));
  for (const l of lines) { taxable += l.amount; cgst += l.cgst; sgst += l.sgst; igst += l.igst; }
  const date = parseDate(raw.voucher_date);
  return { documentId: id, branch: doc.branch, financialYear: doc.fy, company: txt(raw.company), register, date, rawDate: txt(raw.voucher_date),
    party: { code: txt(raw.party?.code), name: txt(raw.party?.name), gstin: txt(raw.party?.gstin).toUpperCase() }, warehouse: txt(raw.warehouse), lines, sourceLines: items.length,
    taxable: r2(taxable), cgst: r2(cgst), sgst: r2(sgst), igst: r2(igst), total: r2(taxable + cgst + sgst + igst),
    receivedAt: p.received_at, timesSent: p.times || 1, authentic: p.token_ok === true, badRows, amountErrors };
}

export const partyKey = (i: Invoice) => "party:" + (i.party.code || norm(i.party.name));
export const itemKey = (l: Line) => "item:" + (l.code || norm(l.name));
/** Ledger roles and choices a person has to confirm once per Tally company. */
export const ROLES: Record<string, string> = { sales_intra: "Sales ledger, same state", sales_inter: "Sales ledger, other state", cgst: "CGST output ledger", sgst: "SGST output ledger", igst: "IGST output ledger", round_off: "Round-off ledger", transfer: "Branch transfer ledger" };
/** What the PACT import writes in PACTKind, as AllsurePACTImport.tdl lists it. */
export const KIND = { sales: "Sales", outward: "Outward to Outlets" } as const;

/** One invoice may be let through for a test, as the owner decided for that invoice (a row "test:<doc no>" that no page can write).
 *  Only while posting is limited to a TEST company; for a live company the row is ignored. Each use is written on the review as TEST ONLY. */
export type TestException = { date?: string; zeroItems?: string[]; supply?: "inter" | "intra"; notInListYet?: boolean };
export const TEST_ONLY = "TEST ONLY: ";
/** PACT holds some costs per kilo in the place of the cost per gram: Penne Pasta 10 Kg at 8,00,000. More than 5 rupees per gram, ml or piece of a pack of 100 or more is not believed. */
export const oddCost = (l: Pick<Line, "name" | "unit" | "qty" | "baseQty" | "amount">): boolean => {
  if (!(l.qty > 0) || !(l.baseQty > 0) || l.baseQty / l.qty < 100 || l.amount / l.baseQty <= 5) return false;
  return /\d\s*(kgs?|gms?|g|ml|ltrs?|lts)\b/i.test(l.name) || /^(kgs?|gms?|ltrs?|lts|ml)\b/i.test(l.unit) || l.amount / l.qty > 10000;
};
/** Every check. `ready` only when nothing at all is open. */
export function check(inv: Invoice, ctx: Ctx): Checked {
  const issues: Issue[] = [], notes: string[] = [], S = ctx.settings || {}, M = ctx.masters;
  const add = (code: string, message: string, action?: Issue["action"]) => { if (!issues.some((x) => x.message === message)) issues.push(action ? { code, message, action } : { code, message }); };
  const opt = inv.register === "sales" && !!ctx.optional && !!ctx.pactItems, verify: string[] = [];
  /** Stops it, or only makes it Optional. */
  const may = (code: string, message: string) => { if (!opt) add(code, message); else if (!verify.includes(message)) verify.push(message); };
  if (opt && ctx.hsn) { const lines = inv.lines.map((l) => { const h = /^(\d{4}|\d{6}|\d{8})$/.test(l.hsn) ? "" : ctx.hsn![l.code] || ctx.hsn![norm(l.name)] || ""; return h ? { ...l, hsn: h } : l; }), n = lines.filter((l, i) => l !== inv.lines[i]).length; if (n) { inv = { ...inv, lines }; notes.push(`The HSN code of ${n} item(s) is from PACT's own product list.`); } }
  const X: TestException = (ctx.testMode && ctx.dest && (/\btest\b/i.test(ctx.dest.name) || ctx.dest.name === "Allsure PACT Import") && S["test:" + inv.documentId]) || {};
  const vDate = X.date && parseDate(X.date) ? X.date : inv.date;
  if (vDate !== inv.date) notes.push(`${TEST_ONLY}the Tally entry is dated ${vDate}, because this Tally is in Educational mode. The real invoice date is ${inv.date}; it is written in the narration.`);
  const led = (n: string) => M?.ledgers.find((l) => l.name === n);

  const out = inv.register === "outward";
  // ---- the source document
  if (inv.hold) add("final", inv.hold); else if (inv.how) notes.push(`Confirmed as finished: ${inv.how}.`);
  if (!inv.authentic) add("source", "PACT sent this only with the old key, so it is not a verified copy. Ask PACT to send it again.");
  if (!inv.branch || !inv.financialYear) add("source", `Invoice number "${inv.documentId}" is not in the usual form ${out ? "SOT" : "FSIV"}-<branch>/<year>/<number>.`);
  if (!inv.date) add("date", `Invoice date "${inv.rawDate}" could not be read.`);
  else if (inv.financialYear && financialYear(inv.date) !== inv.financialYear) add("date", `Date ${inv.date} is not in financial year ${inv.financialYear} of the invoice number.`);
  if (/^\d{1,2}\//.test(inv.rawDate)) notes.push(`PACT sent the date as ${inv.rawDate}; read as day/month/year.`);
  if (!inv.sourceLines) add("lines", "PACT sent no item lines.");
  const empty = (l: Line) => opt && !(l.qty > 0) && !l.amount && !!l.name, left = inv.lines.filter(empty);   // PACT's empty placeholder lines: no quantity and no value
  if (left.length && inv.badRows.every((x) => x.endsWith("quantity is 0")) && inv.lines.every((l) => l.qty > 0 || empty(l)) && left.length < inv.lines.length) { inv = { ...inv, lines: inv.lines.filter((l) => !empty(l)) }; may("lines", `PACT has line(s) with quantity 0 and no value, they are left out: ${[...new Set(left.map((l) => l.name))].slice(0, 3).join("; ")}.`); }
  else if (inv.badRows.length) add("lines", `${inv.badRows.length} line(s) not complete: ${inv.badRows.slice(0, 3).join("; ")}`);
  if (inv.amountErrors.length) may("amount", `Amount is not rate x quantity on ${inv.amountErrors.length} line(s): ${inv.amountErrors.slice(0, 3).join("; ")}`);
  const free = (l: Line) => !l.amount && (opt || !!X.zeroItems?.includes(l.code)), zero = inv.lines.filter((l) => !l.amount && (opt || !free(l)));
  if (!opt) for (const l of inv.lines.filter(free)) notes.push(`${TEST_ONLY}${l.name} has no price in PACT and goes in with its quantity at 0.`);
  if (inv.sourceLines && zero.length === inv.lines.length) may("amount", "PACT sent no price: every line is 0.");
  else if (zero.length) may("amount", `${zero.length} item(s) have no price in PACT: ${zero.slice(0, 3).map((l) => l.name).join("; ")}`);
  const dear = out ? inv.lines.filter(oddCost) : [];
  if (dear.length) add("amount", `${dear.length} item(s) have a cost in PACT that cannot be right: ${dear.slice(0, 3).map((l) => `${l.name} at ${money(r2(l.amount / l.qty))} per ${l.unit || "unit"}`).join("; ")}. Correct the cost in PACT.`);
  const noHsn = inv.lines.filter((l) => l.amount && !/^(\d{4}|\d{6}|\d{8})$/.test(l.hsn)), noCode = inv.lines.filter((l) => !l.code);
  const partySet = S[partyKey(inv)]?.tally as string | undefined, partyLed = partySet ? led(partySet) : undefined;
  const g = inv.party.gstin || (out ? partyLed?.gstin || "" : ""), gOk = !!g && gstinOk(g), stName = partyLed?.state || "", st = gOk ? g.slice(0, 2) : Object.keys(STATES).find((k) => norm(STATES[k]) === norm(stName)) || "";
  const transfer = out && st === ctx.companyState, noTax = !(inv.cgst + inv.sgst + inv.igst);   // same state = the same GST registration: a branch transfer, no GST (owner, 30 Dec 2026)
  const own = !out && !!ctx.pactItems;
  const noHsn2 = opt ? inv.lines.filter((l) => !/^(\d{4}|\d{6}|\d{8})$/.test(l.hsn)) : [];
  if (opt) { if (noHsn2.length) may("hsn", `${noHsn2.length} item(s) have no HSN code in PACT: ${noHsn2.slice(0, 3).map((l) => l.name).join("; ")}`); }
  else if (noHsn.length && own) notes.push(`PACT sent no correct HSN code for ${noHsn.length} item(s): ${noHsn.slice(0, 3).map((l) => l.name).join("; ")}. They go in without an HSN code; nothing is made up.`);
  else if (noHsn.length && !transfer) add("hsn", `${noHsn.length} item(s) have no correct HSN code in PACT: ${noHsn.slice(0, 3).map((l) => l.name).join("; ")}`);
  if (noCode.length) may("lines", `${noCode.length} item(s) have no product code in PACT: ${noCode.slice(0, 3).map((l) => l.name).join("; ")}`);
  if (inv.timesSent > 1) notes.push(`PACT sent this document ${inv.timesSent} times. They are kept as one record, and only the finished copy can be posted.`);
  notes.push("PACT does not send an invoice total, so the total here is the sum of the lines and tax.");

  if (inv.branch === "TEST" && ctx.dest && !/\btest\b/i.test(ctx.dest.name)) add("company", "This is a made-up test invoice. It can only go into a TEST company.");
  // ---- posted in PACT? (its own "Detail Factory Sales Invoices" list, read by the existing sync)
  const P = out ? null : ctx.posted;
  const flat = inv.lines.filter((l) => l.rate === 1 && l.amount > 0);
  if (flat.length) notes.push(`PACT's rate is exactly 1 for ${flat.length} item(s): ${flat.slice(0, 3).map((l) => l.name).join("; ")}. That can be a filler price. Compare it with the real price before approving.`);
  if (inv.branch === "TEST") notes.push("Made-up test invoice, not from PACT.");
  else if (out) { /* its proof is the outward report, in inv.hold */ }
  else if (!P) add("posted", "PACT's posted invoice list could not be read, so posted / cancelled is not confirmed.");
  else if (inv.date && inv.date > P.to && X.notInListYet) notes.push(`${TEST_ONLY}PACT's posted invoice list is read only up to ${P.to}, so posted / cancelled is not confirmed.`);
  else if (inv.date && (inv.date > P.to || inv.date < P.from)) add("posted", `PACT's posted invoice list is read only up to ${P.to}. Wait for the next sync.`);
  else {
    const q = P.docs.get(inv.documentId);
    if (!q) add("posted", "Not in PACT's posted invoice list (cancelled, deleted or not posted).");
    else {
      if (q.items !== inv.sourceLines) add("posted", `PACT's list has ${q.items} lines, this copy has ${inv.sourceLines}.`);
      if (q.date !== inv.date) add("posted", `PACT's list has the date ${q.date}.`);
      if (norm(q.party) !== norm(inv.party.name)) add("posted", `PACT's list has the customer "${q.party}".`);
    }
  }

  // ---- place of supply and tax
  if (g && !gOk) may("gstin", `Customer GSTIN ${g} is not a valid GSTIN. Correct it in PACT.`);
  const supply: Checked["supply"] = !st ? X.supply || "" : st === ctx.companyState ? "intra" : "inter";
  if (!st && X.supply) notes.push(`${TEST_ONLY}the customer's state is not known. ${X.supply === "inter" ? "IGST" : "CGST / SGST"} is used, as PACT charged it.`);
  else if (!st) may("tax", "The customer's state is not known (no valid GSTIN in PACT, no state on the linked Tally ledger), so the GST type cannot be checked.");
  const cs = inv.cgst + inv.sgst;
  if (cs && inv.igst) may("tax", "PACT charged both IGST and CGST / SGST.");
  if (transfer && !noTax) add("tax", "PACT charged GST on a branch transfer in the same state.");
  if (out && supply === "inter" && noTax) add("tax", "This outlet is in another state, so it is a sale with IGST. PACT sends only the cost of the goods, no sale price and no GST. It is posted when PACT sends both.");
  if (supply === "intra" && inv.igst) may("tax", `Same-state customer (${STATES[st] || "state not known"}) but PACT charged IGST.`);
  if (supply === "inter" && cs) may("tax", `Other-state customer (${STATES[st] || "state not known"}) but PACT charged CGST / SGST.`);
  // Tally needs one sales ledger also when the state is not known: by the GST PACT charged, else by the state number PACT sent, else the same-state one. Accounts verifies it.
  const side: Checked["supply"] = supply || (!opt ? "" : inv.igst ? "inter" : cs ? "intra" : STATES[g.slice(0, 2)] && g.slice(0, 2) !== ctx.companyState ? "inter" : "intra");
  if (!supply && side) may("tax", `It is on the ledger "${ROLES[side === "intra" ? "sales_intra" : "sales_inter"]}" until the state is verified.`);
  if (Math.abs(inv.cgst - inv.sgst) > 0.05) may("tax", `CGST ${money(inv.cgst)} and SGST ${money(inv.sgst)} are not equal.`);

  // ---- links to Tally, all confirmed by a person
  if (!ctx.dest) add("company", "No Tally company is connected.");
  if (!M) add("masters", "Tally ledgers and items have not been read yet.");
  const partyStop = S[partyKey(inv)]?.stop as string | undefined, partyWhy = S["why:" + partyKey(inv)] as string | undefined;
  if (partyStop) add("party", `Ledger mapping needs review: ${partyStop}`, "party");
  if (!partySet) add("party", `Customer "${inv.party.name}" is not linked to a Tally ledger.${partyWhy ? " " + partyWhy : ""}`, "party");
  else if (M && !partyLed) add("party", `Tally ledger "${partySet}" does not exist any more.`, "party");
  else if (gOk && partyLed?.gstin && partyLed.gstin !== g) add("party", `GSTIN in PACT ${g} is not the one on the Tally ledger ${partyLed.gstin}.`, "party");
  else if (!inv.party.gstin && partyLed?.gstin && !out) may("gstin", `PACT sent no GSTIN, but the Tally ledger "${partySet}" has ${partyLed.gstin}.`);
  const role = (r: string) => {
    const n = S["role:" + r]?.tally as string | undefined;
    if (!n) add("ledger", `${ROLES[r]} is not chosen.`, "role"); else if (M && !led(n)) add("ledger", `Tally ledger "${n}" (${ROLES[r]}) does not exist.`, "role");
    return n || "";
  };
  const salesLed = transfer ? role("transfer") : side ? role(side === "intra" ? "sales_intra" : "sales_inter") : "";
  const ledgers: Voucher["ledgers"] = [];
  if (inv.cgst) ledgers.push({ ledger: role("cgst"), amount: inv.cgst, role: "CGST" });
  if (inv.sgst) ledgers.push({ ledger: role("sgst"), amount: inv.sgst, role: "SGST" });
  if (inv.igst) ledgers.push({ ledger: role("igst"), amount: inv.igst, role: "IGST" });

  const ref = S.reference, entry: "inventory" | "accounting" = ref?.entry === "accounting" ? "accounting" : "inventory";
  if (!ref?.entry) add("reference", "No correct Sales voucher from this Tally company has been confirmed as the pattern yet.", "reference");
  const vt = S[transfer ? "choice:transfer_type" : "choice:voucher_type"]?.value as string | undefined, numbering = S["choice:numbering"]?.value as string | undefined, rounding = S["choice:round_off"]?.value as string | undefined;
  if (!vt) add("choice", transfer ? "The Tally voucher type for branch transfers is not chosen." : "The Tally voucher type for sales is not chosen.", "choice");
  else if (M && !M.voucherTypes.some((v) => v.name === vt)) add("choice", `Voucher type "${vt}" is not in Tally.`, "choice");
  else if (ref?.type && ref.type !== vt && !transfer) add("reference", `The confirmed pattern is a "${ref.type}" voucher, not "${vt}".`, "reference");
  if (opt && zero.length && entry === "inventory" && M && !M.voucherTypes.find((v) => v.name === vt)?.zero) add("zero", `Tally does not keep product lines of ₹0: "Allow zero-valued transactions" is off in the voucher type "${vt}". PACT has no price on ${zero.length} product(s). It goes in by itself when that setting is on or PACT has the prices.`);
  if (!numbering) add("choice", "Voucher numbering is not chosen (PACT number or Tally's own).", "choice");
  const vtNo = M?.voucherTypes.find((v) => v.name === vt)?.numbering || "";
  if (!transfer && numbering === "pact" && vtNo && !/manual/i.test(vtNo)) add("choice", `Tally's "${vt}" voucher type gives its own numbers, so the PACT number would not be kept. Choose Tally numbering, or a voucher type with manual numbering.`, "choice");
  if (!rounding) add("choice", "Round-off is not chosen (exact paise, or to the rupee as in Tally).", "choice");

  const lines: Voucher["lines"] = [], missing: string[] = [], links = own ? pactLinks(inv.lines, S, M, itemKey, opt) : null, make = new Map<string, NewItem>();
  for (const l of inv.lines) {
    const p = links?.get(pactKey(l));
    if (p) {   // PACT's own product, quantity and unit
      if (p.stop) add("item", p.stop, "item"); if (p.verify) may("item", p.verify); if (p.make && !p.stop) make.set(p.make.key, p.make);
      const it = M?.items.find((x) => x.name === p.tally), tax = l.cgst + l.sgst + l.igst;
      if (it && l.amount && (it.gst === null || it.gst === undefined)) { if (opt && tax > 0) notes.push(`Tally item "${it.name}" has no GST rate; the GST of PACT is used.`); else may("tax", `Tally item "${it.name}" has no GST rate, so the tax on it cannot be checked.`); }
      else if (it && l.amount && Math.abs((l.amount * it.gst!) / 100 - tax) > Math.max(0.05, 0.01 * l.cartons)) may("tax", `${l.name}: PACT GST is ${Math.round((tax / l.amount) * 10000) / 100}%, Tally item has ${it.gst}%.`);
      lines.push({ item: p.tally, qty: l.qty, unit: p.unit, amount: l.amount, ledger: salesLed, ...(free(l) ? { free: true } : {}) }); continue;
    }
    if (own && !l.unit) { add("lines", `${l.name}: PACT sent no unit.`); continue; }
    if (own && ((!l.code && !opt) || (!l.amount && !free(l)))) continue;   // no code or no price: written above already
    const m = S[itemKey(l)] as { tally: string; basis: "pack" | "base"; factor: number; pactUnit?: string } | undefined;
    const it = m ? M?.items.find((x) => x.name === m.tally) : undefined;
    if (!m) { missing.push(l.name); }
    else if (M && !it) add("item", `Tally item "${m.tally}" does not exist any more.`, "item");
    else if (m.pactUnit && norm(m.pactUnit) !== norm(l.unit)) add("item", `${l.name}: linked for unit ${m.pactUnit}, but PACT sent ${l.unit}.`, "item");
    else if (it && norm(it.unit) === norm(l.unit) && !(m.factor === 1 && m.basis === "pack")) add("item", `${l.name}: PACT and Tally both use ${l.unit}, so the quantity must stay the same. Link it again.`, "item");
    const tax = l.cgst + l.sgst + l.igst, pct = l.amount ? (tax / l.amount) * 100 : 0;
    if (it && l.amount && !transfer && !(out && noTax)) {
      if (it.gst === null || it.gst === undefined) add("tax", `Tally item "${it.name}" has no GST rate, so the tax on it cannot be checked.`);
      else if (Math.abs((l.amount * it.gst) / 100 - tax) > Math.max(0.05, 0.01 * l.cartons)) add("tax", `${l.name}: PACT GST is ${Math.round(pct * 100) / 100}%, Tally item has ${it.gst}%.`);
    }
    lines.push({ item: m?.tally || "", qty: m ? Math.round((m.basis === "base" ? l.baseQty : l.qty) * m.factor * 1e4) / 1e4 : 0, unit: it?.unit || "", amount: l.amount, ledger: salesLed, ...(free(l) ? { free: true } : {}) });
  }
  if (make.size) notes.push(`${make.size} new stock item(s) are made in Tally under "${PACT_GROUP}" with PACT's product and unit: ${[...make.values()].slice(0, 3).map((x) => x.name).join("; ")}${make.size > 3 ? " ..." : ""}`);
  if (missing.length) add("item", `${missing.length} item(s) not linked to a Tally item: ${missing.slice(0, 3).join("; ")}${missing.length > 3 ? " ..." : ""}`, "item");

  let total = inv.total, roundOff = 0;
  if (rounding === "rupee") { roundOff = r2(Math.round(total) - total); if (roundOff) { ledgers.push({ ledger: role("round_off"), amount: roundOff, role: "Round off" }); total = r2(total + roundOff); } }
  if (rounding === "exact" && total % 1) notes.push("PACT sends no round-off; the total is posted with paise.");
  if (total > 0) {
    const cr = r2(lines.reduce((s, l) => s + l.amount, 0) + ledgers.reduce((s, l) => s + l.amount, 0));
    if (Math.abs(cr - total) > 0.005) add("balance", `Debit ${money(total)} and credit ${money(cr)} do not match.`);
  }

  // ---- already in Tally?  regular and optional; PACT number in the narration tag or in the PACTDocNo field
  let inTally: TallyVoucher | null = null;
  if (!ctx.vouchers) add("existing", `${UNREAD} for this invoice yet.`);
  else if (inv.date && ((ctx.vouchersFrom || "9999") > inv.date || (ctx.vouchersTo || "") < inv.date)) add("existing", `${UNREAD} for this date yet.`);
  else {
    const hits = ctx.vouchers.filter((v) => (v.tagDoc === inv.documentId && v.tagRegister === inv.register) || (v.udfDoc === inv.documentId && (!v.udfKind || norm(v.udfKind) === norm(KIND[inv.register]))));
    const live = hits.filter((v) => !v.cancelled);
    if (live.length > 1) add("existing", `${live.length} vouchers in Tally carry this PACT number.`);
    else if (live.length === 1) {
      inTally = live[0]; const v = live[0], d: string[] = [];
      if (v.date !== vDate) d.push(`date ${v.date}`);
      if (Math.abs(v.amount - total) > 0.005) d.push(`amount ${money(v.amount)}, now ${money(total)}`);
      if (partySet && norm(v.party) !== norm(partySet)) d.push(`party ${v.party}`);
      if (d.length) { add("existing", `Already in Tally (${v.type} ${v.number}${v.optional ? ", optional" : ""}) but different: ${d.join("; ")}.`); inTally = null; }
    } else if (hits.length) add("existing", "This invoice was posted before and then cancelled in Tally.");
    else {
      const num1 = ctx.vouchers.find((v) => !v.cancelled && v.number === inv.documentId);
      if (num1) add("existing", `Tally already has ${num1.type} ${num1.number} without a PACT mark.`);
      const twin = partySet && inv.total ? ctx.vouchers.find((v) => !v.cancelled && !v.tagDoc && !v.udfDoc && norm(v.party) === norm(partySet) && v.date === vDate && Math.abs(v.amount - total) < 1) : undefined;
      if (twin && twin !== num1) add("existing", `May be a duplicate: Tally has ${twin.type} ${twin.number} for the same party, date and amount.`);
    }
  }
  if (ctx.book && !inTally) {
    const b = ctx.book.get(inv.documentId);
    if (b?.in) { inTally = { guid: b.in.guid, masterId: "", date: b.in.date, type: b.in.type, number: b.in.number, party: b.in.party, amount: b.in.amount, optional: false, cancelled: false, tagRegister: "", tagDoc: "", udfDoc: "", udfKind: "" }; notes.push(`Entered in Tally by hand as ${b.in.type} ${b.in.number} of ${b.in.date}, ${money(b.in.amount)} (${b.in.how.toLowerCase()}). It must not be posted again.`); }
    else if (!b || b.stop) add("books", b ? b.stop : "It has not been compared with the Tally books yet.");
  }
  const voucher: Voucher = { register: inv.register, ...(inv.content ? { src: inv.content } : {}), docNo: inv.documentId, date: vDate, voucherType: vt || "", number: (transfer ? /manual/i.test(vtNo) : numbering === "pact") ? inv.documentId : "", party: partySet || "", gstin: gOk ? g : "", state: st ? STATES[st] : "", entry, lines, ledgers, total, ...(make.size ? { newItems: [...make.values()] } : {}), approvedBy: ctx.approver || "", ...(verify.length ? { optional: true, verify: verify.map((x) => x.slice(0, 300)), testNote: `OPTIONAL, to be verified by Accounts: ${verify.join(" | ")}`.slice(0, 600) } : {}), ...(vDate !== inv.date ? { testNote: `TEST entry. PACT invoice date ${inv.date}.` } : {}) };
  if (inTally) return { status: "in_tally", issues: [], notes, voucher: null, supply, roundOff, total, inTally, proposal: voucher };
  return { status: issues.length ? "review" : "ready", issues, notes, voucher, supply, roundOff, total, inTally: null, proposal: voucher, ...(verify.length ? { verify } : {}) };
}

/** Is every name on the invoice linked to Tally? */
export function mapping(inv: Invoice, S: Settings) { return { party: !!S[partyKey(inv)], items: inv.lines.filter((l) => S[itemKey(l)]).length, of: inv.lines.length }; }

/** Issue text when Tally was simply not read for this period: nothing about the invoice changed, so an approval stays. */
export const UNREAD = "Tally has not been checked";
export const onlyUnread = (issues: { message: string }[]) => issues.length > 0 && issues.every((x) => x.message.startsWith(UNREAD));
/** Tally is kept for ONE period. Two people on different dates must not wipe each other's, so a new reading also covers the last one, up to `max` days. */
export function readWindow(want: { from: string; to: string }, had: { from?: string; to?: string } | null, max = 75) {
  if (!had?.from || !had?.to) return want;
  const from = had.from < want.from ? had.from : want.from, to = had.to > want.to ? had.to : want.to;
  return Date.parse(to) - Date.parse(from) <= max * 86400000 ? { from, to } : want;
}

/** What a person reviews. Any change in the invoice, the links or the company gives another text, so the approval ends. */
export function fingerprintText(inv: Invoice, c: Checked, dest: { guid: string } | null): string {
  const { receivedAt, timesSent, hold, how, log, ...src } = inv; const v = c.voucher ? { ...c.voucher, approvedBy: "" } : null;
  return JSON.stringify([dest?.guid || "", src, v]);
}
