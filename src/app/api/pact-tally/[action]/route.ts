import core from "../../../../../connector/pact-tally/core.js";
import { audit, context, db, destOf, evaluate, Fail, feedPing, feedReady, feedDocs, fetchDoc, fetchInvoices, fetchInward, fetchOne, fetchOutward, fetchPast, fetchSamples, jobs, json, lastDest, lastPull, lastReceived, link, postedList, pull, pullState, rpc, sameOrigin, settings, shown, submitJob, who, writeMode, writeStop, type Doc } from "@/lib/pactTally/server";
import { compare, isReg, REGISTERS, regOf, type Reg } from "@/lib/pactTally/registers";
import { itemKey, partyKey, readWindow, ROLES } from "@/lib/pactTally/validate";
/**
 * /api/pact-tally/<action> : the PACT to Tally page. Every action checks the person again on the server.
 *   GET  status | invoices?from&to | invoice?id | history?id            open
 *   GET  pull?register   POST pull {register}                           ask PACT's reader for a fresh list / how far it is (PACT is only read)
 *   POST refresh {from,to}                                              ask the connector to read Tally again (reads only)
 *   POST setting {key,value} | approve {items} | submit {job} | reconcile {job}     approvers only, signed in
 * Registers other than sales are view only: approve and submit look only at sales invoices, so nothing else can reach Tally.
 * Nothing here writes to PACT. `submit` reaches only the one company set in pact_tally_config, and only for approved invoices.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const DAY = /^\d{4}-\d{2}-\d{2}$/, DOC = /^[A-Za-z0-9][A-Za-z0-9\/_\-. ]{0,59}$/, UUID = /^[0-9a-f-]{36}$/;
const MAX_DAYS = 190, LONG = "Choose 6 months or less.";
const VOUCHERS_FRESH_MS = 30 * 60_000;
const shift = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

const total = (x: Doc) => x.inv.total;
const viewRow = (x: Doc, o: object = {}) => ({ id: x.inv.documentId, type: REGISTERS[x.reg].one, date: x.inv.date, party: x.inv.party, status: "view", total: total(x), lines: x.inv.lines.length, sourceLines: x.inv.sourceLines, items: x.inv.lines.slice(0, 3).map((l) => ({ name: l.name, qty: l.qty, unit: l.unit })), more: x.inv.lines.slice(3).map((l) => l.name).join(" "), billNo: x.billNo, issues: [], note: "", mapping: null, job: null, tally: null, ...o });
const newestFirst = (rows: any[]) => rows.sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id, undefined, { numeric: true }));
type Source = { text: string; at: string | null; how: "live" | "list" | "feed" | "none"; warn?: boolean };
/** Stock Inward, Stock Outward and the types PACT does not send. */
async function otherRegister(reg: Reg, from: string, to: string) {
  const def = REGISTERS[reg], now = new Date().toISOString();
  if (reg === "inward") {
    const r = await fetchInward(from, to), rows: any[] = r.rows.map((x) => viewRow(x.doc, { date: x.date, ...(x.gone ? { status: "gone", note: "Not in PACT's live list for these dates now: deleted, cancelled or moved to another date." } : {}) }));
    for (const b of r.bare) rows.push({ id: b.live.id, type: def.one, date: b.live.date, party: { name: b.party, code: "", gstin: b.live.gstin }, status: "view", total: null, lines: 0, sourceLines: 0, items: [], more: "", billNo: b.live.billNo, bare: true, issues: [], note: "PACT has this voucher, but has not sent its items.", mapping: null, job: null, tally: null });
    const sources: Source[] = [r.live !== null ? { how: "live", at: now, text: `Read live from PACT: it has ${r.live.toLocaleString("en-IN")} voucher(s) for these dates. ${(r.live - r.bare.length).toLocaleString("en-IN")} have their items here.` } : { how: "feed", at: r.last, warn: true, text: "PACT's live list did not answer, so these are the stored copies and may not be the latest. Press Fetch again." }];
    return { rows: newestFirst(rows), sources };
  }
  if (reg === "outward") {
    const [r, read] = await Promise.all([fetchOutward(from, to), lastPull("outward")]), row = (x: any, o: object) => ({ type: def.one, party: { name: x.party, code: "", gstin: "" }, status: "view", total: null, issues: [], note: "", mapping: null, job: null, tally: null, id: x.id, date: x.date, items: x.items.slice(0, 3), more: x.items.slice(3).map((i: any) => i.name).join(" "), ...o });
    const rows = [...r.rep.docs.map((x) => row(x, { lines: x.products, sourceLines: x.lines })), ...r.newer.map((x) => row(x, { lines: x.items.length, sourceLines: null, cut: x.items.length > 3 }))];
    const sources: Source[] = [{ how: "list", at: read || r.rep.last, text: `PACT's outward report. PACT has no live API for it, so Fetch reads the report again (about 1 minute).${r.rep.first && from < r.rep.first ? ` It is kept here from ${r.rep.first.split("-").reverse().join("-")}, so older vouchers are missing.` : ""}`, warn: !!r.rep.first && from < r.rep.first }, { how: "feed", at: r.last, text: "Last voucher sent by PACT." }];
    return { rows: newestFirst(rows), sources };
  }
  const docs = def.events.length ? await feedDocs(reg, from, to) : [], last = def.events.length ? await lastReceived(reg) : null;
  return { rows: newestFirst(docs.map((x) => viewRow(x, x.inv.authentic ? {} : { note: "PACT sent this with its old key, so it is not a verified copy." }))), sources: [last ? { how: "feed", at: last, text: `PACT sends ${def.label.toLowerCase()} when they are saved. It has no live list to compare with.` } : { how: "none", at: null, warn: true, text: def.none || "PACT has not sent any." }] as Source[] };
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
      writeMode: writeMode(l), writeStop: writeStop(l) });
  }
  if (a === "invoices") {
    const from = q.get("from") || "", to = q.get("to") || "", reg = q.get("register") || "sales";
    if (!DAY.test(from) || !DAY.test(to) || from > to) throw new Fail(400, "Choose a correct From and To date.");
    if (!isReg(reg)) throw new Fail(400, "Choose an invoice type from the list.");
    if (Date.parse(to) - Date.parse(from) > MAX_DAYS * 86400000) throw new Fail(400, LONG);
    if (!["all", "sales", "demo"].includes(reg)) return json({ ok: true, register: reg, ...(await otherRegister(reg, from, to)), reconcile: null, total: 0 });
    const l = await link(), [list, ctx, old, extra] = await Promise.all([reg === "demo" ? fetchSamples(from, to) : fetchInvoices(from, to), context(l), reg === "demo" ? [] : fetchPast(from, to),
      reg === "all" ? Promise.all((["sales_return", "purchase_return"] as Reg[]).map((x) => otherRegister(x, from, to))) : []]), js = await jobs(l, list.map((x) => x.documentId));
    const has = new Set(list.map((x) => x.documentId)), past = old.filter((x) => !has.has(x.id)), type = REGISTERS[reg === "demo" ? "demo" : "sales"].one;
    const rows: any[] = list.map((i) => ({ type, ...shown(i, evaluate(i, ctx), js.get(i.documentId), !!ctx.dest, ctx.settings) }));
    for (const x of past) rows.push({ id: x.id, type, date: x.date, party: { name: x.party }, status: "past", total: null, lines: x.products, sourceLines: x.sourceLines, items: x.items.slice(0, 3), more: x.items.slice(3).map((i) => i.name).join(" "), issues: [], note: "", mapping: null, job: null, tally: null, short: x.got !== x.sourceLines });
    for (const x of extra) rows.push(...x.rows);
    newestFirst(rows);
    // reconcile with PACT's own posted list, for the days that list covers
    const P = reg === "demo" ? null : ctx.posted, istDay = (t: string) => new Date(Date.parse(t) + 5.5 * 3600000).toISOString().slice(0, 10),
      full = P && P.syncedAt && P.to >= istDay(P.syncedAt) ? shift(istDay(P.syncedAt), -1) : P?.to || to,   // on the day of the sync invoices still grow
      end = P && full < to ? full : to, mine = [...list.filter((x) => x.date <= end).map((x) => ({ id: x.documentId, lines: x.sourceLines, receivedAt: x.receivedAt })), ...past.filter((x) => x.date <= end).map((x) => ({ id: x.id, lines: x.got, receivedAt: "" }))];
    const theirs = P ? [...P.docs].filter(([, d]) => d.date >= from && d.date <= end) : [];
    const last = reg === "demo" ? null : (await feedPing().catch(() => ({ last: null }))).last;
    const sources: Source[] = reg === "demo" ? [] : [{ how: "feed", at: last, text: "Sales: PACT sends each invoice when it is saved. Last one received." }, { how: "list", at: P?.syncedAt || null, warn: !P, text: "Sales: PACT's own posted list. PACT has no live API for sales, so Fetch reads this list again (about 1 minute)." }];
    if (reg === "all") sources.push({ how: "none", at: null, text: "Not sent by PACT: " + (["purchase", "sales_return", "credit_note", "debit_note"] as Reg[]).filter((x) => x !== "sales_return" || !extra[0]?.rows.length).map((x) => REGISTERS[x].label).join(", ") + ". Stock Inward and Stock Outward are separate registers, because they are not invoices." });
    return json({ ok: true, register: reg, rows, sources, reconcile: P ? { upTo: end, syncedAt: P.syncedAt, ...compare(mine, theirs, P.syncedAt) } : null, total: list.reduce((s, x) => s + x.total, 0) });
  }
  if (a === "pull") return json({ ok: true, job: await pullState(q.get("register") === "all" ? "sales" : q.get("register") || "") });
  if (a === "invoice") {
    const id = q.get("id") || ""; if (!DOC.test(id)) throw new Fail(400, "Bad invoice number.");
    const other = regOf(id);
    if (other) { const x = await fetchDoc(other, id); if (!x) throw new Fail(404, "PACT has not sent the items of this voucher."); return json({ ok: true, view: { type: REGISTERS[other].one, stock: REGISTERS[other].group === "stock", billNo: x.billNo, billDate: x.billDate, ref: x.ref === "no-price" ? "" : x.ref, noPrice: x.ref === "no-price", invoice: x.inv } }); }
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
  const me = await who(req), b = (await req.json().catch(() => null)) || {};
  if (a === "pull") return json({ ok: true, job: await pull(b.register === "all" ? "sales" : String(b.register || "")) });   // reads PACT only
  const l = await link();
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
