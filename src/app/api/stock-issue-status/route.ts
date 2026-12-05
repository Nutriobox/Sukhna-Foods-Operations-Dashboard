// GET /api/stock-issue-status?ids=4,5,6 — read back stock_issue_jobs for the app's progress bar.
// Read-only. The PACT worker writes note = "progress:<pct>|<step>" while it runs, then status
// posted (result.voucherNo) or error (note = reason).
// Drop at src/app/api/stock-issue-status/route.ts.
export const dynamic = "force-dynamic";

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
}

export async function GET(req: Request) {
  try {
    const ids = (new URL(req.url).searchParams.get("ids") || "")
      .split(",").map((s) => s.trim()).filter((s) => /^\d+$/.test(s)).slice(0, 50);
    if (!ids.length) return json({ ok: false, error: "ids required" }, 400);
    const cols = "id,status,note,result,pmr_no,job_name,item_group,attempts,updated_at";
    const res = await fetch(`${SUPABASE_URL}/rest/v1/stock_issue_jobs?id=in.(${ids.join(",")})&select=${cols}`, {
      headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` }, cache: "no-store",
    });
    if (!res.ok) return json({ ok: false, error: `supabase ${res.status}` }, 502);
    const rows = (await res.json()) as Array<Record<string, unknown> & { result?: { voucherNo?: string } | null }>;
    return json({
      ok: true,
      items: rows.map((r) => ({ ...r, voucherNo: r.result?.voucherNo ?? null, result: undefined })),
    });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}
