/**
 * Stock Inward bills -> PACT queue (owner 2026-12-16: "put data in the web app and the web app
 * posts the entry", same as WIP: no Chrome extension). Table si_pact_queue (sql/si_pact_queue.sql).
 * The Stock Inward robot (pact-worker/si_agent.js, run-si-local.bat on the PACT PC) takes each
 * pending row and posts it in PACT web in the PACT Chrome window, then marks the bill uploaded.
 *
 *   POST { billId, job }          -> queue the bill (status pending). A bill already in PACT (done)
 *                                    or being posted (processing) is refused (409).
 *                                    A failed row is put back to pending with the new job (= Retry).
 *   GET  ?ids=1,2,3               -> { ok, items: { <billId>: { status, pact_doc, note, attempts, updated_at } } }
 * Nothing here touches PACT.
 */
import { SERVICE_KEY, SUPABASE_URL, json, sb } from "@/lib/wip-entries";

export const dynamic = "force-dynamic";
const TABLE = "si_pact_queue";
const COLS = "bill_id,status,pact_doc,note,attempts,updated_at";
type Row = { bill_id: number; status: string; pact_doc: string | null; note: string | null; attempts: number; updated_at: string };

const DMY = /^\d{2}\/\d{2}\/\d{4}$/;
function checkJob(job: any): string | null {
  const b = job && job.bill;
  if (!b || typeof b !== "object") return "no bill";
  if (!b.supplier || !b.supplierCode) return "supplier missing";
  if (!b.billNo) return "bill number missing";
  if (!DMY.test(String(b.billDate || ""))) return "bill date must be DD/MM/YYYY";
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 60) return "items missing";
  for (const [i, it] of b.items.entries()) {
    if (!it || !it.code || !/^L[1-9]$/.test(String(it.unitLevel || ""))) return `line ${i + 1}: product code / unit level missing`;
    if (!(Number(it.qty) > 0) || !(Number(it.baseQty) > 0)) return `line ${i + 1}: quantity must be more than 0`;
    if (!DMY.test(String(it.mfgDate || ""))) return `line ${i + 1}: manufactured date must be DD/MM/YYYY`;
  }
  return null;
}

export async function GET(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" });
  const labelId = parseInt(new URL(req.url).searchParams.get("labels") || "", 10);
  if (labelId > 0) {
    try {
      const r = await sb(`si_label_queue?select=status,note&id=eq.${labelId}`);
      const row = r.ok ? ((await r.json()) as { status: string; note: string | null }[])[0] : null;
      return json({ ok: !!row, label: row || null });
    } catch { return json({ ok: false, error: "unavailable" }); }
  }
  const ids = (new URL(req.url).searchParams.get("ids") || "").split(",").map((x) => parseInt(x, 10)).filter((n) => n > 0).slice(0, 300);
  // Robot heartbeat (si_robot_status, written every 10 s by pact-worker/si_agent.js --watch).
  let robot: { seen_at: string; host: string; armed: boolean; age_s: number } | null = null;
  try {
    const h = await sb(`si_robot_status?select=seen_at,host,armed&id=eq.1`);
    if (h.ok) { const r0 = ((await h.json()) as { seen_at: string; host: string; armed: boolean }[])[0]; if (r0) robot = { ...r0, age_s: Math.round((Date.now() - Date.parse(r0.seen_at)) / 1000) }; }
  } catch { /* no heartbeat table yet */ }
  if (!ids.length) return json({ ok: true, items: {}, robot });
  try {
    const r = await sb(`${TABLE}?select=${COLS},created_at,started_at,finished_at,batches,log&bill_id=in.(${ids.join(",")})`);
    if (!r.ok) return json({ ok: false, error: r.status === 404 ? "table_missing" : "unavailable" });
    type Full = Row & { created_at: string; started_at: string | null; finished_at: string | null; batches: unknown; log?: string | null };
    const items: Record<string, Omit<Full, "bill_id" | "log">> = {};
    for (const q of (await r.json()) as Full[])
      items[q.bill_id] = { status: q.status, pact_doc: q.pact_doc, note: q.note, attempts: q.attempts, updated_at: q.updated_at, created_at: q.created_at, started_at: q.started_at, finished_at: q.finished_at, batches: q.batches || batchesFromLog(q.log) };
    return json({ ok: true, items, robot });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "not_connected" }, 503);
  let body: { billId?: unknown; job?: any; action?: unknown };
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const billId = Number(body.billId);
  if (!Number.isInteger(billId) || billId <= 0) return json({ ok: false, error: "bad_bill" }, 400);
  if ((body as { action?: unknown }).action === "labels") return queueLabels(billId);
  const bad = checkJob(body.job);
  if (bad) return json({ ok: false, error: bad }, 400);
  const job = { ...body.job, dryRun: false };
  const now = new Date().toISOString();
  try {
    const cur = await sb(`${TABLE}?select=${COLS}&bill_id=eq.${billId}`);
    if (!cur.ok) return json({ ok: false, error: cur.status === 404 ? "table_missing" : "unavailable" }, 503);
    const rows = (await cur.json()) as Row[];
    const row = rows[0];
    if (row && row.status === "done") return json({ ok: false, error: "posted", pact_doc: row.pact_doc }, 409);
    if (row && row.status === "processing") return json({ ok: false, error: "busy" }, 409);
    if (row) {
      // pending (re-sent) or failed (Retry): new job, back to pending. Only from those states.
      const r = await sb(`${TABLE}?bill_id=eq.${billId}&status=in.(pending,failed)`, {
        method: "PATCH", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ job, status: "pending", note: null, updated_at: now, created_at: now, started_at: null, finished_at: null, supplier: job.bill.supplier, bill_no: String(job.bill.billNo) }),
      });
      const got = r.ok ? ((await r.json()) as Row[]) : [];
      if (!got.length) return json({ ok: false, error: "busy" }, 409);
      return json({ ok: true, status: "pending" });
    }
    const r = await sb(TABLE, {
      method: "POST", headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ bill_id: billId, ref: `DASH-SI-${billId}`, job, status: "pending", supplier: job.bill.supplier, bill_no: String(job.bill.billNo), updated_at: now }),
    });
    if (r.status === 409) return json({ ok: false, error: "busy" }, 409);   // queued at the same moment by another click
    if (!r.ok) return json({ ok: false, error: "unavailable" }, 503);
    return json({ ok: true, status: "pending" });
  } catch {
    return json({ ok: false, error: "unavailable" }, 503);
  }
}

