import { lostDecimal } from "@/lib/threeDecimals";
import { NextResponse } from "next/server";
import { BUYER_GST, BUYER_NAME } from "@/lib/validate";
import { gstinsClose, isDaySwap, isMisreadOf, isOurName } from "@/lib/buyer";
import { matchSupplier } from "@/lib/suppliers";
import { billHistory } from "@/lib/stockHistory";
import { readDates } from "@/lib/billDates";
import { checkDates, DATES_PROMPT, parseDateRead } from "@/lib/dateCheck";
import { scanSections, pdfPageImage, gstinValid, SECTIONS_NOTE, TOP_PROMPT, turnOf, type ScanImage, type Turn } from "@/lib/scanSections";

/**
 * Bill extraction (Phase-2 vision helper) — Google Gemini.
 * POST { fileUrl, page? } — a public URL of the uploaded scanned bill (PDF or image). A PDF is read one
 * page at a time (page, from 1), as one PDF often holds several bills; the reply carries its page count.
 * Returns structured bill fields so the "Add a bill" form can be auto-filled, plus `history`: the PACT product
 * each line matches in past purchases (or "review") and any PACT voucher already holding this invoice.
 *
 * Resilient to transient model overload (HTTP 503 "high demand" / 429): it tries
 * several current flash models newest-first and retries with backoff, so a busy
 * model never leaves the form blank.
 *
 * Uses the same GEMINI_API_KEY (or GOOGLE_API_KEY) as the stamp checker.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

let RESOLVED_MODELS: string[] | null = null;

function verOf(name: string): number {
  const m = (name || "").match(/gemini-(\d+(?:\.\d+)?)/i);
  return m ? parseFloat(m[1]) : 0;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function candidateModels(key: string): Promise<string[]> {
  if (process.env.GEMINI_VISION_MODEL) {
    return Array.from(new Set([process.env.GEMINI_VISION_MODEL, "gemini-flash-latest", "gemini-2.5-flash"]));
  }
  if (RESOLVED_MODELS) return RESOLVED_MODELS;
  let list: string[] = [];
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", {
      headers: { "x-goog-api-key": key },
    });
    if (r.ok) {
      const d = await r.json();
      const models: Array<{ name?: string; supportedGenerationMethods?: string[] }> = d?.models || [];
      list = models
        .filter(
          (m) =>
            (m.supportedGenerationMethods || []).includes("generateContent") &&
            /flash/i.test(m.name || "") &&
            !/lite|preview|exp|thinking|image|tts|audio|latest/i.test(m.name || "")
        )
        .map((m) => (m.name || "").replace(/^models\//, ""))
        .sort((a, b) => verOf(b) - verOf(a));
    }
  } catch {
    /* fall through to static fallbacks */
  }
  const picks = Array.from(new Set([...list.slice(0, 3), "gemini-flash-latest", "gemini-2.5-flash"]));
  RESOLVED_MODELS = picks.length ? picks : ["gemini-flash-latest"];
  return RESOLVED_MODELS;
}

// Try each candidate model, retrying transient overload (429/5xx) with backoff.
async function generate(
  key: string,
  models: string[],
  parts: unknown[],
  generationConfig: Record<string, unknown>
): Promise<{ ok: boolean; data?: any; model?: string; detail?: string }> {
  let detail = "no_models";
  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt++) {
      let r: Response;
      try {
        r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig }),
        });
      } catch (e) {
        detail = "fetch " + String(e).slice(0, 120);
        break;
      }
      if (r.ok) return { ok: true, data: await r.json(), model };
      const status = r.status;
      detail = "model=" + model + " HTTP " + status + " " + (await r.text().catch(() => "")).slice(0, 120);
      if (status === 429 || status >= 500) {
        await sleep(500 * Math.pow(2, attempt));
        continue;
      }
      break;
    }
  }
  return { ok: false, detail };
}

