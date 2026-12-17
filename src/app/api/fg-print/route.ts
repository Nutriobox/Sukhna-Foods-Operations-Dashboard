/**
 * FG print files + print status (owner 2026-12-11). After the FG robot posts a receipt in PACT, the
 * challan gets two print files: the product stickers (4 x 4 in, count = the "Stickers" box or the
 * challan qty) and the receipt slip (80 mm), slip last. Values are checked against what the robot
 * posted (src/lib/fg-print.ts). Printing never posts and never changes fg_pact_queue.
 *
 *   GET  ?date=YYYY-MM-DD                         -> { ok, enabled, items: { <entry_id>: { status, note, stickers, count, ready, problems, printed_at, reprints, small_stickers } } }
 *                                                    (small_stickers, owner 2026-12-17: of count, how many get PACT's Sticker_Small; the rest FG Label)
 *   GET  ?entry_id=N&file=sticker|slip[&guide=1]  -> the PDF (Preview on the FG page; guide = label edge + notes)
 *   GET  ?entry_id=N&file=data                    -> the checked values and layouts (JSON)
 *   GET  ?settings=1                              -> { ok, settings }
 *   GET  ?printers=1                              -> { ok, report: { pc, at, printers:[{ role, name, ip, connected, detail }] }, age_s, stale,
 *                                                    last_sticker_at, last_slip_at, last_failed }   (owner 2026-12-17, read only)
 *   POST { action:"printers", pc, printers }  (header x-print-agent-key) -> from printer_status.js on the print PC
 *   GET  ?agent=jobs   (header x-print-agent-key)  -> jobs ready to print, for the print program
 *   (?agent=jobs&pc=NAME: only one PC prints; another PC gets standby until the first has been silent 90 s)
 *   GET  ?agent=label&entry_id=N (agent key)        -> PACT's own sticker PDF (FG Label) the robot saved after the post
 *   POST { action:"reprint", entry_id }           -> posted challan back to print "pending" (never posts again)
 *   POST { action:"stickers", entry_id, stickers } -> change the sticker count before it is printed
 *   POST { action:"settings", settings }          -> save printer names / IPs, offsets, net weights, QR text
 *   POST { action:"result", entry_id, ok, error }  (header x-print-agent-key) -> printed | failed, from the print program
 * Tables: fg_print_jobs (sql/fg_print_jobs.sql), fg_pact_queue (read only). Settings: private Storage
 * bucket fg-robot, _print/settings.json. Robot read-back: fg-robot/<ref>/report.json ("slip").
 */
import { requireAdmin } from "@/lib/dashboard-auth";
import { DATE_RE, FG_QUEUE, SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
import { BIG_LAYOUT, PRINTER_REPORT_STALE_S, SMALL_LAYOUT, buildPrintData, cleanPrinterReport, cleanSettings, leaseDecision, slipLines, stickerLayout, type Lease, type PrintSettings, type QueueRow, type RobotSlip } from "@/lib/fg-print";
import { slipPdf, stickerPdf } from "@/lib/fg-print-pdf";

export const dynamic = "force-dynamic";

const JOBS = "fg_print_jobs";
const BUCKET = "fg-robot";
const SETTINGS_PATH = "_print/settings.json";
const PRINTERS_PATH = "_print/printers.json";   // status reporter on the print PC (owner 2026-12-17)
const QCOLS = "ref,entry_id,production_date,job_key,job_name,batch,qty,status,pact_doc,finished_at,note";
type Job = { entry_id: number; ref: string; stickers: number | null; status: string; note: string | null; attempts: number; reprints: number; printed_at: string | null; small_stickers?: number | null };

const sh = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });
async function storageJson(path: string): Promise<unknown> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: sh(), cache: "no-store" });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}
/** Owner 2026-12-12 (mini PC): only ONE print program prints. The PC that asks for jobs holds the
 *  lease while it keeps asking; another PC gets no jobs ("standby") until the lease is 90 s old. */
