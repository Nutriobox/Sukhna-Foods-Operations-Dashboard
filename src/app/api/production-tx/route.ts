/**
 * Production Tracking transactions (owner 2026-12-26: pause, resume, screen lock, 5-minute limit). Rules:
 * src/lib/production-tx.ts. Used only by the Production Tracking page (public/wip/index.html).
 *
 *   GET  ?kind=wip|fg|sp&device=<screen id>                 -> { ok, mode, now, limit_s }   (is it on for this screen?)
 *        ...&keys=<key>,<key>                               -> + items by key: the challans this screen waits for
 *        ...&date=YYYY-MM-DD                                -> + items by challan id: every record of that day
 *        ...&active=1                                       -> + active: the challans that keep this screen locked now
 *                                                              (owner 2026-12-28; any module, from the server's records)
 *   POST { action:"timeout", kind, device, keys, reason }   -> the screen's wait ended at the limit: note why
 *   POST { action:"resolve", kind, entry_id, verdict, pact_doc?, origin, operator, otp:"send" | otp_id + otp_code }
 *                                                           -> MIS decides a challan whose PACT result is not known
 *
 * While the switch is off (the default), GET answers mode "off" and POST changes nothing. Nothing here touches
 * PACT or a robot; see txResolve for the one queue write.
 */
import { keyOf, moduleOf } from "@/lib/production-tx";
import { txResolve, txStatus, txTimeout } from "@/lib/production-tx-server";
import { DATE_RE, SERVICE_KEY, SUPABASE_URL, json } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";

const keysOf = (v: unknown): string[] => {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return Array.from(new Set(list.map(keyOf).filter((x): x is string => !!x))).slice(0, 60);
};

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams, m = moduleOf(p.get("kind"));
  if (!m) return json({ ok: false, error: "bad_kind" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: true, mode: "off", now: new Date().toISOString(), limit_s: 300 });
  const date = p.get("date") || "";
  return txStatus(m, p.get("device"), keysOf(p.get("keys")), DATE_RE.test(date) ? date : null, p.get("active") === "1");
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" }, 503);
  let b: Record<string, unknown>;
  try { b = (await req.json()) as Record<string, unknown>; } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const m = moduleOf(b?.kind);
  if (!m) return json({ ok: false, error: "bad_kind" }, 400);
  if (b?.action === "timeout") return txTimeout(m, b.device, keysOf(b.keys), b.reason);
  if (b?.action === "resolve") return txResolve(m, b);
  return json({ ok: false, error: "bad_action" }, 400);
}
