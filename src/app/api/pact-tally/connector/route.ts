import { audit, CONNECTOR, connectorTokenOk, context, db, destOf, evaluate, Fail, fetchInvoices, jobs, json, lastDest, link, rpc, shown, submitJob, writeStop, type Job } from "@/lib/pactTally/server";
/**
 * POST /api/pact-tally/connector : the Windows connector calls here (outbound HTTPS from the Tally PC), nobody else.
 *   header x-connector-token = the key whose sha-256 is in pact_tally_config
 *   { action: "poll", state }                -> heartbeat; answers with at most one command from the fixed list
 *   { action: "list", from, to }             -> the invoices as the Tally menu shows them (read only)
 *   { action: "post_approved", user }        -> posts invoices that a signed-in approver has ALREADY approved on the dashboard
 *   { action: "result", command, result }    -> what came out of it
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const s = (v: unknown, n = 300) => String(v ?? "").slice(0, n);
export async function POST(req: Request) {
  try {
    const ok = await connectorTokenOk(req.headers.get("x-connector-token"));
    if (ok === null) return json({ error: "The connector key is not set on the server." }, 503);
    if (!ok) return json({ error: "Wrong connector key." }, 401);
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object") throw new Fail(400, "Bad request.");
    const now = new Date().toISOString();
    if (b.action === "poll") {
      const t = b.state || {}, c = t.company || {};
      const state = { ok: t.ok === true, code: s(t.code, 40), message: s(t.message, 600), company: t.ok === true ? { name: s(c.name), guid: s(c.guid, 80), from: s(c.from, 10), booksFrom: s(c.booksFrom, 10), state: s(c.state, 60) } : null,
        writeMode: ["test", "live"].includes(t.writeMode) ? t.writeMode : "off", otherImporter: t.otherImporter === true, version: s(b.version, 20) };
      await db("pact_tally_connector?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ id: CONNECTOR, seen_at: now, state }) });
      return json({ ok: true, command: await rpc("pact_tally_next", { p_connector: CONNECTOR }) });
    }
    if (b.action === "result" && /^[0-9a-f-]{36}$/.test(b.command || "") && b.result && typeof b.result === "object") {
      const r = b.result, patch: Record<string, unknown> = {};
      if (r.masters && r.companyGuid) Object.assign(patch, { masters: { ...r.masters, companyGuid: s(r.companyGuid, 80) }, masters_at: now });
      if (Array.isArray(r.vouchers) && r.companyGuid) Object.assign(patch, { vouchers: { list: r.vouchers, from: s(r.from, 10), to: s(r.to, 10), companyGuid: s(r.companyGuid, 80) }, vouchers_at: now });
      if (Object.keys(patch).length) await db(`pact_tally_connector?id=eq.${CONNECTOR}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });
      const short = { ...r }; delete short.masters; if (Array.isArray(short.vouchers)) short.vouchers = short.vouchers.length;
      return json(await rpc("pact_tally_finish", { p_command: b.command, p_connector: CONNECTOR, p_result: short }));
    }
    if (b.action === "list") {
      const day = /^\d{4}-\d{2}-\d{2}$/; if (!day.test(b.from) || !day.test(b.to) || b.from > b.to || Date.parse(b.to) - Date.parse(b.from) > 31 * 86400000) throw new Fail(400, "Choose 31 days or less.");
      const l = await link(), [list, ctx] = await Promise.all([fetchInvoices(b.from, b.to), context(l)]), js = await jobs(l, list.map((x) => x.documentId));
      const rows = list.map((i) => { const r = shown(i, evaluate(i, ctx), js.get(i.documentId), !!ctx.dest, ctx.settings); return { ...r, issues: r.issues.map((x) => x.message), units: i.lines.map((x) => ({ name: x.name, qty: x.qty, unit: x.unit, amount: x.amount })) }; });
      const d = lastDest(l), hist = await db<any[]>(`pact_tally_audit?select=at,actor,event,document_id,status,voucher_ref,error&document_id=not.is.null${d ? `&dest_company=eq.${encodeURIComponent(d.name)}` : ""}&order=id.desc&limit=100`);
      const waiting = d ? await db<Job[]>(`pact_tally_jobs?select=document_id,party,total,invoice_date,approved_by&status=eq.approved&dest_company_guid=eq.${encodeURIComponent(d.guid)}&order=approved_at.asc&limit=50`) : [];
      return json({ ok: true, rows, history: hist, approved: waiting, stop: writeStop(l) });
    }
    if (b.action === "post_approved") {
      const l = await link(), d = destOf(l), stop = writeStop(l); if (stop || !d) throw new Fail(409, stop || "Tally is not ready.");
      const who = `Tally: ${s(b.user, 60) || "no Tally login"}`, list = await db<Job[]>(`pact_tally_jobs?select=id,document_id&status=eq.approved&dest_company_guid=eq.${encodeURIComponent(d.guid)}&order=approved_at.asc&limit=10`), out: { doc: string; message: string }[] = [];
      if (list.length) await audit(who, "pressed Post Approved Invoices", { dest_company: d.name });
      for (const j of list) { try { await submitJob(j.id, who, l); out.push({ doc: j.document_id, message: "Sent" }); } catch (e) { out.push({ doc: j.document_id, message: e instanceof Fail ? e.message : "Not sent" }); } }
      return json({ ok: true, sent: out });
    }
    throw new Fail(400, "Bad request.");
  } catch (e) { return json({ error: e instanceof Fail ? e.message : "Server error." }, e instanceof Fail ? e.status : 500); }
}
