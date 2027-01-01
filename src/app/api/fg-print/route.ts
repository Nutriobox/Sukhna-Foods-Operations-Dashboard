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
 *   GET  ?agent=jobs   (header x-print-agent-key)  -> jobs ready to print, for the print program
 *   (?agent=jobs&pc=NAME: only one PC prints; another PC gets standby until the first has been silent 90 s)
 *   GET  ?agent=label&entry_id=N (agent key)        -> PACT's own sticker PDF (FG Label) the robot saved after the post
 *   POST { action:"reprint", entry_id }           -> posted challan back to print "pending" (never posts again)
 *   POST { action:"reprint_slip", entry_id, device_id? } -> the receipt slip again, on a screen's slip printer (the screen
 *                                                    named, else the challan's own); stickers are not printed
 *   POST { action:"reprint_receipt", what:"stickers"|"slip", doc, job_name, batch, device_id, count?, layout?, small?, entry_id? }
 *        (entry_id, owner 2026-12-28: the challan whose own receipt this is; its Reprint stickers box asks for another sticker type)
 *                                                 -> a receipt entered by hand in PACT (no challan): a request file for the FG
 *                                                    robot, which opens the posted receipt by number and prints (never posts)
 *   GET  ?receipt_print=<id>                      -> that request's status (pending | read | done | failed) and note
 *   GET  ?slip_print=<entry_id>&device_id=<id>    -> { ok, status, note, at } of that challan's latest slip print on that
 *        screen (read only; the FG page's reprint lock shows it: owner 2026-12-23)
 *   GET  ?job_slips=<job name>                    -> FG job slip: { punched, issued, available, uom, count, rows } (Slip History)
 *   GET  ?job_slip_totals=["job 1",...]           -> { ok, jobs: { <name>: { punched, issued, available, uom, count } | null } } (FG Jobs List)
 *   POST { action:"job_slip_print", job_name, slip_qty, device_id, operator } -> one job slip (src/lib/fg-job-slip.ts)
 *   POST { action:"receipt_slip", id }            -> (robot) the slip of a receipt it has read, queued on the request's screen
 *   POST { action:"stickers", entry_id, stickers } -> change the sticker count before it is printed
 *   POST { action:"settings", settings }          -> save printer names / IPs, offsets, net weights, QR text
 *   POST { action:"result", entry_id, ok, error }  (header x-print-agent-key) -> printed | failed, from the print program
 * Tables: fg_print_jobs (sql/fg_print_jobs.sql), fg_pact_queue (read only). Settings: private Storage
 * bucket fg-robot, _print/settings.json. Robot read-back: fg-robot/<ref>/report.json ("slip").
 */
import { requireAdmin } from "@/lib/dashboard-auth";
import { cleanPick } from "@/lib/printer-calibrate";
import { noteChoice } from "@/lib/printer-choice";
import { DATE_RE, FG_QUEUE, SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";
import { BIG_LAYOUT, SMALL_LAYOUT, buildPrintData, cleanSettings, leaseDecision, neverPrinted, ownChallanReprint, robotStickerOf, slipEscPos, slipLines, stickerLayout, type Lease, type PrintSettings, type QueueRow, type RobotSlip, type Values } from "@/lib/fg-print";
import { slipPdf, stickerPdf } from "@/lib/fg-print-pdf";

import { slipQty, withSlipQty } from "@/lib/slip-qty";
import { jobSlipPrint, jobSlipTotals, jobSlipView } from "@/lib/fg-job-slip";
import { liveSlipIO } from "@/lib/fg-job-slip-server";
import { firstPrintAt, withSlipId } from "@/lib/slip-id-server";
import { otpDone, otpStep } from "@/lib/reprint-otp-server";
import { OS_BATCH, adjustedDoc, cleanBatch, cleanKey, verifiedDoc } from "@/lib/fg-one-sample";
import { autoRetrySticker, claim, entryExists, readDoc, reprintSample, statusOf, writeDoc } from "@/lib/fg-one-sample-server";
import { sampleOf, samplesFor, skipSample, startSample } from "@/lib/fg-sample-server";
import { cleanWho, cleanWhy, isOn as fgSampleIsOn, setOn as fgSampleSetOn, switchKey } from "@/lib/fg-sample-check";
import { approve as fgSampleApprove, awaitingSample, printAll as fgSamplePrintAll, readSettings as fgSampleRead, reject as fgSampleReject,
  resample as fgSampleAgain, samplesFor as fgSamplesFor, saveSettings as fgSampleSave, readFirstOff, saveFirstOff } from "@/lib/fg-sample-check-server";

export const dynamic = "force-dynamic";

const JOBS = "fg_print_jobs";
const BUCKET = "fg-robot";
const SETTINGS_PATH = "_print/settings.json";
const QCOLS = "ref,entry_id,production_date,job_key,job_name,batch,qty,status,pact_doc,finished_at,note";
type Job = { entry_id: number; ref: string; stickers: number | null; status: string; note: string | null; attempts: number; reprints: number; printed_at: string | null; small_stickers?: number | null; sticker_layout?: string | null; device_id?: string | null };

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

/** Owner 2026-12-22 ("Give Reprint option in all item"): reprint requests for receipts entered by hand in PACT.
 *  One small file per request; the FG robot (fg_receipt_print.py) runs it and writes the result back. */
const RECEIPT_DIR = "_robot/fg/receipt-prints";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECEIPT_LAYOUTS = ["AllSure Label", "FG Label", "Manufacture For", "Small Label", "Sticker_Small"];
type ReceiptReq = {
  id: string; status: string; what: string; doc: string; code: string; product_name: string; qty: number; job_name: string; batch: number;
  batch_alloc: string; date: string; device_id: string; device_name: string; count?: number; layout?: string; small?: boolean; at: string;
  note?: string; slip_sent?: boolean; slip_qty?: number;
  values?: { doc?: string; product?: string; uom?: string; batch_no?: string; qty?: string; batch_alloc?: string; date?: string };
};
async function putJson(path: string, doc: unknown): Promise<boolean> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST", headers: sh({ "content-type": "application/json", "x-upsert": "true" }), body: JSON.stringify(doc),
  });
  return r.ok;
}
const docKey = (d: unknown) => String(d || "").trim().toUpperCase().replace(/^FGRN-/, "");
/** Owner 2026-12-25 ("not depend on the TSC printer"): an FG slip is queued with size "slip", like a WIP slip, so a
 *  screen sends it to its slip printer (TVS). Before it was "big": the screen app then refused it when no TSC label
 *  printer was plugged in, and a screen with chosen label printers could even send it to the TSC. */
