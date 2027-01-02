/**
 * "Edit & Approve" (owner, 2 Jan 2027): an approver looks at one pending document, corrects it and sends it to Tally as an OPTIONAL voucher, whatever the
 * automatic checks said. Pure, tested in tests/pact-tally-manual.test.mjs. What stays: what Tally itself needs (a ledger, an item, a unit, a quantity, a value, the
 * dates its licence accepts) and one voucher per PACT document. Nothing that is missing is filled in here: the person types it or the document does not go.
 * Only the company below, by its exact name; the Windows connector has the same rule (connector/pact-tally/core.js).
 */
import { gstinOk, itemKey, parseDate, partyKey, STATES, type Checked, type Invoice, type Line, type Masters, type Settings, type Voucher } from "./validate.ts";
import { GST_RATES, pactKey, pactName, PACT_GROUP, rateOf, type NewItem } from "./pactItems.ts";
import { EDU_DAYS } from "./auto.ts";

export const MANUAL_COMPANY = "PACT Test Company", MANUAL_FROM = "1.9.0", /** the connector that saves an automatic Sales Invoice as Optional */ OPTIONAL_FROM = "1.10.0";
export type Kind = "" | "intra" | "inter" | "transfer";
export const KINDS: Record<Exclude<Kind, "">, string> = { intra: "Sale, same state", inter: "Sale, other state", transfer: "Branch transfer" };
export type FormLine = { n: number; code: string; name: string; hsn: string; unit: string; qty: number; amount: number; gst: number | null; tally: string };
export type Form = { date: string; party: string; gstin: string; kind: Kind; lines: FormLine[]; cgst: number; sgst: number; igst: number; roundOff: number; zero: boolean };
export type Change = { where: string; field: string; from: string; to: string };
export type Manual = Voucher & { manual: true; optional: true };

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100, r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const sp = (v: unknown, n = 200) => String(v ?? "").replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n), low = (v: unknown) => sp(v).toLowerCase();
const HSN = /^(\d{4}|\d{6}|\d{8})$/, UNIT = /^[A-Za-z][A-Za-z0-9 .\-]{0,15}$/;
export const atLeast = (version: unknown, min: string): boolean => { const a = String(version || "").split(".").map(Number), b = min.split(".").map(Number); if (a.length < 3 || a.some((x) => !Number.isFinite(x))) return false; for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true; };

