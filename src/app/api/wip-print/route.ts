/**
 * WIP print status + print jobs (owner 2026-12-12). After the WIP robot posts a receipt in PACT, the
 * WIP print program (pact-worker/wip-print, office PC) prints ONE slip through the printer set in WIP
 * Print settings (the owner's USB print bridge = a raw port-9100 address, or a Windows printer name).
 * The slip values are checked against what the robot typed / read in PACT (src/lib/wip-print.ts).
 * Printing never posts and never changes wip_pact_queue (this file only READS the queue).
 *
 *   GET  ?date=YYYY-MM-DD                -> { ok, enabled, on, items: { <entry_id>: { status, note, posted, ready, problems, printed_at, reprints } } }
 *   GET  ?entry_id=N                     -> the checked values + slip lines of one challan (Preview on the WIP page)
 *   GET  ?settings=1                     -> { ok, settings }
 *   GET  ?agent=jobs&pc=NAME (header x-print-agent-key) -> jobs ready to print (only one PC prints; others standby)
 *   POST { action:"reprint", entry_id }  -> posted challan back to print "pending" (never posts again)
 *   POST { action:"settings", settings } -> printer name / address, label or receipt, on / off (admin)
 *   POST { action:"result", entry_id, ok, error } (agent key) -> printed | failed, from the print program
 * Fast print (owner 2026-12-12, Print settings "At Submit"): a challan gets its print job as soon as it is
 * queued and prints a slip made from the challan itself (no PACT number / lot yet); once the robot has
 * posted, Preview / Reprint give the checked slip as before. Posting is not touched either way.
 * Table: wip_print_jobs (sql/wip_print_jobs.sql). Settings: Storage fg-robot/_print/wip-settings.json.
 * Robot read-back: fg-robot/_robot/wip/runs/<ref>-<stamp>/result.json (written by the robot as before).
 */
import { requireAdmin } from "@/lib/dashboard-auth";
import { DATE_RE, QUEUE, SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
import { leaseDecision, type Lease } from "@/lib/fg-print";
import { autoPrintable, buildWipFastData, buildWipPrintData, cleanWipSettings, fastPrintable, slipFromResult, slipKind, wipFastSlipLines, wipPosted, wipSlipLines, type WipPrintSettings, type WipQueueRow, type WipRobotSlip } from "@/lib/wip-print";

export const dynamic = "force-dynamic";

const JOBS = "wip_print_jobs";
const BUCKET = "fg-robot";
const SETTINGS_PATH = "_print/wip-settings.json";
const LEASE_PATH = "_print/wip-active-pc.json";
const RUNS = "_robot/wip/runs/";
const QCOLS = "ref,entry_id,production_date,job_name,batch,qty,status,pact_doc,finished_at,note,created_at";
type Job = { entry_id: number; ref: string; status: string; note: string | null; attempts: number; reprints: number; printed_at: string | null };

const sh = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });
async function storageJson(path: string): Promise<unknown> {
  try {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: sh(), cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
const putJson = (path: string, body: unknown) => fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
  method: "POST", headers: sh({ "content-type": "application/json", "x-upsert": "true" }), body: JSON.stringify(body),
});
async function rows<T>(path: string): Promise<T[] | null> {
  const r = await sb(path);
  return r.ok ? ((await r.json()) as T[]) : null;
}
const loadSettings = async (): Promise<WipPrintSettings> => cleanWipSettings(await storageJson(SETTINGS_PATH), null, new Date().toISOString()).settings;

