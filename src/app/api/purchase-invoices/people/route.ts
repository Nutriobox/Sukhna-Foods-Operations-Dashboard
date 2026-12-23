/** Who may open the tool; admins only. GET -> list, POST { email, name } -> add, DELETE ?email= -> remove. */
import { normaliseEmail } from "@/lib/tools-auth";
import { signedIn } from "@/lib/invoice-auth";
import { json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
const no = () => json({ ok: false, error: "Only an admin can change who has access." }, 403);

async function list() {
  const r = await sb("invoice_people?select=email,name,is_admin,last_login_at&is_active=eq.true&order=is_admin.desc,created_at");
  return r.ok ? json({ ok: true, people: await r.json() }) : json({ ok: false, error: "The list could not be loaded." }, 502);
}
export async function GET(req: Request) { return (await signedIn(req))?.is_admin ? list() : no(); }
export async function POST(req: Request) {
  const me = await signedIn(req);
  if (!me?.is_admin) return no();
  const b = await req.json().catch(() => ({}));
  const email = normaliseEmail(b?.email), name = String(b?.name || "").trim().slice(0, 80);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json({ ok: false, error: "Enter a valid email address." }, 400);
  const r = await sb("invoice_people?on_conflict=email", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ email, name: name || null, is_active: true, added_by: me.email }) });
  return r.ok ? list() : json({ ok: false, error: "The person could not be added." }, 502);
}
export async function DELETE(req: Request) {
  const me = await signedIn(req);
  if (!me?.is_admin) return no();
  const email = normaliseEmail(new URL(req.url).searchParams.get("email"));
  if (email === me.email) return json({ ok: false, error: "You cannot remove yourself." }, 400);
  const r = await sb(`invoice_people?email=eq.${encodeURIComponent(email)}`, { method: "PATCH", body: JSON.stringify({ is_active: false, is_admin: false }) });
  return r.ok ? list() : json({ ok: false, error: "The person could not be removed." }, 502);
}
