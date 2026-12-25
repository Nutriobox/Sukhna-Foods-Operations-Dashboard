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
 *
 * Screens with the Sukhna Print app (owner 2026-12-18 "same as the FG print label setting"): the labels go to the
 * screen's own app, exactly like FG stickers (table print_requests, files _print/jobs/<device_id>/...). The app
 * prints them on the TSC printer of that screen.
 *   GET  ?settings=1  also returns { si: { device_id, sheet }, devices: [{ id, name, kind, online, printers }] }
 *   POST { action:"si-settings", si:{ device_id, sheet } }   (dashboard sign-in) -> saved for every screen
 *                                                            (_print/si-settings.json, next to the FG settings)
 *   POST { action:"device", device_id, ref, rows, size, b64 } -> { ok, id }     a label job for that screen
 *        printer (also with action "pdf") = the serial of the label printer chosen on the page (owner 2026-12-25: a
 *        screen with two label printers prints nothing when the job does not name one)
 *   GET  ?req=N                                               -> { ok, status, note }   queued | sending | printed | failed
 */
import { requireAdmin } from "@/lib/dashboard-auth";
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
import { printerPart } from "@/lib/printer-calibrate";
import { pdfToTsplJobs, type Sheet } from "@/lib/siLabelTspl";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
// Mumbai (owner 2026-12-19 speed check: stickers took 12.7 s): PACT's server and Supabase are in India, so the
// label PDF and the printer files no longer cross to the US and back.
export const preferredRegion = "bom1";
const BUCKET = "fg-robot";
const TABLE = "si_label_queue";
const IP_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ipOk = (v: unknown) => typeof v === "string" && IP_RE.test(v.trim()) && v.trim().split(".").every((p) => Number(p) <= 255);
const sh = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });
const agentOk = (req: Request) => {
  const k = (process.env.FG_PRINT_AGENT_KEY || "").trim();
  return k.length >= 16 && (req.headers.get("x-print-agent-key") || "").trim() === k;
};
const SI_SETTINGS = "_print/si-settings.json";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type SiSettings = { device_id: string; sheet: Record<string, number> | null };
function cleanSi(raw: unknown): SiSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const id = typeof r.device_id === "string" && UUID_RE.test(r.device_id.trim()) ? r.device_id.trim().toLowerCase() : "";
  let sheet: Record<string, number> | null = null;
  if (r.sheet && typeof r.sheet === "object") {
    const lim: Record<string, [number, number]> = { across: [1, 4], w: [10, 120], h: [10, 150], gap: [0, 20], pad: [0, 10], dx: [-20, 20], dy: [-20, 20] };
    sheet = {};
    for (const [k, [lo, hi]] of Object.entries(lim)) { const v = Number((r.sheet as Record<string, unknown>)[k]); if (Number.isFinite(v) && v >= lo && v <= hi) sheet[k] = v; }
    if (Object.keys(sheet).length < 3) sheet = null;
  }
  return { device_id: id, sheet };
}
async function storageJson(path: string): Promise<unknown> {
  try { const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: sh(), cache: "no-store" }); return r.ok ? await r.json() : null; } catch { return null; }
}
type Row = { id: number; pact_doc: string; status: string; note: string | null; job: { kind?: string; file?: string; ip?: string; rows?: number; bytes?: number } };

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get("settings")) {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/_print/wip-settings.json?t=${Date.now()}`, { headers: sh(), cache: "no-store" });
      const s = r.ok ? ((await r.json()) as { printer_ip?: string }) : null;
      const si = cleanSi(await storageJson(SI_SETTINGS));
      const dr = await sb(`print_devices?select=id,name,kind,active,last_seen,printers&active=eq.true&order=name.asc`);
      const devices = dr.ok ? ((await dr.json()) as { id: string; name: string; kind: string; last_seen: string | null; printers: { name: string; connected: boolean; maker?: string }[] | null }[]).map((d) => ({
        id: d.id, name: d.name, kind: d.kind, online: !!d.last_seen && Date.now() - Date.parse(d.last_seen) < 120000,
        printers: (d.printers || []).filter((p) => /TSC|TVS|label|bridge/i.test((p.maker || "") + " " + p.name)).map((p) => ({ name: p.name, connected: !!p.connected })),
      })) : [];
      return json({ ok: true, ip: s && ipOk(s.printer_ip) ? String(s.printer_ip).trim() : "", si, devices });
    }
    const reqId = parseInt(sp.get("req") || "", 10);
    if (reqId > 0) {
      const r = await sb(`print_requests?select=status,note&id=eq.${reqId}`);
      const row = r.ok ? ((await r.json()) as { status: string; note: string | null }[])[0] : null;
      return json(row ? { ok: true, status: row.status, note: row.note } : { ok: false, error: "unknown" });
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
    if (body.action === "si-settings") {
      const g = await requireAdmin(req);
      if (g.ok === false) return json({ ok: false, error: g.error }, g.status);
      const si = cleanSi(body.si);
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${SI_SETTINGS}`, { method: "POST", headers: sh({ "content-type": "application/json", "x-upsert": "true" }), body: JSON.stringify(si) });
      return json({ ok: r.ok, si });
    }
    if (body.action === "device") {
      const dev = typeof body.device_id === "string" && UUID_RE.test(body.device_id.trim()) ? body.device_id.trim().toLowerCase() : "";
      if (!dev) return json({ ok: false, error: "no_screen" }, 400);
      const dr = await sb(`print_devices?select=id&id=eq.${dev}&active=eq.true`);
      if (!dr.ok || !((await dr.json()) as unknown[]).length) return json({ ok: false, error: "screen_not_paired" }, 400);
      const b64 = typeof body.b64 === "string" ? body.b64 : "";
      if (!b64 || b64.length > 4_200_000 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return json({ ok: false, error: "bad_file" }, 400);
      const bytes = Buffer.from(b64, "base64");
      if (!bytes.subarray(0, 5).equals(Buffer.from("SIZE "))) return json({ ok: false, error: "bad_file" }, 400);
      const ref = "SI " + (String(body.ref || "labels").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 50) || "labels");
      const path = `_print/jobs/${dev}/si-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${printerPart(body.printer)}.prn`;
      const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST", headers: sh({ "content-type": "application/octet-stream" }), body: bytes });
      if (!up.ok) return json({ ok: false, error: "not_stored" });
      // kind "fg": the screens' app already prints these (same TSC printer, raw TSPL); "SI ..." in ref keeps them
      // apart from FG challans (the FG page only looks at DASH-FG-... refs).
      const ins = await sb("print_requests", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({
        device_id: dev, kind: "fg", ref, size: body.size === "big" ? "big" : "small", file_path: path, bytes: bytes.length }) });
      if (!ins.ok) return json({ ok: false, error: "no_queue" });
      return json({ ok: true, id: ((await ins.json()) as { id: number }[])[0].id });
    }
    // Owner 2026-12-19 ("FG makes the PDF and sends it to the other system, then prints"): the screen only hands
    // over the address of PACT's label PDF; the stickers are made here (src/lib/siLabelTspl.ts, ~1 s for 56)
    // and queued for the screen's Sukhna Print app. Only PACT's own Attachments/ files are fetched.
    if (body.action === "pdf") {
      const dev = typeof body.device_id === "string" && UUID_RE.test(body.device_id.trim()) ? body.device_id.trim().toLowerCase() : "";
      if (!dev) return json({ ok: false, error: "no_screen" }, 400);
      const file = String(body.path || "");
      if (!/^\/PACTALLUSUREAPI\/Attachments\/[\w\-. %()]+\.pdf$/i.test(file)) return json({ ok: false, error: "bad_file" }, 400);
      const n = (v: unknown, d: number, lo: number, hi: number) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : d; };
      const sh0 = (body.sheet || {}) as Record<string, unknown>;
      const sheet: Sheet = { w: n(sh0.w, 50, 10, 120), h: n(sh0.h, 50, 10, 150), across: Math.round(n(sh0.across, 2, 1, 4)), gap: n(sh0.gap, 3, 0, 20), pad: n(sh0.pad, 1, 0, 10), dx: n(sh0.dx, 0, -20, 20), dy: n(sh0.dy, 0, -20, 20) };
      const tA = Date.now();
      const [dr, pr] = await Promise.all([
        sb(`print_devices?select=id&id=eq.${dev}&active=eq.true`),
        fetch(`${(process.env.PACT_ORIGIN || "http://140.245.255.130:8443").replace(/\/$/, "")}${file}`, { cache: "no-store" }),
      ]);
      if (!dr.ok || !((await dr.json()) as unknown[]).length) return json({ ok: false, error: "screen_not_paired" }, 400);
      if (!pr.ok) return json({ ok: false, error: "pact_file_not_found" });
      const pdfBytes = new Uint8Array(await pr.arrayBuffer()), tB = Date.now();
      const ref = "SI " + (String(body.ref || "labels").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 50) || "labels");
      const dry = body.dry === true;   // speed test: stickers made, nothing queued
      const ids: number[] = [];
      let labels = 0, rows = 0, firstAt = 0;
      // Each job is queued as soon as it is made, so the screen's app starts printing the first rows at once.
      for await (const job of pdfToTsplJobs(pdfBytes, sheet)) {
        labels += job.labels; rows += job.rows;
        if (!firstAt) firstAt = Date.now();
        if (dry) continue;
        const path = `_print/jobs/${dev}/si-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${printerPart(body.printer)}.prn`;
        const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST", headers: sh({ "content-type": "application/octet-stream" }), body: Buffer.from(job.bytes) });
        if (!up.ok) return json({ ok: false, error: "not_stored", ids });
        const ins = await sb("print_requests", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({
          device_id: dev, kind: "fg", ref, size: sheet.w > 60 ? "big" : "small", file_path: path, bytes: job.bytes.length }) });
        if (!ins.ok) return json({ ok: false, error: "no_queue", ids });
        ids.push(((await ins.json()) as { id: number }[])[0].id);
      }
      const tC = Date.now();
      const timing = `pdf ${Math.round(pdfBytes.length / 1024)} KB fetched in ${tB - tA} ms, first rows ready in ${firstAt ? firstAt - tB : 0} ms, ${labels} stickers made${dry ? "" : " and queued"} in ${tC - tB} ms`;
      if (!labels) return json({ ok: true, labels: 0, ids: [] });
      return json({ ok: true, dry, labels, rows, ids, timing });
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