/** What the robot typed / read in PACT in the run that posted this challan (newest run first). */
async function robotSlip(q: WipQueueRow): Promise<WipRobotSlip> {
  if (!/^DASH-WIP-\d+$/.test(q.ref)) return null;
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, {
    method: "POST", headers: sh({ "content-type": "application/json" }), cache: "no-store",
    body: JSON.stringify({ prefix: RUNS, search: `${q.ref}-`, limit: 200, sortBy: { column: "name", order: "desc" } }),
  });
  if (!r.ok) return null;
  const runs = ((await r.json()) as { name: string }[]).map((o) => o.name)
    .filter((n) => n.startsWith(`${q.ref}-`) && /^\d{8}-\d{6}$/.test(n.slice(q.ref.length + 1))).sort().reverse();
  for (const run of runs.slice(0, 5)) {
    const slip = slipFromResult(await storageJson(`${RUNS}${run}/result.json`), q);
    if (slip) return slip;
  }
  return null;
}

const agentOk = (req: Request) => {
  const k = (process.env.FG_PRINT_AGENT_KEY || "").trim();
  return k.length >= 16 && (req.headers.get("x-print-agent-key") || "").trim() === k;
};
const agentDeny = () => (process.env.FG_PRINT_AGENT_KEY || "").trim().length >= 16
  ? json({ ok: false, error: "forbidden" }, 403)
  : json({ ok: false, error: "agent_key_not_set_on_server" }, 503);

