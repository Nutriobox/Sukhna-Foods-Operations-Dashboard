/**
 * Stock Inward / Closing Stock labels through the USB print bridge (owner 2026-12-18: the Android screens
 * have no print box that reaches the label printer; printing there goes through the bridge, like WIP).
 *
 * The page turns PACT's labels into printer bytes (TSPL pictures, one row of stickers each: /pact-labels.js)
 * and posts them here with the bridge address. The office print program (pact-worker/wip-print/
 * wip_print_agent.js, same print key as WIP / FG) asks for them and sends them to that address, port 9100.
 * Nothing here touches PACT.
 *
 *   POST { action:"print", ref, ip, rows, b64 }          -> { ok, id }      (the page)
 *   GET  ?id=N                                             -> { ok, status, note }   pending | processing | done | failed
 *   GET  ?settings=1                                       -> { ok, ip }    the bridge address saved in WIP Print settings
 *   GET  ?agent=jobs      (header x-print-agent-key)       -> { ok, jobs: [{ id, ref, ip, rows, bytes, url }] }
 *   POST { action:"result", id, ok, error }  (agent key)   -> { ok }
 * Queue: table si_label_queue (sql/si_label_queue.sql; job.kind = "raw"). Files: private bucket fg-robot,
 * _si-print/<id>.prn.
 */
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
const BUCKET = "fg-robot";
const TABLE = "si_label_queue";
const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ipOk = (v: unknown) => typeof v === "string" && IP_RE.test(v.trim()) && v.trim().split(".").every((p) => Number(p) <= 255);
const sh = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });
const agentOk = (req: Request) => {
  const k = (process.env.FG_PRINT_AGENT_KEY || "").trim();
  return k.length >= 16 && (req.headers.get("x-print-agent-key") || "").trim() === k;
};
type Row = { id: number; pact_doc: string; status: string; note: string | null; job: { kind?: string; file?: string; ip?: string; rows?: number; bytes?: number } };

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get("settings")) {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/_print/wip-settings.json?t=${Date.now()}`, { headers: sh(), cache: "no-store" });
      const s = r.ok ? ((await r.json()) as { printer_ip?: string }) : null;
      return json({ ok: true, ip: s && ipOk(s.printer_ip) ? String(s.printer_ip).trim() : "" });
    }
    const id = parseInt(sp.get("id") || "", 10);
    if (id > 0) {
      const r = await sb(`${TABLE}?select=status,note&id=eq.${id}`);
      const row = r.ok ? ((await r.json()) as { status: string; note: string | null }[])[0] : null;
      return json(row ? { ok: true, status: row.status, note: row.note } : { ok: false, error: "unknown" });
    }
    if (sp.get("agent") === "jobs") {
      if (!agentOk(req)) return json({ ok: false, error: "forbidden" }, 403);
      const now = new Date().toISOString();
      // a job handed out but never reported for 3 minutes failed (never printed twice by itself)
      await sb(`${TABLE}?status=eq.processing&job->>kind=eq.raw&started_at=lt.${encodeURIComponent(new Date(Date.now() - 180000).toISOString())}`, {
        method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "failed", note: "the print program did not report back: check the printer, then print again", finished_at: now, updated_at: now }) });
      // labels nobody picked up for 10 minutes are dropped: an old request must never print by itself later
      await sb(`${TABLE}?status=eq.pending&job->>kind=eq.raw&created_at=lt.${encodeURIComponent(new Date(Date.now() - 600000).toISOString())}`, {
        method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "failed", note: "not printed: the print program was not running; print again", finished_at: now, updated_at: now }) });
      const r = await sb(`${TABLE}?select=id&status=eq.pending&job->>kind=eq.raw&order=id.asc&limit=5`);
      if (!r.ok) return json({ ok: false, error: "unavailable" });
      const jobs = [];
      for (const p of (await r.json()) as { id: number }[]) {
        // claim: only if still pending, so two print PCs can never both get it
        const c = await sb(`${TABLE}?id=eq.${p.id}&status=eq.pending`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ status: "processing", started_at: now, updated_at: now }) });
        const row = c.ok ? ((await c.json()) as Row[])[0] : null;
        if (!row || !row.job.file) continue;
        const s = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${row.job.file}`, { method: "POST", headers: sh({ "content-type": "application/json" }), body: JSON.stringify({ expiresIn: 600 }), cache: "no-store" });
        const sj = s.ok ? ((await s.json()) as { signedURL?: string }) : null;
        if (!sj || !sj.signedURL) continue;
        jobs.push({ id: row.id, ref: row.pact_doc, ip: row.job.ip, rows: row.job.rows, bytes: row.job.bytes, url: `${SUPABASE_URL}/storage/v1${sj.signedURL}` });
      }
      return json({ ok: true, jobs });
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch { return json({ ok: false, error: "unavailable" }); }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const now = new Date().toISOString();
  try {
    if (body.action === "print") {
      if (!ipOk(body.ip)) return json({ ok: false, error: "bad_address" }, 400);
      const b64 = typeof body.b64 === "string" ? body.b64 : "";
      if (!b64 || b64.length > 4_200_000 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return json({ ok: false, error: "bad_file" }, 400);
      const bytes = Buffer.from(b64, "base64");
      if (!bytes.subarray(0, 5).equals(Buffer.from("SIZE "))) return json({ ok: false, error: "bad_file" }, 400);   // label printer commands only
      const ref = String(body.ref || "labels").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60) || "labels";
      const file = `_si-print/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.prn`;
      const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${file}`, { method: "POST", headers: sh({ "content-type": "application/octet-stream" }), body: bytes });
      if (!up.ok) return json({ ok: false, error: "not_stored" });
      const ins = await sb(TABLE, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({
        bill_id: 0, pact_doc: ref, status: "pending", job: { kind: "raw", file, ip: String(body.ip).trim(), rows: Number(body.rows) || 0, bytes: bytes.length } }) });
      if (!ins.ok) return json({ ok: false, error: "no_queue" });
      return json({ ok: true, id: ((await ins.json()) as { id: number }[])[0].id });
    }
    if (body.action === "result") {
      if (!agentOk(req)) return json({ ok: false, error: "forbidden" }, 403);
      const id = Number(body.id);
      if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "bad_input" }, 400);
      const ok = body.ok === true;
      const r = await sb(`${TABLE}?id=eq.${id}&status=eq.processing`, { method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: ok ? "done" : "failed", note: ok ? "printed" : String(body.error || "print failed").slice(0, 300), finished_at: now, updated_at: now }) });
      return json({ ok: r.ok });
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch { return json({ ok: false, error: "unavailable" }); }
}
