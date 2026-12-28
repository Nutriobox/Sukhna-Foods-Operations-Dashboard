import core from "../../../../../connector/pact-tally/core.js";
import { audit, context, db, destOf, evaluate, Fail, feedPing, feedReady, fetchInvoices, fetchOne, json, lastDest, link, postedList, rpc, sameOrigin, settings, who, writeMode, writeStop, type Link } from "@/lib/pactTally/server";
import { itemKey, partyKey, ROLES, type Invoice } from "@/lib/pactTally/validate";
/**
 * /api/pact-tally/<action> : the PACT to Tally page. Every action checks the person again on the server.
 *   GET  status | invoices?from&to | invoice?id | history?id            anyone who may open the tool
 *   POST refresh {from,to}                                              ask the connector to read Tally again (reads only)
 *   POST setting {key,value} | approve {items} | submit {job} | reconcile {job}     approvers only
 * Nothing here writes to PACT. `submit` can only reach the configured TEST company, one voucher at a time.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const DAY = /^\d{4}-\d{2}-\d{2}$/, DOC = /^[A-Za-z0-9][A-Za-z0-9\/_\-. ]{0,59}$/, UUID = /^[0-9a-f-]{36}$/;
const VOUCHERS_FRESH_MS = 30 * 60_000;
type Job = { id: string; document_id: string; status: string; fingerprint: string; approved_by: string; approved_at: string; tally_voucher_no: string | null; tally_master_id: string | null; error: string | null; dest_company: string; attempts: number };
const JOB = "select=id,document_id,status,fingerprint,approved_by,approved_at,tally_voucher_no,tally_master_id,error,dest_company,attempts";
const shift = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

async function jobs(l: Link, ids: string[]): Promise<Map<string, Job>> {
  const d = lastDest(l), out = new Map<string, Job>(); if (!d || !l.tables) return out;
  for (let i = 0; i < ids.length; i += 40) for (const j of await db<Job[]>(`pact_tally_jobs?${JOB}&dest_company_guid=eq.${encodeURIComponent(d.guid)}&document_id=in.(${ids.slice(i, i + 40).map((x) => encodeURIComponent('"' + x.replace(/["\\]/g, "") + '"')).join(",")})`)) out.set(j.document_id, j);
  return out;
}
/** Status shown = the job's, when there is one, else what the checks say. */
function shown(inv: Invoice, e: ReturnType<typeof evaluate>, j: Job | undefined, connected: boolean) {
  let status: string = e.status, note = "";
  if (j) {
    const same = j.fingerprint === e.fingerprint;
    if (j.status === "verified") status = "in_tally";
    else if (["queued", "posting", "unknown", "review"].includes(j.status)) { status = j.status === "queued" || j.status === "posting" ? "sending" : "unclear"; note = j.error || ""; }
    else if (j.status === "approved" && (same || !connected)) status = "approved";
    else if (j.status === "approved") note = "Changed after approval. Review it again.";
    else note = j.error || "";
  }
  return { id: inv.documentId, date: inv.date, party: inv.party, total: e.total, taxable: inv.taxable, lines: inv.lines.length, sourceLines: inv.sourceLines, status, note, issues: e.issues, fingerprint: e.fingerprint,
    job: j ? { id: j.id, status: j.status, by: j.approved_by, at: j.approved_at, voucherNo: j.tally_voucher_no, error: j.error } : null, tally: e.inTally ? { number: e.inTally.number, type: e.inTally.type, optional: e.inTally.optional } : null };
}
const wrap = (fn: (req: Request, a: string) => Promise<Response>) => async (req: Request, c: { params: { action: string } }) => {
  try { return await fn(req, c.params.action); }
  catch (e) { if (!(e instanceof Fail)) console.error("pact-tally", c.params.action, e instanceof Error ? e.message : e); return json({ ok: false, error: e instanceof Fail ? e.message : "Something went wrong on the server. Nothing was sent to Tally." }, e instanceof Fail ? e.status : 500); }
};

