/**
 * Saved PACT Process Flow report for one production date (owner 2026-12-04: "create a date
 * folder and save it"). The worker keeps Supabase Storage bucket "pact-reports" with one
 * folder per date: <yyyy-mm-dd>/process-flow.csv (latest read of that day's lines).
 *
 *   GET ?date=YYYY-MM-DD           -> { ok, date, url, updated_at } (download link, 10 min)
 *   GET ?date=YYYY-MM-DD&download=1 -> 302 to that link (for a plain <a href>)
 * Read-only; the bucket is private, so the page only ever gets short-lived signed links.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const BUCKET = "pact-reports";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
const sbHeaders = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const date = sp.get("date") || "";
  if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    // Is there a file for this date? (list the date folder)
    const list = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, {
      method: "POST",
      headers: sbHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ prefix: date + "/", limit: 10, search: "process-flow.csv" }),
      cache: "no-store",
    });
    const files = list.ok ? ((await list.json()) as { name: string; updated_at?: string }[]) : [];
    const f = files.find((x) => x.name === "process-flow.csv");
    if (!f) return json({ ok: false, error: "no_file", date }, 404);
    const sign = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${date}/process-flow.csv`, {
      method: "POST",
      headers: sbHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ expiresIn: 600 }),
      cache: "no-store",
    });
    if (!sign.ok) return json({ ok: false, error: "unavailable" });
    const s = (await sign.json()) as { signedURL?: string; signedUrl?: string };
    const rel = s.signedURL || s.signedUrl || "";
    if (!rel) return json({ ok: false, error: "unavailable" });
    const url = `${SUPABASE_URL}/storage/v1${rel.startsWith("/") ? "" : "/"}${rel}&download=PACT-Process-Flow-${date}.csv`;
    if (sp.get("download") === "1") return Response.redirect(url, 302);
    return json({ ok: true, date, url, updated_at: f.updated_at || null });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
