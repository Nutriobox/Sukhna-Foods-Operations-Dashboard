export const dynamic = "force-dynamic";
// /api/job-allocation -- PACT's "Job Batch Allocation - Report" per production date, for PMR > Production (owner
// 2026-12-22: "sync job allocation report from PACT Chrome"). The page reads the report in the operator's own PACT
// (/extension/pact-alloc.js) and stores it here so every screen sees it.
//   GET               -> { ok, folders:{synced_at,data}, dates:[{date,synced_at,rows}] }
//   GET ?date=Y-M-D   -> { ok, date, synced_at, data, club, club_synced_at }   data / club: [[header],[row],...]
//   POST { date, data } | { date, club } | { folders }          replaces that date's report / the folder list
// club = PACT's "Club RM Report" of the date (owner 2026-12-22: total material for tomorrow + dairy order): one row per
// PMR line with requested, PACT stock and issued quantity.
// Kept in costing_snapshots (report "ja:Y-M-D" / "club:Y-M-D" / "ja:folders"), one row each.
// No e-mail code since 2026-12-25 (owner's choice, see isToolsProtectedPath): open like the other PMR routes.
const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;
const HEAD = ["PMR No", "Doc Date", "Job", "Batch", "BOM", "Stage", "Warehouse", "Line", "Product Code", "Product Name", "Units", "Wastage", "Qty"];
const CLUB_HEAD = ["Product Name", "Requested Qty", "Available Qty", "Issued Qty", "Request No", "Issue No", "Warehouse", "Production Order", "Production Date"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
function sb(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, cache: "no-store", headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json", ...(init.headers || {}) } });
}
type Snap = { id: number; report: string; synced_at: string; row_count: number; data?: unknown };
async function read(path: string): Promise<Snap[]> {
  const r = await sb(path);
  if (!r.ok) throw new Error(`supabase ${r.status}`);
  return (await r.json()) as Snap[];
}
export async function GET(req: Request) {
  try {
    const date = new URL(req.url).searchParams.get("date") || "";
    if (date) {
      if (!DATE.test(date)) return json({ ok: false, error: "date must be YYYY-MM-DD" }, 400);
      const [rows, club] = await Promise.all([
        read(`costing_snapshots?report=eq.ja:${date}&select=id,synced_at,row_count,data&order=synced_at.desc&limit=1`),
        read(`costing_snapshots?report=eq.club:${date}&select=id,synced_at,row_count,data&order=synced_at.desc&limit=1`),
      ]);
      return json({ ok: true, date, synced_at: rows[0]?.synced_at || null, data: rows[0]?.data || [], club: club[0]?.data || null, club_synced_at: club[0]?.synced_at || null });
    }
    // jaj:<date> = the jobs PACT's Jobs screen has for the date (code, name, production date), read at Sync in Chrome:
    // the Production tab lists manual jobs and tomorrow's jobs from it (owner 2026-12-23). The latest 120 dates.
    const [f, d, jj] = await Promise.all([
      read("costing_snapshots?report=eq.ja:folders&select=id,synced_at,data&order=synced_at.desc&limit=1"),
      read("costing_snapshots?report=like.ja:2*&select=id,report,synced_at,row_count&order=report.desc,synced_at.desc&limit=1000"),
      read("costing_snapshots?report=like.jaj:2*&select=id,report,synced_at,data&order=report.desc,synced_at.desc&limit=120"),
    ]);
    const jobs: Record<string, unknown> = {};
    for (const x of jj) { const k = x.report.slice(4); if (!(k in jobs)) jobs[k] = x.data || []; }
    const seen = new Set<string>();
    const dates = d.filter((x) => !seen.has(x.report) && seen.add(x.report)).map((x) => ({ date: x.report.slice(3), synced_at: x.synced_at, rows: x.row_count }));
    return json({ ok: true, folders: f[0] ? { synced_at: f[0].synced_at, data: f[0].data } : null, dates, jobs });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 502);
  }
}
async function replace(report: string, data: unknown[], count: number) {
  const r = await sb("costing_snapshots", { method: "POST", headers: { prefer: "return=representation" }, body: JSON.stringify({ report, status: "ok", source: "pact-chrome", row_count: count, data }) });
  if (!r.ok) throw new Error(`supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const row = ((await r.json()) as Snap[])[0];
  // only this report's older copies; the new one is already in
  await sb(`costing_snapshots?report=eq.${report}&id=lt.${row.id}`, { method: "DELETE" });
  return row.synced_at;
}
export async function POST(req: Request) {
  try {
    const b = (await req.json()) as { date?: string; data?: unknown[][]; club?: unknown[][]; jobs?: unknown[][]; folders?: { name?: unknown; date?: unknown; code?: unknown }[] };
    if (Array.isArray(b.folders)) {
      const folders = b.folders.filter((x) => DATE.test(String(x.date || "")) && x.name).slice(0, 3000).map((x) => ({ name: String(x.name).slice(0, 200), date: String(x.date), code: String(x.code || "").slice(0, 40) }));
      if (!folders.length) return json({ ok: false, error: "no folders" }, 400);
      return json({ ok: true, synced_at: await replace("ja:folders", folders, folders.length) });
    }
    const date = String(b.date || "");
    if (DATE.test(date) && Array.isArray(b.jobs)) {
      if (b.jobs.length > 2000 || b.jobs.some((r) => !Array.isArray(r) || r.length !== 3)) return json({ ok: false, error: "unexpected job list" }, 400);
      const jobs = b.jobs.map((r) => r.map((v) => String(v == null ? "" : v).slice(0, 200)));
      return json({ ok: true, date, synced_at: await replace(`jaj:${date}`, jobs, jobs.length) });
    }
    if (DATE.test(date) && Array.isArray(b.club)) {
      if (JSON.stringify(b.club[0]) !== JSON.stringify(CLUB_HEAD) || b.club.length > 20000 || b.club.some((r) => !Array.isArray(r) || r.length !== CLUB_HEAD.length)) return json({ ok: false, error: "unexpected Club RM columns" }, 400);
      return json({ ok: true, date, synced_at: await replace(`club:${date}`, b.club, b.club.length - 1) });
    }
    if (!DATE.test(date) || !Array.isArray(b.data)) return json({ ok: false, error: "date and data are required" }, 400);
    if (JSON.stringify(b.data[0]) !== JSON.stringify(HEAD) || b.data.length > 20000 || b.data.some((r) => !Array.isArray(r) || r.length !== HEAD.length)) return json({ ok: false, error: "unexpected report columns" }, 400);
    return json({ ok: true, date, synced_at: await replace(`ja:${date}`, b.data, b.data.length - 1) });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}
