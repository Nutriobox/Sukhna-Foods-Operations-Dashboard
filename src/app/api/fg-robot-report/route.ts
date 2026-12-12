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
// WIP desktop robot (2026-12-12): every run is kept as _robot/wip/runs/<ref>-<yyyymmdd-hhmmss>/
// (result.json + numbered screenshots, pact-worker/fg-desktop/wip_desktop.py upload_run).
const WIP_REF_RE = /^DASH-WIP-\d+$/;
const WIP_RUNS = "_robot/wip/runs/";
// Secondary Packing robot (2026-12-12, sp_desktop.py): same run folders under _robot/sp/runs/
const SP_REF_RE = /^DASH-SP-\d+$/;
const SP_RUNS = "_robot/sp/runs/";
const WIP_IMAGE_RE = /^[0-9][a-z0-9-]*\.jpg$/;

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

async function list(prefix: string, search = ""): Promise<{ name: string }[]> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, {
    method: "POST",
    headers: sbHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ prefix, search, limit: 200, sortBy: { column: "name", order: "desc" } }),
    cache: "no-store",
  });
  if (!r.ok) return [];
  return ((await r.json()) as { name: string }[]) || [];
}

/** Last WIP run of one challan, shaped like the FG report the page already shows. */
async function wipReport(ref: string, RUNS = WIP_RUNS) {
  const runs = (await list(RUNS, `${ref}-`))
    .map((o) => o.name)
    .filter((n) => n.startsWith(`${ref}-`) && /^\d{8}-\d{6}$/.test(n.slice(ref.length + 1)))
    .sort()
    .reverse();
  if (!runs.length) return json({ ok: false, error: "no_report", ref }, 404);
  const folder = `${RUNS}${runs[0]}`;
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/${BUCKET}/${folder}/result.json`, { headers: sbHeaders(), cache: "no-store" });
  const res = (r.ok ? await r.json().catch(() => ({})) : {}) as Record<string, unknown>;
  const stamp = runs[0].slice(ref.length + 1);
  const post = (res.post || {}) as Record<string, unknown>;
  const link = (res.link_info || {}) as Record<string, unknown>;
  const report = {
    ok: !!res.ok && res.mode === "save",
    test_run: res.mode === "check",
    doc: res.doc || res.pact_doc || post.doc || null,
    reason: res.ok ? (res.mode === "check" ? "test run (no save): " + String(res.note || "") : "") : res.error || res.queue_note || "no reason given",
    time: `${stamp.slice(6, 8)}/${stamp.slice(4, 6)}/${stamp.slice(0, 4)} ${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)} UTC`,
    job_name: res.job || "",
    link_info_row: res.item || link.item || null,
    writes: Array.isArray(res.writes) ? res.writes : [],
    log: Array.isArray(res.log) ? res.log : [],
    runs: runs.length,
  };
  const names = (await list(`${folder}/`)).map((o) => o.name).filter((n) => WIP_IMAGE_RE.test(n))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));
  const images: { name: string; url: string }[] = [];
  for (const n of names) {
    const url = await signed(`${folder}/${n}`);
    if (url) images.push({ name: n, url });
  }
  return json({ ok: true, ref, report, images });
}

export async function GET(req: Request) {
  const ref = new URL(req.url).searchParams.get("ref") || "";
  if (!REF_RE.test(ref) && !WIP_REF_RE.test(ref) && !SP_REF_RE.test(ref)) return json({ ok: false, error: "bad_ref" }, 400);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  if (WIP_REF_RE.test(ref) || SP_REF_RE.test(ref)) {
    try { return await wipReport(ref, SP_REF_RE.test(ref) ? SP_RUNS : WIP_RUNS); } catch { return json({ ok: false, error: "unavailable" }); }
  }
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
