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
 *   POST { action:"reprint", entry_id, device_id? } -> posted challan back to print "pending" (never posts again);
 *                                           device_id = the screen it was pressed on, which then prints it
 *   POST { action:"settings", settings } -> printer name / address, label or receipt, on / off (admin)
 *   POST { action:"result", entry_id, ok, error } (agent key) -> printed | failed, from the print program
 *   POST { action:"slip", entry_id, b64 } (agent key) -> the drawn slip goes in the queue of the challan's own screen
 * Each slip prints on the screen it came from (owner 2026-12-25): the print program asks with &screens=1, gets only the
 * slips whose screen is on with a slip printer, and sends the drawn slip back here; that screen's Sukhna Print app prints
 * it. No common printer address is used. Without &screens=1 (the older program) everything is as before.
 * Table: wip_print_jobs (sql/wip_print_jobs.sql). Settings: Storage fg-robot/_print/wip-settings.json.
 * Robot read-back: fg-robot/_robot/wip/runs/<ref>-<stamp>/result.json (written by the robot as before).
 */
import { requireAdmin } from "@/lib/dashboard-auth";
import { DATE_RE, QUEUE, SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
import { leaseDecision, slipEscPos, type Lease } from "@/lib/fg-print";
import { DEVICES, REQUESTS, deviceIdOf } from "@/lib/print-devices";
import { noteSlipScreen, readSlipScreen } from "@/lib/wip-slip-screen";
import { rfpDoc, slipQty, slipQtyText, slipUnit, withSlipQty } from "@/lib/slip-qty";
import { noteSlipQty, readSlipQty } from "@/lib/slip-qty-server";
import { firstPrintAt, withSlipId } from "@/lib/slip-id-server";
import { autoPrintable, buildWipPrintData, cleanWipSettings, sentId, sentNote, sentScreen, slipFromResult, slipOutcome, slipRef, slipScreenProblem, wipSlipLines, type SlipRequest, type SlipScreen, type WipPrintSettings, type WipQueueRow, type WipRobotSlip } from "@/lib/wip-print";

export const dynamic = "force-dynamic";

const JOBS = "wip_print_jobs";
const BUCKET = "fg-robot";
const SETTINGS_PATH = "_print/wip-settings.json";
const LEASE_PATH = "_print/wip-active-pc.json";
const RUNS = "_robot/wip/runs/";
const QCOLS = "ref,entry_id,production_date,job_name,batch,qty,status,pact_doc,finished_at,note";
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

/** The screen a challan's slip belongs to: { d } to print on, { why } when it cannot, null when not readable now. */
async function slipScreen(entryId: number): Promise<{ d?: SlipScreen; why?: string } | null> {
  const id = await readSlipScreen(entryId);
  if (id === undefined) return null;
  const list = id ? await rows<SlipScreen>(`${DEVICES}?select=id,name,active,last_seen,printers&id=eq.${id}`) : [];
  if (!list) return null;
  const why = slipScreenProblem(id, list[0] || null, Date.now());
  return why ? { why } : { d: list[0] };
}
const patchJob = (entryId: number, note: string | null | undefined, to: Record<string, unknown>) =>
  sb(`${JOBS}?entry_id=eq.${entryId}&status=eq.pending&note=${note == null ? "is.null" : "eq." + encodeURIComponent(note)}`,
    { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...to, updated_at: new Date().toISOString() }) });
