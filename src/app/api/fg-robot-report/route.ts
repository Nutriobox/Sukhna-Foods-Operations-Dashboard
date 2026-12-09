/**
 * What the FG desktop robot saw on its last run for one challan (owner 2026-12-09: "show on the
 * dashboard which batch names PACT has in Batch Allocation, and a log or screenshot of what the
 * robot saw when it failed"). The robot (pact-worker/fg-desktop/fg_desktop.py upload_report)
 * keeps the private Storage bucket "fg-robot" with one folder per challan ref:
 *   <DASH-FG-n>/report.json  (reason, batch names read from PACT, last log lines)
 *   <DASH-FG-n>/batch-list.jpg | last-step.jpg | end.jpg  (screenshots of that run)
 *
 *   GET ?ref=DASH-FG-146 -> { ok, report, images: [{ name, url }] }   (links valid 10 min)
 * Read-only; the bucket is private, so the page only ever gets short-lived signed links.
 */

export const dynamic = "force-dynamic";

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const BUCKET = "fg-robot";
const REF_RE = /^DASH-FG-\d+$/;
const IMAGE_RE = /^[a-z-]+\.jpg$/;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
const sbHeaders = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });

async function signed(path: string): Promise<string | null> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${path}`, {
    method: "POST",
    headers: sbHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ expiresIn: 600 }),
    cache: "no-store",
  });
  if (!r.ok) return null;
  const s = (await r.json()) as { signedURL?: string; signedUrl?: string };
  const rel = s.signedURL || s.signedUrl || "";
  return rel ? `${SUPABASE_URL}/storage/v1${rel.startsWith("/") ? "" : "/"}${rel}` : null;
}

export async function GET(req: Request) {
  const ref = new URL(req.url).searchParams.get("ref") || "";
  if (!REF_RE.test(ref)) return json({ ok: false, error: "bad_ref" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/${BUCKET}/${ref}/report.json`, {
      headers: sbHeaders(),
      cache: "no-store",
    });
    if (!r.ok) return json({ ok: false, error: "no_report", ref }, 404);
    const report = (await r.json()) as { images?: { name: string }[] } & Record<string, unknown>;
    const images: { name: string; url: string }[] = [];
    for (const im of report.images || []) {
      if (!im || !IMAGE_RE.test(im.name)) continue;
      const url = await signed(`${ref}/${im.name}`);
      if (url) images.push({ name: im.name, url });
    }
    return json({ ok: true, ref, report, images });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
