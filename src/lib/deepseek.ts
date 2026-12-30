/** DeepSeek vision (OpenAI-compatible), shared by the bill reader and the pack photo reader. Server only. */
import type { ScanImage } from "./scanSections";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The DeepSeek key under any of its names (the Vercel variable was saved as 'deepseekapikey'). */
export const visionKey = () => process.env.DEEPSEEK_API_KEY || process.env.deepseekapikey || process.env.DEEPSEEK_KEY;

// DeepSeek vision (OpenAI-compatible). Preferred when DEEPSEEK_API_KEY is set.
// Model defaults to deepseek-flash (image input is built into it); override with DEEPSEEK_VISION_MODEL.
// Thinking is switched off: it can use up all of max_tokens and leave the reply empty.
export async function deepseekRead(dsKey: string, images: ScanImage[], prompt: string): Promise<{ ok: boolean; data?: any; model?: string; detail?: string }> {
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
