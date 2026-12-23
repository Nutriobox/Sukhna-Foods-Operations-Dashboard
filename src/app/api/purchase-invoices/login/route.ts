/** POST { email } -> a 6-digit code by email, if the person is on the list. The answer is the same either way. */
import { newEmailCode, normaliseEmail } from "@/lib/tools-auth";
import { codeHash, personByEmail } from "@/lib/invoice-auth";
import { json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const email = normaliseEmail((await req.json().catch(() => ({})))?.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json({ ok: false, error: "Enter your email address." }, 400);
  const key = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM;
  if (!key || !from) return json({ ok: false, error: "Email is not set up on the server." }, 500);
  try {
    if (!(await personByEmail(email))) return json({ ok: true });
    const prev = await sb(`invoice_login_codes?select=updated_at&email=eq.${encodeURIComponent(email)}`).then((r) => r.json()) as { updated_at: string }[];
    if (prev[0] && Date.now() - Date.parse(prev[0].updated_at) < 30000) return json({ ok: true });
    const code = newEmailCode(), now = Date.now();
    const saved = await sb("invoice_login_codes?on_conflict=email", {
      method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ email, code_hash: codeHash(email, code), expires_at: new Date(now + 600000).toISOString(), attempts: 0, updated_at: new Date(now).toISOString() }),
    });
    if (!saved.ok) throw new Error("code HTTP " + saved.status);
    const sent = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        from, to: [email], subject: "Your Sukhna Purchase Invoice code",
        html: `<p>Your code to open Sukhna Purchase Invoice:</p><p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace">${code}</p><p>It works once and expires in 10 minutes. If you did not ask for it, ignore this email.</p>`,
      }),
    });
    if (!sent.ok) throw new Error("email HTTP " + sent.status);
    return json({ ok: true });
  } catch (e) {
    console.error("invoice login:", String(e).slice(0, 200));
    return json({ ok: false, error: "The code could not be sent. Try again in a minute." }, 502);
  }
}
