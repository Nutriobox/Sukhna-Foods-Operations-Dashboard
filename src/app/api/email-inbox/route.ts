import { json } from "@/lib/wip-entries";
import { getScannerFile, listScannerFiles, mailbox, mailReady } from "@/lib/scannerMail";

/**
 * The scanner's recent emails, for "Fetch Email" in the Add a bill form. Read straight from Gmail when GMAIL_USER and
 * GMAIL_APP_PASSWORD are set, else through the web app part of gmail/bill-mailer.gs (GMAIL_SCRIPT_URL). Either way only
 * mails from the scanner are returned, and nothing in the mailbox is changed.
 *   GET                      -> { ok, mailbox, files: [{ message, file, name, type, size, date }] }, newest first
 *   GET ?message=..&file=..&name=..  -> the attachment itself
 *   POST { message, file, name }     -> copies the attachment into the Google Drive folders (gmail/drive-saver.gs)
 *        { ok, folders: [{ name, url, added }] }; added is false when the file was there already
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BYTES = 4 * 1024 * 1024; // Vercel cannot return more

async function ask(body: Record<string, unknown>, setting: "GMAIL_SCRIPT_URL" | "DRIVE_SCRIPT_URL" = "GMAIL_SCRIPT_URL") {
  const r = await fetch(process.env[setting] as string, {
    method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(50000),
    body: JSON.stringify({ ...body, secret: process.env.INGEST_SECRET }),
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch {
    // Google answers with a web page when the script is not shared with "Anyone" or the address is wrong.
    return { ok: false, error: `The Google script did not answer. Check ${setting}, and that the script is deployed with access for Anyone.` };
  }
}

const scriptReady = (url?: string) => /^https?:\/\//.test(url || "") && !!process.env.INGEST_SECRET;

// One attachment of a scanner mail, or the answer that says why not.
async function attachment(message: string, file: number, name: string | null): Promise<{ type: string; bytes: Buffer } | Response> {
  const direct = mailReady();
  if (!/^[A-Za-z0-9]{1,40}$/.test(message) || (direct && !/^\d+$/.test(message)) || !Number.isInteger(file) || file < 0) return json({ ok: false, error: "bad request" }, 400);
  if (direct) {
    const f = await getScannerFile(message, file, name);
    return f || json({ ok: false, error: "This file is not in the mailbox that is connected now. Press Check again for the current list." }, 404);
  }
  const d = await ask({ action: "get", message, file });
  return d.ok ? { type: d.type, bytes: Buffer.from(d.data, "base64") } : json(d, 502);
}

export async function POST(req: Request) {
  if (!scriptReady(process.env.DRIVE_SCRIPT_URL)) return json({ ok: false, reason: "not_configured" });
  if (!mailReady() && !scriptReady(process.env.GMAIL_SCRIPT_URL)) return json({ ok: false, error: "The mailbox isn't connected." });
  const b = await req.json().catch(() => null);
  if (typeof b?.message !== "string" || typeof b?.name !== "string" || !b.name) return json({ ok: false, error: "bad request" }, 400);
  try {
    const f = await attachment(b.message, Number(b.file), b.name);
    if (f instanceof Response) return f;
    const d = await ask({ action: "save", name: b.name, type: f.type, data: f.bytes.toString("base64") }, "DRIVE_SCRIPT_URL");
    return json(d, d.ok ? 200 : 502);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 200) }, 502);
  }
}

export async function GET(req: Request) {
  const direct = mailReady();
  if (!direct && !scriptReady(process.env.GMAIL_SCRIPT_URL)) return json({ ok: false, reason: "not_configured" });
  const q = new URL(req.url).searchParams;
  const message = q.get("message");
  try {
    if (!message) return json(direct ? { ok: true, mailbox: mailbox(), files: await listScannerFiles() } : await ask({ action: "list" }));
    const f = await attachment(message, Number(q.get("file")), q.get("name"));
    if (f instanceof Response) return f;
    const { type, bytes } = f;
    if (bytes.length > MAX_BYTES) return json({ ok: false, error: "This file is larger than 4 MB. Download it from Gmail and use Upload bill." }, 413);
    return new Response(new Uint8Array(bytes), { headers: { "content-type": type, "cache-control": "no-store" } });
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 200) }, 502);
  }
}