export const GET = wrap(async (req, a) => {
  const me = await who(req), q = new URL(req.url).searchParams;
  if (a === "status") {
    const [pact, l] = await Promise.all([feedReady() ? feedPing().then((r) => ({ status: "connected", message: "Connected", last: r.last })).catch((e) => ({ status: "offline", message: e.message, last: null })) : { status: "not_configured", message: "PACT feed is not configured.", last: null }, link()]);
    const d = lastDest(l), posted = await postedList();
    const open = l.tables ? await db<any[]>("pact_tally_commands?select=op,status,result,created_at&order=created_at.desc&limit=12") : [];
    const ref = open.find((x) => x.op === "reference" && x.status === "done" && x.result?.companyGuid === d?.guid);
    const lastRead = open.find((x) => x.status === "done" && x.result?.error);
    return json({ ok: true, me, now: new Date().toISOString(), pact: { ...pact, postedTo: posted?.to || null, postedSyncedAt: posted?.syncedAt || null },
      connector: { status: l.status, message: l.message, next: l.next || null, seenAt: l.seenAt, version: l.tally?.version || null, otherImporter: !!l.tally?.otherImporter },
      tally: l.status !== "connected" ? { status: l.status === "offline" ? "offline" : "not_configured", message: "Not known while the connector is not connected.", company: null, checkedAt: l.seenAt }
        : { status: l.tally.ok ? "connected" : l.tally.code === "not_configured" ? "not_configured" : "offline", message: l.tally.message, company: l.tally.company, checkedAt: l.seenAt },
      masters: l.masters && l.masters.companyGuid === d?.guid ? { at: l.mastersAt, ledgers: l.masters.ledgers, items: l.masters.items, voucherTypes: l.masters.voucherTypes } : null,
      vouchersAt: l.vouchersAt, settings: await settings(d?.guid), roles: ROLES, reference: ref?.result?.reference || null, reading: open.some((x) => ["queued", "running"].includes(x.status) && Date.now() - Date.parse(x.created_at) < 300000), readError: lastRead?.result?.message || null,
      writeMode: writeMode(), writeStop: writeStop(l) });
  }
  if (a === "invoices") {
    const from = q.get("from") || "", to = q.get("to") || "", reg = q.get("register") || "sales";
    if (!DAY.test(from) || !DAY.test(to) || from > to) throw new Fail(400, "Choose a correct From and To date.");
    if (reg !== "sales") throw new Fail(400, "Only the Factory Sales Invoice register is available.");
    if (Date.parse(to) - Date.parse(from) > 31 * 86400000) throw new Fail(400, "Choose 31 days or less.");
    const l = await link(), [list, ctx] = await Promise.all([fetchInvoices(from, to), context(l)]), js = await jobs(l, list.map((x) => x.documentId));
    const rows = list.map((i) => shown(i, evaluate(i, ctx), js.get(i.documentId), !!ctx.dest));
    // reconcile with PACT's own posted list, for the days that list covers
    const P = ctx.posted, end = P && P.to < to ? P.to : to, covered = P ? list.filter((x) => x.date <= end) : [];
    const theirs = P ? [...P.docs].filter(([, d]) => d.date >= from && d.date <= end) : [], ours = new Set(list.map((x) => x.documentId));
    return json({ ok: true, rows, reconcile: P ? { upTo: end, invoices: covered.length, pactInvoices: theirs.length, lines: covered.reduce((s, x) => s + x.sourceLines, 0), pactLines: theirs.reduce((s, [, d]) => s + (d.items || 0), 0), missing: theirs.filter(([id]) => !ours.has(id)).map(([id]) => id).slice(0, 50), syncedAt: P.syncedAt } : null, total: list.reduce((s, x) => s + x.total, 0) });
  }
  if (a === "invoice") {
    const id = q.get("id") || ""; if (!DOC.test(id)) throw new Fail(400, "Bad invoice number.");
    const l = await link(), inv = await fetchOne(id); if (!inv) throw new Fail(404, "PACT has not sent this invoice.");
    const ctx = await context(l, me.email), e = evaluate(inv, ctx), j = (await jobs(l, [id])).get(id), S = ctx.settings;
    const bad = e.voucher ? core.voucherProblems(e.voucher) : ["-"];
    return json({ ok: true, row: shown(inv, e, j, !!ctx.dest), invoice: { ...inv, partyKey: partyKey(inv), lines: inv.lines.map((x) => ({ ...x, key: itemKey(x), link: S[itemKey(x)] || null })) }, notes: e.notes, supply: e.supply, roundOff: e.roundOff, voucher: e.voucher, xml: bad.length ? null : core.voucherXml(e.voucher), dest: destOf(l) || lastDest(l), writeStop: writeStop(l) });
  }
  if (a === "history") {
    const id = q.get("id") || ""; if (id && !DOC.test(id)) throw new Fail(400, "Bad invoice number.");
    return json({ ok: true, rows: await db(`pact_tally_audit?select=at,actor,event,document_id,dest_company,status,voucher_ref,error${id ? `&document_id=eq.${encodeURIComponent(id)}` : ""}&order=id.desc&limit=200`) });
  }
  throw new Fail(404, "Unknown action.");
});

