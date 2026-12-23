import { NextResponse } from "next/server";
import { scanSections, pdfPageImage, SECTIONS_NOTE, TOP_PROMPT, turnOf, type ScanImage } from "@/lib/scanSections";

/**
 * Stamp verification (Phase-2 vision helper) — DeepSeek (Gemini optional fallback).
 * POSTs { imageUrl } — the scanned bill image — and reports whether the inward
 * "Gate No." stamp and the "Store Checked" stamp are present. The UI uses this
 * to auto-tick the stamp gate.
 *
 * Uses DeepSeek when DEEPSEEK_API_KEY is set (same key as /api/extract-bill).
 * Optional DEEPSEEK_VISION_MODEL pins a model (default deepseek-flash).
 *
 * Gemini is used only if GEMINI_API_KEY (or GOOGLE_API_KEY) is also set: as a
 * fallback when DeepSeek fails, and for PDF scans (DeepSeek reads images only).
 * Transient overload (HTTP 429 / 5xx) is retried with backoff on both.
 */

import { SERVICE_KEY, SUPABASE_URL, sb } from "@/lib/wip-entries";

// Each scan is checked once and remembered for everyone (table bill_stamp_checks, owner 2026-12-23: the Purchase Invoice
// library needs it). Only our own scans are kept, never an address somebody made up.
const ours = (url: string) => !!SUPABASE_URL && !!SERVICE_KEY && (url.startsWith(`${SUPABASE_URL}/storage/v1/object/public/scans/`) || /^\/scans\/[\w.-]+$/.test(url));

export const runtime = "nodejs";
export const maxDuration = 60;

let RESOLVED_MODELS: string[] | null = null;

function verOf(name: string): number {
  const m = (name || "").match(/gemini-(\d+(?:\.\d+)?)/i);
  return m ? parseFloat(m[1]) : 0;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Ordered candidate flash models (newest first) plus stable fallbacks, so a
// single overloaded model does not break the feature.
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

// Call generateContent, trying each candidate model and retrying transient
// overload (429/5xx) with exponential backoff. Returns the first success.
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
// Thinking is switched off: the prompt already asks for step-by-step reasoning
// in the reply, and thinking mode ignores temperature and slows the check.
async function deepseekRead(dsKey: string, images: ScanImage[], prompt: string): Promise<{ ok: boolean; text?: string; model?: string; detail?: string }> {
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
          max_tokens: 1024,
          thinking: { type: "disabled" },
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
      const text: string = d?.choices?.[0]?.message?.content || "";
      return { ok: true, text, model };
    }
    detail = "model=" + model + " HTTP " + r.status + " " + (await r.text().catch(() => "")).slice(0, 160);
    if (r.status === 429 || r.status >= 500) {
      await sleep(500 * Math.pow(2, attempt));
      continue;
    }
    break;
  }
  return { ok: false, detail };
}