/** Second request, 1 Jan 2027 (Slip ID with the product code): the PACT product code of an FG job, from PACT's own FG
 *  receipts as the dashboard has them (pact_fg_receipts): this job's, else the same product's from another job (a
 *  first batch posted a moment ago is not in the copy yet). "" = not known: the ID is then made without a code. */
async function fgCode(jobName: string | null | undefined, product: string): Promise<string> {
  const like = (v: string) => encodeURIComponent(v.replace(/[*%(),]/g, "*"));
  for (const f of [jobName ? `job_name=ilike.${like(jobName)}` : "", product ? `product_name=ilike.${like(product)}` : ""].filter(Boolean)) {
    const rs = (await rows<{ product_code: string | null }>(`pact_fg_receipts?select=product_code&${f}&product_code=not.is.null&limit=20`)) || [];
    const codes = [...new Set(rs.map((r) => String(r.product_code || "").trim().toUpperCase()).filter(Boolean))];
    if (codes.length === 1) return codes[0];
  }
  return "";
}
async function queueSlip(device: string, ref: string, values0: Values, note: string, stamp: string, code = ""): Promise<boolean> {
  // owner 1 Jan 2027: Unique Slip ID + QR code; one per receipt slip (its print reference), the same on every reprint
  const values = await withSlipId(values0, "FG", `${ref}-SLIP`, await firstPrintAt(`${ref}-SLIP`), {
    product: values0.product, batch: values0.batch_alloc, qty: values0.qty, uom: values0.uom, receipt: values0.fgrn, lots: values0.batch_no,
    code, date: values0.date_time });
  const bytes = slipEscPos(slipLines(values));
  const path = `_print/jobs/${device}/${ref.replace(/[^A-Za-z0-9_-]/g, "")}-slip-${stamp.replace(/[^0-9]/g, "").slice(0, 14)}.prn`;
  const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST", headers: sh({ "content-type": "application/octet-stream", "x-upsert": "true" }), body: Buffer.from(bytes),
  });
  if (!up.ok) return false;
  const r = await sb("print_requests", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ device_id: device, kind: "fg", ref: `${ref}-SLIP`, entry_id: null, size: "slip", file_path: path, bytes: bytes.length, copies: 1, status: "queued", note }) });
  return r.ok;
}
type Sticker = { ok?: boolean; pages?: number; error?: string; print_qty?: number } | null;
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
    // owner 2026-12-30: this screen's Sample stickers ON / OFF switch (src/lib/fg-sample-check.ts)
    // owner 2026-12-30 (second word): the Batch 1 sample step ON (as before) / OFF per screen
    // owner 31 Dec 2026: the one-time sample of each batch (fg-one-sample.ts); keys = "job|batch,job|batch"
    if (sp.get("onesample") !== null) {
      const keys = String(sp.get("keys") || "").split(",").map((x) => { const p = x.lastIndexOf("|"); return p > 0 ? { k: cleanKey(decodeURIComponent(x.slice(0, p))), b: cleanBatch(x.slice(p + 1)) } : null; })
        .filter((x): x is { k: string; b: number } => !!x && !!x.k && !!x.b).slice(0, 80);
      const out: Record<string, unknown> = {};
      for (const { k, b } of keys) {
        // owner 31 Dec: Batch 1 only; a record whose test challan was removed counts as none
        let d = b !== OS_BATCH ? null : await readDoc(k, b);
        if (d && d.state === "sample") { const there = await entryExists(d.entry_id); if (there === undefined) d = undefined; else if (!there) d = null; }
        let st = d === undefined ? undefined : await statusOf(d);
        // owner 31 Dec 2026: the test label's sticker failed: asked again once by itself (no PACT post, no code)
        if (st && st.doc && st.view === "print_failed" && !st.doc.auto_retry_at && (await autoRetrySticker(st.doc))) st = { ...st, view: "printing", note: null };
        out[`${k}|${b}`] = st === undefined ? { view: "unknown" } : { view: st.view, ref: st.ref, entry_id: st.entry_id, pact_doc: st.pact_doc, note: st.note,
          reprint_due: !!st.doc && st.doc.state === "adjusted" && !st.doc.reprint_at && (st.doc.adjusted_qty || 0) >= 1 };
      }
      return json({ ok: true, items: out });
    }
    if (sp.get("fgsamplefirst") !== null) {
      const v = await readFirstOff();
      return v === undefined ? json({ ok: false, error: "unavailable" }) : json({ ok: true, on: !fgSampleIsOn(v, switchKey(sp.get("device"))) });
    }
    if (sp.get("fgsample") !== null) {
      const v = await fgSampleRead();
      return v === undefined ? json({ ok: false, error: "unavailable" }) : json({ ok: true, on: fgSampleIsOn(v, switchKey(sp.get("device"))) });
    }

    // Owner 2026-12-26: 2 sample stickers before the FG Batch 1 quantity (src/lib/fg-sample.ts); read only here
    if (sp.get("samples") !== null) return json(await samplesFor(sp.get("samples") || ""));
    if (sp.get("sample") !== null) return json(await sampleOf(sp.get("sample") || "", sp.get("job") || ""));

    const rp = sp.get("receipt_print");
    if (rp !== null) {
      if (!UUID_RE.test(rp)) return json({ ok: false, error: "bad_input" }, 400);
      const d = (await storageJson(`${RECEIPT_DIR}/${rp.toLowerCase()}.json`)) as ReceiptReq | null;
      if (!d) return json({ ok: false, error: "not_found" }, 404);
      // "done" only means the robot handed the job to the screen: what the screen's own app did with it is said too
      let screen: { status: string; note: string | null } | null = null;
      if (d.status === "done") {
        const no = (/(\d+)\s*$/.exec(d.doc) || [])[1] || "";
        const ref = d.what === "slip" ? `${d.doc.toUpperCase().startsWith("FGRN-") ? d.doc : `FGRN-${d.doc}`}-SLIP` : `FGRN-${no}`;
        const [pr] = (await rows<{ status: string; note: string | null }>(
          `print_requests?select=status,note&ref=eq.${encodeURIComponent(ref)}&device_id=eq.${d.device_id}&created_at=gte.${encodeURIComponent(d.at)}&order=id.desc&limit=1`)) || [];
        screen = pr ? { status: pr.status, note: pr.note } : null;
      }
      return json({ ok: true, id: d.id, status: d.status, note: d.note || null, what: d.what, doc: d.doc, device: d.device_name, screen });
    }

    // Owner 31 Dec 2026 (final approval): FG job-wise slip. Totals + Slip History of one job (read only).
    const jobOf = sp.get("job_slips");
    if (jobOf !== null) return json(await jobSlipView(liveSlipIO, jobOf, true));   // true: with each slip's Unique Slip ID
    // Owner 31 Dec 2026 (FG Jobs List columns): slip totals of many jobs, ?job_slip_totals=["job 1","job 2"] (read only)
    const totOf = sp.get("job_slip_totals");
    if (totOf !== null) {
      let names: unknown = null;
      try { names = JSON.parse(totOf); } catch { /* answered as bad input */ }
      const r = await jobSlipTotals(liveSlipIO, names);
      return json(r, r.ok ? 200 : 400);
    }

    const slipOf = sp.get("slip_print");
    if (slipOf !== null) {
      const eid = Number(slipOf), dev = sp.get("device_id") || "";
      if (!Number.isInteger(eid) || eid < 1 || !UUID_RE.test(dev)) return json({ ok: false, error: "bad_input" }, 400);
      const [pr] = (await rows<{ status: string; note: string | null; created_at: string }>(
        `print_requests?select=status,note,created_at&ref=eq.${encodeURIComponent(`DASH-FG-${eid}-SLIP`)}&device_id=eq.${dev.toLowerCase()}&order=id.desc&limit=1`)) || [];
      return json({ ok: true, status: pr ? pr.status : null, note: pr?.note || null, at: pr?.created_at || null });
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
      if (file === "data") {
        // owner 1 Jan 2027: the FG robot asks for these lines only when it is about to print a challan's batch slip
        // (fg_slip.py, its own User-Agent), so that slip gets its Unique Slip ID here: a "Slip ID" line. The robot
        // prints text lines only, so the QR code is not in its lines (its slip code is not changed). Any other reader
        // of this data gets it as before and no ID is taken.
        const forRobot = d.data.posted && req.headers.get("user-agent") === "sukhna-fg-robot";
        const sid = forRobot ? (await withSlipId({}, "FG", `${d.q.ref}-SLIP`, d.q.finished_at, {
          product: d.data.values.product, job: d.q.job_name || "", batch: d.data.values.batch_alloc, qty: d.data.values.qty, uom: d.data.values.uom,
          receipt: d.data.values.fgrn, lots: d.data.values.batch_no, entry_id: d.q.entry_id,
          code: await fgCode(d.q.job_name, d.data.values.product), date: d.data.values.date_time })).slip_id : undefined;
        if (sid) return json({ ok: true, ...d.data, sticker: stickerLayout(d.data.values, s), slip: slipLines({ ...d.data.values, slip_id: sid }) });
        return json({ ok: true, ...d.data, sticker: stickerLayout(d.data.values, s), slip: slipLines(d.data.values) });
      }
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
      const rep = q.status === "done" && j?.status !== "printed" ? await robotReport(q.ref) : null;
      const slip = rep ? rep.slip : null;
      const d = buildPrintData(q, slip, j ? j.stickers : null, s);
      items[q.entry_id] = {
        status: j ? j.status : null, note: j?.note || null, stickers: j ? j.stickers : null, printed_at: j?.printed_at || null,
        reprints: j?.reprints || 0, posted: d.posted, ready: j?.status === "printed" ? true : d.ready,
        problems: j?.status === "printed" ? [] : d.problems, count: d.count, count_from: d.count_from,
        small_stickers: j?.small_stickers || null, sticker_layout: j?.sticker_layout || null,
        robot_sticker: rep ? robotStickerOf(rep.sticker) : null,   // owner 2026-12-29: the FG popup shows the robot's sticker step
      };
    }));
    // Owner 2026-12-18 "show clear reasons": stickers now print on the screen's own Sukhna Print app (print_requests);
    // the latest request per challan, with the screen's name, goes with the item (the office prints the slip).
    const refs = qs.filter((q) => q.status === "done").map((q) => q.ref);
    if (refs.length) {
      const reqs = (await rows<ScreenReq>(`print_requests?select=id,ref,device_id,status,note,printed_at,updated_at&ref=in.(${refs.map((r) => `"${r}"`).join(",")})&order=id.asc`)) || [];
      const devs = new Map(((await rows<{ id: string; name: string }>("print_devices?select=id,name")) || []).map((d) => [d.id, d.name]));
      const last = new Map<string, ScreenReq>();
      for (const r of reqs) if (r.status !== "cancelled") last.set(r.ref, r);
      for (const q of qs) {
        const r = last.get(q.ref);
        const it = items[q.entry_id] as Record<string, unknown> | undefined;
        if (r && it) it.screen = { device: devs.get(r.device_id) || "screen", status: r.status, note: r.note, at: r.printed_at || r.updated_at };
      }
      // owner 2026-12-30: a challan whose stickers print 2 samples first and the whole job after approval
      const held = await fgSamplesFor(refs);
      for (const q of qs) {
        const c = held.get(q.ref), it = items[q.entry_id] as Record<string, unknown> | undefined;
        if (c && it) it.sample = { ...c, device: devs.get(c.device_id) || "screen" };
      }
    }
    return json({ ok: true, enabled: true, items });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

