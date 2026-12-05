export const dynamic = "force-dynamic";
// POST /api/pmr-remove  { id, by? }  -- take a FINISHED Sukhna PMR submission off the Submitted list.
// Nothing in PACT changes: jobs / PMRs already posted stay posted. The row is kept in the table (status "removed",
// the old status and who removed it in the note) so it can be restored; /api/pmr-status no longer lists it.
// Only posted / partial / error / cancelled rows can be removed: a queued one must be cancelled first, and a
// processing one is being worked on by the PACT robot. The update is conditional on those statuses, so it cannot
// race the robot. The row's dedupe_key is released so the same plan can be submitted again.
const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;
const REMOVABLE = ["posted", "partial", "error", "cancelled"];
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST,OPTIONS", "access-control-allow-headers": "content-type" } });
}
function sb(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, cache: "no-store", headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json", ...(init.headers || {}) } });
}
export async function POST(req: Request) {
  try {
    const b = (await req.json()) as { id?: number | string; by?: string };
    const id = Number(b.id);
    if (!Number.isInteger(id) || id <= 0) return json({ ok: false, error: "id is required" }, 400);
    const by = String(b.by || "app").slice(0, 60);
    const cur = await sb(`production_jobs?id=eq.${id}&select=id,status,note,dedupe_key`).then((r) => r.json());
    if (!Array.isArray(cur) || !cur.length) return json({ ok: false, error: "submission not found" }, 404);
    const st = cur[0].status as string;
    if (!REMOVABLE.includes(st)) {
      const why = st === "queued" ? "it is still waiting for the robot - cancel it first"
        : st === "processing" ? "the PACT robot is working on it right now" : `status ${st}`;
      return json({ ok: false, status: st, error: `cannot remove: ${why}` }, 409);
    }
    const stamp = new Date().toISOString();
    const body = { status: "removed",
                   note: `removed from the list by ${by} at ${stamp.slice(0, 16).replace("T", " ")} UTC (was ${st}; PACT not changed)${cur[0].note ? " | " + String(cur[0].note).slice(0, 600) : ""}`,
                   dedupe_key: `${cur[0].dedupe_key || id}#removed#${stamp}` };
    const res = await sb(`production_jobs?id=eq.${id}&status=in.(${REMOVABLE.join(",")})`, { method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify(body) });
    if (!res.ok) return json({ ok: false, error: `supabase ${res.status}: ${await res.text()}` }, 502);
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) return json({ ok: false, error: "cannot remove: its status changed just now - refresh and try again" }, 409);
    return json({ ok: true, id, status: "removed", was: st });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}