export async function POST(req: Request) {
  // Same key names as /api/extract-bill (the Vercel variable was saved as 'deepseekapikey').
  const dsKey = process.env.DEEPSEEK_API_KEY || process.env.deepseekapikey || process.env.DEEPSEEK_KEY;
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!dsKey && !key) return NextResponse.json({ ok: false, reason: "not_configured" });

  const body = await req.json().catch(() => null);
  const imageUrl: string | undefined = body?.imageUrl;
  if (!imageUrl) return NextResponse.json({ ok: false, reason: "no_scan" });

  if (ours(imageUrl)) try {
    const r = await sb(`bill_stamp_checks?select=gate_no,store_checked,store_text,digital&scan_url=eq.${encodeURIComponent(imageUrl)}`);
    const c = r.ok ? (await r.json())[0] : null;
    // A PDF without stamps that was checked before "digital" was known is checked once more.
    const old = c && c.digital === null && !c.gate_no && !c.store_checked && /\.pdf([?#]|$)/i.test(imageUrl);
    if (c && !old) return NextResponse.json({ ok: true, model: "saved", digital: !!c.digital, gateNo: c.gate_no, storeChecked: c.store_checked, storeText: c.store_text || "", verified: c.gate_no && c.store_checked });
  } catch { /* check the scan as before */ }

  let abs = imageUrl;
  if (!/^https?:\/\//i.test(abs)) {
    const origin = process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin;
    abs = origin.replace(/\/$/, "") + (abs.startsWith("/") ? abs : "/" + abs);
  }

  let b64: string;
  let mt: string;
  try {
    const imgRes = await fetch(abs);
    if (!imgRes.ok) return NextResponse.json({ ok: false, reason: "scan_fetch_failed", detail: "HTTP " + imgRes.status + " for " + abs });
    const buf = Buffer.from(await imgRes.arrayBuffer());
    b64 = buf.toString("base64");
    mt = mediaType(abs.split("#")[0], imgRes.headers.get("content-type"));
    // A bill from a multi-page PDF is saved with its page in the link: file.pdf#page=3
    if (mt === "application/pdf") {
      const page = await pdfPageImage(b64, Number(abs.match(/#page=(\d+)/)?.[1]) || 1);
      // The supplier's own PDF never went through the gate: say that, instead of looking for ink on it.
      if (page.digital) {
        if (ours(imageUrl)) await sb("bill_stamp_checks?on_conflict=scan_url", {
          method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({ scan_url: imageUrl, gate_no: false, store_checked: false, store_text: "", digital: true }),
        }).catch(() => undefined);
        return NextResponse.json({ ok: true, digital: true, gateNo: false, storeChecked: false, storeText: "", verified: false });
      }
      ({ b64, mt } = page);
    }
  } catch (e) {
    return NextResponse.json({ ok: false, reason: "scan_fetch_failed", detail: String(e).slice(0, 200) });
  }

  const prompt =
    'This is a scanned Indian purchase / tax invoice. It usually carries hand-applied rubber INK STAMPS — ' +
    'typically blue, sometimes faint, smudged, partial, tilted or diagonal, and frequently overlapping handwritten ' +
    'signatures, mostly in the lower half of the page. Stamps are often hard to read, so be GENEROUS: judge by the ' +
    'overall shape and any legible words, not perfect spelling.\n\n' +
    'Work step by step:\n' +
    '1. Look carefully across the WHOLE page, especially the lower half and the margins, and list every rubber-stamp ' +
    'impression you can see, transcribing whatever text you can make out inside each stamp (read rotated / faint / ' +
    'partial / overlapping text too — write what you can even if some letters are unclear).\n' +
    '2. Then decide (match loosely — accept close spellings, partial words, and abbreviations):\n' +
    '   - gateNo = true if ANY stamp looks like an inward gate-entry stamp. Treat it as present if the stamp contains ' +
    'ANY of these (you do NOT need all of them): "GATE NO" / "GATE NUMBER" / "GATE", or "INWARD" / "IN WARD", or a ' +
    'security/logistics company name such as "ALLSURE" / "ALLSURE SERVICES", especially when accompanied by ' +
    'Sr.No / S.No / Date / Sign / Time lines.\n' +
    '   - storeChecked = true if ANY stamp is a store-verification stamp. Treat it as present if the stamp contains ' +
    'ANY of "STORE CHECKED" / "STORE CHECK" / "STORE CHK" / "STORE CHEKD" / "STORE" combined with "CHECK", or the ' +
    'clearly-store-check stamp with S.No / Date / Sign lines. A stamp that says "MIS ENTRY" is a different stamp: it ' +
    'looks alike (S.No / Date / Sign lines) but is NOT a store check, and neither is a printed "Checked by" line.\n' +
    'Only mark a value false if that stamp is genuinely absent from the page — not merely because the text is faint ' +
    'or the spelling differs slightly.\n\n' +
    'After your reasoning, end your reply with a single final line in EXACTLY this form:\n' +
    'FINAL {"gateNo": true|false, "storeChecked": true|false, "storeText": "the words you read in the store-verification stamp, or empty"}';

  // DeepSeek first, Gemini as the fallback when a Gemini key exists.
  let text = "";
  let usedModel = "";
  let dsDetail = "";
  if (dsKey) {
    const [small] = await scanSections(b64, mt, [[0, 0]]);
    const facing = await deepseekRead(dsKey, small, TOP_PROMPT);
    const [images] = await scanSections(b64, mt, [[3, 1]], turnOf(facing.text) ?? 0);
    const ds = await deepseekRead(dsKey, images, prompt + SECTIONS_NOTE);
    if (ds.ok && ds.text) {
      text = ds.text;
      usedModel = ds.model || "";
    } else {
      dsDetail = ds.detail || "empty reply from DeepSeek";
      if (!key) return NextResponse.json({ ok: false, reason: "vision_error", detail: dsDetail.slice(0, 300) });
    }
  }
  if (!text) {
    const models = await candidateModels(key as string);
    const res = await generate(
      key as string,
      models,
      [{ inline_data: { mime_type: mt, data: b64 } }, { text: prompt }],
      { temperature: 0, maxOutputTokens: 1024 }
    );
    if (!res.ok) {
      const combined = [dsDetail, res.detail].filter(Boolean).join(" | ");
      return NextResponse.json({ ok: false, reason: "vision_error", detail: combined.slice(0, 300) });
    }
    usedModel = res.model || "";
    const parts = res.data?.candidates?.[0]?.content?.parts || [];
    text = parts.map((p: { text?: string }) => p?.text || "").join("");
  }

  try {
    const idx = text.lastIndexOf("FINAL");
    const tail = idx >= 0 ? text.slice(idx) : text;
    const m = tail.match(/\{[\s\S]*\}/);
    const parsed = m ? JSON.parse(m[0]) : {};
    const gateNo = !!parsed.gateNo;
    // This stamp lets a bill go to PACT, so its own words must have been read: "MIS ENTRY" has been taken for it.
    const storeText = String(parsed.storeText ?? "");
    const storeChecked = !!parsed.storeChecked && /STO?RE|CHE?C?K/i.test(storeText) && !/^\W*MIS\b/i.test(storeText);
    // Saved only when the answer really had both values.
    if (ours(imageUrl) && typeof parsed.gateNo === "boolean" && typeof parsed.storeChecked === "boolean") await sb("bill_stamp_checks?on_conflict=scan_url", {
      method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ scan_url: imageUrl, gate_no: gateNo, store_checked: storeChecked, store_text: storeText.slice(0, 200), digital: false }),
    }).catch(() => undefined);
    return NextResponse.json({ ok: true, model: usedModel, gateNo, storeChecked, storeText, verified: gateNo && storeChecked });
  } catch (e) {
    return NextResponse.json({ ok: false, reason: "parse_failed", model: usedModel, detail: String(e).slice(0, 300) });
  }
}
