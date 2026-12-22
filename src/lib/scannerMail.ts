/**
 * Reads the scanner's emails straight from Gmail (IMAP), with GMAIL_USER and GMAIL_APP_PASSWORD. Server only.
 * The mailbox is opened read-only, and only PDFs and images in mails from the scanner are ever returned.
 */
import { ImapFlow, type MessageStructureObject } from "imapflow";

const SENDER = (process.env.SCANNER_EMAIL || "allsure159").toLowerCase();
const clean = (v?: string) => (v || "").replace(/\s/g, ""); // Google shows the password in groups of four
export const mailReady = () => !!clean(process.env.GMAIL_USER) && !!clean(process.env.GMAIL_APP_PASSWORD);

export type MailFile = { message: string; file: number; name: string; type: string; size: number; date: number };
type Part = { part: string; name: string; type: string; size: number };

const typeOf = (name: string) => {
  const x = /\.(pdf|jpe?g|png|webp)$/i.exec(name)?.[1].toLowerCase();
  return x ? ({ pdf: "application/pdf", png: "image/png", webp: "image/webp" } as Record<string, string>)[x] || "image/jpeg" : "";
};

function attachments(node: MessageStructureObject | undefined, out: Part[] = []): Part[] {
  if (!node) return out;
  const name = node.dispositionParameters?.filename || node.parameters?.name || "";
  const type = typeOf(name);
  // size is of the base64 text; the file is about 3/4 of it
  if (type && node.disposition !== "inline") out.push({ part: node.part || "1", name, type, size: Math.round((node.size || 0) * 0.73) });
  for (const c of node.childNodes || []) attachments(c, out);
  return out;
}

async function withInbox<T>(work: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = new ImapFlow({
    host: process.env.GMAIL_IMAP_HOST || "imap.gmail.com", port: Number(process.env.GMAIL_IMAP_PORT) || 993, secure: !process.env.GMAIL_IMAP_PORT,
    auth: { user: clean(process.env.GMAIL_USER), pass: clean(process.env.GMAIL_APP_PASSWORD) },
    logger: false, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 40000,
  });
  c.on("error", () => {}); // a dropped connection also rejects the command in progress
  try {
    await c.connect();
    await c.mailboxOpen("INBOX", { readOnly: true });
    return await work(c);
  } catch (e) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((e as any)?.authenticationFailed) throw new Error("Gmail refused the sign-in. Check GMAIL_USER and GMAIL_APP_PASSWORD (the app password has 16 letters).");
    throw e;
  } finally {
    await c.logout().catch(() => c.close());
  }
}

const QUERY = { envelope: true, bodyStructure: true, internalDate: true, uid: true } as const;
const fromScanner = (m: { envelope?: { from?: { address?: string }[] } }) => (m.envelope?.from?.[0]?.address || "").toLowerCase().includes(SENDER);

export function listScannerFiles(): Promise<MailFile[]> {
  return withInbox(async (c) => {
    const since = new Date(Date.now() - 30 * 864e5);
    const uids = (await c.search({ from: SENDER, since }, { uid: true })) || [];
    const files: MailFile[] = [];
    if (uids.length) for await (const m of c.fetch(uids.slice(-60), QUERY, { uid: true })) {
      if (!fromScanner(m)) continue;
      attachments(m.bodyStructure).forEach((a, file) =>
        files.push({ message: String(m.uid), file, name: a.name, type: a.type, size: a.size, date: new Date(m.internalDate as Date).getTime() }));
    }
    return files.sort((a, b) => b.date - a.date).slice(0, 60);
  });
}

export function getScannerFile(message: string, file: number): Promise<{ type: string; bytes: Buffer } | null> {
  return withInbox(async (c) => {
    const m = await c.fetchOne(message, QUERY, { uid: true });
    const a = m && fromScanner(m) ? attachments(m.bodyStructure)[file] : undefined;
    if (!a) return null;
    const { content } = await c.download(message, a.part, { uid: true });
    const parts: Buffer[] = [];
    for await (const p of content) parts.push(p as Buffer);
    return { type: a.type, bytes: Buffer.concat(parts) };
  });
}
