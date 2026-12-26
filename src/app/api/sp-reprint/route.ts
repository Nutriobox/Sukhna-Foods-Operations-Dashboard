/**
 * Secondary Packing: reprint PACT's carton stickers (owner 2026-12-23: "add the reprint option same as fg").
 *
 *   GET                 -> { ok, device_id, layouts }     the screen Secondary stickers go to now
 *   GET  ?id=<uuid>&ref=DASH-SP-99...  -> { ok, status: pending|running|done|failed, stage, note, device, screen }
 *   POST { doc:"SSP-26-27/4578", count, device_id, layout, origin } -> { ok, id, ref, device, qty }
 *
 * `origin` (screen-to-server segregation, owner 2026-12-23) = the asking screen's own device id. With the Secondary
 * switch on in _robot/servers.json, the request goes to the Secondary robot of that screen's server; no file, switch
 * off, no origin or a screen that is not mapped = the one Secondary robot, exactly as before.
 *
 * The robot on the Secondary computer opens the POSTED voucher by its number and lets PACT make its own stickers;
 * nothing is typed into a voucher, saved or posted. The voucher and its cartons come from PACT's saved report.
 * Secondary Packing only: FG and WIP keep their own print routes.
 */
import { SERVICE_KEY, SUPABASE_URL, configured, goodSnapshots, json, rest, sinceIso } from "@/lib/sp-store";
import { cleanPick } from "@/lib/printer-calibrate";
import { noteChoice } from "@/lib/printer-choice";
import { loadServers, robotScope, screenIdOf } from "@/lib/screen-servers";
import { otpDone, otpStep } from "@/lib/reprint-otp-server";
import { MAX_COUNT, SP_LAYOUTS, SSP_RE, UUID_RE, findVoucher, finYear, reprintRef, reprintStage, robotBusy } from "@/lib/sp-reprint";

export const dynamic = "force-dynamic";

const BUCKET = "fg-robot";
const DIR = "_robot/sp/reprints";
const REF_RE = /^DASH-SP-99\d{6}03\d{4}$/;
const ROBOT_DIR_RE = /^sp(@sukhna-dev-[12]-ls)?$/;
const h = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });
type Doc = Record<string, unknown>;

