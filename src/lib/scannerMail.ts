/**
 * Reads the scanner's emails straight from Gmail (IMAP), with GMAIL_USER and GMAIL_APP_PASSWORD. Server only.
 * The mailbox is opened read-only, and only PDFs and images in mails from the
 * scanner, and PDFs mailed by our own staff (same company address as the mailbox), are ever returned.
 */
import { ImapFlow, type MessageStructureObject } from "imapflow";

const SENDER = (process.env.SCANNER_EMAIL || "allsure159").toLowerCase();
const clean = (v?: string) => (v || "").replace(/\s/g, ""); // Google shows the password in groups of four
export const mailbox = () => clean(process.env.GMAIL_USER);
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

// Signing in to Gmail takes about 4 seconds, so the connection is kept for a minute and shared by the next requests.
// On globalThis, or every hot reload in development would leave one behind.
type Kept = { key: string; client: Promise<ImapFlow>; timer?: ReturnType<typeof setTimeout> };
const keep = globalThis as unknown as { scannerInbox?: Kept };

function drop(k: Kept) {
  clearTimeout(k.timer);
  if (keep.scannerInbox === k) keep.scannerInbox = undefined;
  k.client.then((c) => c.logout().catch(() => c.close()), () => {});
}

async function connect(user: string, pass: string): Promise<ImapFlow> {
  const c = new ImapFlow({
    host: process.env.GMAIL_IMAP_HOST || "imap.gmail.com", port: Number(process.env.GMAIL_IMAP_PORT) || 993, secure: !process.env.GMAIL_IMAP_PORT,
    auth: { user, pass },
    logger: false, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 90000,
  });
  c.on("error", () => {}); // a dropped connection also rejects the command in progress
  try {
    await c.connect();
    await c.mailboxOpen("INBOX", { readOnly: true });
    return c;
  } catch (e) {
    c.close();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((e as any)?.authenticationFailed) throw new Error(pass.length === 16 ? `Gmail refused the app password of ${user}. Make a new one in that account at myaccount.google.com/apppasswords and put it after GMAIL_APP_PASSWORD=` : `The app password for ${user} should have 16 letters, but GMAIL_APP_PASSWORD has ${pass.length}. Copy it again.`);
    throw e;
  }
}

async function withInbox<T>(work: (c: ImapFlow) => Promise<T>): Promise<T> {
  const user = clean(process.env.GMAIL_USER), pass = clean(process.env.GMAIL_APP_PASSWORD);
  for (let attempt = 0; ; attempt++) {
    let k = keep.scannerInbox;
    if (k && k.key !== user + pass) { drop(k); k = undefined; } // the settings were changed
    const reused = !!k;
    if (!k) k = keep.scannerInbox = { key: user + pass, client: connect(user, pass) };
    clearTimeout(k.timer);
    try {
      const c = await k.client;
      if (!c.usable) throw new Error("The connection to Gmail was closed.");
      // Between requests a server may be frozen and the connection die unnoticed: ask for a sign of life, briefly.
      if (reused) await Promise.race([c.noop(), new Promise((_, no) => setTimeout(() => no(new Error("Gmail did not answer.")), 4000))]);
      const result = await work(c);
      clearTimeout(k.timer);
      k.timer = setTimeout(() => drop(k as Kept), 60000);
      k.timer.unref?.();
      return result;
    } catch (e) {
      drop(k);
      if (!reused || attempt) throw e; // a kept connection may have gone stale: once more with a new one
    }
  }
}

const QUERY = { envelope: true, bodyStructure: true, internalDate: true, uid: true } as const;
type Mail = { envelope?: { from?: { address?: string }[] }; bodyStructure?: MessageStructureObject };
/** "@company.com" of the mailbox; "" for a public address, where anybody could be the sender. */
export const ownDomain = (user: string) => { const d = /@[^@]+$/.exec(user.toLowerCase())?.[0] || ""; return /^@(gmail|googlemail|yahoo|outlook|hotmail|rediffmail)\./.test(d) ? "" : d; };
/** May this file of a mail from this sender be shown? Everything from the scanner; from our own staff only PDFs (pictures there are mostly signatures). */
export const allowedFile = (from: string, type: string, user: string) => {
  const f = from.toLowerCase(), own = ownDomain(user);
  return f.includes(SENDER) || (!!own && f.endsWith(own) && type === "application/pdf");
};
const allowed = (m: Mail, a: Part) => allowedFile(m.envelope?.from?.[0]?.address || "", a.type, mailbox());

export function listScannerFiles(): Promise<MailFile[]> {
  return withInbox(async (c) => {
    const since = new Date(Date.now() - 30 * 864e5);
    const own = ownDomain(mailbox());
    const uids = (await c.search(own ? { or: [{ from: SENDER }, { from: own }], since } : { from: SENDER, since }, { uid: true })) || [];
    const files: MailFile[] = [];
    if (uids.length) for await (const m of c.fetch(uids.slice(-60), QUERY, { uid: true })) {
      attachments(m.bodyStructure).forEach((a, file) => allowed(m, a) &&
        files.push({ message: String(m.uid), file, name: a.name, type: a.type, size: a.size, date: new Date(m.internalDate as Date).getTime() }));
    }
    return files.sort((a, b) => b.date - a.date).slice(0, 60);
  });
}

// Mail numbers repeat from one mailbox to the next, so the name must fit too: an old list never opens a different bill.
export function getScannerFile(message: string, file: number, name: string | null): Promise<{ type: string; bytes: Buffer } | null> {
  return withInbox(async (c) => {
    const m = await c.fetchOne(message, QUERY, { uid: true });
    const a = m ? attachments(m.bodyStructure)[file] : undefined;
    if (!m || !a || !allowed(m, a) || (name && a.name !== name)) return null;
    // In the default 64 KB pieces a 2 MB scan took over 20 seconds.
    const { content } = await c.download(message, a.part, { uid: true, chunkSize: 4 * 1024 * 1024 });
    const parts: Buffer[] = [];
    for await (const p of content) parts.push(p as Buffer);
    return { type: a.type, bytes: Buffer.concat(parts) };
  });
}
