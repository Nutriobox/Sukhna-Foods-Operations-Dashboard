import core from "../../../../../connector/pact-tally/core.js";
import { audit, context, db, destOf, evaluate, Fail, feedPing, feedReady, fetchInvoices, fetchOne, fetchPast, fetchSamples, jobs, json, lastDest, link, postedList, rpc, sameOrigin, settings, shown, submitJob, who, writeMode, writeStop } from "@/lib/pactTally/server";
import { itemKey, partyKey, readWindow, ROLES } from "@/lib/pactTally/validate";
/**
 * /api/pact-tally/<action> : the PACT to Tally page. Every action checks the person again on the server.
 *   GET  status | invoices?from&to | invoice?id | history?id            open
 *   POST refresh {from,to}                                              ask the connector to read Tally again (reads only)
 *   POST setting {key,value} | approve {items} | submit {job} | reconcile {job}     approvers only, signed in
 * Nothing here writes to PACT. `submit` reaches only the one company set in pact_tally_config, and only for approved invoices.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const DAY = /^\d{4}-\d{2}-\d{2}$/, DOC = /^[A-Za-z0-9][A-Za-z0-9\/_\-. ]{0,59}$/, UUID = /^[0-9a-f-]{36}$/;
const MAX_DAYS = 190, LONG = "Choose 6 months or less.";
const VOUCHERS_FRESH_MS = 30 * 60_000;
const shift = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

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
      writeMode: writeMode(l), writeStop: writeStop(l) });
  }
  if (a === "invoices") {
    const from = q.get("from") || "", to = q.get("to") || "", reg = q.get("register") || "sales";
    if (!DAY.test(from) || !DAY.test(to) || from > to) throw new Fail(400, "Choose a correct From and To date.");
    if (reg !== "sales" && reg !== "demo") throw new Fail(400, "Only the Factory Sales Invoice register is available.");
    if (Date.parse(to) - Date.parse(from) > MAX_DAYS * 86400000) throw new Fail(400, LONG);
    const l = await link(), [list, ctx, old] = await Promise.all([reg === "demo" ? fetchSamples(from, to) : fetchInvoices(from, to), context(l), reg === "demo" ? [] : fetchPast(from, to)]), js = await jobs(l, list.map((x) => x.documentId));
    const has = new Set(list.map((x) => x.documentId)), past = old.filter((x) => !has.has(x.id));
    const rows: any[] = list.map((i) => shown(i, evaluate(i, ctx), js.get(i.documentId), !!ctx.dest, ctx.settings));
    for (const x of past) rows.push({ id: x.id, date: x.date, party: { name: x.party }, status: "past", total: null, lines: x.products, sourceLines: x.sourceLines, items: x.items.slice(0, 3), more: x.items.slice(3).map((i) => i.name).join(" "), issues: [], note: "", mapping: null, job: null, tally: null, short: x.got !== x.sourceLines });
    rows.sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id, undefined, { numeric: true }));   // newest first
    // reconcile with PACT's own posted list, for the days that list covers
    const P = reg === "demo" ? null : ctx.posted, istDay = (t: string) => new Date(Date.parse(t) + 5.5 * 3600000).toISOString().slice(0, 10),
      full = P && P.syncedAt && P.to >= istDay(P.syncedAt) ? shift(istDay(P.syncedAt), -1) : P?.to || to,   // on the day of the sync invoices still grow
      end = P && full < to ? full : to, covered = P ? list.filter((x) => x.date <= end) : [];
    const theirs = P ? [...P.docs].filter(([, d]) => d.date >= from && d.date <= end) : [], ours = new Set([...has, ...past.map((x) => x.id)]), older = past.filter((x) => x.date <= end);
    return json({ ok: true, rows, reconcile: P ? { upTo: end, invoices: covered.length + older.length, pactInvoices: theirs.length, lines: covered.reduce((s, x) => s + x.sourceLines, 0) + older.reduce((s, x) => s + x.got, 0), pactLines: theirs.reduce((s, [, d]) => s + (d.items || 0), 0), missing: theirs.filter(([id]) => !ours.has(id)).map(([id]) => id).slice(0, 50), syncedAt: P.syncedAt } : null, total: list.reduce((s, x) => s + x.total, 0) });
  }
  if (a === "invoice") {
    const id = q.get("id") || ""; if (!DOC.test(id)) throw new Fail(400, "Bad invoice number.");
    const l = await link(), inv = await fetchOne(id);
    if (!inv) { const p = (await fetchPast("2000-01-01", "2999-12-31", id))[0]; if (p) return json({ ok: true, past: p }); }
    if (!inv) throw new Fail(404, "PACT has not sent this invoice.");
    const ctx = await context(l, me.email), e = evaluate(inv, ctx), j = (await jobs(l, [id])).get(id), S = ctx.settings;
    const bad = e.voucher ? core.voucherProblems(e.voucher) : ["-"];
    return json({ ok: true, row: shown(inv, e, j, !!ctx.dest, S), invoice: { ...inv, partyKey: partyKey(inv), lines: inv.lines.map((x) => ({ ...x, key: itemKey(x), link: S[itemKey(x)] || null })) }, notes: e.notes, supply: e.supply, roundOff: e.roundOff, voucher: e.voucher, xml: bad.length ? null : core.voucherXml(e.voucher), dest: destOf(l) || lastDest(l), writeStop: writeStop(l) });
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
    if (!DAY.test(b.from) || !DAY.test(b.to) || b.from > b.to || Date.parse(b.to) - Date.parse(b.from) > MAX_DAYS * 86400000) throw new Fail(400, "Choose a correct From and To date, 6 months or less.");
    const busy = await db<any[]>(`pact_tally_commands?select=op,params&status=in.(queued,running)&op=in.(masters,vouchers,reference)&created_at=gte.${new Date(Date.now() - 120000).toISOString()}&order=created_at.desc&limit=20`);
    const next = busy.find((x) => x.op === "vouchers")?.params, had = next || (l.vouchers?.companyGuid === lastDest(l)?.guid ? l.vouchers : null);
    const want = { from: shift(b.from, -15), to: shift(b.to, 15) };
    if (busy.length && next && next.from <= b.from && next.to >= b.to) return json({ ok: true, already: true });   // someone's reading already covers these dates
    const S = await settings(lastDest(l)?.guid), rows: { op: string; params: object; asked_by: string }[] = [{ op: "vouchers", params: readWindow(want, had), asked_by: me.email }];
    if (b.masters !== false && !busy.length) rows.push({ op: "masters", params: {}, asked_by: me.email }, { op: "reference", params: { voucherType: S["choice:voucher_type"]?.value || "Sales" }, asked_by: me.email });
    await db("pact_tally_commands", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(rows) });
    return json({ ok: true });
  }
  if (!me.canApprove && !me.signedIn) throw new Fail(401, "Sign in to approve or post.");
  if (!me.canApprove) throw new Fail(403, "You can view this page. Approving and changing links needs an admin.");
  if (a === "setting") {
    const d = destOf(l); if (!d) throw new Fail(409, "Connect Tally first: links are saved for the open company.");
    const M = l.masters?.companyGuid === d.guid ? l.masters : null; if (!M) throw new Fail(409, "Read Tally's ledgers and items first (Test connection).");
    const key = String(b.key || ""), v = b.value || {}, name = String(v.tally || ""); let value: any;
    if (/^party:.{1,200}$/.test(key) || (key.startsWith("role:") && ROLES[key.slice(5)])) { if (!M.ledgers.some((x: any) => x.name === name)) throw new Fail(400, "Choose a ledger that exists in Tally."); value = { tally: name }; }
    else if (/^item:.{1,200}$/.test(key)) {
      const f = Number(v.factor); if (!M.items.some((x: any) => x.name === name)) throw new Fail(400, "Choose an item that exists in Tally.");
      if (!(f > 0) || f > 1e6 || !["pack", "base"].includes(v.basis)) throw new Fail(400, "Write how much one PACT unit is in the Tally unit.");
      const unit = String(v.pactUnit || "").slice(0, 40), same = unit.trim().toLowerCase() === String(M.items.find((x: any) => x.name === name).unit).trim().toLowerCase();
      if (same && (f !== 1 || v.basis !== "pack")) throw new Fail(400, `PACT and Tally both use ${unit}, so 1 ${unit} must stay 1 ${unit}.`);
      if (!same && v.verified !== true) throw new Fail(400, "The units are different. Confirm that you have checked the conversion.");
      value = { tally: name, factor: f, basis: v.basis, pactUnit: unit, verified: same ? "same unit" : me.email };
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
    const d = destOf(l); if (!d) throw new Fail(409, l.status === "connected" ? l.tally?.message || "Tally is not ready." : `${l.message} ${l.next || ""}`.trim());
    if (a === "reconcile") { const r = await rpc("pact_tally_reconcile", { p_job: b.job, p_actor: me.email, p_params: {} }); return json({ ok: true, already: !r.ok }); }
    if (b.company !== d.name) throw new Fail(400, "Confirm the destination company first.");
    return json({ ok: true, status: await submitJob(b.job, me.email, l) });
  }
  throw new Fail(404, "Unknown action.");
});
