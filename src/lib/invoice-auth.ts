/**
 * Sign-in of the separate Sukhna Purchase Invoice tool (server only): an email on the list `invoice_people` gets a
 * 6-digit code. Its cookie is signed for this tool alone, so it never opens Costing or Salary (and theirs not this).
 * The list is read again on every request: a removed person is out at once.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { toolsSecret } from "./tools-auth";
import { sb } from "./wip-entries";

const COOKIE = "invoice_session";
const HOURS = 12;
export type Person = { email: string; name: string | null; is_admin: boolean; is_active: boolean };

const mac = (what: string) => createHmac("sha256", toolsSecret()).update("purchase-invoice:" + what).digest();
export const codeHash = (email: string, code: string) => mac(`code:${email}:${code}`).toString("hex");
export const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

export function sessionCookie(email: string): string {
  const body = Buffer.from(JSON.stringify({ u: email, exp: Math.floor(Date.now() / 1000) + HOURS * 3600 })).toString("base64url");
  return `${COOKIE}=${body}.${mac("session:" + body).toString("base64url")}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${HOURS * 3600}`;
}
export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

export async function personByEmail(email: string): Promise<Person | null> {
  const r = await sb(`invoice_people?select=email,name,is_admin,is_active&email=eq.${encodeURIComponent(email)}`);
  if (!r.ok) throw new Error("people HTTP " + r.status);
  const p = ((await r.json()) as Person[])[0];
  return p?.is_active ? p : null;
}

/** The signed-in person, or null. */
export async function signedIn(req: Request): Promise<Person | null> {
  const raw = (req.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1) || "";
  const [body, sig] = raw.split(".");
  if (!body || !sig || !same(Buffer.from(sig, "base64url"), mac("session:" + body))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as { u?: string; exp?: number };
    return s.u && s.exp && s.exp > Date.now() / 1000 ? await personByEmail(s.u) : null;
  } catch { return null; }
}