export const POST = wrap(async (req, a) => {
  sameOrigin(req);
  const me = await who(req), b = (await req.json().catch(() => null)) || {}, l = await link();
  if (a === "refresh") {
    if (l.status !== "connected") throw new Fail(409, `${l.message} ${l.next || ""}`.trim());
    if (!DAY.test(b.from) || !DAY.test(b.to) || b.from > b.to || Date.parse(b.to) - Date.parse(b.from) > 31 * 86400000) throw new Fail(400, "Choose a correct From and To date.");
    const busy = await db<any[]>(`pact_tally_commands?select=id&status=in.(queued,running)&op=in.(masters,vouchers,reference)&created_at=gte.${new Date(Date.now() - 120000).toISOString()}&limit=1`);
    if (busy.length) return json({ ok: true, already: true });
    const S = await settings(lastDest(l)?.guid), rows: { op: string; params: object; asked_by: string }[] = [{ op: "vouchers", params: { from: shift(b.from, -15), to: shift(b.to, 15) }, asked_by: me.email }];
    if (b.masters !== false) rows.push({ op: "masters", params: {}, asked_by: me.email }, { op: "reference", params: { voucherType: S["choice:voucher_type"]?.value || "Sales" }, asked_by: me.email });
    await db("pact_tally_commands", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(rows) });
    return json({ ok: true });
  }
  if (!me.canApprove) throw new Fail(403, "You can view this page. Approving and changing links needs an admin.");
  if (a === "setting") {
    const d = destOf(l); if (!d) throw new Fail(409, "Connect Tally first: links are saved for the open company.");
    const M = l.masters?.companyGuid === d.guid ? l.masters : null; if (!M) throw new Fail(409, "Read Tally's ledgers and items first (Test connection).");
    const key = String(b.key || ""), v = b.value || {}, name = String(v.tally || ""); let value: any;
    if (/^party:.{1,200}$/.test(key) || (key.startsWith("role:") && ROLES[key.slice(5)])) { if (!M.ledgers.some((x: any) => x.name === name)) throw new Fail(400, "Choose a ledger that exists in Tally."); value = { tally: name }; }
    else if (/^item:.{1,200}$/.test(key)) {
      const f = Number(v.factor); if (!M.items.some((x: any) => x.name === name)) throw new Fail(400, "Choose an item that exists in Tally.");
      if (!(f > 0) || f > 1e6 || !["pack", "base"].includes(v.basis)) throw new Fail(400, "Write how much one PACT unit is in the Tally unit.");
      value = { tally: name, factor: f, basis: v.basis, pactUnit: String(v.pactUnit || "").slice(0, 40) };
    } else if (key === "choice:voucher_type") { if (!M.voucherTypes.some((x: any) => x.name === v.value)) throw new Fail(400, "Choose a voucher type that exists in Tally."); value = { value: v.value }; }
    else if (key === "choice:numbering" && ["pact", "tally"].includes(v.value)) value = { value: v.value };
    else if (key === "choice:round_off" && ["exact", "rupee"].includes(v.value)) value = { value: v.value };
    else if (key === "reference") {
      const done = await db<any[]>("pact_tally_commands?select=result&op=eq.reference&status=eq.done&order=created_at.desc&limit=5"), hit = done.flatMap((x) => (x.result?.companyGuid === d.guid ? x.result.reference || [] : [])).find((x: any) => x.guid === v.guid);
      if (!hit) throw new Fail(400, "That voucher was not read from this Tally company."); value = { guid: hit.guid, number: hit.number, type: hit.type, entry: hit.entry, date: hit.date, ledgers: hit.ledgers };
    } else throw new Fail(400, "Unknown setting.");
    await db("pact_tally_settings?on_conflict=dest_company_guid,key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ dest_company_guid: d.guid, key, value, updated_by: me.email, updated_at: new Date().toISOString() }) });
    await audit(me.email, "link changed", { dest_company: d.name, detail: { key, value } });
    return json({ ok: true });
  }
  if (a === "approve") {
    const items: any[] = Array.isArray(b.items) ? b.items.slice(0, 20) : []; if (!items.length) throw new Fail(400, "Select at least one invoice.");
    const d = destOf(l); if (!d) throw new Fail(409, l.status === "connected" ? l.tally?.message || "Tally is not ready." : `${l.message} ${l.next || ""}`.trim());
    if (!l.vouchersAt || Date.now() - Date.parse(l.vouchersAt) > VOUCHERS_FRESH_MS) throw new Fail(409, "Tally was last checked more than 30 minutes ago. Press Test connection, then approve.");
    const ctx = await context(l, me.email), out: { id: string; ok: boolean; message: string; job?: string }[] = [];
    for (const it of items) {
      const id = String(it.id || ""); if (!DOC.test(id)) { out.push({ id, ok: false, message: "Bad invoice number." }); continue; }
      const inv = await fetchOne(id); if (!inv) { out.push({ id, ok: false, message: "PACT has not sent this invoice." }); continue; }
      const e = evaluate(inv, ctx);                                     // read again and checked again now, not what the page had
      if (e.status !== "ready" || !e.voucher) { out.push({ id, ok: false, message: e.inTally ? "Already in Tally." : e.issues[0]?.message || "Not ready." }); continue; }
      if (e.fingerprint !== it.fingerprint) { out.push({ id, ok: false, message: "It changed since you opened it. Review it again." }); continue; }
      const r = await rpc("pact_tally_approve", { p: { source_company: inv.company, branch: inv.branch, financial_year: inv.financialYear, register: inv.register, document_id: inv.documentId, dest_company_guid: d.guid, dest_company: d.name, invoice_date: inv.date, party: e.voucher.party, total: e.total, fingerprint: e.fingerprint, voucher: e.voucher, actor: me.email } });
      out.push({ id, ok: r.ok, message: r.ok ? "Approved." : r.job?.status === "verified" ? "Already in Tally." : "It is already on its way to Tally.", job: r.job?.id });
    }
    return json({ ok: true, results: out });
  }
  if (a === "submit" || a === "reconcile") {
    if (!UUID.test(String(b.job || ""))) throw new Fail(400, "One invoice at a time.");
    const j = (await db<any[]>(`pact_tally_jobs?id=eq.${b.job}&select=*`))[0]; if (!j) throw new Fail(404, "Not found.");
    const d = destOf(l); if (!d) throw new Fail(409, l.status === "connected" ? l.tally?.message || "Tally is not ready." : `${l.message} ${l.next || ""}`.trim());
    if (d.guid !== j.dest_company_guid) throw new Fail(409, "This was approved for another Tally company.");
    if (a === "reconcile") { const r = await rpc("pact_tally_reconcile", { p_job: j.id, p_actor: me.email, p_params: {} }); return json({ ok: true, already: !r.ok }); }
    const stop = writeStop(l); if (stop) throw new Fail(409, stop);
    if (b.company !== d.name) throw new Fail(400, "Confirm the destination company first.");
    if (j.status !== "approved") throw new Fail(409, j.status === "verified" ? "Already in Tally." : ["queued", "posting"].includes(j.status) ? "It is already on its way to Tally." : ["unknown", "review"].includes(j.status) ? "The last result is not clear. Check it in Tally first." : "Approve it again first.");
    const inv = await fetchOne(j.document_id), ctx = await context(l, j.approved_by), e = inv && evaluate(inv, ctx);
    if (!e || e.status !== "ready" || e.fingerprint !== j.fingerprint) {
      await db(`pact_tally_jobs?id=eq.${j.id}&status=eq.approved`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ status: "changed", error: "Changed after approval. Review it again.", updated_at: new Date().toISOString() }) });
      await audit(me.email, "approval ended", { document_id: j.document_id, dest_company: j.dest_company, job_id: j.id, status: "changed", error: e?.issues[0]?.message || "Changed after approval." });
      throw new Fail(409, "The invoice or its links changed after approval. Review it again.");
    }
    const r = await rpc("pact_tally_submit", { p_job: j.id, p_actor: me.email, p_fingerprint: j.fingerprint, p_params: {} });
    return json({ ok: r.ok, status: r.job?.status, error: r.ok ? undefined : "It is already on its way to Tally." }, r.ok ? 200 : 409);
  }
  throw new Fail(404, "Unknown action.");
});
