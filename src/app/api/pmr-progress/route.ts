export const dynamic = "force-dynamic";
// POST /api/pmr-progress -- the PMR dashboard posts a submission in the operator's own Chrome (owner 2026-12-19:
// "the entry need to be posted in chrome as in aws it is so much time taken", and the dashboard must update job by job).
//   { id, op: "claim", by }                       queued/error -> processing (conditional, so the AWS robot and a
//                                                 second Chrome can never both take it)
//   { id, op: "job", bomCode, jobNo }             a job was made in PACT
//   { id, op: "pmr", bomCode, batchNo, pmrNo }    a PMR was posted
//   { id, op: "note", note }                      progress text ("progress:NN|label")
//   { id, op: "done" } / { id, op: "error", note } finish
//   { id, op: "requeue" }                         error -> queued, hands it back to the AWS robot
// Results keep the same shape the AWS robot writes (result.jobs[{bomCode,jobNo}], result.pmrs[{jobBomCode,batchNo,pmrNo}]),
// so a run stopped half way is resumed from where it stopped, by Chrome or by AWS.
const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function sb(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, cache: "no-store", headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json", ...(init.headers || {}) } });
}
type Res = { jobs?: { bomCode: string; jobNo: string }[]; pmrs?: { jobBomCode: string; batchNo: number; pmrNo: string }[]; by?: string };
async function patch(id: number, cond: string, body: Record<string, unknown>) {
  const r = await sb(`production_jobs?id=eq.${id}${cond}`, { method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`supabase ${r.status}: ${await r.text()}`);
  const rows = await r.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}
export async function POST(req: Request) {
  try {
    const b = await req.json();
    const id = Number(b.id), op = String(b.op || "");
    if (!Number.isInteger(id) || id <= 0) return json({ ok: false, error: "id is required" }, 400);
    const cur = await sb(`production_jobs?id=eq.${id}&select=id,status,result,payload,attempts`).then((r) => r.json());
    if (!Array.isArray(cur) || !cur.length) return json({ ok: false, error: "submission not found" }, 404);
    const row = cur[0], result: Res = row.result || {};
    if (op === "claim") {
      // b.resume: a Chrome run whose tab was closed half way stays "processing"; the operator can take it over.
      const resumable = row.status === "processing" && b.resume && result.by === "chrome";
      if (!["queued", "error"].includes(row.status) && !resumable) return json({ ok: false, status: row.status, error: `already ${row.status === "processing" ? "being posted (AWS robot or another Chrome)" : row.status}` }, 409);
      const got = await patch(id, `&status=eq.${row.status}`, { status: "processing", note: "progress:1|Posting in Chrome (" + String(b.by || "web").slice(0, 40) + ")", attempts: (row.attempts || 0) + 1, result: { ...result, by: "chrome" } });
      if (!got) return json({ ok: false, error: "the AWS robot picked it up just now" }, 409);
      return json({ ok: true, row: got });
    }
    if (op === "requeue") {
      const got = await patch(id, "&status=eq.error", { status: "queued", note: "sent to the AWS robot" });
      return got ? json({ ok: true }) : json({ ok: false, error: "only a stopped submission can be sent to the AWS robot" }, 409);
    }
    if (row.status !== "processing") return json({ ok: false, error: `not in progress (status ${row.status})` }, 409);
    const body: Record<string, unknown> = {};
    if (op === "job") {
      const jobs = (result.jobs || []).filter((j) => j.bomCode !== b.bomCode);
      jobs.push({ bomCode: String(b.bomCode), jobNo: String(b.jobNo) });
      body.result = { ...result, jobs };
    } else if (op === "pmr") {
      const pmrs = (result.pmrs || []).filter((x) => !(x.jobBomCode === b.bomCode && Number(x.batchNo) === Number(b.batchNo)));
      pmrs.push({ jobBomCode: String(b.bomCode), batchNo: Number(b.batchNo), pmrNo: String(b.pmrNo) });
      body.result = { ...result, pmrs };
    } else if (op === "done") body.status = "posted";
    else if (op === "error") body.status = "error";
    else if (op !== "note") return json({ ok: false, error: "unknown op" }, 400);
    if (b.note) body.note = String(b.note).slice(0, 500);
    const got = await patch(id, "&status=eq.processing", body);
    return json({ ok: !!got, row: got });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}
