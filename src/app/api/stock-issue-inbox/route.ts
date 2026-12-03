// POST /api/stock-issue-inbox — enqueue one Stock Issue Voucher for the PACT worker.
// The app posts the challan lines here after a scan-and-post. This route only inserts into
// Supabase stock_issue_jobs; nothing touches PACT until the PACT-side worker is armed.
// Drop at src/app/api/stock-issue-inbox/route.ts.
export const dynamic = "force-dynamic";

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST,OPTIONS", "access-control-allow-headers": "content-type" } });
}
function sb(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json", ...(init.headers || {}) } });
}

type Line = { materialCode: string; materialName: string; batchCode: string; qty: number; uom: string; category?: string; itemGroup?: string };

export async function POST(req: Request) {
  try {
    const b = (await req.json()) as { issueDate?: string; pmrNo?: string; jobName?: string; bomName?: string; itemGroup?: string; createdBy?: string; lines?: Line[]; dedupeKey?: string };
    const { issueDate, pmrNo, jobName, bomName, itemGroup, createdBy = "app", lines } = b;
    if (!issueDate || !pmrNo || !itemGroup || !Array.isArray(lines) || lines.length === 0) {
      return json({ ok: false, error: "issueDate, pmrNo, itemGroup and lines are required" }, 400);
    }
    const key = b.dedupeKey || `${pmrNo}#${issueDate}`;

    const ex = await sb(`stock_issue_jobs?dedupe_key=eq.${encodeURIComponent(key)}&select=id,status`).then((r) => r.json());
    if (Array.isArray(ex) && ex.length) return json({ ok: true, id: ex[0].id, status: ex[0].status, deduped: true });

    const row = {
      issue_date: issueDate,
      pmr_no: pmrNo,
      job_name: jobName ?? null,
      bom_name: bomName ?? null,
      item_group: itemGroup,
      created_by: createdBy,
      payload: { lines },
      status: "queued",
      dedupe_key: key,
    };
    const res = await sb("stock_issue_jobs", { method: "POST", headers: { prefer: "return=representation" }, body: JSON.stringify(row) });
    if (!res.ok) return json({ ok: false, error: `supabase ${res.status}: ${await res.text()}` }, 502);
    const [created] = await res.json();
    return json({ ok: true, id: created.id, status: "queued" });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}
