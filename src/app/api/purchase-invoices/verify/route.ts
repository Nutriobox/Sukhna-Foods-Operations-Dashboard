/** POST { email, code } -> signs the person in for 12 hours. Five wrong tries end the code. */
import { normaliseEmail } from "@/lib/tools-auth";
import { codeHash, personByEmail, same, sessionCookie } from "@/lib/invoice-auth";
import { json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const email = normaliseEmail(body?.email), code = String(body?.code || "").replace(/\s/g, "");
  const wrong = () => json({ ok: false, error: "That code is wrong or has expired." }, 401);
  if (!email || !/^\d{6}$/.test(code)) return wrong();
  const row = `invoice_login_codes?email=eq.${encodeURIComponent(email)}`;
  try {
    const c = (await sb(`${row}&select=code_hash,expires_at,attempts`).then((r) => r.json()) as { code_hash: string; expires_at: string; attempts: number }[])[0];
    if (!c || Date.parse(c.expires_at) < Date.now()) return wrong();
    if (c.attempts >= 5) return json({ ok: false, error: "Too many wrong tries. Ask for a new code." }, 429);
    // The try is counted before the code is compared, and only if nobody else used this try meanwhile.
    const counted = await sb(`${row}&attempts=eq.${c.attempts}`, { method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify({ attempts: c.attempts + 1 }) }).then((r) => r.json());
    if (!Array.isArray(counted) || !counted.length || !same(Buffer.from(codeHash(email, code)), Buffer.from(c.code_hash))) return wrong();
    if (!(await personByEmail(email))) return wrong();
    const used = await sb(row, { method: "DELETE", headers: { prefer: "return=representation" } }).then((r) => r.json());
    if (!Array.isArray(used) || !used.length) return wrong();
    await sb(`invoice_people?email=eq.${encodeURIComponent(email)}`, { method: "PATCH", body: JSON.stringify({ last_login_at: new Date().toISOString() }) }).catch(() => undefined);
    const res = json({ ok: true });
    res.headers.set("set-cookie", sessionCookie(email));
    return res;
  } catch { return json({ ok: false, error: "The code could not be checked. Try again." }, 502); }
}