function mediaType(url: string, ct: string | null): string {
  if (ct && (ct.startsWith("image/") || ct === "application/pdf")) return ct.split(";")[0].trim();
  const u = url.toLowerCase().split("?")[0];
  if (u.endsWith(".pdf")) return "application/pdf";
  if (u.endsWith(".png")) return "image/png";
  if (u.endsWith(".webp")) return "image/webp";
  if (u.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

// DeepSeek vision (OpenAI-compatible). Preferred when DEEPSEEK_API_KEY is set.
// Model defaults to deepseek-flash (image input is built into it); override with DEEPSEEK_VISION_MODEL.
// Thinking is switched off: it can use up all of max_tokens and leave the reply empty.
async function deepseekRead(dsKey: string, images: ScanImage[], prompt: string): Promise<{ ok: boolean; data?: any; model?: string; detail?: string }> {
  const model = process.env.DEEPSEEK_VISION_MODEL || "deepseek-flash";
  let detail = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    let r: Response;
    try {
      r = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + dsKey },
        signal: AbortSignal.timeout(20000), // a stalled connection is retried
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 8192,
          thinking: { type: "disabled" },
          response_format: { type: "json_object" },
          messages: [
            {
              role: "user",
              content: [
                ...images.map((im) => ({ type: "image_url", image_url: { url: "data:" + im.mt + ";base64," + im.b64 } })),
                { type: "text", text: prompt },
              ],
            },
          ],
        }),
      });
    } catch (e) {
      // Dropped connection: try again before giving up.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      detail = "fetch " + String(e).slice(0, 120) + " " + String((e as any)?.cause?.code || "");
      await sleep(500 * Math.pow(2, attempt));
      continue;
    }
    if (r.ok) {
      const d = await r.json();
      const choice = d?.choices?.[0];
      const text: string = choice?.message?.content || "";
      const finishReason: string = choice?.finish_reason || "";
      return { ok: true, data: { text, finishReason }, model };
    }
    detail = "model=" + model + " HTTP " + r.status + " " + (await r.text().catch(() => "")).slice(0, 160);
    if (r.status === 429 || r.status >= 500) { await sleep(500 * Math.pow(2, attempt)); continue; }
    break;
  }
  return { ok: false, detail };
}

// Second, independent read of the fields that identify a bill, used to catch guessed small print.
const KEY_PROMPT =
  "This is a scanned Indian GST invoice." + SECTIONS_NOTE +
  "Copy these fields character by character, exactly as printed. The buyer is the 'Bill to' party, not a rubber stamp. " +
  'If a field is not readable return "" (null for grandTotal); never guess.\n' +
  'Return ONLY this JSON object: {"vendor": string (the seller, from the letterhead at the top; never the buyer, and never "Allsure", which is our own rubber stamp), "vendorGst": string, "invoice": string, "invoiceDate": string (the date exactly as printed, for example "09-12-2026"; do not convert it), "buyerGst": string, "grandTotal": number|null}';

const sameText = (a: unknown, b: unknown) => {
  const n = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return n(a) === n(b);
};

// How many of the vendor and buyer GSTINs pass the check digit in the main read (a full point each) or,
// failing that, in the second read (half a point).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function gstinScore(...reads: Array<{ ok: boolean; data?: any }>): number {
  const [a, b] = reads.map((r) => {
    try { return JSON.parse((String(r.data?.text || "").match(/\{[\s\S]*\}/) || ["{}"])[0]); } catch { return {}; }
  });
  // A GSTIN one or two characters off the one PACT has for that vendor is a print fault, not a sideways page.
  const known = [matchSupplier("", String(a.vendor || "")).supplier?.gstin || "", BUYER_GST];
  const ok = (v: unknown) => { const g = String(v ?? "").replace(/\s+/g, "").toUpperCase(); return gstinValid(g) || known.some((k) => gstinsClose(g, k)); };
  return (["vendorGst", "buyerGst"] as const).reduce((s, f) => s + (ok(a[f]) ? 1 : ok(b[f]) ? 0.5 : 0), 0);
}

// Rupees by which the lines, tax and charges miss the printed grand total. null when there is nothing to compare.
function totalsGap(text: string): number | null {
  try {
    const b = normalizeBill(JSON.parse((text.match(/\{[\s\S]*\}/) || ["{}"])[0]));
    if (!b.items.length || b.grandTotal == null) return b.items.length ? null : Infinity;
    const sum = (list: { [k: string]: number | null }[], k: string) => list.reduce((s, x) => s + (x[k] || 0), 0);
    const net = sum(b.items, "net");
    const lineTax = b.items.reduce((s: number, i: { net: number | null; rate: number | null }) => s + ((i.net || 0) * (i.rate || 0)) / 100, 0);
    const rest = sum(b.otherCharges, "amount") + b.roundOff - b.grandTotal;
    return Math.min(...[lineTax, b.gstTotal].filter((t) => t != null).map((t) => Math.abs(net + (t as number) + rest)));
  } catch { return null; }
}

