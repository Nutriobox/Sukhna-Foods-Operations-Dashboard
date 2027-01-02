import { audit, config, HEARTBEAT_MS, reconnected, ledgersArrived, remap, runAuto, tick, CONNECTOR, connectorTokenOk, context, db, destOf, evaluate, Fail, fetchDoc, fetchInvoices, fetchOne, fetchPast, jobs, json, lastDest, link, matcherOf, pull, pullState, rpc, settings, shown, submitJob, writeStop, type Job } from "@/lib/pactTally/server";
import { dailyTurn } from "@/lib/pactTally/daily";
import { listDocs } from "@/lib/pactTally/list";
import { isReg, REGISTERS, regOf } from "@/lib/pactTally/registers";
import { itemKey, partyKey } from "@/lib/pactTally/validate";
/**
 * POST /api/pact-tally/connector : the Windows connector calls here (outbound HTTPS from the Tally PC), nobody else.
 *   header x-connector-token = the key whose sha-256 is in pact_tally_config
 *   { action: "poll", state }                -> heartbeat; answers with at most one command from the fixed list
 *   { action: "list", from, to }             -> the invoices as the Tally menu shows them (read only)
 *   { action: "docs", register, from, to } | { action: "doc", id }   one register / one document with its lines, for looking at inside Tally
 *   { action: "pull", register } | { action: "pulled", register }     ask PACT's reader for a fresh list / how far it is
 *   { action: "post_approved", user }        -> posts invoices that a signed-in approver has ALREADY approved on the dashboard
 *   { action: "beat" } | { action: "books", command, month, part, last, rows }   sign of life in a long reading / one part of the vouchers to compare
 *   { action: "auto" }                       -> one round of automatic checking and posting (server.ts runAuto)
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
      const was = (await db<any[]>(`pact_tally_connector?id=eq.${CONNECTOR}&select=seen_at,ok:state->ok`))[0];
      await db("pact_tally_connector?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ id: CONNECTOR, seen_at: now, state }) });
      const cg = (await config()).company_guid, back = state.ok && state.company?.guid === cg && !!was && (was.ok !== true || Date.now() - Date.parse(was.seen_at) > HEARTBEAT_MS); if (cg && back) await reconnected(cg).catch((e) => console.error("pact-tally reconnect", (e as Error).message)); if (cg) await tick({ guid: cg, ok: state.ok && state.company?.guid === cg, message: state.message || "Another company is open in Tally." }).catch((e) => console.error("pact-tally tick", (e as Error).message));   // ledger synchronisation: due, waiting or lost
      return json({ ok: true, command: await rpc("pact_tally_next", { p_connector: CONNECTOR }) });
    }
    if (b.action === "beat") { await db(`pact_tally_connector?id=eq.${CONNECTOR}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ seen_at: now }) }); return json({ ok: true }); }
    if (b.action === "auto") { const t0 = Date.now(), say = await runAuto(); if (Date.now() - t0 < 25000) await dailyTurn().catch((e) => console.error("pact-tally daily", (e as Error).message)); return json({ ok: true, say }); }   // automatic checking and posting, one round
    if (b.action === "browser_check") {                                  // what Playwright saw on the live page, from the Tally PC
      const run = (await db<any[]>("pact_tally_daily?select=id&order=started_at.desc&limit=1"))[0]; if (!run || !Array.isArray(b.items)) throw new Fail(400, "Bad request.");
      await db(`pact_tally_daily?id=eq.${run.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ browser: { ok: b.ok === true, at: now, seconds: Number(b.seconds) || 0, items: b.items.slice(0, 40).map((x: any) => ({ name: s(x?.name, 120), ok: x?.ok === true, note: s(x?.note, 200) })) } }) }); return json({ ok: true });
    }
    if (b.action === "books") {
      if (!/^[0-9a-f-]{36}$/.test(b.command || "") || !/^\d{4}-\d{2}$/.test(b.month || "") || !Array.isArray(b.rows) || b.rows.length > 400) throw new Fail(400, "Bad request.");
      const c = (await db<any[]>(`pact_tally_commands?select=status&op=eq.books&id=eq.${b.command}`))[0], cfg = (await link()).cfg; if (c?.status !== "running" || !cfg?.company_guid || b.companyGuid !== cfg.company_guid) throw new Fail(409, "This reading is not expected.");
      const at = `pact_tally_books?company_guid=eq.${encodeURIComponent(b.companyGuid)}&month=eq.${b.month}`;
      await db("pact_tally_books?on_conflict=company_guid,month,command,part", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ company_guid: s(b.companyGuid, 80), month: b.month, command: b.command, part: Number(b.part) || 0, rows: b.rows, read_at: now }) });
      if (b.last === true) await db(`${at}&command=neq.${b.command}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });   // only after the new month is complete
      return json({ ok: true });
    }
    if (b.action === "result" && /^[0-9a-f-]{36}$/.test(b.command || "") && b.result && typeof b.result === "object") {
      const r = b.result, patch: Record<string, unknown> = {};
      if (r.masters && r.companyGuid) Object.assign(patch, { masters: { ...r.masters, companyGuid: s(r.companyGuid, 80) }, masters_at: now });
      if (Array.isArray(r.vouchers) && r.companyGuid) Object.assign(patch, { vouchers: { list: r.vouchers, from: s(r.from, 10), to: s(r.to, 10), companyGuid: s(r.companyGuid, 80) }, vouchers_at: now });
      if (Object.keys(patch).length) await db(`pact_tally_connector?id=eq.${CONNECTOR}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });
      // "Allow zero-valued transactions" was switched on: the invoices that wait for it are looked at again now
      if (r.masters && r.companyGuid && (r.masters.voucherTypes || []).some((x: any) => x?.zero)) await db(`pact_tally_history?register=eq.sales&status=eq.pending&why->>0=like.${encodeURIComponent("Tally does not keep product lines*")}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ next_at: now }) }).catch(() => undefined);
      const short = { ...r }; delete short.masters; if (Array.isArray(short.ledgers)) short.ledgers = short.ledgers.length; if (Array.isArray(short.vouchers)) short.vouchers = short.vouchers.length;
      const done = await rpc("pact_tally_finish", { p_command: b.command, p_connector: CONNECTOR, p_result: short });
      if (r.masters && r.companyGuid) await remap(s(r.companyGuid, 80), r.masters.ledgers).catch((e) => console.error("pact-tally remap", (e as Error).message)); else if (!done?.repeat) await ledgersArrived(b.command, r);
      if (Number(r.madeItems) > 0 && !done?.repeat) await db("pact_tally_commands", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([{ op: "masters", params: {}, asked_by: "New items from PACT" }]) });   // the next invoice sees them
      return json(done);
    }
    if (b.action === "list") {
      const day = /^\d{4}-\d{2}-\d{2}$/; if (!day.test(b.from) || !day.test(b.to) || b.from > b.to || Date.parse(b.to) - Date.parse(b.from) > 31 * 86400000) throw new Fail(400, "Choose 31 days or less.");
      const l = await link(), [list, ctx] = await Promise.all([fetchInvoices(b.from, b.to), context(l, "", { from: b.from, to: b.to })]), js = await jobs(l, list.map((x) => x.documentId));
      const rows = list.map((i) => { const r = shown(i, evaluate(i, ctx), js.get(i.documentId), !!ctx.dest); return { ...r, issues: r.issues.map((x) => x.message), units: i.lines.map((x) => ({ name: x.name, qty: x.qty, unit: x.unit, amount: x.amount })) }; });
      const d = lastDest(l), hist = await db<any[]>(`pact_tally_audit?select=at,actor,event,document_id,status,voucher_ref,error&document_id=not.is.null${d ? `&dest_company=eq.${encodeURIComponent(d.name)}` : ""}&order=id.desc&limit=100`);
      const waiting = d ? await db<Job[]>(`pact_tally_jobs?select=document_id,party,total,invoice_date,approved_by&status=eq.approved&dest_company_guid=eq.${encodeURIComponent(d.guid)}&order=approved_at.asc&limit=50`) : [];
      return json({ ok: true, rows, history: hist, approved: waiting, stop: writeStop(l) });
    }
    if (b.action === "docs") {
      const day = /^\d{4}-\d{2}-\d{2}$/; if (!day.test(b.from) || !day.test(b.to) || b.from > b.to || Date.parse(b.to) - Date.parse(b.from) > 190 * 86400000 || !isReg(String(b.register))) throw new Fail(400, "Choose a register and 6 months or less.");
      const r = await listDocs(b.register, b.from, b.to, await link());
      return json({ ok: true, about: r.sources.map((x) => x.text).join(" "), rows: r.rows.map((x: any) => ({ id: x.id, type: x.type, date: x.date, party: x.party.name || "", gstin: x.party.gstin || "", bill: x.billNo || "", items: x.items.slice(0, 2).map((i: any) => `${i.name} ${i.qty ?? ""} ${i.unit ?? ""}`.trim()).join("; ") + (x.lines > 2 ? `; and ${x.lines - 2} more` : ""), total: x.total, status: x.status, mapping: x.mapping, why: x.note || x.issues[0]?.message || "", voucher: x.tally?.number || x.job?.voucherNo || "" })) });
    }
    if (b.action === "doc") {
      const id = s(b.id, 60), l = await link(), other = regOf(id), d = other ? await fetchDoc(other, id) : null, inv = d ? d.inv : other ? null : await fetchOne(id), ctx = await context(l, "", inv && !other ? { from: inv.date, to: inv.date } : undefined);
      if (!inv) { const p = other ? null : (await fetchPast("2000-01-01", "2999-12-31", id))[0]; if (!p) throw new Fail(404, "PACT has not sent the items of this document."); return json({ ok: true, head: { id, type: REGISTERS.sales.one, date: p.date, party: p.party, total: null }, lines: p.items.map((x) => ({ name: x.name, qty: x.qty, unit: "g/ml/pcs", batch: `${x.lines} line(s)` })) }); }
      const S = evaluate(inv, ctx).S, m = matcherOf(ctx.masters), pl = S[partyKey(inv)] || m?.party(inv.party);
      return json({ ok: true, head: { id, type: REGISTERS[other || "sales"].one, date: inv.date, party: inv.party.name, gstin: inv.party.gstin, bill: d?.billNo || "", total: inv.total, taxable: inv.taxable, cgst: inv.cgst, sgst: inv.sgst, igst: inv.igst, ledger: pl ? pl.tally + (pl.sure === false ? ` ? (${pl.how})` : "") : "" },
        lines: inv.lines.map((x) => { const k = S[itemKey(x)], h = k ? null : m?.item(x); return { name: x.name, code: x.code, hsn: x.hsn, batch: x.batchNos.slice(0, 3).join(", ") + (x.batchNos.length > 3 ? ` +${x.batchNos.length - 3}` : ""), qty: x.qty, unit: x.unit, rate: x.qty ? x.amount / x.qty : 0, amount: x.amount, gst: x.cgst + x.sgst + x.igst, tally: k ? k.tally : h ? `CHECK: ${h.tally} (${h.how})` : "Not in Tally" }; }) });
    }
    if (b.action === "pull" || b.action === "pulled") return json({ ok: true, job: b.action === "pull" ? await pull(String(b.register)) : await pullState(String(b.register)) });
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
