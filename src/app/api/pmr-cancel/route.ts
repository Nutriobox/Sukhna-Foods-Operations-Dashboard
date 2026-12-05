export const dynamic = "force-dynamic";
// POST /api/pmr-cancel  { id, by? }  -- cancel a Sukhna PMR submission that the PACT robot has NOT started yet.
// Only a row that is still "queued" can be cancelled: the update itself is conditional (status=eq.queued), so it can
// never race the robot claiming the row. Once the robot has started (processing / posted / partial), cancelling is
// refused -- part of it may already be in PACT and must be handled there.
// The row's dedupe_key is released (suffixed) so the same plan can be submitted again later.
const SUPABASE_URL = process.env.SUPABASE_URL!;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY!;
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
    const cur = await sb(`production_jobs?id=eq.${id}&select=id,status,dedupe_key`).then((r) => r.json());
    if (!Array.isArray(cur) || !cur.length) return json({ ok: false, error: "submission not found" }, 404);
    if (cur[0].status !== "queued") {
      return json({ ok: false, status: cur[0].status, error: `cannot cancel: the PACT robot has already ${cur[0].status === "processing" ? "started" : "finished"} it (status ${cur[0].status})` }, 409);
    }
    const stamp = new Date().toISOString();
    const body = { status: "cancelled", note: `cancelled by ${by} at ${stamp.slice(0, 16).replace("T", " ")} UTC - nothing was posted`,
                   dedupe_key: `${cur[0].dedupe_key || id}#cancelled#${stamp}` };
    const res = await sb(`production_jobs?id=eq.${id}&status=eq.queued`, { method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify(body) });
    if (!res.ok) return json({ ok: false, error: `supabase ${res.status}: ${await res.text()}` }, 502);
    const rows = await res.json();
    if (!Array.isArray(rows) || !rows.length) return json({ ok: false, error: "cannot cancel: the PACT robot picked it up just now" }, 409);
    return json({ ok: true, id, status: "cancelled" });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message) }, 500);
  }
}