// Older robot versions do not send the batch list; their step log has it:
// "line 1 RM0049: batch saved RC0049/16122607 (mfg 16/12/2026, exp 23/12/2026)".
function batchesFromLog(log: string | null | undefined) {
  if (!log) return null;
  const out: { line: number; code: string; batch: string; mfg: string; exp: string }[] = [];
  const re = /line (\d+) (\S+): batch saved (\S+) \(mfg ([\d/]+), exp ([\d/]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(log))) if (!out.some((x) => x.line === +m![1])) out.push({ line: +m[1], code: m[2], batch: m[3], mfg: m[4], exp: m[5] });
  return out.length ? out : null;
}

// "Print labels" (owner 2026-12-16): PACT prints its own barcode labels when Save & Barcode is pressed on
// a saved voucher. Queue a request for the Stock Inward robot (si_label_queue): it loads the voucher in
// PACT web and presses Save & Barcode. Only for bills the robot posted (voucher number + bill known).
async function queueLabels(billId: number) {
  try {
    const r = await sb(`${TABLE}?select=status,pact_doc,job&bill_id=eq.${billId}`);
    if (!r.ok) return json({ ok: false, error: "unavailable" }, 503);
    const row = ((await r.json()) as { status: string; pact_doc: string | null; job: any }[])[0];
    if (!row || row.status !== "done" || !row.pact_doc) return json({ ok: false, error: "not_posted" }, 409);
    const busy = await sb(`si_label_queue?select=id&bill_id=eq.${billId}&status=in.(pending,processing)`);
    if (busy.ok && ((await busy.json()) as unknown[]).length) return json({ ok: false, error: "busy" }, 409);
    const b = row.job && row.job.bill ? row.job.bill : {};
    const job = { mode: "labels", docNo: row.pact_doc, bill: { billNo: b.billNo, supplierCode: b.supplierCode, supplier: b.supplier, items: (b.items || []).slice(0, 1).map((it: any) => ({ code: it.code })) } };
    const ins = await sb("si_label_queue", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ bill_id: billId, pact_doc: row.pact_doc, job }) });
    if (!ins.ok) return json({ ok: false, error: ins.status === 404 ? "table_missing" : "unavailable" }, 503);
    const got = (await ins.json()) as { id: number }[];
    return json({ ok: true, labelId: got[0] && got[0].id });
  } catch {
    return json({ ok: false, error: "unavailable" }, 503);
  }
}