async function readJson(path: string): Promise<Doc | null> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}?t=${Date.now()}`, { headers: h(), cache: "no-store" });
  if (!r.ok) return null;
  try { return (await r.json()) as Doc; } catch { return null; }
}
async function putJson(path: string, doc: unknown): Promise<boolean> {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST", headers: h({ "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" }),
    body: JSON.stringify(doc), cache: "no-store",
  });
  return r.ok;
}
/** The Secondary robot folder (under _robot/) of the asking screen's server; any trouble = "sp", as before. */
async function robotDirFor(origin: unknown): Promise<string> {
  try {
    const conf = await readJson("_robot/servers.json");
    const id = screenIdOf(origin);
    if (!conf || !id) return robotScope(conf, "sp", null).dir;
    return robotScope(conf, "sp", (await loadServers([id], (path) => rest(path)))[0]).dir;
  } catch { return "sp"; }
}

export async function GET(req: Request) {
  if (!configured()) return json({ ok: false, error: "not_connected" });
  const q = new URL(req.url).searchParams;
  const id = String(q.get("id") || ""), ref = String(q.get("ref") || "");
  try {
    if (!id && !ref) {
      const conf = await readJson("_robot/sp/stickers.json");
      return json({ ok: true, device_id: conf?.device || null, layouts: SP_LAYOUTS });
    }
    if (!UUID_RE.test(id) || !REF_RE.test(ref)) return json({ ok: false, error: "bad_input" }, 400);
    const d = await readJson(`${DIR}/${ref}.json`);
    if (!d || d.id !== id) return json({ ok: false, error: "not_found" }, 404);
    let status = String(d.status || "pending"), note = String(d.note || "");
    if (status === "pending" || status === "running") {
      // the run was stopped from outside (its time limit) or never took the request: the robot's own answer says so
      const dir = ROBOT_DIR_RE.test(String(d.robot_dir || "")) ? String(d.robot_dir) : "sp";   // the robot that took it
      const last = ((await readJson(`_robot/${dir}/status.json`))?.last_command || null) as { id?: string; ok?: boolean; result?: string } | null;
      if (last && last.id === d.command_id && last.ok === false) { status = "failed"; note = String(last.result || "the robot stopped").slice(0, 300); }
    }
    let screen: { status?: string; note?: string } | null = null;
    if (status === "done" && d.file) {
      const r = await rest(`print_requests?select=status,note&file_path=eq.${encodeURIComponent(String(d.file))}&limit=1`);
      screen = r.ok ? ((await r.json()) as { status?: string; note?: string }[])[0] || null : null;
    }
    return json({ ok: true, status, stage: reprintStage(status, d.step, screen?.status), note, device: d.device_name, screen });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}

export async function POST(req: Request) {
  if (!configured()) return json({ ok: false, error: "not_connected" });
  let b: Doc;
  try { b = (await req.json()) as Doc; } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const doc = String(b?.doc || "").trim(), m = SSP_RE.exec(doc);
  const count = Number(b?.count), layout = String(b?.layout || SP_LAYOUTS[0]);
  const device = String(b?.device_id || "").toLowerCase();
  if (!m || !(SP_LAYOUTS as readonly string[]).includes(layout)) return json({ ok: false, error: "bad_input" }, 400);
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) return json({ ok: false, error: "bad_count" }, 400);
  if (!UUID_RE.test(device)) return json({ ok: false, error: "no_screen" }, 409);
  const now = new Date();
  if (m[1] !== finYear(now)) return json({ ok: false, error: "old_year" }, 409); // PACT's form opens this year's numbers
  try {
    const dir = await robotDirFor(b?.origin);
    const [devR, snaps, status, command] = await Promise.all([
      rest(`print_devices?select=id,name&active=is.true&id=eq.${device}`), goodSnapshots(sinceIso()),
      readJson(`_robot/${dir}/status.json`), readJson(`_robot/${dir}/command.json`),
    ]);
    const dev = devR.ok ? ((await devR.json()) as { id: string; name: string }[])[0] : null;
    if (!dev) return json({ ok: false, error: "no_screen" }, 409);
    let hit = findVoucher(snaps.flatMap((s) => s.data || []), doc);
    if (!hit) {   // posted by the robot a moment ago: PACT's report does not show it yet
      const r = await rest(`sp_pact_queue?select=job_name,batch,qty,pact_doc&status=eq.done&pact_doc=like.*${encodeURIComponent(`${m[1]}/${m[2]}`)}&limit=2`);
      const mine = r.ok ? ((await r.json()) as { job_name: string; batch: number; qty: number; pact_doc: string }[]) : [];
      if (mine.length === 1 && mine[0].pact_doc.replace(/^SSP-/i, "") === `${m[1]}/${m[2]}`) hit = { doc: `SSP-${m[1]}/${m[2]}`, qty: Number(mine[0].qty), job: mine[0].job_name, batch: `Batch ${mine[0].batch}` };
    }
    if (!hit) return json({ ok: false, error: "not_found" }, 404);
    if (count > hit.qty) return json({ ok: false, error: "too_many", qty: hit.qty }, 409);
    const seen = Date.parse(String(status?.last_seen || ""));
    const last = (status?.last_command || null) as Parameters<typeof robotBusy>[1];
    if (robotBusy(command as Parameters<typeof robotBusy>[0], last, now.getTime()) || status?.busy_ref) return json({ ok: false, error: "robot_busy" }, 409);
    if (!Number.isFinite(seen) || now.getTime() - seen > 120000 || status?.pact_open === false) return json({ ok: false, error: "robot_offline" }, 409);
    // owner 2026-12-26: a sticker reprint needs the code mailed to MIS (reprint-otp.ts); after every other check and
    // before anything is written. Nothing happens here while the STICKER_REPRINT_OTP setting is not "on".
    const step = await otpStep({ kind: "sp_voucher", ref: hit.doc, product: hit.job, batch: hit.batch, qty: count, device_id: device }, b);
    if ("stop" in step) return step.stop;
    const id = crypto.randomUUID(), command_id = crypto.randomUUID(), ref = reprintRef(m[2], count);
    // owner 2026-12-24: the printer chosen in the popup (none chosen clears an earlier choice for this voucher)
    const pick = cleanPick(b?.printer);
    await noteChoice(`SSP-${Number(m[2])}`, pick && pick.device_id === device ? pick : null);
    const ok = (await putJson(`${DIR}/${ref}.json`, {
      id, command_id, status: "pending", doc: hit.doc, qty: hit.qty, job: hit.job, batch: hit.batch, count, layout,
      device, device_name: dev.name, at: now.toISOString(), at_s: Math.floor(now.getTime() / 1000), robot_dir: dir,
    })) && (await putJson(`_robot/${dir}/command.json`, { id: command_id, cmd: "dry", at: now.toISOString(), by: "sp page (reprint)", ref }));
    await otpDone(step.pass, ok, `sent to the Secondary robot (${ref})`);
    return ok ? json({ ok: true, id, ref, device: dev.name, qty: hit.qty }) : json({ ok: false, error: "unavailable" });
  } catch {
    return json({ ok: false, error: "unavailable" });
  }
}