type ScreenReq = { id: number; ref: string; device_id: string; status: string; note: string | null; printed_at: string | null; updated_at: string };

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  let body: { action?: unknown; entry_id?: unknown; stickers?: unknown; settings?: unknown; ok?: unknown; error?: unknown; device_id?: unknown;
    what?: unknown; doc?: unknown; job_name?: unknown; batch?: unknown; count?: unknown; layout?: unknown; small?: unknown; id?: unknown; printer?: unknown; slip_qty?: unknown;
    otp?: unknown; otp_id?: unknown; otp_code?: unknown; origin?: unknown; operator?: unknown; first_print?: unknown; on?: unknown; why?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const now = new Date().toISOString();
  const entryId = Number(body?.entry_id);
  try {
    // Owner 2026-12-26: 2 sample stickers before the FG Batch 1 quantity. PACT's own sticker of the product's last
    // receipt, through the robot's existing receipt reprint step; never posts, no challan or print job is touched.
    // owner 2026-12-30: Sample stickers ON / OFF of one screen, and the buttons of a challan's sample check
    // owner 31 Dec 2026: MIS checks the 1 sample sticker and gives the MIS email code: the batch's quantity box opens
    if (body?.action === "onesample_verify" || body?.action === "onesample_first1" || body?.action === "onesample_reprint") {
      const b = body as Record<string, unknown>;
      const key = cleanKey(b.job_key), batch = cleanBatch(b.batch);
      if (!key || !batch) return json({ ok: false, error: "bad_input" }, 400);
      if (batch !== OS_BATCH) return json({ ok: false, error: "no_sample" }, 409);   // Batch 1 only
      const d = await readDoc(key, batch);
      if (d === undefined) return json({ ok: false, error: "unavailable" });
      if (!d) return json({ ok: false, error: "no_sample" }, 409);
      if (body.action === "onesample_verify") {
        if (d.state !== "sample") return json({ ok: true, state: d.state, unchanged: true });
        const st = await statusOf(d);
        if (!st) return json({ ok: false, error: "unavailable" });
        if (st.view !== "ready") return json({ ok: false, error: "not_ready", view: st.view }, 409);   // posted AND printed first
        const step = await otpStep({ kind: "fg_challan", ref: d.ref, doc: st.pact_doc || "", product: String(b.job_name || "").slice(0, 200), batch: `Batch ${batch}`, qty: 1, device_id: "" }, body);
        if ("stop" in step) return step.stop;
        const ok = await writeDoc(verifiedDoc(d, cleanWho(body.operator), step.pass, now));
        await otpDone(step.pass, ok, ok ? "sample verified: quantity box opened" : "");
        return ok ? json({ ok: true, state: "verified" }) : json({ ok: false, error: "unavailable" });
      }
      if (body.action === "onesample_first1") {
        // a first quantity of 1: nothing is posted, only the sample sticker is printed again (owner 31 Dec answer 4)
        if (d.state === "adjusted") return json({ ok: true, state: "adjusted", unchanged: true, reprint_due: !d.reprint_at });
        if (d.state !== "verified") return json({ ok: false, error: "sample_not_verified" }, 409);
        // safety fix 2: the one-time deduction is claimed first; a screen that loses the claim changes nothing
        const c = await claim(key, batch, "adjust", { ck: "first1", qty: 1, at: now });
        if (c.state === "error") return json({ ok: false, error: "unavailable" });
        if (c.state === "taken") return json({ ok: true, state: "adjusted", unchanged: true });
        const a = adjustedDoc(d, 1, null, now);
        if (!(await writeDoc(a))) return json({ ok: false, error: "unavailable" });
        const r = await reprintSample(a);
        if (r.ok) await writeDoc({ ...a, reprint_at: now, reprint_note: r.note });
        return json({ ok: true, state: "adjusted", reprint: r.ok });
      }
      // onesample_reprint: the automatic reprint did not get queued; asked again (no code, only while it is still due)
      if (d.state !== "adjusted" || d.reprint_at) return json({ ok: true, unchanged: true });
      const r = await reprintSample(d);
      if (r.ok) await writeDoc({ ...d, reprint_at: now, reprint_note: r.note });
      return json({ ok: r.ok, reprint: r.ok });
    }
    if (body?.action === "fgsamplefirst_set") {
      const v = await readFirstOff();
      if (v === undefined) return json({ ok: false, error: "unavailable" });
      const key = switchKey(body.device_id), doc = fgSampleSetOn(v, key, body.on !== true);
      return (await saveFirstOff(doc)) ? json({ ok: true, on: !fgSampleIsOn(doc, key) }) : json({ ok: false, error: "unavailable" });
    }
    if (body?.action === "fgsample_set") {
      const v = await fgSampleRead();
      if (v === undefined) return json({ ok: false, error: "unavailable" });
      const key = switchKey(body.device_id), doc = fgSampleSetOn(v, key, body.on === true);
      return (await fgSampleSave(doc)) ? json({ ok: true, on: fgSampleIsOn(doc, key) }) : json({ ok: false, error: "unavailable" });
    }
    if (typeof body?.action === "string" && /^fgsample_(approve|again|reject|all)$/.test(body.action)) {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id < 1) return json({ ok: false, error: "bad_input" }, 400);
      const who = cleanWho(body.operator);
      const a = body.action === "fgsample_approve" ? await fgSampleApprove(id, who) : body.action === "fgsample_again" ? await fgSampleAgain(id)
        : body.action === "fgsample_reject" ? await fgSampleReject(id, who, cleanWhy(body.why)) : await fgSamplePrintAll(id, who);
      return json(a);
    }
    if (body?.action === "sample" || body?.action === "sample_skip") {
      const a = body.action === "sample" ? await startSample(body as Record<string, unknown>) : await skipSample(body as Record<string, unknown>);
      return json(a.body, a.status);
    }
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
    // A receipt entered by hand in PACT (no challan here): the item and quantity are taken from PACT's own FG report,
    // never from the page, and the FG robot checks them again on the receipt before it prints. Never posts.
    if (body?.action === "reprint_receipt") {
      const what = body.what === "slip" ? "slip" : body.what === "stickers" ? "stickers" : "";
      const jobName = typeof body.job_name === "string" ? body.job_name.trim().slice(0, 300) : "";
      const batch = Number(body.batch);
      const device = typeof body.device_id === "string" && UUID_RE.test(body.device_id) ? body.device_id.toLowerCase() : "";
      if (!what || !jobName || !Number.isInteger(batch) || batch < 1 || !/^(FGRN-)?\d{2}-\d{2}\/\d{1,7}$/i.test(String(body.doc || "").trim())) return json({ ok: false, error: "bad_input" }, 400);
      if (!device) return json({ ok: false, error: "no_screen" }, 409);
      const [dev] = (await rows<{ id: string; name: string }>(`print_devices?select=id,name&id=eq.${device}`)) || [];
      if (!dev) return json({ ok: false, error: "no_screen" }, 409);
      const recs = (await rows<{ product_code: string; product_name: string; entries: { doc?: string; qty?: number; date?: string }[] | null }>(
        `pact_fg_receipts?select=product_code,product_name,entries&job_name=eq.${encodeURIComponent(jobName)}&batch_no=eq.${batch}`)) || [];
      let hit: { code: string; name: string; qty: number; date: string; doc: string } | null = null;
      for (const r of recs) for (const e of r.entries || []) {
        if (docKey(e.doc) === docKey(body.doc) && Number(e.qty) > 0) hit = { code: r.product_code, name: r.product_name, qty: Number(e.qty), date: String(e.date || ""), doc: String(e.doc) };
      }
      if (!hit) return json({ ok: false, error: "not_found" }, 404);
      const mine = (await rows<{ ref: string; entry_id: number }>(`${FG_QUEUE}?select=ref,entry_id&status=eq.done&pact_doc=like.*${encodeURIComponent(docKey(hit.doc))}&limit=1`)) || [];
      // Owner 2026-12-28 ("why no option to choose the label type?"): the challan's own Reprint stickers box may ask for
      // another PACT sticker type. It names its challan (entry_id); only that challan's receipt, stickers only. The
      // slip of a challan keeps its own button, and any other caller is refused as before.
      if (mine.length && !ownChallanReprint(what, entryId, mine)) return json({ ok: false, error: "has_challan", ref: mine[0].ref }, 409);
      const reqDoc: ReceiptReq = {
        id: crypto.randomUUID(), status: "pending", what, doc: hit.doc, code: hit.code, product_name: hit.name, qty: hit.qty,
        job_name: jobName, batch, batch_alloc: `Batch ${batch}`, date: hit.date, device_id: device, device_name: dev.name, at: now,
      };
      if (what === "slip") {
        const typed = slipQty(body.slip_qty);   // owner 2026-12-26 (edited quantity); the robot hands the request file back as it got it
        if (typed === null) return json({ ok: false, error: "bad_qty" }, 400);
        if (typeof typed === "number") reqDoc.slip_qty = typed;
      }
      let otpPass: string | null = null;
      if (what === "stickers") {
        const count = Number(body.count);
        const layout = typeof body.layout === "string" && RECEIPT_LAYOUTS.includes(body.layout) ? body.layout : "FG Label";
        if (!Number.isInteger(count) || count < 1) return json({ ok: false, error: "bad_count" }, 400);   // owner 2026-12-29: no upper limit
        Object.assign(reqDoc, { count, layout, small: body.small === true });
        // owner 2026-12-26: a sticker reprint needs the code mailed to MIS (reprint-otp.ts). Stickers only, never the
        // slip; nothing happens here while the STICKER_REPRINT_OTP setting is not "on".
        const step = await otpStep({ kind: "fg_receipt", ref: hit.doc, product: hit.name, batch: `Batch ${batch}`, qty: count, device_id: device }, body);
        if ("stop" in step) return step.stop;
        otpPass = step.pass;
        // owner 2026-12-24: the printer chosen in the popup (none chosen clears an earlier choice for this receipt)
        const pick = cleanPick(body.printer), no = Number(/(\d+)\s*$/.exec(hit.doc)?.[1]);
        if (no) await noteChoice(`FGRN-${no}`, pick && pick.device_id === device ? pick : null);
      }
      const ok = await putJson(`${RECEIPT_DIR}/${reqDoc.id}.json`, reqDoc);
      await otpDone(otpPass, ok, `sent to the FG robot (${reqDoc.id})`);
      return json({ ok, id: reqDoc.id, device: dev.name, qty: hit.qty });
    }

    // From the FG robot, after it has read the receipt: the slip is built here (one slip format) and queued once.
    if (body?.action === "receipt_slip") {
      const id = typeof body.id === "string" && UUID_RE.test(body.id) ? body.id.toLowerCase() : "";
      if (!id) return json({ ok: false, error: "bad_input" }, 400);
      const path = `${RECEIPT_DIR}/${id}.json`;
      const d = (await storageJson(path)) as ReceiptReq | null;
      if (!d || d.what !== "slip" || d.status !== "read" || !d.values || !d.values.product) return json({ ok: false, error: "not_ready" }, 409);
      if (d.slip_sent) return json({ ok: true, unchanged: true, device: d.device_name });
      const v = d.values;
      const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d.date || ""));
      const q = Number(String(v.qty || "").replace(/,/g, ""));
      const values: Values = {
        fgrn: d.doc.toUpperCase().startsWith("FGRN-") ? d.doc : `FGRN-${d.doc}`, product: String(v.product), batch_alloc: d.batch_alloc,
        batch_no: String(v.batch_no || ""), qty: Number.isFinite(q) ? q.toFixed(3) : String(v.qty || ""), uom: String(v.uom || ""),
        date_time: dm ? `${dm[3]}/${dm[2]}/${dm[1]}` : "", mfg: "", exp: "", mfg_iso: "", exp_iso: "", net_weight: "", qr: "",
      };
      if (!(await putJson(path, { ...d, slip_sent: true }))) return json({ ok: false, error: "unavailable" });
      const typed = slipQty(d.slip_qty);
      const ok = await queueSlip(d.device_id, values.fgrn, withSlipQty(values, typed), "slip of a receipt entered in PACT, asked on the FG page" + (typeof typed === "number" ? `, quantity edited to ${typed}` : ""), now, String(d.code || ""));
      return json({ ok, device: d.device_name });
    }

    // (before the entry_id check: a job slip has no challan; 31 Dec fix)
    // Owner 31 Dec 2026 (final approval): one slip for the quantity typed on the FG job card, covering the job's PACT
    // FG receipts first in, first out; never more than Total Punched FG; lots checked against PACT's own posts first.
    // Writes only the slip record, its print file and its print_requests row. Never PACT, a queue, a challan or a sticker.
    if (body?.action === "job_slip_print") {
      const b = body as Record<string, unknown>;
      const r = await jobSlipPrint(liveSlipIO, { job: b.job_name, qty: b.slip_qty, device_id: b.device_id, operator: b.operator, now });
      const e = "error" in r ? r.error : "";
      return json(r, !e || e === "unavailable" || e === "pact_unavailable" ? 200 : e === "bad_input" || e === "bad_qty" ? 400 : 409);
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
      if (n !== null && (!Number.isInteger(n) || n < 1)) return json({ ok: false, error: "bad_input" }, 400);   // owner 2026-12-29: no upper limit
      if (job && job.status === "printed") return json({ ok: false, error: "printed" }, 409);
      const r = job
        ? await sb(`${JOBS}?entry_id=eq.${entryId}&status=neq.printed`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ stickers: n, updated_at: now }) })
        : await sb(JOBS, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ entry_id: entryId, ref: q.ref, stickers: n, status: "pending" }) });
      return json({ ok: r.ok, stickers: n });
    }

    // Owner 2026-12-22 ("Reprint option slip and sticker both"): the slip alone, on a screen's slip printer. The
    // screen is the one this browser prints on (Devices > Print here) when given, else the one the challan came
    // from. Nothing in PACT, fg_pact_queue or fg_print_jobs is touched; a slip still waiting is not sent twice.
    if (body?.action === "reprint_slip") {
      if (q.status !== "done" || !q.pact_doc) return json({ ok: false, error: "not_posted" }, 409);
      const asked = typeof body.device_id === "string" && /^[0-9a-f-]{36}$/i.test(body.device_id) ? body.device_id.toLowerCase() : "";
      const device = asked || (job?.device_id || "");
      if (!device) return json({ ok: false, error: "no_screen" }, 409);
      const [dev] = (await rows<{ id: string; name: string }>(`print_devices?select=id,name&id=eq.${device}`)) || [];
      if (!dev) return json({ ok: false, error: "no_screen" }, 409);
      const d = await dataFor(entryId, await loadSettings());
      if (!d || !d.data.posted) return json({ ok: false, error: "not_posted", problems: d ? d.data.problems : [] }, 409);
      // owner 2026-12-26: the quantity edited in the Reprint slip box; not given = the voucher's own, as before
      const typed = slipQty(body.slip_qty);
      if (typed === null) return json({ ok: false, error: "bad_qty" }, 400);
      const slipRef = `${q.ref}-SLIP`;
      const waiting = (await rows<{ id: number }>(`print_requests?select=id&ref=eq.${encodeURIComponent(slipRef)}&device_id=eq.${device}&status=in.(queued,sending)&limit=1`)) || [];
      if (waiting.length) return json({ ok: true, unchanged: true, device: dev.name, device_id: device });
      // owner 1 Jan 2027: the challan slip's own Unique Slip ID + QR code (the same as on its first print; linked to
      // the voucher's own values, an edited quantity is not stored)
      const sid = await withSlipId({}, "FG", slipRef, q.finished_at, {
        product: d.data.values.product, job: q.job_name || "", batch: d.data.values.batch_alloc, qty: d.data.values.qty, uom: d.data.values.uom,
        receipt: d.data.values.fgrn, lots: d.data.values.batch_no, entry_id: q.entry_id,
        code: await fgCode(q.job_name, d.data.values.product), date: d.data.values.date_time });
      const bytes = slipEscPos(slipLines({ ...withSlipQty(d.data.values, typed), ...sid }));
      const path = `_print/jobs/${device}/${q.ref}-slip-${now.replace(/[^0-9]/g, "").slice(0, 14)}.prn`;
      const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
        method: "POST", headers: sh({ "content-type": "application/octet-stream", "x-upsert": "true" }), body: Buffer.from(bytes),
      });
      if (!up.ok) return json({ ok: false, error: "unavailable" });
      const r = await sb("print_requests", { method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ device_id: device, kind: "fg", ref: slipRef, entry_id: null, size: "slip", file_path: path, bytes: bytes.length, copies: 1, status: "queued", note: "slip reprint requested on the FG page" + (typeof typed === "number" ? `, quantity edited to ${typed}` : "") }) });
      return json({ ok: r.ok, device: dev.name, device_id: device, slip_qty: typeof typed === "number" ? typed : null });
    }

    if (body?.action === "reprint") {
      if (q.status !== "done" || !q.pact_doc) return json({ ok: false, error: "not_posted" }, 409);
      // 2026-12-22: a job still "pending" that nothing will print (the office print program is off; the robot only
      // takes jobs marked "reprint requested") can be asked again, once the post is more than 3 minutes old.
      const stuck = !!job && job.status === "pending" && !/^reprint/i.test(job.note || "")
        && !!q.finished_at && Date.now() - Date.parse(q.finished_at) > 3 * 60 * 1000;
      if (job && job.status === "pending" && !stuck) return json({ ok: true, status: "pending", unchanged: true, at: now });
      // owner 2026-12-30: stickers waiting for their sample check are not printed around it (Approve prints them)
      if (await awaitingSample(q.ref)) return json({ ok: false, error: "awaiting_sample" });
      // owner 2026-12-24: the printer chosen in the popup; the reprint then goes to that screen and printer
      const pick = cleanPick(body.printer);
      // owner 2026-12-29 (FG live processing popup): "Retry printing" of a challan whose first stickers never printed
      // is the first print, not a second set, so it needs no MIS code. Any print of this challan on a screen = code as before.
      const firstOnly = body.first_print === true && neverPrinted(job?.status, ((await rows<{ status: string }>(
        `print_requests?select=status&ref=eq.${encodeURIComponent(q.ref)}`)) || [{ status: "printed" }]).map((x) => x.status));
      // owner 2026-12-26: a sticker reprint needs the code mailed to MIS (reprint-otp.ts); before anything is written.
      // The quantity is the challan's own sticker count. Nothing happens here while STICKER_REPRINT_OTP is not "on".
      const step = firstOnly ? { pass: null } : await otpStep({ kind: "fg_challan", ref: q.ref, doc: q.pact_doc || "", product: q.job_name || "", batch: `Batch ${q.batch}`, qty: Number(q.qty), device_id: pick?.device_id || "" }, body);
      if ("stop" in step) return step.stop;
      if (pick) await noteChoice(q.ref, pick);
      const r = job
        ? await sb(`${JOBS}?entry_id=eq.${entryId}&status=eq.${job.status}`, {
            method: "PATCH", headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ status: "pending", note: "reprint requested", reprints: job.reprints + 1, updated_at: now }),
          })
        : await sb(JOBS, { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ entry_id: entryId, ref: q.ref, status: "pending", note: "reprint requested" }) });
      // Owner 2026-12-18: Reprint also prints the stickers again on the screen they went to (same file, same
      // screen; its app prints it). Nothing in PACT is touched.
      type SR = { device_id: string; kind: string; ref: string; entry_id: number; size: string; file_path: string; bytes: number };
      const srs = (await rows<SR & { status: string; note: string | null }>(
        `print_requests?select=device_id,kind,ref,entry_id,size,file_path,bytes,status,note&ref=eq.${encodeURIComponent(q.ref)}&order=id.desc&limit=20`)) || [];
      const lastSr = srs.find((x) => x.status !== "cancelled");
      // Challans printed on 25-26 Dec while the sticker check was on (removed on the owner's word, 26 Dec) were split
      // into a 2-sticker sample and the rest: their newest print row holds only a part. The whole job is on the held
      // row (status "cancelled", note "VERIFY ...|sample=<file>|rest=<file>|..."), so that one is printed again.
      const whole = lastSr && srs.find((x) => x.status === "cancelled" && String(x.note || "").startsWith("VERIFY ")
        && String(x.note).split("|").some((p) => p === `sample=${lastSr.file_path}` || p === `rest=${lastSr.file_path}`));
      const pickSr = whole || lastSr;
      const sr: SR | undefined = pickSr ? (({ status: _s, note: _n, ...rest }) => rest)(pickSr) : undefined;
      if (sr) {
        await sb("print_requests", { method: "POST", headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ ...sr, ...(pick ? { device_id: pick.device_id } : {}), status: "queued", note: "reprint requested on the FG page" }) });
      }
      await otpDone(step.pass, r.ok, sr ? "sent to the screen again" : "sent to the FG robot");
      return json({ ok: r.ok, status: "pending", screen: !!sr, at: now });   // at: the page's reprint lock counts screen prints from here
    }
    return json({ ok: false, error: "bad_input" }, 400);
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