async function dataFor(q: WipQueueRow, s?: WipPrintSettings) {
  if (s && slipKind(q, s) === "fast") {
    // fast print: the slip comes from the challan only; nothing is read from PACT or the robot
    const f = buildWipFastData(q);
    return { ...f, slip: wipFastSlipLines(f.values) };
  }
  const slip = q.status === "done" ? await robotSlip(q) : null;
  const d = buildWipPrintData(q, slip);
  return { ...d, slip: wipSlipLines(d.values) };
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get("settings")) return json({ ok: true, settings: await loadSettings() });

    if (sp.get("agent") === "jobs") {
      if (!agentOk(req)) return agentDeny();
      const s = await loadSettings();
      if (sp.get("check")) return json({ ok: true, settings: s });          // key + settings check: takes no lease
      const pc = (sp.get("pc") || "").trim().slice(0, 60) || "unnamed PC";
      const lease = leaseDecision((await storageJson(LEASE_PATH)) as Lease, pc, Date.now());
      if (lease.mine) await putJson(LEASE_PATH, { pc, at: new Date().toISOString() });
      else return json({ ok: true, standby: true, active_pc: lease.active, active_seen_s: lease.ago_s, jobs: [] });
      if (!s.enabled) return json({ ok: true, settings: s, jobs: [], off: true });
      // Challans the robot posted after WIP print was turned on get their job here (wip_pact_queue is only read).
      const since = encodeURIComponent(s.enabled_at || "");
      const done = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&status=eq.done&finished_at=gte.${since}&order=id.asc&limit=50`)) || [];
      const fresh = done.filter((q) => autoPrintable(q, s));
      if (s.when === "submit" && s.fast_at) {
        // fast print: challans submitted after it was turned on get their job now, whatever PACT is doing
        const sub = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&created_at=gte.${encodeURIComponent(s.fast_at)}&order=id.asc&limit=50`)) || [];
        const have = new Set(fresh.map((q) => q.entry_id));
        for (const q of sub) if (fastPrintable(q, s) && !have.has(q.entry_id)) fresh.push(q);
      }
      if (fresh.length) {
        const r = await sb(`${JOBS}?on_conflict=entry_id`, {
          method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify(fresh.map((q) => ({ entry_id: q.entry_id, ref: q.ref, status: "pending" }))),
        });
        if (!r.ok) return json({ ok: false, error: "no_table" });
      }
      const jobs = await rows<Job>(`${JOBS}?select=*&status=eq.pending&order=entry_id.asc&limit=20`);
      if (!jobs) return json({ ok: false, error: "no_table" });
      const out = [];
      for (const j of jobs) {
        const [q] = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&entry_id=eq.${j.entry_id}`)) || [];
        if (!q) continue;
        const d = await dataFor(q, s);
        if (!d.posted && !d.fast) continue;                                  // not posted (and no fast print): nothing is printed
        if (d.fast) { out.push({ entry_id: j.entry_id, ref: j.ref, ready: d.ready, problems: d.problems, values: d.values, slip: d.slip, fast: true }); continue; }
        // the robot uploads its run report a little after the queue shows Done: wait for it (10 min)
        const postedAgo = q.finished_at ? Date.now() - Date.parse(q.finished_at) : Infinity;
        if (!d.ready && postedAgo < 10 * 60 * 1000 && d.problems.some((p) => /read-back/.test(p))) continue;
        out.push({ entry_id: j.entry_id, ref: j.ref, ready: d.ready, problems: d.problems, values: d.values, slip: d.slip });
      }
      return json({ ok: true, settings: s, jobs: out });
    }

    const entryId = Number(sp.get("entry_id"));
    if (sp.get("entry_id")) {
      if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);
      const [q] = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&entry_id=eq.${entryId}`)) || [];
      if (!q) return json({ ok: false, error: "not_found" }, 404);
      return json({ ok: true, ...(await dataFor(q, await loadSettings())) });
    }

    const date = sp.get("date") || "";
    if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
    const s = await loadSettings();
    const qs = await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&production_date=eq.${date}&order=id.asc`);
    if (!qs) return json({ ok: false, error: "unavailable" });
    const ids = qs.map((q) => q.entry_id);
    const jobs = ids.length ? await rows<Job>(`${JOBS}?select=*&entry_id=in.(${ids.join(",")})`) : [];
    if (!jobs) return json({ ok: true, enabled: false, on: false, items: {}, why: "run sql/wip_print_jobs.sql" });
    const byId = new Map(jobs.map((j) => [j.entry_id, j]));
    const items: Record<string, unknown> = {};
    for (const q of qs) {
      const j = byId.get(q.entry_id) || null;
      const posted = wipPosted(q);
      const fast = !posted && fastPrintable(q, s);
      items[q.entry_id] = {
        status: j ? j.status : (posted && autoPrintable(q, s)) || fast ? "pending" : null, note: j?.note || null,
        printed_at: j?.printed_at || null, reprints: j?.reprints || 0, posted, fast,
      };
    }
    return json({ ok: true, enabled: true, on: s.enabled, when: s.when, items });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: { action?: unknown; entry_id?: unknown; settings?: unknown; ok?: unknown; error?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const now = new Date().toISOString();
  const entryId = Number(body?.entry_id);
  try {
    if (body?.action === "settings") {
      const g = await requireAdmin(req);
      if (g.ok === false) return json({ ok: false, error: g.error }, g.status);
      const { settings, errors } = cleanWipSettings(body.settings, await loadSettings(), now);
      if (errors.length) return json({ ok: false, error: "bad_settings", errors }, 400);
      const r = await putJson(SETTINGS_PATH, settings);
      return json({ ok: r.ok, settings });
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

    if (body?.action === "reprint") {
      // Only for a challan the robot has posted; wip_pact_queue is read, never written.
      const [q] = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&entry_id=eq.${entryId}`)) || [];
      if (!q) return json({ ok: false, error: "not_found" }, 404);
      // posted, or (fast print on) submitted: the fast slip can be printed again before PACT has posted
      if ((q.status !== "done" || !q.pact_doc) && !fastPrintable(q, await loadSettings())) return json({ ok: false, error: "not_posted" }, 409);
      const [job] = (await rows<Job>(`${JOBS}?select=*&entry_id=eq.${entryId}`)) || [];
      if (job && job.status === "pending") return json({ ok: true, status: "pending", unchanged: true });
      const r = job
        ? await sb(`${JOBS}?entry_id=eq.${entryId}&status=eq.${job.status}`, {
            method: "PATCH", headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ status: "pending", note: "reprint requested", reprints: job.reprints + 1, updated_at: now }),
          })
        : await sb(JOBS, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ entry_id: entryId, ref: q.ref, status: "pending", note: "print requested" }) });
      return json({ ok: r.ok, status: "pending" });
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
