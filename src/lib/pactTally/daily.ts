/**
 * The daily run and the 5-minute watch. Nothing here matches, checks or posts by itself: every step starts something that already exists
 * (the 4:00 AM ledger sync, PACT's Playwright reader, the mapping rules, runAuto) and waits until it is really finished.
 * Called every minute by the Windows connector and every 5 minutes by Vercel (vercel.json), so it goes on with every page and browser closed.
 */
import { autoRow, catchUp, db, destOf, feedPing, HEARTBEAT_MS, link, lastDest, newParties, partyRows, pull, pullState, refreshParties, remap, rpc, audit, type Link } from "./server";
import { nextRun } from "./ledgerMap";

export type Step = { key: string; name: string; due: string; status: "waiting" | "running" | "done" | "warning" | "failed" | "skipped"; tries: number; started?: string; finished?: string; next?: string; note?: string; error?: string; asked?: string };
export const PLAN: [string, string, string][] = [["ledgers", "Synchronise Tally ledgers", "04:00"], ["parties", "Refresh PACT parties and master data", "04:05"], ["match", "Match PACT parties with Tally ledgers", "04:10"], ["recheck", "Recheck unmatched and review-required parties", "04:15"], ["invoices", "Check pending invoices again", "04:20"], ["report", "Make the daily report", "04:30"]];
export const TRIES = 5, RETRY_MS = 5 * 60000, IST = 5.5 * 3600000;
export const istDay = (now: number) => new Date(now + IST).toISOString().slice(0, 10), istTime = (now: number) => new Date(now + IST).toISOString().slice(11, 16);
export const newSteps = (): Step[] => PLAN.map(([key, name, due]) => ({ key, name, due, status: "waiting", tries: 0 }));
/** The step to work on now, or null: the first open one, once its time has come, and never before the one in front of it is finished. */
export function stepNow(steps: Step[], day: string, kind: string, now: number): Step | null {
  const s = steps.find((x) => ["waiting", "running"].includes(x.status)); if (!s) return null;
  if (kind === "scheduled" && Date.parse(`${day}T${s.due}:00+05:30`) > now) return null;
  return s.next && Date.parse(s.next) > now ? null : s;
}
export type Said = { state: "done" | "wait" | "warning" | "error"; note?: string; error?: string };
/** What a step said -> its new state. An error is tried again five times, five minutes apart; then the steps behind it are left out, the report is still made. */
export function settle(steps: Step[], key: string, r: Said, now: number): void {
  const s = steps.find((x) => x.key === key)!, at = new Date(now).toISOString(); s.started ||= at; if (r.note !== undefined) s.note = r.note; delete s.next;
  if (r.state === "done" || r.state === "warning") { s.status = r.state; s.finished = at; if (r.state === "warning") s.error = r.error; else delete s.error; return; }
  if (r.state === "wait") { s.status = "running"; if (r.error) s.error = r.error; return; }
  s.tries++; s.error = r.error || "No reason given."; s.asked = undefined;
  if (s.tries < TRIES) { s.status = "running"; s.next = new Date(now + RETRY_MS).toISOString(); return; }
  s.status = "failed"; s.finished = at; for (const x of steps) if (x.status === "waiting" && x.key !== "report") { x.status = "skipped"; x.error = `Left out, because "${s.name}" did not work.`; }
}
export const outcome = (steps: Step[]) => (steps.some((x) => x.status === "failed") ? "failed" : steps.some((x) => x.status === "warning") ? "warning" : "done");

type Run = { id: string; day: string; kind: string; status: string; steps: Step[]; before: any; started_at: string; report: any };
const NO = { Prefer: "return=minimal" }, enc = encodeURIComponent, patch = (id: string, o: object) => db(`pact_tally_daily?id=eq.${id}`, { method: "PATCH", headers: NO, body: JSON.stringify(o) });
const offline = (l: Link) => (l.status !== "connected" ? `${l.message} It goes on by itself when the Tally PC is back.` : !l.tally?.ok ? `${l.tally?.message || "Tally is not ready."} It goes on by itself.` : "");
const tally = async (g: string) => { const rows = await partyRows(g), n = (s: string) => rows.filter((r) => r.status === s).length; return { rows, count: { parties: rows.length, matched: n("matched"), review: n("review"), unmatched: n("unmatched") } }; };