// Compares the main read with the second read. A GSTIN is only replaced when the main read fails its
// check digit and the second passes; every other doubt is returned as a warning for the operator.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function crossCheck(bill: any, keyText: string): string[] {
  const warnings: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let k: any = null;
  try { k = JSON.parse((keyText.match(/\{[\s\S]*\}/) || ["null"])[0]); } catch { /* no second read */ }
  // Our gate stamp over the letterhead can hide the seller from one of the two reads. The seller is never us.
  const seller = String(k?.vendor ?? "").trim();
  if (!bill.vendor && seller && !/^all[\s-]*u?sure\b/i.test(seller)) bill.vendor = seller;
  for (const [f, label] of [["vendorGst", "Vendor GSTIN"], ["buyerGst", "Buyer GSTIN"]] as const) {
    const other = String(k?.[f] ?? "").replace(/\s+/g, "").toUpperCase();
    if (!gstinValid(bill[f]) && gstinValid(other)) bill[f] = other;
    if (f === "vendorGst" && bill[f] === BUYER_GST) {
      if (!bill.buyerGst) bill.buyerGst = BUYER_GST;
      bill[f] = matchSupplier("", bill.vendor).supplier?.gstin || "";
      continue;
    }
    // Badly printed or misread by a character or two: the supplier of that name in PACT has the right one.
    if (f === "vendorGst" && bill[f] && !gstinValid(bill[f])) {
      const known = matchSupplier("", bill.vendor).supplier?.gstin || "";
      if (gstinValid(known) && gstinsClose(bill[f], known)) bill[f] = known;
    }
    // Ours written by hand ("L" read as "4"). Filled in, but said, so a bill made out to a wrong GSTIN is still noticed.
    if (f === "buyerGst" && isOurName(bill.buyer) && !gstinValid(bill[f]) && gstinsClose(bill[f], BUYER_GST)) {
      warnings.push(label + " was read as " + bill[f] + " and ours was filled in; check it on the paper");
      bill[f] = BUYER_GST;
    } else if (bill[f] && !gstinValid(bill[f])) warnings.push(label + " " + bill[f] + " is not a valid GSTIN");
    else if (gstinValid(other) && other !== bill[f]) warnings.push(label + " could be " + bill[f] + " or " + other);
  }
  if (!bill.invoice) warnings.push("Invoice number could not be read");
  else if (k && !k.invoice) warnings.push("Invoice number " + bill.invoice + " is hard to read");
  else if (k && !sameText(k.invoice, bill.invoice)) warnings.push("Invoice number could be " + bill.invoice + " or " + k.invoice);
  const kDate = toIsoDate(k?.invoiceDate);
  // Day and month swapped by the main read: the date copied as printed is day first on Indian bills.
  if (/^\s*\d{1,2}\D/.test(String(k?.invoiceDate ?? "")) && isDaySwap(kDate, bill.invoiceDate)) bill.invoiceDate = kDate;
  if (kDate && kDate !== bill.invoiceDate) warnings.push("Invoice date could be " + (bill.invoiceDate || "blank") + " or " + kDate);
  const kTotal = toNum(k?.grandTotal);
  if (kTotal != null) {
    if (bill.grandTotal == null) bill.grandTotal = kTotal;
    else if (Math.abs(kTotal - bill.grandTotal) > 1) warnings.push("Grand total could be " + bill.grandTotal + " or " + kTotal);
  }
  return warnings;
}

const MONTH_IDX: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

function expandYear(y: string): string {
  if (y.length === 4) return y;
  const n = parseInt(y, 10);
  if (!Number.isFinite(n)) return y;
  return String(n < 70 ? 2000 + n : 1900 + n);
}

function toIsoDate(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  // yyyy-mm-dd
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  // dd/mm/yyyy or dd-mm-yy
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    const mo = parseInt(m[2], 10);
    const dy = parseInt(m[1], 10);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      return `${expandYear(m[3])}-${String(mo).padStart(2, "0")}-${String(dy).padStart(2, "0")}`;
    }
  }
  // dd-MMM-yy / dd MMM yyyy
  m = s.match(/^(\d{1,2})[\s/-]+([A-Za-z]{3,9})[\s,/-]+(\d{2,4})$/);
  if (m) {
    const mm = MONTH_IDX[m[2].slice(0, 3).toLowerCase()];
    if (mm) return `${expandYear(m[3])}-${mm}-${m[1].padStart(2, "0")}`;
  }
  return "";
}

function toNum(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s) return null;
  // Handle Tally/Indian negative notation like "(-)0.40" or "(-0.40)"
  const parenNeg = /^\(\s*-\s*\)/.test(s) || /^\(\s*-\s*\d/.test(s);
  s = s.replace(/\(\s*-\s*\)/g, "").replace(/[₹,\s%()]/g, "").replace(/^rs\.?/i, "");
  if (/^nil$|^exempt$/i.test(s)) return 0;
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return parenNeg && n > 0 ? -n : n;
}

