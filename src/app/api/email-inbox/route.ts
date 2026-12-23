import { json } from "@/lib/wip-entries";
import { getScannerFile, listScannerFiles, mailbox, mailReady } from "@/lib/scannerMail";

/**
 * The scanner's recent emails, for "Fetch Email" in the Add a bill form. Read straight from Gmail when GMAIL_USER and
 * GMAIL_APP_PASSWORD are set, else through the web app part of gmail/bill-mailer.gs (GMAIL_SCRIPT_URL). Either way only
 * mails from the scanner are returned, and nothing in the mailbox is changed.
 *   GET                      -> { ok, mailbox, files: [{ message, file, name, type, size, date }] }, newest first
 *   GET ?message=..&file=..&name=..  -> the attachment itself
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BYTES = 4 * 1024 * 1024; // Vercel cannot return more

async function ask(body: Record<string, unknown>) {
  const r = await fetch(process.env.GMAIL_SCRIPT_URL as string, {
    method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(50000),
    body: JSON.stringify({ ...body, secret: process.env.INGEST_SECRET }),
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch {
    // Google answers with a web page when the script is not shared with "Anyone" or the address is wrong.
    return { ok: false, error: "The mailbox script did not answer. Check GMAIL_SCRIPT_URL, and that the script is deployed with access for Anyone." };
  }
}

export async function GET(req: Request) {
  const direct = mailReady();
  if (!direct && (!/^https?:\/\//.test(process.env.GMAIL_SCRIPT_URL || "") || !process.env.INGEST_SECRET)) return json({ ok: false, reason: "not_configured" });
  const q = new URL(req.url).searchParams;
  const message = q.get("message");
  try {
    if (!message) return json(direct ? { ok: true, mailbox: mailbox(), files: await listScannerFiles() } : await ask({ action: "list" }));
    const file = Number(q.get("file"));
    if (!/^[A-Za-z0-9]{1,40}$/.test(message) || (direct && !/^\d+$/.test(message)) || !Number.isInteger(file) || file < 0) return json({ ok: false, error: "bad request" }, 400);
    let type: string, bytes: Buffer;
    if (direct) {
      const f = await getScannerFile(message, file, q.get("name"));
      if (!f) return json({ ok: false, error: "This file is not in the mailbox that is connected now. Press Check again for the current list." }, 404);
      ({ type, bytes } = f);
    } else {
      const d = await ask({ action: "get", message, file });
      if (!d.ok) return json(d, 502);
      type = d.type; bytes = Buffer.from(d.data, "base64");
    }
    if (bytes.length > MAX_BYTES) return json({ ok: false, error: "This file is larger than 4 MB. Download it from Gmail and use Upload bill." }, 413);
    return new Response(new Uint8Array(bytes), { headers: { "content-type": type, "cache-control": "no-store" } });
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 200) }, 502);
  }
}
