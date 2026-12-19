// Diagnostics from the Android screens (2026-12-19): PACT runs there inside the Sukhna Print app, where nobody can
// open developer tools. /PACTALLUSUREWEB/index.html sends PACT's own errors and the status of its failed or
// login requests here (never form contents or passwords). Capped per call; read with SQL on client_logs.
import { json, sb } from "@/lib/wip-entries";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  let b: { src?: string; msgs?: unknown[] } = {};
  try { b = await req.json(); } catch { return json({ ok: false }, 400); }
  const ua = (req.headers.get("user-agent") || "").slice(0, 300);
  const msgs = (Array.isArray(b.msgs) ? b.msgs : []).slice(0, 40).map((m) => ({ src: String(b.src || "").slice(0, 60), ua, msg: String(m).slice(0, 1500) }));
  if (msgs.length) await sb("client_logs", { method: "POST", body: JSON.stringify(msgs) });
  return json({ ok: true });
}