const TAX_OR_ROUND_RE = /^(output\s+|input\s+)?(i?gst|cgst|sgst|utgst|cess|round\s*-?\s*off|tcs)\b|^(sub[\s-]*)?total$|^grand\s*total$/i;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeBill(raw: any) {
  const bill = raw && typeof raw === "object" ? { ...raw } : {};
  bill.vendor = String(bill.vendor ?? "").trim();
  bill.vendorGst = String(bill.vendorGst ?? bill.vendor_gst ?? "").replace(/\s+/g, "").toUpperCase();
  bill.invoice = String(bill.invoice ?? bill.invoiceNo ?? "").trim();
  bill.invoiceDate = toIsoDate(bill.invoiceDate ?? bill.date ?? "");
  bill.buyer = String(bill.buyer ?? "").trim();
  bill.buyerGst = String(bill.buyerGst ?? bill.buyer_gst ?? "").replace(/\s+/g, "").toUpperCase();
  // The seller is never us: a vendor read as Allsure comes from our own gate stamp.
  if (/^all[\s-]*u?sure\b/i.test(bill.vendor)) { bill.vendor = ""; if (bill.vendorGst === BUYER_GST) bill.vendorGst = ""; }
  // Delivery papers name us by our brand and print no buyer GSTIN.
  if (/^nutri\s*o?\s*box\b/i.test(bill.buyer) && !bill.buyerGst) bill.buyer = BUYER_NAME;
  // Our own GSTIN misread by a look-alike character (L as 1): only when the name is ours and the check digit fails.
  if (isOurName(bill.buyer) && !gstinValid(bill.buyerGst) && isMisreadOf(bill.buyerGst, BUYER_GST)) bill.buyerGst = BUYER_GST;
  bill.roundOff = toNum(bill.roundOff ?? bill.round_off) ?? 0;

  const taxable = toNum(bill.taxable ?? bill.taxableValue);
  const gstTotal = toNum(bill.gstTotal ?? bill.totalTax ?? bill.gstAmount);
  const grandTotal = toNum(bill.grandTotal ?? bill.totalAmount ?? bill.total);
  bill.taxable = taxable;
  bill.gstTotal = gstTotal;
  bill.grandTotal = grandTotal;

  // Build HSN -> GST % lookup if the model returned an hsnSummary array
  const hsnRate = new Map<string, number>();
  const hsnRateTrim = new Map<string, number>();
  if (Array.isArray(bill.hsnSummary)) {
    for (const h of bill.hsnSummary) {
      const code = String(h?.hsn ?? h?.hsnSac ?? "").replace(/\s+/g, "");
      let r = toNum(h?.rate ?? h?.gstRate ?? h?.igstRate);
      if (r == null) {
        const c = toNum(h?.cgstRate);
        const s = toNum(h?.sgstRate);
        if (c != null || s != null) r = (c ?? 0) + (s ?? 0);
      }
      if (code && r != null) {
        hsnRate.set(code, r);
        hsnRateTrim.set(code.replace(/^0+/, ""), r);
      }
    }
  }
  const uniqueHsnRates = new Set(Array.from(hsnRate.values()));
  const lookupHsnRate = (hsn: string): number | null => {
    const clean = hsn.replace(/\s+/g, "");
    if (clean) {
      if (hsnRate.has(clean)) return hsnRate.get(clean) as number;
      const trimmed = clean.replace(/^0+/, "");
      if (hsnRateTrim.has(trimmed)) return hsnRateTrim.get(trimmed) as number;
      for (const [k, v] of Array.from(hsnRate.entries())) {
        if (k.length >= 4 && clean.length >= 4 && (clean.startsWith(k) || k.startsWith(clean))) return v;
      }
    }
    // If every entry in HSN summary shares the same GST %, safely apply it
    if (uniqueHsnRates.size === 1) return Array.from(uniqueHsnRates)[0];
    return null;
  };

  const rawItems = Array.isArray(bill.items) ? bill.items : [];
  bill.items = rawItems
    // Drop accidental tax / round-off rows copied from Tally item tables
    .filter((it: any) => it && !TAX_OR_ROUND_RE.test(String(it.name ?? "").trim()))
    .map((it: any) => {
      const name = String(it.name ?? it.description ?? "").trim();
      const hsn = String(it.hsn ?? it.hsnSac ?? "").trim();
      let qty = toNum(it.qty ?? it.quantity) ?? 0;
      const uom = String(it.uom ?? it.unit ?? it.per ?? "Nos").trim() || "Nos";
      let price = toNum(it.price ?? it.unitPrice);
      let net = toNum(it.net ?? it.amount ?? it.taxableValue);
      if (lostDecimal(qty, uom, price, net)) {
        qty /= 1000;
        if (Array.isArray(it.batches)) it.batches = it.batches.map((b: any) => { const n = toNum(b?.qty); return n != null && n > qty ? { ...b, qty: n / 1000 } : b; });
      }
      if (price == null && net != null && qty > 0 && !/lump/i.test(uom)) {
        price = Math.round((net / qty) * 10000) / 10000;
      }
      if (net == null && price != null && qty > 0) {
        net = Math.round(qty * price * 100) / 100;
      }

      let rate = toNum(it.rate ?? it.gstRate ?? it.taxRate);
      if (rate == null) {
        const c = toNum(it.cgstRate);
        const s = toNum(it.sgstRate);
        if (c != null || s != null) rate = (c ?? 0) + (s ?? 0);
      }
      if (rate == null) {
        const fromHsn = lookupHsnRate(hsn);
        if (fromHsn != null) rate = fromHsn;
      }
      // Per-line tax amount fallback (e.g. if line prints taxAmount/gstAmount/cgst+sgst+igst)
      if (rate == null && net && net > 0) {
        const lineTax = toNum(it.gstAmount ?? it.taxAmount) ?? (
          (toNum(it.igstAmount) ?? 0) + (toNum(it.cgstAmount) ?? 0) + (toNum(it.sgstAmount) ?? 0) || null
        );
        if (lineTax != null && lineTax >= 0) rate = Math.round((lineTax / net) * 1000) / 10;
      }
      // Also normalize unit price when net differs from qty * price due to a printed line discount
      const hasDiscount = it.discount != null && (toNum(it.discount) ?? 0) > 0;
      if (hasDiscount && net != null && qty > 0 && !/lump/i.test(uom)) {
        price = Math.round((net / qty) * 10000) / 10000;
      }
      const batch = String(it.batch ?? it.batchNo ?? "").trim();
      const subNote = String(it.note ?? it.cartons ?? "").trim();
      const sno = String(it.sno ?? "").replace(/\D/g, "");
      return { ...(sno ? { sno } : {}), name, hsn, qty, uom, price, net, rate, ...readDates(it), ...(batch ? { batch } : {}), ...(subNote ? { note: subNote } : {}) };
    });

  // If a single-item bill still has null rate but printed totals exist, derive it.
  if (bill.items.length === 1 && bill.items[0].rate == null) {
    const base = taxable ?? bill.items[0].net;
    const tax = gstTotal;
    if (base && base > 0 && tax != null && tax >= 0) {
      const pct = Math.round((tax / base) * 1000) / 10;
      bill.items[0].rate = pct;
    }
  }

  const rawCharges = Array.isArray(bill.otherCharges) ? bill.otherCharges : [];
  bill.otherCharges = rawCharges
    .filter((c: any) => c && !TAX_OR_ROUND_RE.test(String(c.label ?? "").trim()))
    .map((c: any) => ({
      label: String(c.label ?? "").trim(),
      amount: toNum(c.amount) ?? 0,
    }))
    .filter((c: { label: string; amount: number }) => c.label || c.amount !== 0);

  // Build concise operational note from extra invoice references (PO, Challan, eWay Bill, Vehicle, Cartons, Batch, EXP, etc.)
  const noteParts: string[] = [];
  const seenNote = new Set<string>();
  const addNote = (s: string) => {
    const clean = s.trim();
    const k = clean.toLowerCase();
    if (clean && !seenNote.has(k)) {
      seenNote.add(k);
      noteParts.push(clean);
    }
  };
  const pushMeta = (label: string, val: unknown) => {
    const v = String(val ?? "").trim();
    if (v) addNote(`${label}: ${v}`);
  };
  const alreadyCovered = (s: string) => {
    const k = s.trim().toLowerCase();
    return !k || noteParts.some((p) => p.toLowerCase().includes(k));
  };
  if (bill.note && String(bill.note).trim()) addNote(String(bill.note));
  pushMeta("PO", bill.poNo);
  pushMeta("Challan", bill.challanNo);
  pushMeta("Vehicle", bill.vehicleNo);
  pushMeta("eWay Bill", bill.ewayBillNo);
  pushMeta("Cartons", bill.cartons);
  pushMeta("IRN", bill.irn);
  pushMeta("Ack No", bill.ackNo);
  if (bill.extraNotes && !alreadyCovered(String(bill.extraNotes))) addNote(String(bill.extraNotes));
  for (const it of bill.items) {
    if (it.note && !alreadyCovered(it.note)) addNote(it.note);
    if (it.batch && !alreadyCovered(it.batch)) addNote(`Batch: ${it.batch}`);
    if (it.exp && !alreadyCovered(it.exp)) addNote(`EXP: ${it.exp}`);
  }
  bill.note = noteParts.join(" · ");

  return bill;
}