async function work(s: Step, run: Run, l: Link, g: string, test: boolean, now: number): Promise<Said> {
  const after = (t?: string | null) => !!t && !!s.asked && Date.parse(t) >= Date.parse(s.asked), ask = () => { s.asked = new Date(now).toISOString(); };
  if (s.key === "ledgers") {     // the existing 4:00 AM run; a test asks for one
    const q = `pact_tally_ledger_syncs?company_guid=eq.${enc(g)}`;
    if (run.kind === "test" && !s.asked) { ask(); await rpc("pact_tally_ledger_ask", { p_guid: g, p_actor: "Test of the daily run" }); return { state: "wait", note: "Asked the Tally PC." }; }
    const d = (await db<any[]>(`${q}&status=eq.done&order=finished_at.desc&limit=5`)).find((x) => (run.kind === "test" ? after(x.finished_at) : x.slot >= run.day || Date.parse(x.finished_at) >= Date.parse(run.started_at))); if (d) return { state: "done", note: `${d.counts?.ledgers ?? "?"} party ledgers read.` };
    const o = (await db<any[]>(`${q}&status=neq.done&limit=1`))[0]; return { state: "wait", note: "Waiting for Tally's ledgers.", error: offline(l) || o?.error || undefined };
  }
  if (s.key === "parties") {
    if (!s.asked) { ask(); for (const r of ["sales", "outward"]) await pull(r); if (destOf(l)) await db("pact_tally_commands", { method: "POST", headers: NO, body: JSON.stringify([{ op: "masters", params: {}, asked_by: "Daily run" }]) }); const n = await refreshParties(g, test); return { state: "wait", note: `${n} PACT parties read. PACT's lists and Tally's items are being read.` }; }
    const jobs = await Promise.all(["sales", "outward"].map(pullState)), open = jobs.some((j) => j && !j.done), long = now - Date.parse(s.asked) > 6 * 60000;
    if ((open && !long) || (!after(l.mastersAt) && destOf(l) && !long)) return { state: "wait" };
    const bad = [["PACT's posted sales list", jobs[0]], ["PACT's outward report", jobs[1]]].filter(([, j]: any) => j?.status !== "done").map(([n]) => n); if (!after(l.mastersAt)) bad.push("Tally's items and voucher types");
    if (!bad.length) return { state: "done", note: `${(await partyRows(g)).length} PACT parties, both PACT lists and Tally's items are fresh.` };
    return s.tries < 2 ? { state: "error", error: `Could not be read again: ${bad.join(", ")}.` } : { state: "warning", error: `Could not be read again after 3 tries: ${bad.join(", ")}. The last good copy is used.` };
  }
  if (s.key === "match") { await remap(g); const t = await tally(g), was = new Set<string>(run.before?.matched || []), fresh = t.rows.filter((r) => r.status === "matched" && !was.has(r.key)); return { state: "done", note: `${t.count.matched} of ${t.count.parties} matched, ${fresh.length} new.` }; }
  if (s.key === "recheck") { const t = await tally(g); return { state: "done", note: `${t.count.review} need a review, ${t.count.unmatched} have no ledger.` }; }
  if (s.key === "invoices") {
    const a = await autoRow(); if (!a.enabled) return { state: "warning", error: "Automatic posting is switched off." }; const off = offline(l); if (off) return { state: "wait", error: off };
    if (!s.asked) { ask(); await db("pact_tally_feed?id=eq.mapping", { method: "PATCH", headers: NO, body: JSON.stringify({ at: s.asked }) }); return { state: "wait", note: "Asked for a full check of every open record." }; }     // runAuto sees the change and checks everything in its next minute
    const busy = await db<any[]>("pact_tally_commands?select=id&op=in.(import,reconcile)&status=in.(queued,running)&limit=1"); if (after(a.state?.full) && !busy.length) return { state: "done", note: a.last_result || "" };
    return now - Date.parse(s.asked) > 15 * 60000 ? { state: "error", error: `The check did not finish: ${a.last_result || "no answer"}` } : { state: "wait" };
  }
  return { state: "done" };
}

