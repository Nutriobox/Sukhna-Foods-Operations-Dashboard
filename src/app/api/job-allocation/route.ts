export const dynamic = "force-dynamic";
// /api/job-allocation -- PACT's "Job Batch Allocation - Report" per production date, for PMR > Production (owner
// 2026-12-22: "sync job allocation report from PACT Chrome"). The page reads the report in the operator's own PACT
// (/extension/pact-alloc.js) and stores it here so every screen sees it.
//   GET               -> { ok, folders:{synced_at,data}, dates:[{date,synced_at,rows}] }
//   GET ?date=Y-M-D   -> { ok, date, synced_at, data }          data: [[header],[row],...]
//   POST { date, data } | { folders }                           replaces that date / the folder list
// Kept in costing_snapshots (report "ja:Y-M-D" / "ja:folders"), one row each. Signed-in only: see isToolsProtectedPath.
const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;
const HEAD = ["PMR No", "Doc Date", "Job", "Batch", "BOM", "Stage", "Warehouse", "Line", "Product Code", "Product Name", "Units", "Wastage", "Qty"];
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
      const rows = await read(`costing_snapshots?report=eq.ja:${date}&select=id,synced_at,row_count,data&order=synced_at.desc&limit=1`);
      return json({ ok: true, date, synced_at: rows[0]?.synced_at || null, data: rows[0]?.data || [] });
    }
    const [f, d] = await Promise.all([
      read("costing_snapshots?report=eq.ja:folders&select=id,synced_at,data&order=synced_at.desc&limit=1"),
      read("costing_snapshots?report=like.ja:2*&select=id,report,synced_at,row_count&order=report.desc,synced_at.desc&limit=1000"),
    ]);
    const seen = new Set<string>();
    const dates = d.filter((x) => !seen.has(x.report) && seen.add(x.report)).map((x) => ({ date: x.report.slice(3), synced_at: x.synced_at, rows: x.row_count }));
    return json({ ok: true, folders: f[0] ? { synced_at: f[0].synced_at, data: f[0].data } : null, dates });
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
    const b = (await req.json()) as { date?: string; data?: unknown[][]; folders?: { name?: unknown; date?: unknown; code?: unknown }[] };
    if (Array.isArray(b.folders)) {
      const folders = b.folders.filter((x) => DATE.test(String(x.date || "")) && x.name).slice(0, 3000).map((x) => ({ name: String(x.name).slice(0, 200), date: String(x.date), code: String(x.code || "").slice(0, 40) }));
      if (!folders.length) return json({ ok: false, error: "no folders" }, 400);
      return json({ ok: true, synced_at: await replace("ja:folders", folders, folders.length) });
    }
    const date = String(b.date || "");
    if (!DATE.test(date) || !Array.isArray(b.data)) return json({ ok: false, error: "date and data are required" }, 400);
    if (JSON.stringify(b.data[0]) !== JSON.stringify(HEAD) || b.data.length > 20000 || b.data.some((r) => !Array.isArray(r) || r.length !== HEAD.length)) return json({ ok: false, error: "unexpected report columns" }, 400);
    return json({ ok: true, date, synced_at: await replace(`ja:${date}`, b.data, b.data.length - 1) });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}