const LEASE_PATH = "_print/active-pc.json";
async function takeLease(pc: string): Promise<{ mine: boolean; active: string | null; ago_s: number | null }> {
  const lease = (await storageJson(LEASE_PATH)) as Lease;
  const d = leaseDecision(lease, pc, Date.now());
  if (d.mine) {
    await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${LEASE_PATH}`, {
      method: "POST", headers: { ...sh(), "content-type": "application/json", "x-upsert": "true" },
      body: JSON.stringify({ pc, at: new Date().toISOString() }),
    });
  }
  return d;
}

async function loadSettings(): Promise<PrintSettings> {
  return cleanSettings(await storageJson(SETTINGS_PATH)).settings;
}
type Sticker = { ok?: boolean; pages?: number; error?: string } | null;
async function robotReport(ref: string): Promise<{ slip: RobotSlip; sticker: Sticker }> {
  if (!/^DASH-FG-\d+$/.test(ref)) return { slip: null, sticker: null };
  const j = (await storageJson(`${ref}/report.json`)) as { slip?: RobotSlip; sticker?: Sticker } | null;
  return { slip: j && j.slip ? j.slip : null, sticker: j && j.sticker ? j.sticker : null };
}
async function robotSlip(ref: string): Promise<RobotSlip> {
  return (await robotReport(ref)).slip;
}
async function rows<T>(path: string): Promise<T[] | null> {
  const r = await sb(path);
  if (!r.ok) return null;
  return (await r.json()) as T[];
}
const agentOk = (req: Request) => {
  const k = (process.env.FG_PRINT_AGENT_KEY || "").trim();
  return k.length >= 16 && (req.headers.get("x-print-agent-key") || "").trim() === k;
};
// Tells the print program apart "the key is not set on this deployment" from "the key does not
// match" (owner setup 2026-12-11); never says anything about the key itself.
const agentDeny = () => (process.env.FG_PRINT_AGENT_KEY || "").trim().length >= 16
  ? json({ ok: false, error: "forbidden" }, 403)
  : json({ ok: false, error: "agent_key_not_set_on_server" }, 503);
async function dataFor(entryId: number, s: PrintSettings) {
  const [q] = (await rows<QueueRow>(`${FG_QUEUE}?select=${QCOLS}&entry_id=eq.${entryId}`)) || [];
  if (!q) return null;
  const [job] = (await rows<Job>(`${JOBS}?select=*&entry_id=eq.${entryId}`)) || [];
  const slip = q.status === "done" ? await robotSlip(q.ref) : null;
  return { q, job: job || null, data: buildPrintData(q, slip, job ? job.stickers : null, s) };
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get("settings")) return json({ ok: true, settings: await loadSettings() });

    // Owner 2026-12-17: which printers the print PC sees (Connected / Not connected) + the last FG print times.
    // Read only; the status reporter on the print PC sends it (action "printers"); printing is not involved.
    if (sp.get("printers")) {
      const rep = (await storageJson(PRINTERS_PATH)) as { pc?: string; at?: string; printers?: unknown[] } | null;
      const age = rep && rep.at ? Math.round((Date.now() - Date.parse(rep.at)) / 1000) : null;
      const [lp] = (await rows<{ ref: string; printed_at: string }>(`${JOBS}?select=ref,printed_at&status=eq.printed&printed_at=not.is.null&order=printed_at.desc&limit=1`)) || [];
      const [ls] = (await rows<{ ref: string; updated_at: string }>(`${JOBS}?select=ref,updated_at&status=eq.failed&note=like.slip%20printed*&order=updated_at.desc&limit=1`)) || [];
      const [lf] = (await rows<{ ref: string; updated_at: string; note: string | null }>(`${JOBS}?select=ref,updated_at,note&status=eq.failed&order=updated_at.desc&limit=1`)) || [];
      const later = (a?: string, b?: string) => (!a ? b || null : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b);
      return json({
        ok: true, report: rep, age_s: age, stale: age === null || age > PRINTER_REPORT_STALE_S, stale_after_s: PRINTER_REPORT_STALE_S,
        last_sticker_at: lp ? lp.printed_at : null, last_sticker_ref: lp ? lp.ref : null,
        last_slip_at: later(lp?.printed_at, ls?.updated_at),
        last_failed: lf ? { ref: lf.ref, at: lf.updated_at, note: lf.note } : null,
      });
    }

    if (sp.get("agent") === "jobs") {
      if (!agentOk(req)) return agentDeny();
      const pc = (sp.get("pc") || "").trim().slice(0, 60) || "unnamed PC";
      const lease = await takeLease(pc);
      if (!lease.mine) return json({ ok: true, standby: true, active_pc: lease.active, active_seen_s: lease.ago_s, jobs: [] });
      const s = await loadSettings();
      // 16 Dec 2026 (DASH-FG-335/342 never printed): the 20 oldest pending jobs were challans that never
      // posted (failed in PACT), so newer posted ones were never handed out. Only posted challans count now.
      const pend = await rows<Job>(`${JOBS}?select=*&status=eq.pending&order=entry_id.asc&limit=500`);
      if (!pend) return json({ ok: false, error: "no_table" });
      const ids = pend.map((j) => j.entry_id).filter((n) => Number.isInteger(n));
      const done = ids.length
        ? new Set(((await rows<{ entry_id: number }>(`${FG_QUEUE}?select=entry_id&status=eq.done&entry_id=in.(${ids.join(",")})`)) || [])
            .map((r) => r.entry_id))
        : new Set<number>();
      const jobs = pend.filter((j) => done.has(j.entry_id)).slice(0, 20);
      const out = [];
      for (const j of jobs) {
        // The report is read BEFORE the print data: uploaded between the two reads, it looked present here but
        // missing in the data, and the print failed (DASH-FG-315, 16 Dec 2026).
        // Owner 2026-12-11: the stickers are PACT's own FG Label (PDF the robot saved after the post)
        const rep = await robotReport(j.ref);
        const d = await dataFor(j.entry_id, s);
        if (!d || !d.data.posted) continue;                      // not posted yet: nothing is printed
        const st = rep.sticker;
        // The queue shows Posted right after Post; the robot uploads its report (slip values + PACT sticker)
        // ~30 s later. Wait for it (10 min) instead of failing the print (DASH-FG-182, 11 Dec 2026).
        const postedAgo = d.q.finished_at ? Date.now() - Date.parse(d.q.finished_at) : Infinity;
        if ((!rep.slip || !st) && postedAgo < 10 * 60 * 1000) continue;
        out.push({ entry_id: j.entry_id, ref: j.ref, small_stickers: j.small_stickers || 0, big_layout: BIG_LAYOUT, small_layout: SMALL_LAYOUT, ready: d.data.ready, problems: d.data.problems, count: d.data.count,
          values: d.data.values, sticker: stickerLayout(d.data.values, s), slip: slipLines(d.data.values),
          pact_label: !!(st && st.ok), pact_label_pages: st && st.ok ? st.pages || null : null,
          pact_label_error: st && !st.ok ? st.error || "not made" : st ? null : "the robot made no PACT sticker for this receipt" });
      }
      return json({ ok: true, settings: s, jobs: out });
    }

    if (sp.get("agent") === "label") {
      if (!agentOk(req)) return agentDeny();
      const id = Number(sp.get("entry_id"));
      if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "bad_input" }, 400);
      const [q] = (await rows<QueueRow>(`${FG_QUEUE}?select=${QCOLS}&entry_id=eq.${id}`)) || [];
      if (!q || q.status !== "done" || !q.pact_doc) return json({ ok: false, error: "not_posted" }, 409);
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${q.ref}/fg-label.pdf`, { headers: sh(), cache: "no-store" });
      if (!r.ok) return json({ ok: false, error: "no_pact_label" }, 404);
      return new Response(Buffer.from(await r.arrayBuffer()), { headers: { "content-type": "application/pdf", "cache-control": "no-store" } });
    }

    const entryId = Number(sp.get("entry_id"));
    const file = sp.get("file");
    if (file) {
      if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);
      const s = await loadSettings();
      const d = await dataFor(entryId, s);
      if (!d) return json({ ok: false, error: "not_found" }, 404);
      if (file === "data") return json({ ok: true, ...d.data, sticker: stickerLayout(d.data.values, s), slip: slipLines(d.data.values) });
      if (!d.data.posted) return json({ ok: false, error: "not_posted", problems: d.data.problems }, 409);
      const guide = sp.get("guide") === "1";
      const bytes = file === "sticker" ? await stickerPdf(d.data.values, s, d.data.count || 1, guide)
        : file === "slip" ? await slipPdf(d.data.values, guide) : null;
      if (!bytes) return json({ ok: false, error: "bad_input" }, 400);
      const name = `${d.q.ref}-${file}.pdf`;
      return new Response(Buffer.from(bytes), { headers: {
        "content-type": "application/pdf", "content-disposition": `inline; filename="${name}"`, "cache-control": "no-store",
        "x-print-ready": d.data.ready ? "1" : "0",
      } });
    }

    const date = sp.get("date") || "";
    if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
    const qs = await rows<QueueRow>(`${FG_QUEUE}?select=${QCOLS}&production_date=eq.${date}&order=id.asc`);
    if (!qs) return json({ ok: false, error: "unavailable" });
    const ids = qs.map((q) => q.entry_id);
    const jobs = ids.length ? await rows<Job>(`${JOBS}?select=*&entry_id=in.(${ids.join(",")})`) : [];
    if (!jobs) return json({ ok: true, enabled: false, items: {}, why: "run sql/fg_print_jobs.sql" });
    const s = await loadSettings();
    const byId = new Map(jobs.map((j) => [j.entry_id, j]));
    const items: Record<string, unknown> = {};
    await Promise.all(qs.map(async (q) => {
      const j = byId.get(q.entry_id) || null;
      const slip = q.status === "done" && j?.status !== "printed" ? await robotSlip(q.ref) : null;
      const d = buildPrintData(q, slip, j ? j.stickers : null, s);
      items[q.entry_id] = {
        status: j ? j.status : null, note: j?.note || null, stickers: j ? j.stickers : null, printed_at: j?.printed_at || null,
        reprints: j?.reprints || 0, posted: d.posted, ready: j?.status === "printed" ? true : d.ready,
        problems: j?.status === "printed" ? [] : d.problems, count: d.count, count_from: d.count_from,
        small_stickers: j?.small_stickers || null,
      };
    }));
    return json({ ok: true, enabled: true, items });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: { action?: unknown; entry_id?: unknown; stickers?: unknown; settings?: unknown; ok?: unknown; error?: unknown; pc?: unknown; printers?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const now = new Date().toISOString();
  const entryId = Number(body?.entry_id);
  try {
    if (body?.action === "settings") {
      const g = await requireAdmin(req);
      if (g.ok === false) return json({ ok: false, error: g.error }, g.status);
      const { settings, errors } = cleanSettings(body.settings);
      if (errors.length) return json({ ok: false, error: "bad_settings", errors }, 400);
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${SETTINGS_PATH}`, {
        method: "POST", headers: sh({ "content-type": "application/json", "x-upsert": "true" }), body: JSON.stringify(settings),
      });
      return json({ ok: r.ok, settings });
    }
    if (body?.action === "printers") {   // status reporter on the print PC: what it sees, nothing printed
      if (!agentOk(req)) return agentDeny();
      const rep = cleanPrinterReport(body);
      if (!rep) return json({ ok: false, error: "bad_input" }, 400);
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${PRINTERS_PATH}`, {
        method: "POST", headers: sh({ "content-type": "application/json", "x-upsert": "true" }),
        body: JSON.stringify({ ...rep, at: now }),
      });
      return json({ ok: r.ok });
    }
    if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);

    if (body?.action === "result") {
      if (!agentOk(req)) return agentDeny();
      const ok = body.ok === true;
      const err = typeof body.error === "string" ? body.error.slice(0, 400) : "print failed";
      const [j] = (await rows<Job>(`${JOBS}?select=attempts&entry_id=eq.${entryId}&status=eq.pending`)) || [];
      if (!j) return json({ ok: false, error: "not_pending" }, 409);
      const r = await sb(`${JOBS}?entry_id=eq.${entryId}&status=eq.pending`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify(ok ? { status: "printed", note: null, printed_at: now, attempts: j.attempts + 1, updated_at: now }
          : { status: "failed", note: err, attempts: j.attempts + 1, updated_at: now }),
      });
      return json({ ok: r.ok });
    }

    // Reprint / sticker count: only for a challan the robot has posted, never touching fg_pact_queue.
    const [q] = (await rows<QueueRow>(`${FG_QUEUE}?select=${QCOLS}&entry_id=eq.${entryId}`)) || [];
    if (!q) return json({ ok: false, error: "not_found" }, 404);
    const [job] = (await rows<Job>(`${JOBS}?select=*&entry_id=eq.${entryId}`)) || [];

    if (body?.action === "stickers") {
      const n = body.stickers === null || body.stickers === "" ? null : Number(body.stickers);
      if (n !== null && (!Number.isInteger(n) || n < 1 || n > 5000)) return json({ ok: false, error: "bad_input" }, 400);
      if (job && job.status === "printed") return json({ ok: false, error: "printed" }, 409);
      const r = job
        ? await sb(`${JOBS}?entry_id=eq.${entryId}&status=neq.printed`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ stickers: n, updated_at: now }) })
        : await sb(JOBS, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ entry_id: entryId, ref: q.ref, stickers: n, status: "pending" }) });
      return json({ ok: r.ok, stickers: n });
    }

    if (body?.action === "reprint") {
      if (q.status !== "done" || !q.pact_doc) return json({ ok: false, error: "not_posted" }, 409);
      if (job && job.status === "pending") return json({ ok: true, status: "pending", unchanged: true });
      const r = job
        ? await sb(`${JOBS}?entry_id=eq.${entryId}&status=eq.${job.status}`, {
            method: "PATCH", headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ status: "pending", note: "reprint requested", reprints: job.reprints + 1, updated_at: now }),
          })
        : await sb(JOBS, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ entry_id: entryId, ref: q.ref, status: "pending", note: "reprint requested" }) });
      return json({ ok: r.ok, status: "pending" });
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