export async function makeReport(run: Run, g: string, now: number, final: boolean) {
  const from = new Date(Math.min(Date.parse(run.started_at), now) - 86400000).toISOString(), t = await tally(g), was = new Set<string>(run.before?.matched || []), a = await autoRow(), told = Object.entries((a.state?.told || {}) as Record<string, string>).filter(([id]) => !/-TEST\//.test(id));
  const [base, posted, downs, reader] = await Promise.all([db<any[]>(`pact_tally_ledger_base?company_guid=eq.${enc(g)}&select=ledgers`), db<any[]>(`pact_tally_jobs?select=document_id,tally_voucher_no,total,updated_at&status=eq.verified&dest_company_guid=eq.${enc(g)}&updated_at=gte.${enc(from)}&order=updated_at.asc&limit=500`),
    db<any[]>(`pact_tally_watch?select=at,item,ok,message&at=gte.${enc(from)}&order=id.asc&limit=200`), db<any[]>(`pact_jobs?select=invoice,created_at,error&invoice=in.(${enc('"sync:detail-fsi"')},${enc('"sync:outlet-outward"')})&status=eq.failed&created_at=gte.${enc(from)}&limit=50`)]);
  return { final, madeAt: new Date(now).toISOString(), start: run.started_at, end: new Date(now).toISOString(), seconds: Math.round((now - Date.parse(run.started_at)) / 1000), ledgers: ((base[0]?.ledgers || []) as any[]).filter((x) => x.party).length, ...t.count,
    before: run.before?.count || null, fresh: t.rows.filter((r) => r.status === "matched" && !was.has(r.key)).map((r) => ({ name: r.name, ledger: r.ledger, how: r.how })), open: t.rows.filter((r) => r.status !== "matched").map((r) => ({ name: r.name, status: r.status, reason: r.reason, hint: r.hint })),
    posted: posted.map((j) => ({ id: j.document_id, voucher: j.tally_voucher_no, total: j.total, at: j.updated_at, test: /-TEST\//.test(j.document_id) })), pending: told.map(([id, why]) => ({ id, why })),
    problems: [...run.steps.filter((x) => x.error && x.status !== "done").map((x) => ({ what: x.name, why: x.error!, at: x.finished || null })), ...downs.filter((x) => !x.ok).map((x) => ({ what: x.item, why: x.message, at: x.at })), ...reader.map((x) => ({ what: x.invoice === "sync:detail-fsi" ? "PACT's posted sales list" : "PACT's outward report", why: `One reading failed (${x.error || "no reason"}). It is tried again by itself.`, at: x.created_at }))], next: nextRun("04:00", now) };
}

/** One small piece of the daily run. Safe to call often and from two places: a lease lets one caller in. */
export async function dailyTurn(now = Date.now()): Promise<string> {
  const l = await link(), g = l.cfg?.company_guid; if (!g) return ""; const test = /\btest\b/i.test(l.cfg?.company_name || ""), day = istDay(now), late = istTime(now) >= "04:00";
  let run = (await db<Run[]>("pact_tally_daily?status=eq.running&select=*&limit=1"))[0];
  if (run && run.kind === "scheduled" && run.day < day && late) {   // yesterday's never got through (PC off all day): say so, and start today's
    for (const s of run.steps) if (["waiting", "running"].includes(s.status)) { s.status = "failed"; s.error ||= "Not done before the next day began."; }
    await patch(run.id, { status: "missed", steps: run.steps, finished_at: new Date(now).toISOString(), report: await makeReport(run, g, now, true) }); run = undefined as any;
  }
  if (!run && late && !(await db<any[]>(`pact_tally_daily?select=id&day=eq.${day}&kind=eq.scheduled&limit=1`)).length) {   // also a missed one, as soon as something is awake again
    const t = await tally(g); await db("pact_tally_daily", { method: "POST", headers: NO, body: JSON.stringify([{ day, steps: newSteps(), started_at: new Date(now).toISOString(), before: { count: t.count, matched: t.rows.filter((r) => r.status === "matched").map((r) => r.key) } }]) }).catch(() => undefined);
    run = (await db<Run[]>("pact_tally_daily?status=eq.running&select=*&limit=1"))[0];
  }
  if (!run) return ""; if (!run.steps.length) run.steps = newSteps(); const s = stepNow(run.steps, run.day, run.kind, now); if (!s) return "";
  const mine = await db<Run[]>(`pact_tally_daily?id=eq.${run.id}&status=eq.running&lease_until=lt.${enc(new Date(now).toISOString())}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ lease_until: new Date(now + 90000).toISOString() }) }); if (!mine?.length) return "";
  run = mine[0]; if (!run.before) { const t = await tally(g); run.before = { count: t.count, matched: t.rows.filter((r) => r.status === "matched").map((r) => r.key) }; await patch(run.id, { before: run.before }); }
  if (!run.steps.length) run.steps = newSteps(); const x = run.steps.find((y) => y.key === s.key)!; let r: Said, report: any = null;
  try { r = await work(x, run, l, g, test, now); if (x.key === "report") report = await makeReport(run, g, Math.max(now, Date.now()), true); } catch (e) { r = { state: "error", error: (e as Error).message }; }
  settle(run.steps, x.key, r, Math.max(now, Date.now())); const end = run.steps.every((y) => !["waiting", "running"].includes(y.status)), out: Record<string, unknown> = { steps: run.steps, lease_until: "2000-01-01" };
  if (end) { const st = outcome(run.steps); Object.assign(out, { status: st, finished_at: new Date(Math.max(now, Date.now())).toISOString(), ...(report ? { report } : {}) }); await audit("Daily run", `daily run ${st}`, { dest_company: l.cfg?.company_name, detail: { day: run.day, kind: run.kind } }); }
  else if (!run.report && run.kind === "scheduled" && now - Date.parse(run.started_at) > 2 * 3600000) out.report = await makeReport(run, g, now, false);   // the Tally PC is off: a first report without waiting for it
  await patch(run.id, out); return `${x.name}: ${x.status}${x.note ? ". " + x.note : ""}${x.error ? " " + x.error : ""}`;
}

/** Every 5 minutes: are PACT, the PACT reader, the connector and Tally there, did something get stuck, is there anything new. Only a change is written down. */
export async function watch(now = Date.now()): Promise<{ item: string; ok: boolean; message: string }[]> {
  const out: { item: string; ok: boolean; message: string }[] = [], say = (item: string, ok: boolean, message = "") => out.push({ item, ok, message }), l = await link(), g = l.cfg?.company_guid || "", old = (t: string, m: number) => now - Date.parse(t) > m * 60000;
  await feedPing().then(() => say("PACT messages", true), (e) => say("PACT messages", false, (e as Error).message));
  for (const [r, name, max] of [["sales", "PACT's posted sales list", 0], ["outward", "PACT's outward report", 180]] as [string, string, number][]) {
    const j = await pullState(r), tag = r === "sales" ? "sync:detail-fsi" : "sync:outlet-outward", bad = j && (j.status === "failed" || (!j.done && old(j.at, 15)) || (max && old(j.at, max)));
    say(name, !bad, bad ? (j!.status === "failed" ? "The last reading failed." : j!.done ? "It was not read for more than 3 hours." : "The PACT reader does not answer.") : "");
    if (bad && old(j!.at, 5) && (await db<any[]>(`pact_jobs?select=id&invoice=eq.${enc(tag)}&status=eq.failed&created_at=gte.${enc(new Date(now - 3600000).toISOString())}&limit=4`)).length < 3) await pull(r);   // at most three failures an hour
  }
  const on = l.status === "connected"; say("Windows connector", on, on ? "" : l.message); if (on) say("TallyPrime", !!l.tally?.ok, l.tally?.ok ? "" : l.tally?.message || "Tally is not ready.");
  const sy = g ? (await db<any[]>(`pact_tally_ledger_syncs?company_guid=eq.${enc(g)}&status=neq.done&limit=1`))[0] : null; if (on && l.tally?.ok) say("Ledger synchronisation", !(sy && old(sy.asked_at, 15)), sy && old(sy.asked_at, 15) ? sy.error || "It has not finished for 15 minutes. It is tried again by itself." : "");
  const led = g ? (await db<any[]>(`pact_tally_ledger_base?company_guid=eq.${enc(g)}&select=read_at`))[0]?.read_at : null;   // every 15 minutes Tally's ledgers are read, and only what changed is stored
  if (g && on && destOf(l) && lastDest(l)?.guid === g && !sy && (!led || old(led, 13)) && !(await db<any[]>("pact_tally_commands?select=id&op=eq.ledgers&status=in.(queued,running)&limit=1")).length) await db("pact_tally_commands", { method: "POST", headers: NO, body: JSON.stringify([{ op: "ledgers", params: {}, asked_by: "Change check" }]) });   // reads only; server.ts compares
  if (g && !on) { const a = await autoRow(), test = /\btest\b/i.test(l.cfg?.company_name || ""); await catchUp(a.since, test, 15000); await newParties(g, test); }   // PACT's news is kept also while the Tally PC is off
  await db(`pact_tally_commands?op=eq.ledgers&asked_by=eq.${enc("Change check")}&status=in.(done,expired,failed)&created_at=lt.${enc(new Date(now - 86400000).toISOString())}`, { method: "DELETE", headers: NO });
  for (const x of out) { const w = (await db<any[]>(`pact_tally_watch?select=ok&item=eq.${enc(x.item)}&order=id.desc&limit=1`))[0]; if (w ? w.ok !== x.ok : !x.ok) await db("pact_tally_watch", { method: "POST", headers: NO, body: JSON.stringify([x]) }); }
  await db("pact_tally_feed?id=eq.watch", { method: "PATCH", headers: NO, body: JSON.stringify({ at: new Date(now).toISOString() }) }); return out;
}
