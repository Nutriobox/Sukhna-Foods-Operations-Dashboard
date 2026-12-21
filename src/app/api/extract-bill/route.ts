import { NextResponse } from "next/server";

/**
 * Bill extraction (Phase-2 vision helper) — Google Gemini.
 * POST { fileUrl } — a public URL of the uploaded scanned bill (PDF or image).
 * Returns structured bill fields so the "Add a bill" form can be auto-filled.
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
async function deepseekRead(dsKey: string, b64: string, mt: string, prompt: string): Promise<{ ok: boolean; data?: any; model?: string; detail?: string }> {
  const model = process.env.DEEPSEEK_VISION_MODEL || "deepseek-flash";
  let detail = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    let r: Response;
    try {
      r = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + dsKey },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 4096,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "user",
              content: [
                { type: "image_url", image_url: { url: "data:" + mt + ";base64," + b64 } },
                { type: "text", text: prompt },
              ],
            },
          ],
        }),
      });
    } catch (e) {
      return { ok: false, detail: "fetch " + String(e).slice(0, 120) };
    }
    if (r.ok) {
      const d = await r.json();
      const text: string = d?.choices?.[0]?.message?.content || "";
      return { ok: true, data: { text }, model };
    }
    detail = "model=" + model + " HTTP " + r.status + " " + (await r.text().catch(() => "")).slice(0, 160);
    if (r.status === 429 || r.status >= 500) { await sleep(500 * Math.pow(2, attempt)); continue; }
    break;
  }
  return { ok: false, detail };
}

export async function POST(req: Request) {
  // Accept the DeepSeek key under either name (the Vercel variable was saved as 'deepseekapikey').
  const dsKey = process.env.DEEPSEEK_API_KEY || process.env.deepseekapikey || process.env.DEEPSEEK_KEY;
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!dsKey && !key) return NextResponse.json({ ok: false, reason: "not_configured" });

  const body = await req.json().catch(() => null);
  const fileUrl: string | undefined = body?.fileUrl;
  if (!fileUrl) return NextResponse.json({ ok: false, reason: "no_file" });

  let abs = fileUrl;
  if (!/^https?:\/\//i.test(abs)) {
    const origin = process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin;
    abs = origin.replace(/\/$/, "") + (abs.startsWith("/") ? abs : "/" + abs);
  }

  let b64: string;
  let mt: string;
  try {
    const res = await fetch(abs);
    if (!res.ok) return NextResponse.json({ ok: false, reason: "fetch_failed", detail: "HTTP " + res.status });
    const buf = Buffer.from(await res.arrayBuffer());
    b64 = buf.toString("base64");
    mt = mediaType(abs, res.headers.get("content-type"));
  } catch (e) {
    return NextResponse.json({ ok: false, reason: "fetch_failed", detail: String(e).slice(0, 200) });
  }

  const models = key ? await candidateModels(key) : [];

  const prompt =
    "You are reading a scanned Indian purchase / tax (GST) invoice. Extract its contents into JSON.\n\n" +
    "Read carefully, including rotated, faint or handwritten text. Numbers may use Indian formatting (e.g. 1,23,456.00) — " +
    "return them as plain numbers with no commas or currency symbols.\n\n" +
    "Return ONLY a single JSON object (no markdown, no commentary) in EXACTLY this shape:\n" +
    "{\n" +
    '  "vendor": string,            // seller / supplier name\n' +
    '  "vendorGst": string,         // seller GSTIN (15 chars) or ""\n' +
    '  "invoice": string,           // invoice number exactly as printed\n' +
    '  "invoiceDate": string,       // ISO date yyyy-mm-dd\n' +
    '  "buyer": string,             // billed-to / consignee name\n' +
    '  "buyerGst": string,          // billed-to GSTIN or ""\n' +
    '  "roundOff": number,          // ONLY the printed Round Off amount (e.g. (-)0.40 -> -0.4), never derived from totals; 0 if none\n' +
    '  "items": [\n' +
    '    { "name": string, "hsn": string, "qty": number, "uom": string, "price": number, "rate": number }\n' +
    "    // one per line item. price = UNIT price before GST (line Amount divided by qty; NOT the line Amount).\n" +
    "    // rate = GST % as a plain number (e.g. 5, 12, 18) from the GST/IGST % column; NOT the unit price.\n" +
    "  ],\n" +
    '  "otherCharges": [ { "label": string, "amount": number } ]  // only freight/packing/handling; NEVER IGST/CGST/SGST lines (tax comes from item rates); [] if none\n' +
    "}\n\n" +
    "Copy vendor and party names exactly as printed in the letterhead (check each letter). Do not invent values.";

  // DeepSeek first (images only; PDFs fall through to Gemini when a Gemini key exists).
  let text = "";
  let usedModel = "";
  if (dsKey && mt !== "application/pdf") {
    const ds = await deepseekRead(dsKey, b64, mt, prompt);
    if (ds.ok) { text = ds.data.text; usedModel = ds.model || ""; }
    else if (!key) return NextResponse.json({ ok: false, reason: "vision_error", detail: (ds.detail || "").slice(0, 300) });
  } else if (dsKey && !key) {
    return NextResponse.json({ ok: false, reason: "vision_error", detail: "PDF scans need a Gemini key; DeepSeek reads images (JPG/PNG)." });
  }
  if (!text) {
    const res = await generate(
      key as string,
      models,
      [{ inline_data: { mime_type: mt, data: b64 } }, { text: prompt }],
      { temperature: 0, maxOutputTokens: 4096, responseMimeType: "application/json" }
    );
    if (!res.ok) return NextResponse.json({ ok: false, reason: "vision_error", detail: (res.detail || "").slice(0, 300) });
    usedModel = res.model || "";
    const parts = res.data?.candidates?.[0]?.content?.parts || [];
    text = parts.map((p: { text?: string }) => p?.text || "").join("");
  }

  try {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return NextResponse.json({ ok: false, reason: "parse_failed", model: usedModel, detail: text.slice(0, 300) });
    const parsed = JSON.parse(m[0]);
    if (!Array.isArray(parsed.otherCharges)) parsed.otherCharges = [];
    if (!Array.isArray(parsed.items)) parsed.items = [];
    return NextResponse.json({ ok: true, model: usedModel, bill: parsed });
  } catch (e) {
    return NextResponse.json({ ok: false, reason: "parse_failed", model: usedModel, detail: String(e).slice(0, 300) });
  }
}