/** Slips already handed to a screen: its answer (printed / failed) goes on the WIP print job. */
async function settleSent(jobs: Job[]): Promise<void> {
  const sent = jobs.filter((j) => j.status === "pending" && sentId(j.note));
  if (!sent.length) return;
  const reqs = await rows<SlipRequest>(`${REQUESTS}?select=id,status,note,created_at,updated_at&id=in.(${sent.map((j) => sentId(j.note)).join(",")})`);
  if (!reqs) return;
  for (const j of sent) {
    const id = sentId(j.note), o = slipOutcome(reqs.find((r) => r.id === id) || null, sentScreen(j.note), Date.now());
    if (o.state === "wait") continue;
    if (o.state === "withdraw") {
      const w = await sb(`${REQUESTS}?id=eq.${id}&status=eq.queued`, { method: "PATCH", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ status: "cancelled", note: "not taken in time", updated_at: new Date().toISOString() }) });
      if (!w.ok || !((await w.json()) as unknown[]).length) continue;        // the screen took it just now
    }
    const done = o.state === "printed" ? { status: "printed", note: null, printed_at: new Date().toISOString(), attempts: j.attempts + 1 }
      : { status: "failed", note: o.note, attempts: j.attempts + 1 };
    const r = await patchJob(j.entry_id, j.note, done);
    if (r.ok) Object.assign(j, done);
  }
}