/** The Tally item that already stands for this product in this unit: the one made from PACT, else the linked one when unit (and GST, if PACT sent it) are the same. */
function known(l: Line, S: Settings, M: Masters | null): string {
  const own = l.code && M?.items.find((i) => i.key === pactKey(l)); if (own) return low(own.unit) === low(l.unit) ? own.name : "";
  const k = S[itemKey(l)], it = k?.tally && k.factor === 1 && k.basis === "pack" ? M?.items.find((i) => i.name === k.tally) : undefined, rate = rateOf([l]);
  return it && low(it.unit) === low(l.unit) && (rate === null || it.gst === rate) ? it.name : "";
}
/** The document as PACT has it, in the shape of the form. The ledger, item and kind are what the automatic mapping found; empty when it found none. */
export function formOf(inv: Invoice, c: Pick<Checked, "supply" | "roundOff">, S: Settings, M: Masters | null): Form {
  const led = String(S[partyKey(inv)]?.tally || "");
  return { date: inv.date, party: M?.ledgers.some((x) => x.name === led) ? led : "", gstin: inv.party.gstin, kind: c.supply === "intra" && inv.register === "outward" ? "transfer" : c.supply, cgst: inv.cgst, sgst: inv.sgst, igst: inv.igst, roundOff: c.roundOff || 0, zero: false,
    lines: inv.lines.map((l, i) => ({ n: i + 1, code: l.code, name: l.name, hsn: l.hsn, unit: l.unit, qty: l.qty, amount: l.amount, gst: rateOf([l]), tally: known(l, S, M) })) };
}
/** Only known fields, as clean text and numbers. null = not a form. */
export function readForm(x: any): Form | null {
  if (!x || typeof x !== "object" || !Array.isArray(x.lines) || x.lines.length > 1500) return null;
  const n = (v: unknown) => (v === "" || v === null || v === undefined ? 0 : Number(v));
  return { date: parseDate(x.date), party: sp(x.party), gstin: sp(x.gstin, 20).toUpperCase(), kind: x.kind in KINDS ? x.kind : "", cgst: r2(n(x.cgst)), sgst: r2(n(x.sgst)), igst: r2(n(x.igst)), roundOff: r2(n(x.roundOff)), zero: x.zero === true,
    lines: x.lines.map((l: any) => ({ n: Number(l?.n), code: sp(l?.code, 40), name: sp(l?.name, 150), hsn: sp(l?.hsn, 12), unit: sp(l?.unit, 20), qty: r4(n(l?.qty)), amount: r2(n(l?.amount)), gst: l?.gst === null || l?.gst === undefined || l?.gst === "" ? null : Number(l.gst), tally: sp(l?.tally) })) };
}
const HEAD: [keyof Form, string][] = [["date", "Invoice date"], ["party", "Tally ledger"], ["gstin", "Party GSTIN"], ["kind", "Posted as"], ["cgst", "CGST"], ["sgst", "SGST"], ["igst", "IGST"], ["roundOff", "Round-off"]];
const COLS: [keyof FormLine, string][] = [["name", "Product name"], ["code", "Product code"], ["hsn", "HSN"], ["qty", "Quantity"], ["unit", "UOM"], ["amount", "Amount"], ["gst", "GST %"], ["tally", "Tally item"]];
const show = (v: unknown, k?: string) => (k === "kind" && v ? KINDS[v as "intra"] : v === null || v === "" || v === undefined ? "(empty)" : String(v));
/** Every value the person sends that is not the one it started from. */
export function changesOf(a: Form, b: Form): Change[] {
  const out: Change[] = []; for (const [k, t] of HEAD) if (a[k] !== b[k]) out.push({ where: "Invoice", field: t, from: show(a[k], k), to: show(b[k], k) });
  for (const l of a.lines) {
    const m = b.lines.find((x) => x.n === l.n), where = `Line ${l.n} ${l.name}`; if (!m) { out.push({ where, field: "Line", from: `${l.qty} ${l.unit}, ${l.amount}`, to: "(removed)" }); continue; }
    for (const [k, t] of COLS) if (l[k] !== m[k]) out.push({ where, field: t, from: show(l[k]), to: show(m[k]) });
    const ra = l.qty ? r4(l.amount / l.qty) : 0, rb = m.qty ? r4(m.amount / m.qty) : 0; if (ra !== rb) out.push({ where, field: "Rate", from: String(ra), to: String(rb) });
  }
  if (b.zero) out.push({ where: "Invoice", field: "Lines without a price", from: "not allowed", to: "posted at 0" });
  return out;
}
export type Made = { errors: string[]; warnings: string[]; voucher: Manual | null; total: number };
/** The optional voucher, or what Tally still needs. */
export function makeVoucher(inv: Invoice, f: Form, o: { masters: Masters | null; settings: Settings; edu: boolean; approver: string }): Made {
  const errors: string[] = [], warnings: string[] = [], M = o.masters, S = o.settings, bad = (m: string) => { if (!errors.includes(m)) errors.push(m); };
  if (!M) return { errors: ["Tally's ledgers and items have not been read yet. Press Test connection first."], warnings, voucher: null, total: 0 };
  const led = (n: string) => M.ledgers.find((x) => x.name === n), role = (r: string, t: string) => { const n = String(S["role:" + r]?.tally || ""); if (!led(n)) bad(`The Tally ledger for ${t} is not chosen or does not exist.`); return n; };
  if (!f.date) bad("Enter the invoice date.");
  else if (o.edu && !EDU_DAYS.includes(f.date.slice(8))) bad("This Tally has no licence (Educational mode). It accepts only entries dated the 1st, 2nd or 31st of a month.");
  const P = led(f.party); if (!f.party) bad("Choose the Tally ledger of the party."); else if (!P) bad(`"${f.party}" is not a ledger in Tally. Ledgers are not created from here.`);
  if (!f.kind) bad("Choose how it is posted: sale in the same state, sale to another state, or branch transfer."); else if (f.kind === "transfer" && inv.register !== "outward") bad("A Sales Invoice cannot be posted as a branch transfer.");
  const sale = f.kind ? role(f.kind === "transfer" ? "transfer" : f.kind === "intra" ? "sales_intra" : "sales_inter", KINDS[f.kind].toLowerCase()) : "";
  const vt = String(S[f.kind === "transfer" ? "choice:transfer_type" : "choice:voucher_type"]?.value || ""), type = M.voucherTypes.find((v) => v.name === vt); if (f.kind && !type) bad("The Tally voucher type is not chosen or does not exist.");

  const made = new Map<string, NewItem>(), lines: Voucher["lines"] = []; if (!f.lines.length) bad("There is no product line left.");
  const nums = new Set(inv.lines.map((_, i) => i + 1)); if (f.lines.some((l) => !nums.delete(l.n))) bad("The lines are not those of this document. Close the window and open it again.");
  for (const l of f.lines) {
    const w = `Line ${l.n}${l.name ? ` (${l.name})` : ""}`; if (!l.name) bad(`${w}: enter the product name.`);
    if (!(l.qty > 0) || l.qty > 1e9) bad(`${w}: enter a quantity above 0.`); if (!l.unit) bad(`${w}: enter the UOM.`);
    if (!Number.isFinite(l.amount) || l.amount < 0 || l.amount > 1e11) bad(`${w}: the amount is not correct.`); else if (!l.amount && !f.zero) bad(`${w}: PACT sent no price. Enter the rate, or allow lines without a price.`);
    if (l.hsn && l.hsn !== "-" && !HSN.test(l.hsn)) bad(`${w}: the HSN code must have 4, 6 or 8 digits. It can also stay empty.`);
    if (l.gst !== null && l.gst !== 0 && !GST_RATES.includes(l.gst)) bad(`${w}: ${l.gst}% is not a GST rate.`);
    let item = l.tally ? M.items.find((i) => i.name === l.tally) : undefined, unit = l.unit, name = l.tally;
    if (l.tally && !item) bad(`${w}: "${l.tally}" is not an item in Tally. Choose one from the list, or leave it empty to make a new item.`);
    if (!l.tally && l.unit) {
      const key = pactKey(l); item = l.code ? M.items.find((i) => i.key === key) : undefined;
      if (!item) {   // a new stock item of its own, as for the automatic Sales Invoice
        const u = M.units.find((x) => low(x) === low(l.unit)) || l.unit, was = made.get(key), hsn = HSN.test(l.hsn) ? l.hsn : ""; name = pactName(l); unit = u;
        if (!l.code) bad(`${w}: enter the product code, or choose an item that is in Tally.`); else if (!UNIT.test(u)) bad(`${w}: the UOM "${l.unit}" cannot be made in Tally.`);
        else if (l.gst === null) bad(`${w}: this item is new in Tally. Choose its GST rate, or choose an item that is in Tally.`);
        else if (was && (was.gst !== l.gst || was.name !== name || (hsn && was.hsn && was.hsn !== hsn))) bad(`${w}: the same product and UOM is on another line with a different name, GST rate or HSN.`);
        else if (M.items.some((i) => low(i.name) === low(name))) bad(`${w}: Tally already has an item "${name}" that was not made from PACT. Choose it from the list.`);
        else made.set(key, { key, name, unit: u, gst: l.gst, hsn: hsn || was?.hsn || "" });
      }
    }
    if (item) { name = item.name; unit = item.unit; if (low(item.unit) !== low(l.unit)) bad(`${w}: the Tally item "${item.name}" is kept in ${item.unit}, not in ${l.unit || "(no UOM)"}. Choose another item, or change the quantity and the UOM.`); if (l.gst !== null && item.gst !== null && item.gst !== undefined && item.gst !== l.gst) warnings.push(`${w}: GST is ${l.gst}% here and ${item.gst}% on the Tally item.`); }
    lines.push({ item: name, qty: l.qty, unit, amount: l.amount, ledger: sale, ...(l.amount ? {} : { free: true }) });
  }
  const ledgers: Voucher["ledgers"] = []; for (const [k, t] of [["cgst", "CGST"], ["sgst", "SGST"], ["igst", "IGST"]] as const) { if (!Number.isFinite(f[k]) || f[k] < 0) bad(`${t} is not a correct amount.`); else if (f[k]) ledgers.push({ ledger: role(k, t), amount: f[k], role: t }); }
  if (!Number.isFinite(f.roundOff) || Math.abs(f.roundOff) > 1) bad("The round-off cannot be more than ₹1."); else if (f.roundOff) ledgers.push({ ledger: role("round_off", "round-off"), amount: f.roundOff, role: "Round off" });
  const total = r2(lines.reduce((s, l) => s + l.amount, 0) + ledgers.reduce((s, l) => s + l.amount, 0)); if (!(total > 0)) bad("The total is ₹0. Tally cannot save it without an amount.");
  const tax = r2(f.cgst + f.sgst + f.igst), want = f.lines.every((l) => l.gst !== null || !l.amount) ? r2(f.lines.reduce((s, l) => s + (l.amount * (l.gst || 0)) / 100, 0)) : null;
  if (f.kind === "transfer" ? tax > 0 : want !== null && Math.abs(want - tax) > Math.max(1, want * 0.005)) warnings.push(f.kind === "transfer" ? `GST of ${tax} is on a branch transfer.` : `GST is ${tax}, but the rates of the lines give ${want}.`);
  if ((f.cgst || f.sgst) && f.igst) warnings.push("It has IGST and also CGST / SGST."); if (f.kind === "intra" && f.igst) warnings.push("IGST on a sale in the same state."); if (f.kind === "inter" && (f.cgst || f.sgst)) warnings.push("CGST / SGST on a sale to another state.");
  const gOk = gstinOk(f.gstin); if (f.gstin && !gOk) warnings.push(`GSTIN ${f.gstin} is not valid, so it is left out of the voucher.`); if (gOk && P?.gstin && P.gstin !== f.gstin) warnings.push(`The Tally ledger has another GSTIN, ${P.gstin}.`);
  const manual = /manual/i.test(type?.numbering || ""), number = f.kind === "transfer" ? manual : S["choice:numbering"]?.value === "pact" && manual;
  const voucher: Manual = { manual: true, optional: true, register: inv.register, docNo: inv.documentId, date: f.date, voucherType: vt, number: number ? inv.documentId : "", party: f.party, gstin: gOk ? f.gstin : "", state: gOk ? STATES[f.gstin.slice(0, 2)] || "" : P?.state || "", entry: S.reference?.entry === "accounting" ? "accounting" : "inventory",
    lines, ledgers, total, ...(made.size ? { newItems: [...made.values()] } : {}), approvedBy: o.approver, testNote: `Manually approved as Optional.${f.date !== inv.date ? ` PACT invoice date ${inv.date || "not sent"}.` : ""}` };
  return { errors, warnings: [...new Set(warnings)], voucher: errors.length ? null : voucher, total };
}
export { PACT_GROUP };