export async function POST(req: Request) {
  // Accept the DeepSeek key under either name (the Vercel variable was saved as 'deepseekapikey').
  const dsKey = process.env.DEEPSEEK_API_KEY || process.env.deepseekapikey || process.env.DEEPSEEK_KEY;
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!dsKey && !key) return NextResponse.json({ ok: false, reason: "not_configured" });

  const body = await req.json().catch(() => null);
  const fileUrl: string | undefined = body?.fileUrl;
  const fileBase64: string | undefined = body?.fileBase64;
  const bodyMime: string | undefined = body?.mimeType;
  if (!fileUrl && !fileBase64) return NextResponse.json({ ok: false, reason: "no_file" });

  let b64: string;
  let mt: string;
  if (fileBase64) {
    const dataUrl = String(fileBase64).match(/^data:([^;]+);base64,([\s\S]+)$/);
    if (dataUrl) {
      mt = dataUrl[1].trim();
      b64 = dataUrl[2].replace(/\s+/g, "");
    } else {
      b64 = String(fileBase64).replace(/\s+/g, "");
      mt = bodyMime && (bodyMime.startsWith("image/") || bodyMime === "application/pdf") ? bodyMime : "image/jpeg";
    }
  } else {
    let abs = fileUrl as string;
    if (!/^https?:\/\//i.test(abs)) {
      const origin = process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin;
      abs = origin.replace(/\/$/, "") + (abs.startsWith("/") ? abs : "/" + abs);
    }
    try {
      const res = await fetch(abs);
      if (!res.ok) return NextResponse.json({ ok: false, reason: "fetch_failed", detail: "HTTP " + res.status });
      const buf = Buffer.from(await res.arrayBuffer());
      b64 = buf.toString("base64");
      mt = mediaType(abs, res.headers.get("content-type"));
    } catch (e) {
      return NextResponse.json({ ok: false, reason: "fetch_failed", detail: String(e).slice(0, 200) });
    }
  }

  let pages = 1;
  let page = 1;
  if (mt === "application/pdf") {
    try {
      const img = await pdfPageImage(b64, Number(body?.page) || 1);
      ({ b64, mt, pages, page } = img);
    } catch (e) {
      return NextResponse.json({ ok: false, reason: "pdf_unreadable", detail: "PDF could not be opened: " + String(e).slice(0, 150) });
    }
  }

  const models = key ? await candidateModels(key) : [];

  const prompt =
    "You are reading a scanned Indian purchase / tax (GST) invoice or Bill of Supply. Invoices come from MANY different vendors and layouts " +
    "(Tally, Busy, Marg, Zoho, e-Invoice, ERP printouts, handwritten bills, mixed GST rates, single or multi-item). Extract ALL data into JSON.\n\n" +
    "Read carefully, including rotated, faint, stamped, or handwritten text (e.g. handwritten MFG/EXP dates, batch numbers, vehicle numbers, carton counts, short-receipt notes). " +
    "Ignore overlapping rubber stamps (e.g. OUT WARD, INWARD, GATE NO., MIS ENTRY) when copying printed vendor or item names.\n" +
    "Numbers may use Indian formatting (e.g. 1,23,456.00) — return them as plain numbers with no commas or currency symbols.\n" +
    "Quantities are often printed with three decimals: 10.000 is ten, not ten thousand (only a comma separates thousands). Copy the printed unit rate as it is; never adjust it to fit the quantity.\n" +
    "Convert the invoice date (including 2-digit years like 19-Dec-26 or 29/9/26) to ISO format yyyy-mm-dd (assume 20xx for 2-digit years). Copy mfg and exp dates exactly as written.\n\n" +
    "Return ONLY a single JSON object (no markdown, no commentary) in EXACTLY this shape:\n" +
    "{\n" +
    '  "vendor": string,            // seller / supplier name from letterhead\n' +
    '  "vendorGst": string,         // seller GSTIN (15 chars) or ""\n' +
    '  "invoice": string,           // invoice number exactly as printed\n' +
    '  "invoiceDate": string,       // ISO date yyyy-mm-dd\n' +
    '  "buyer": string,             // billed-to / buyer name\n' +
    '  "buyerGst": string,          // billed-to GSTIN or ""\n' +
    '  "poNo": string,              // Order No. / PO No. if printed, else ""\n' +
    '  "challanNo": string,         // Despatch Doc No / Challan No if printed, else ""\n' +
    '  "ewayBillNo": string,        // eWay Bill No if printed, else ""\n' +
    '  "vehicleNo": string,         // Motor Vehicle No if printed or handwritten, else ""\n' +
    '  "cartons": string,           // Carton/box count note if printed/handwritten, else ""\n' +
    '  "irn": string,               // e-Invoice IRN if printed, else ""\n' +
    '  "ackNo": string,             // e-Invoice Ack No. if printed, else ""\n' +
    '  "extraNotes": string,        // any other key printed/handwritten details (e.g. LR no., transporter, short qty, invoice-level discount), else ""\n' +
    '  "taxable": number|null,      // printed total Taxable Value before GST\n' +
    '  "gstTotal": number|null,     // printed Total Tax / GST Amount (IGST or CGST+SGST; 0 for Bill of Supply/Nil-rated)\n' +
    '  "roundOff": number,          // ONLY printed Round Off amount (e.g. (-)0.40 -> -0.4); 0 if none\n' +
    '  "grandTotal": number|null,   // printed Grand Total / Invoice Total\n' +
    '  "hsnSummary": [ { "hsn": string, "rate": number } ], // GST % per HSN from any bottom HSN/SAC tax summary table (sum CGST%+SGST%)\n' +
    '  "items": [\n' +
    '    { "sno": string, "name": string, "hsn": string, "qty": number, "uom": string, "price": number|null, "net": number, "discount": number|null, "rate": number|null, "mfg": string, "exp": string, "batch": string, "batches": [ { "mfg": string, "exp": string, "qty": number|null } ] }\n' +
    "    // sno = serial number printed for the line (S No., Sl., Sr.), else \"\".\n" +
    "    // ONLY real goods/service lines. NEVER include OUTPUT IGST, CGST, SGST, CESS, Round Off, Sub Total, or Total rows here.\n" +
    "    // net = line taxable Amount BEFORE GST and AFTER any line discount.\n" +
    "    // price = effective UNIT price before GST (if there is a line discount, net / qty; null ONLY for lump-sum charges with no unit rate).\n" +
    "    // rate = TOTAL GST % as a plain number (0 for NIL/exempt, 5, 12, 18, 28, etc.). Check the item table, per-line tax columns, AND the bottom HSN/SAC summary table.\n" +
    "    //        If CGST % and SGST % (or UTGST %) are listed separately, SUM them (e.g. 2.5 + 2.5 -> 5, 9 + 9 -> 18).\n" +
    "    // mfg = manufacturing / packing date of THIS item (MFG, MFD, Mfg Dt, PKD), printed or handwritten, copied exactly as written (e.g. \"5/12/26\"; do not convert or complete it); else \"\".\n" +
    "    // exp = expiry date of THIS item (EXP, Use By, Best Before when it is a date), printed or handwritten, same format, else \"\".\n" +
    "    //       Two dates written together for an item (e.g. 14/10/26-13/10/28) are mfg and exp. Numbered dates (1., 2., 3., or the number in a circle) belong to the lines with those serial numbers.\n" +
    "    //       NEVER use the invoice, order, delivery, e-way bill, due, acknowledgement, gate or store stamp date as mfg or exp. NEVER guess or calculate a date: no date for the item -> \"\".\n" +
    "    // batches = [] normally. ONLY when ONE line has two or more manufacturing batches with different dates: one entry per batch, with its own mfg, exp and qty (in the unit of the line; null if not given). mfg and exp of the line are then those of the first batch.\n" +
    "    // batch = batch/lot number if printed or handwritten, else \"\".\n" +
    "  ],\n" +
    '  "otherCharges": [ { "label": string, "amount": number } ]  // only freight/packing/handling/EPR; NEVER IGST/CGST/SGST/Round Off; [] if none\n' +
    "}\n\n" +
    "Copy vendor, invoice number, and party names exactly as printed. Do not invent values.";

  // DeepSeek first, Gemini as the fallback when a Gemini key exists.
  let text = "";
  let usedModel = "";
  let finishReason = "";
  let dsDetail = "";
  let keyText = "";
  let dateTexts: string[] = [];
  if (dsKey) {
    const readKeys = async (rotate: Turn, tiles: ScanImage[]) => {
      const second = await deepseekRead(dsKey, tiles, KEY_PROMPT);
      return { rotate, second, score: gstinScore(second, second) };
    };
    const [small] = await scanSections(b64, mt, [[0, 0]]);
    const facing = await deepseekRead(dsKey, small, TOP_PROMPT);
    const turn: Turn | undefined = turnOf(facing.data?.text);
    const first: Turn = turn ?? 0;
    const [bands, tiles, half] = await scanSections(b64, mt, [[3, 1], [3, 2], [4, 2]], first);
    // Two readings of the dates alone, on differently cut sections, to compare with the main reading (lib/dateCheck).
    const readTheDates = (sets: ScanImage[][]) => Promise.all(sets.map((im) => deepseekRead(dsKey, im, DATES_PROMPT + SECTIONS_NOTE)));
    let [ds, { second }, dates] = await Promise.all([deepseekRead(dsKey, bands, prompt + SECTIONS_NOTE), readKeys(first, tiles), readTheDates([tiles, half])]);
    // Still no readable GSTIN, or a turned page whose lines do not add up to its total: try the other ways up.
    const score = gstinScore(ds, second);
    const gap = ds.ok ? totalsGap(ds.data.text) : null;
    const wrongSum = gap != null && gap > 5;
    if (ds.ok && (score < 1 || (turn === undefined && score < 2) || (first !== 0 && wrongSum))) {
      const tries: { rotate: Turn; second: typeof second; score: number; bands: ScanImage[] }[] = [];
      for (const way of ([0, 90, 270] as Turn[]).filter((w) => w !== first).slice(0, 2)) {
        const [b, t] = await scanSections(b64, mt, [[3, 1], [3, 2]], way);
        tries.push({ ...(await readKeys(way, t)), bands: b });
      }
      const turned = tries.sort((x, y) => y.score - x.score)[0];
      if (turned.score > score || (wrongSum && turned.score >= 1)) {
        const again = await deepseekRead(dsKey, turned.bands, prompt + SECTIONS_NOTE);
        const newGap = again.ok && again.data.text ? totalsGap(again.data.text) : null;
        if (again.ok && again.data.text && (turned.score > score || (newGap != null && newGap < (gap as number)))) { ds = again; second = turned.second; dates = await readTheDates(await scanSections(b64, mt, [[3, 2], [4, 2]], turned.rotate)); }
      }
    }
    if (second.ok) keyText = second.data.text;
    dateTexts = dates.map((x) => (x.ok ? x.data.text : ""));
    if (ds.ok && ds.data.text) {
      text = ds.data.text;
      finishReason = ds.data.finishReason || "";
      usedModel = ds.model || "";
    } else {
      dsDetail = ds.detail || "empty reply from DeepSeek";
      if (!key) return NextResponse.json({ ok: false, reason: "vision_error", pages, page, detail: dsDetail.slice(0, 300) });
    }
  }
  if (!text) {
    const res = await generate(
      key as string,
      models,
      [{ inline_data: { mime_type: mt, data: b64 } }, { text: prompt }],
      { temperature: 0, maxOutputTokens: 8192, responseMimeType: "application/json" }
    );
    if (!res.ok) {
      const combined = [dsDetail, res.detail].filter(Boolean).join(" | ");
      return NextResponse.json({ ok: false, reason: "vision_error", detail: combined.slice(0, 300) });
    }
    usedModel = res.model || "";
    const cand = res.data?.candidates?.[0];
    finishReason = cand?.finishReason || "";
    const parts = cand?.content?.parts || [];
    text = parts.map((p: { text?: string }) => p?.text || "").join("");
  }

  if (/^(length|MAX_TOKENS)$/i.test(finishReason)) {
    return NextResponse.json({ ok: false, reason: "truncated", pages, page, model: usedModel, detail: "AI response was cut off (bill too long). Try a clearer crop or add items manually." });
  }

  try {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return NextResponse.json({ ok: false, reason: "parse_failed", pages, page, model: usedModel, detail: text.slice(0, 300) });
    const parsed = JSON.parse(m[0]);
    const bill = normalizeBill(parsed);
    const warnings = crossCheck(bill, keyText);
    const dateReads = dateTexts.map(parseDateRead);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const expWas = bill.items.map((it: any) => it.exp as string);
    warnings.push(...checkDates(bill.items, dateReads, bill.invoiceDate));
    // The note repeats the expiry dates: it follows the checked ones.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (bill.items.some((it: any, i: number) => it.exp !== expWas[i])) {
      const kept = String(bill.note || "").split(" · ").filter((x) => !/^EXP: \d{4}-\d\d-\d\d$/.test(x));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      bill.note = [...kept, ...Array.from(new Set(bill.items.map((it: any) => it.exp).filter(Boolean))).map((x) => "EXP: " + x)].join(" · ");
    }
    const history = await billHistory(bill);
    if (history?.vendor) {
      bill.vendor = history.vendor;
      warnings.push("No vendor name is printed; " + history.vendor + " was filled in from the products");
    } else if (!bill.vendor) warnings.push("Vendor name could not be read");
    return NextResponse.json({ ok: true, model: usedModel, bill, warnings, pages, page, history, dateReads });
  } catch (e) {
    return NextResponse.json({ ok: false, reason: "parse_failed", model: usedModel, detail: String(e).slice(0, 300) });
  }
}