async function dataFor(q: WipQueueRow) {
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
      // Newest 50 (2026-12-15): oldest-first stopped at row 150, so later challans never got a print job.
      const since = encodeURIComponent(s.enabled_at || "");
      const done = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&status=eq.done&finished_at=gte.${since}&order=id.desc&limit=50`)) || [];
      const fresh = done.filter((q) => autoPrintable(q, s));
      if (fresh.length) {
        const r = await sb(`${JOBS}?on_conflict=entry_id`, {
          method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify(fresh.map((q) => ({ entry_id: q.entry_id, ref: q.ref, status: "pending" }))),
        });
        if (!r.ok) return json({ ok: false, error: "no_table" });
      }
      const screens = sp.get("screens") === "1";
      const jobs = await rows<Job>(`${JOBS}?select=*&status=eq.pending&order=entry_id.asc&limit=${screens ? 60 : 20}`);
      if (!jobs) return json({ ok: false, error: "no_table" });
      if (screens) await settleSent(jobs);
      const out = [];
      for (const j of jobs) {
        if (sentId(j.note)) continue;                                        // its screen has it already
        const [q] = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&entry_id=eq.${j.entry_id}`)) || [];
        if (!q) continue;
        const d = await dataFor(q);
        if (!d.posted) continue;                                             // not posted: nothing is printed
        // the robot uploads its run report a little after the queue shows Done: wait for it (10 min)
        const postedAgo = q.finished_at ? Date.now() - Date.parse(q.finished_at) : Infinity;
        if (!d.ready && postedAgo < 10 * 60 * 1000 && d.problems.some((p) => /read-back/.test(p))) continue;
        let screen: string | undefined;
        if (screens && d.ready) {
          const s1 = await slipScreen(j.entry_id);
          if (!s1) continue;                                                 // not readable now: asked again in 3 s
          if (s1.why) { await patchJob(j.entry_id, j.note, { status: "failed", note: s1.why, attempts: j.attempts + 1 }); continue; }
          screen = s1.d!.name;
        }
        // owner 2026-12-26: a quantity edited in the Reprint slip box goes on the slip's Quantity line. Only a slip that
        // was asked with Reprint is looked up; the first slip of a challan is never changed. The check against PACT
        // above is on the voucher's own quantity and is not changed by it.
        const typed = d.ready && /^(re)?print requested/i.test(j.note || "") ? await readSlipQty(j.entry_id) : null;
        if (typed === undefined) continue;                                   // not readable now: asked again in 3 s
        // owner 1 Jan 2027: the slip's Unique Slip ID + QR code. One ID per challan slip (its print reference), so a
        // reprint or a retry gets the same one; linked to the voucher's own values (an edited quantity is not stored).
        // No ID (table not there / not reachable) = the slip as before.
        const values = d.ready ? await withSlipId(withSlipQty(d.values, typed), "WIP", slipRef(j.ref), q.finished_at, {
          product: d.values.product, job: q.job_name || "", batch: d.values.batch_alloc, qty: d.values.qty, uom: d.values.uom, receipt: d.values.rfp, lots: d.values.lot, entry_id: j.entry_id,
          code: d.values.code, date: d.values.date_time })   // the product code as PACT has it on the receipt (the slip's Product Code line)
          : withSlipQty(d.values, typed);
        // Owner 2 Jan 2027 ("use the same WIP slip template across" all screens; standard = the slip of a receipt
        // entered in PACT, which this route makes as text): the challan slip's printer bytes are made HERE, by the same
        // two functions (wipSlipLines + slipEscPos), and the print program sends them on as they are. Before, the print
        // program drew the challan slip as a picture in another font, so the two kinds of slip looked different.
        const lines = typed || values.slip_id ? wipSlipLines(values) : d.slip;
        const escpos = d.ready && screen ? Buffer.from(slipEscPos(wipSlipLines(values))).toString("base64") : undefined;
        out.push({ entry_id: j.entry_id, ref: j.ref, ready: d.ready, problems: d.problems, values, slip: lines, ...(screen ? { screen } : {}), ...(escpos ? { escpos } : {}) });
      }
      return json({ ok: true, settings: s, jobs: out });
    }

    // the page watching a "Reprint slip" of a receipt entered in PACT: has the screen printed it?
    if (sp.get("receipt_print")) {
      const id = Number(sp.get("receipt_print"));
      if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "bad_input" }, 400);
      const [r] = (await rows<{ status: string; note: string | null }>(`${REQUESTS}?select=status,note&id=eq.${id}&kind=eq.wip&ref=like.RFP-*`)) || [];
      if (!r) return json({ ok: false, error: "not_found" }, 404);
      return json({ ok: true, status: r.status, note: r.status === "failed" || r.status === "cancelled" ? r.note : null });
    }

    const entryId = Number(sp.get("entry_id"));
    if (sp.get("entry_id")) {
      if (!Number.isInteger(entryId) || entryId < 1) return json({ ok: false, error: "bad_input" }, 400);
      const [q] = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&entry_id=eq.${entryId}`)) || [];
      if (!q) return json({ ok: false, error: "not_found" }, 404);
      return json({ ok: true, ...(await dataFor(q)) });
    }

    const date = sp.get("date") || "";
    if (!DATE_RE.test(date)) return json({ ok: false, error: "bad_date" }, 400);
    const s = await loadSettings();
    const qs = await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&production_date=eq.${date}&order=id.asc`);
    if (!qs) return json({ ok: false, error: "unavailable" });
    const ids = qs.map((q) => q.entry_id);
    const jobs = ids.length ? await rows<Job>(`${JOBS}?select=*&entry_id=in.(${ids.join(",")})`) : [];
    if (!jobs) return json({ ok: true, enabled: false, on: false, items: {}, why: "run sql/wip_print_jobs.sql" });
    await settleSent(jobs);
    const byId = new Map(jobs.map((j) => [j.entry_id, j]));
    const items: Record<string, unknown> = {};
    for (const q of qs) {
      const j = byId.get(q.entry_id) || null;
      const posted = q.status === "done" && !!q.pact_doc && !/entered by hand|skipped/i.test(q.note || "");
      items[q.entry_id] = {
        status: j ? j.status : posted && autoPrintable(q, s) ? "pending" : null, note: j?.note || null,
        printed_at: j?.printed_at || null, reprints: j?.reprints || 0, posted,
      };
    }
    return json({ ok: true, enabled: true, on: s.enabled, items });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: { action?: unknown; entry_id?: unknown; settings?: unknown; ok?: unknown; error?: unknown; device_id?: unknown; b64?: unknown; slip_qty?: unknown; doc?: unknown; job_name?: unknown; batch?: unknown; unit?: unknown };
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
    // Owner 2026-12-26 ("WIP: add a Reprint Slip option" + edit quantity): the slip of a receipt that was entered in
    // PACT itself (no challan here). The item, quantity and date come from PACT's own WIP report as the dashboard
    // has it; the quantity can be edited for the slip. The slip goes straight into the print queue of the chosen
    // screen. PACT, the WIP robot, its queue and the WIP print jobs are not touched.
    if (body?.action === "reprint_receipt") {
      const doc = rfpDoc(body.doc), jobName = typeof body.job_name === "string" ? body.job_name.trim().slice(0, 300) : "";
      const batch = Number(body.batch), device = deviceIdOf(body.device_id);
      if (!doc || !jobName || !Number.isInteger(batch) || batch < 1) return json({ ok: false, error: "bad_input" }, 400);
      const typed = slipQty(body.slip_qty);
      if (typed === null) return json({ ok: false, error: "bad_qty" }, 400);
      if (!device || device === "bad") return json({ ok: false, error: "no_screen" }, 409);
      const [dev] = (await rows<{ id: string; name: string }>(`${DEVICES}?select=id,name&id=eq.${device}&active=eq.true`)) || [];
      if (!dev) return json({ ok: false, error: "no_screen" }, 409);
      const recs = (await rows<{ product_code: string | null; product_name: string | null; entries: { doc?: string; qty?: number; date?: string }[] | null }>(
        `pact_wip_receipts?select=product_code,product_name,entries&job_name=eq.${encodeURIComponent(jobName)}&batch_no=eq.${batch}`)) || [];
      let hit: { code: string; name: string; qty: number; date: string } | null = null;
      for (const r of recs) for (const e of r.entries || []) {
        if (rfpDoc(e.doc) === doc && Number(e.qty) > 0) hit = { code: String(r.product_code || ""), name: String(r.product_name || ""), qty: Number(e.qty), date: String(e.date || "") };
      }
      if (!hit || !hit.name) return json({ ok: false, error: "not_found" }, 404);
      const mine = (await rows<{ ref: string }>(`${QUEUE}?select=ref&status=eq.done&pact_doc=like.*${encodeURIComponent(doc.replace(/^RFP-/, ""))}&limit=1`)) || [];
      if (mine.length) return json({ ok: false, error: "has_challan", ref: mine[0].ref }, 409);
      const ref = `${doc}-SLIP`;
      const waiting = (await rows<{ id: number }>(`${REQUESTS}?select=id&ref=eq.${encodeURIComponent(ref)}&device_id=eq.${device}&status=in.(queued,sending)&limit=1`)) || [];
      if (waiting.length) return json({ ok: true, unchanged: true, id: waiting[0].id, device: dev.name });
      const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(hit.date);
      const values0 = withSlipQty({ rfp: doc, product: hit.name, code: hit.code, batch_alloc: `Batch ${batch}`, lot: "", mfg: "", exp: "",
        qty: slipQtyText(hit.qty), uom: slipUnit(body.unit), date_time: dm ? `${dm[3]}/${dm[2]}/${dm[1]}` : "", ref: "" }, typed);
      // owner 1 Jan 2027: Unique Slip ID + QR code; one per receipt slip, the same on every reprint of it
      const values = await withSlipId(values0, "WIP", ref, await firstPrintAt(ref), {
        product: hit.name, job: jobName, batch: `Batch ${batch}`, qty: slipQtyText(hit.qty), uom: slipUnit(body.unit), receipt: doc, code: hit.code, date: values0.date_time });
      // no challan and no lot is known for a receipt entered in PACT: those two lines are left out, never guessed
      const lines = wipSlipLines(values).filter((l) => !/^(Challan|Lot No)\s*:/.test(l.text));
      const bytes = slipEscPos(lines);
      const path = `_print/jobs/${device}/${doc.replace(/[^A-Za-z0-9_-]/g, "")}-slip-${now.replace(/[^0-9]/g, "").slice(0, 14)}.prn`;
      const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST", headers: sh({ "content-type": "application/octet-stream", "x-upsert": "true" }), body: Buffer.from(bytes) });
      if (!up.ok) return json({ ok: false, error: "unavailable" });
      const ins = await sb(REQUESTS, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ device_id: device, kind: "wip", ref,
        entry_id: null, size: "slip", file_path: path, bytes: bytes.length, copies: 1, status: "queued",
        note: "slip of a receipt entered in PACT, asked on the WIP page" + (typeof typed === "number" ? `, quantity edited to ${typed}` : "") }) });
      if (!ins.ok) return json({ ok: false, error: "unavailable" });
      const [row] = (await ins.json()) as { id: number }[];
      return json({ ok: true, id: row?.id ?? null, device: dev.name, qty: values.qty });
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

    if (body?.action === "slip") {
      // The slip drawn by the print program -> the print queue of the challan's own screen, never another one.
      if (!agentOk(req)) return agentDeny();
      const data = Buffer.from(typeof body.b64 === "string" ? body.b64 : "", "base64");
      if (data.length < 10 || data.length > 2_000_000 || data[0] !== 0x1b) return json({ ok: false, error: "bad_input" }, 400);
      const [j] = (await rows<Job>(`${JOBS}?select=*&entry_id=eq.${entryId}&status=eq.pending`)) || [];
      if (!j || sentId(j.note)) return json({ ok: false, error: "not_pending" }, 409);
      const s1 = await slipScreen(entryId);
      if (!s1) return json({ ok: false, error: "unavailable" });
      if (!s1.d) { await patchJob(entryId, j.note, { status: "failed", note: s1.why, attempts: j.attempts + 1 }); return json({ ok: false, error: s1.why }); }
      const path = `_print/jobs/${s1.d.id}/${slipRef(j.ref)}-${Date.now()}.prn`;
      const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST", headers: sh({ "content-type": "application/octet-stream" }), body: data });
      if (!up.ok) return json({ ok: false, error: "unavailable" });
      // made "cancelled" first and let go only after the job names it, so one slip can never be queued twice
      const ins = await sb(REQUESTS, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ device_id: s1.d.id, kind: "wip",
        ref: slipRef(j.ref), entry_id: entryId, size: "slip", file_path: path, bytes: data.length, copies: 1, status: "cancelled" }) });
      if (!ins.ok) return json({ ok: false, error: "unavailable" });
      const [q1] = (await ins.json()) as { id: number }[];
      const mark = await patchJob(entryId, j.note, { note: sentNote(q1.id, s1.d.name) });
      if (!mark.ok || !((await mark.json()) as unknown[]).length) return json({ ok: false, error: "not_pending" }, 409);
      const go = await sb(`${REQUESTS}?id=eq.${q1.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "queued" }) });
      return json({ ok: go.ok, screen: s1.d.name });
    }

    if (body?.action === "reprint") {
      // Only for a challan the robot has posted; wip_pact_queue is read, never written.
      const [q] = (await rows<WipQueueRow>(`${QUEUE}?select=${QCOLS}&entry_id=eq.${entryId}`)) || [];
      if (!q) return json({ ok: false, error: "not_found" }, 404);
      if (q.status !== "done" || !q.pact_doc) return json({ ok: false, error: "not_posted" }, 409);
      const [job] = (await rows<Job>(`${JOBS}?select=*&entry_id=eq.${entryId}`)) || [];
      if (job && job.status === "pending") return json({ ok: true, status: "pending", unchanged: true });
      // owner 2026-12-26: the quantity edited in the Reprint slip box, for this slip only. Written on every Reprint
      // (not edited = none, so an older edit is forgotten) and before the print is asked, so the slip is never
      // drawn without it.
      const typed = slipQty(body.slip_qty);
      if (typed === null) return json({ ok: false, error: "bad_qty" }, 400);
      const same = typeof typed === "number" && Math.abs(typed - Number(q.qty)) < 1e-6;
      if (!(await noteSlipQty(entryId, typeof typed === "number" && !same ? typed : null))) return json({ ok: false, error: "unavailable" });
      // owner 2026-12-25: the screen where Reprint is pressed prints it; pressed elsewhere -> the challan's own screen
      const dev = deviceIdOf(body.device_id);
      if (dev && dev !== "bad" && !(await noteSlipScreen(entryId, dev))) return json({ ok: false, error: "unavailable" });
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
