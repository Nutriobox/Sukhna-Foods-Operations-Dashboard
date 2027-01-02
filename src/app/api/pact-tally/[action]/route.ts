import core from "../../../../../connector/pact-tally/core.js";
import { CHECKS, next, OLD_WHY, outOld } from "@/lib/pactTally/auto";
import { audit, autoRow, booksHave, comparison, context, db, destOf, evaluate, Fail, feedPing, feedReady, ledgerFor, ledgerView, saveLink, fetchDoc, fetchOne, fetchPast, jobs, json, lastDest, lastReceived, mark, link, matcherOf, postedList, pub, pull, pullState, records, rpc, sameOrigin, settings, shown, submitJob, who, writeMode, writeStop, hsnOf, invoiceFoot, outletReq, saleOrderOf } from "@/lib/pactTally/server";
import { manualHistory, manualPush, manualView } from "@/lib/pactTally/server";
import { toImported } from "@/lib/pactTally/imports";
import { listDocs } from "@/lib/pactTally/list";
import { isReg, months, REGISTERS, regOf } from "@/lib/pactTally/registers";
import { itemKey, partyKey, readWindow, ROLES } from "@/lib/pactTally/validate";
/**
 * /api/pact-tally/<action> : the PACT to Tally page. Every action checks the person again on the server.
 *   GET  status | invoices?from&to | invoice?id | history?id            open
 *   GET  manual?id | manual-history?id   POST manual-check | manual-push {id, form, hash, reason, company}     Edit & Approve, approvers only
 *   GET  pull?register   POST pull {register}                           ask PACT's reader for a fresh list / how far it is (PACT is only read)
 *   POST imports {from,to}   GET imports?id                              read the vouchers the PACT import made in Tally (looks only)
 *   POST refresh {from,to}                                              ask the connector to read Tally again (reads only)
 *   POST setting {key,value} | approve {items} | submit {job} | reconcile {job}     approvers only, signed in
 * Registers other than sales are view only: approve and submit look only at sales invoices, so nothing else can reach Tally.
 * Nothing here writes to PACT. `submit` reaches only the one company set in pact_tally_config, and only for approved invoices.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
/** Books other than the TEST company (the demo copy holds real accounts) are shown only to people who are signed in. */
const mayLook = (me: { signedIn: boolean }, name?: string | null) => me.signedIn || !name || /\btest\b/i.test(name);
const LOCKED = "Sign in to see the vouchers and ledgers of this Tally company.";
const DAY = /^\d{4}-\d{2}-\d{2}$/, DOC = /^[A-Za-z0-9][A-Za-z0-9\/_\-. ]{0,59}$/, UUID = /^[0-9a-f-]{36}$/;
const YEAR_DAYS = 366, MAX_DAYS = 190, LONG = "Choose 6 months or less.";
const VOUCHERS_FRESH_MS = 30 * 60_000;
const SALES_AUTO = "Edit & Approve is only for Stock Outward. A Sales Invoice goes to Tally by itself.";
const shift = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

const checksOf = (e: ReturnType<typeof evaluate>) => CHECKS.map(([t, codes]) => { const bad = e.issues.filter((x) => codes.includes(x.code)).map((x) => x.message); return { t, ok: e.status === "in_tally" || !bad.length, why: bad }; });

const wrap = (fn: (req: Request, a: string) => Promise<Response>) => async (req: Request, c: { params: { action: string } }) => {
  try { return await fn(req, c.params.action); }
  catch (e) { if (!(e instanceof Fail)) console.error("pact-tally", c.params.action, e instanceof Error ? e.message : e); return json({ ok: false, error: e instanceof Fail ? e.message : "Something went wrong on the server. Nothing was sent to Tally." }, e instanceof Fail ? e.status : 500); }
};

export const GET = wrap(async (req, a) => {
  const me = await who(req), q = new URL(req.url).searchParams;
  if (a === "status") {
    const [pact, l] = await Promise.all([feedReady() ? Promise.all([feedPing(), lastReceived("outward")]).then(([r, lastOut]) => ({ status: "connected", message: "Connected", last: r.last, lastOut })).catch((e) => ({ status: "offline", message: e.message, last: null, lastOut: null })) : { status: "not_configured", message: "PACT feed is not configured.", last: null, lastOut: null }, link()]);
    const d = lastDest(l), posted = await postedList(), look = mayLook(me, d?.name);
    const open = l.tables ? await db<any[]>("pact_tally_commands?select=op,status,result,created_at&op=neq.imports&order=created_at.desc&limit=12") : [];
    const ref = open.find((x) => x.op === "reference" && x.status === "done" && x.result?.companyGuid === d?.guid);
    const lastRead = open.find((x) => x.op === "vouchers" && !["queued", "running"].includes(x.status));
    return json({ ok: true, me, now: new Date().toISOString(), mark: await mark(d?.guid), pact: { ...pact, postedTo: posted?.to || null, postedSyncedAt: posted?.syncedAt || null },
      connector: { status: l.status, message: l.message, next: l.next || null, seenAt: l.seenAt, version: l.tally?.version || null, otherImporter: !!l.tally?.otherImporter },
      tally: l.status !== "connected" ? { status: l.status === "offline" ? "offline" : "not_configured", message: "Not known while the connector is not connected.", company: null, checkedAt: l.seenAt }
        : { status: l.tally.ok ? "connected" : l.tally.code === "not_configured" ? "not_configured" : "offline", message: l.tally.message, company: l.tally.company, checkedAt: l.seenAt },
      locked: !look && !!l.masters && l.masters.companyGuid === d?.guid,
      masters: look && l.masters && l.masters.companyGuid === d?.guid ? { at: l.mastersAt, ledgers: l.masters.ledgers, items: l.masters.items, voucherTypes: l.masters.voucherTypes } : null,
      vouchersAt: l.vouchersAt, settings: look ? await settings(d?.guid) : {}, roles: ROLES, reference: (look && ref?.result?.reference) || null, reading: open.some((x) => ["queued", "running"].includes(x.status) && Date.now() - Date.parse(x.created_at) < 300000), readError: (lastRead?.result?.error && lastRead.result.message) || null,
      writeMode: writeMode(l), writeStop: writeStop(l), auto: pub(await autoRow()) });
  }
  if (a === "invoices") {
    const from = q.get("from") || "", to = q.get("to") || "", reg = q.get("register") || "sales";
    if (!DAY.test(from) || !DAY.test(to) || from > to) throw new Fail(400, "Choose a correct From and To date.");
    if (!isReg(reg)) throw new Fail(400, "Choose an invoice type from the list.");
    if (Date.parse(to) - Date.parse(from) > MAX_DAYS * 86400000) throw new Fail(400, LONG);
    return json({ ok: true, ...(await listDocs(reg, from, to, await link())) });
  }
  if (a === "records") {
    const from = q.get("from") || "", to = q.get("to") || "", reg = q.get("register") || "sales";
    if (!DAY.test(from) || !DAY.test(to) || from > to) throw new Fail(400, "Choose a correct From and To date."); if (Date.parse(to) - Date.parse(from) > YEAR_DAYS * 86400000) throw new Fail(400, "Choose 1 year or less.");
    if (reg !== "sales" && reg !== "outward") throw new Fail(400, "Choose Sales Invoice or Stock Outward.");
    const l = await link(), d = await records(reg, from, to, l); if (!me.signedIn) for (const r of d.rows) if (r.manual) r.manual = { ...r.manual, by: "", reason: "" };
    return json({ ok: true, ...d, ledgers: mayLook(me, l.cfg?.company_name) ? d.ledgers : null });
  }
  if (a === "manual" || a === "manual-history") {                     // Edit & Approve: the window, and what was approved before
    const id = q.get("id") || ""; if (!DOC.test(id) || !/^SOT-/.test(id)) throw new Fail(400, SALES_AUTO); if (!me.signedIn) throw new Fail(401, "Sign in first.");
    const l = await link(); if (a === "manual-history") return json({ ok: true, rows: await manualHistory(id, l) });
    if (!me.canApprove) throw new Fail(403, "Only an approver can edit and approve. Ask an admin."); return json({ ok: true, me, ...(await manualView(id, l, me.email)) });
  }
  if (a === "daily") {                                                 // the daily runs and their reports
    const l = await link(); if (!mayLook(me, l.cfg?.company_name)) throw new Fail(403, LOCKED); const id = q.get("id") || "", list = await db<any[]>("pact_tally_daily?select=id,day,kind,status,started_at,finished_at&order=started_at.desc&limit=30"), pick = UUID.test(id) ? id : list[0]?.id;
    return json({ ok: true, now: new Date().toISOString(), company: l.cfg?.company_name, list, run: pick ? (await db<any[]>(`pact_tally_daily?id=eq.${pick}&select=id,day,kind,status,steps,report,browser,started_at,finished_at`))[0] || null : null, watch: { at: (await db<any[]>("pact_tally_feed?id=eq.watch&select=at"))[0]?.at || null, last: await db<any[]>("pact_tally_watch?select=at,item,ok,message&order=id.desc&limit=10") } });
  }
  if (a === "ledgers") { const l = await link(); if (!mayLook(me, l.cfg?.company_name)) throw new Fail(403, LOCKED); return json({ ok: true, now: new Date().toISOString(), me, ...(await ledgerView(l)) }); }
  if (a === "pull") return json({ ok: true, job: await pullState(q.get("register") === "all" ? "sales" : q.get("register") || "") });
  if (a === "imports") {
    const id = q.get("id") || ""; if (!UUID.test(id)) throw new Fail(400, "Bad request.");
    const c = (await db<any[]>(`pact_tally_commands?select=status,result,finished_at&op=eq.imports&id=eq.${id}`))[0]; if (!c) throw new Fail(404, "Not found.");
    if (["queued", "running"].includes(c.status)) return json({ ok: true, done: false });
    const l = await link(), r = c.result;
    if (c.status !== "done" || !Array.isArray(r?.imports)) throw new Fail(409, /does not know/.test(r?.message || "") ? "The connector on the Tally PC is an older version. Restart it with start-connector.bat." : r?.message || "The connector did not answer in time. Try again.");
    if (!l.cfg?.company_guid || r.companyGuid !== l.cfg.company_guid) throw new Fail(409, "Another Tally company answered, so nothing is shown.");
    if (!mayLook(me, l.cfg.company_name)) throw new Fail(403, LOCKED);
    const js = await jobs(l, r.imports.map((x: any) => x.udfDoc || x.tagDoc));
    return json({ ok: true, done: true, at: c.finished_at, company: l.cfg.company_name, rows: toImported(r.imports, js) });
  }
  if (a === "invoice") {
    const id = q.get("id") || ""; if (!DOC.test(id)) throw new Fail(400, "Bad invoice number.");
    const other = regOf(id);
    if (other) { const x = await fetchDoc(other, id); if (!x) throw new Fail(404, "PACT has not sent the items of this voucher."); const lk = await link(), map = mayLook(me, lk.cfg?.company_name) ? await ledgerFor(lk.cfg?.company_guid || undefined, x.inv.party) : null;
      const cur = other === "outward" ? await fetchOne(id) : null; let state: Record<string, unknown> = { green: false, why: [] };
      if (other === "outward") {
        const au = await autoRow(); if (!cur) state.why = [x.inv.date < au.since ? outOld(au.since) : "PACT's newest message about it is still being read. It is checked again in a minute, while the Tally PC is on."];
        else { const ctx = await context(lk, me.email, { from: cur.date, to: cur.date }), e = evaluate(cur, ctx), j = (await jobs(lk, [id])).get(id), n = next(cur, e, j, au, null, writeStop(lk));
          state = { green: n.green, why: n.why, checks: checksOf(e), log: cur.log, voucherNo: j?.tally_voucher_no || e.inTally?.number || null, voucherType: e.proposal?.voucherType || "", posted: j ? { status: j.status, by: j.approved_by, at: j.updated_at, company: j.dest_company, tries: j.attempts } : null }; }
      }
      return json({ ok: true, ...state, ledger: map, paper: other === "outward" ? { issue: "", narration: "", omr: "", only: false, items: null, ...(await outletReq(id)), hsn: await hsnOf((cur || x.inv).lines) } : null, view: { reg: other, type: REGISTERS[other].one, stock: REGISTERS[other].group === "stock", billNo: x.billNo, billDate: x.billDate, ref: x.ref === "no-price" ? "" : x.ref, noPrice: x.ref === "no-price", invoice: cur || x.inv } }); }
    const l = await link(), inv = await fetchOne(id);
    if (!inv) { const p = (await fetchPast("2000-01-01", "2999-12-31", id))[0]; if (p) { const l2 = l, bk = (await context(l2, "", { from: p.date, to: p.date })).book?.get(id)?.in; return json({ ok: true, green: !!bk, why: bk ? [] : [OLD_WHY], voucherNo: bk?.number || null, paper: { foot: await invoiceFoot() }, past: p }); } }
    if (!inv) throw new Fail(404, "PACT has not sent this invoice.");
    const ctx = await context(l, me.email, { from: inv.date, to: inv.date }), e = evaluate(inv, ctx), j = (await jobs(l, [id])).get(id), S = e.S, m = matcherOf(ctx.masters);
    const bad = e.voucher ? core.voucherProblems(e.voucher) : ["-"];
    const au = await autoRow(), n = next(inv, e, j, au, ctx.posted, writeStop(l)), led = ctx.masters?.ledgers.find((x) => x.name === S[partyKey(inv)]?.tally), roleOf = (r: string) => String(S["role:" + r]?.tally || "");
    const checks = checksOf(e);
    return json({ ok: true, green: n.green, why: n.why, checks, log: inv.log || null, auto: pub(au), voucherNo: j?.status === "verified" ? j.tally_voucher_no : e.inTally?.number || null, voucherType: e.inTally?.type || S["choice:voucher_type"]?.value || "", posted: j ? { status: j.status, by: j.approved_by, at: j.updated_at, company: j.dest_company, tries: j.attempts } : null,
      buyer: led && mayLook(me, lastDest(l)?.name) ? { addr: led.addr || [], pin: led.pin || "", state: led.state || "", terms: led.terms || "" } : null, taxNames: { cgst: roleOf("cgst"), sgst: roleOf("sgst"), igst: roleOf("igst"), round: roleOf("round_off") },
      paper: { so: await saleOrderOf(inv), foot: await invoiceFoot() }, row: shown(inv, e, j, !!ctx.dest), partyLink: S[partyKey(inv)] || null, partyHint: S[partyKey(inv)] ? null : m?.party(inv.party) || null, invoice: { ...inv, partyKey: partyKey(inv), lines: inv.lines.map((x) => ({ ...x, key: itemKey(x), link: S[itemKey(x)] || null, hint: S[itemKey(x)] ? null : m?.item(x) || null })) }, notes: e.notes, supply: e.supply, roundOff: e.roundOff, voucher: e.voucher, xml: bad.length ? null : core.voucherXml(e.voucher), dest: destOf(l) || lastDest(l), writeStop: writeStop(l) });
  }
  if (a === "compare" || a === "books") {
    const l = await link(); if (!mayLook(me, l.cfg?.company_name) || !mayLook(me, lastDest(l)?.name)) throw new Fail(403, LOCKED);
    if (a === "books") { const c = (await db<any[]>("pact_tally_commands?select=status,result,created_at&op=eq.books&order=created_at.desc&limit=1"))[0]; return json({ ok: true, done: !c || !["queued", "running"].includes(c.status) || Date.now() - Date.parse(c.created_at) > 900000, error: c && !["queued", "running", "done"].includes(c.status) ? c.result?.message || "Tally did not finish the reading." : c?.result?.error ? c.result.message : null }); }
    const from = q.get("from") || "", to = q.get("to") || ""; if (!DAY.test(from) || !DAY.test(to) || from > to || Date.parse(to) - Date.parse(from) > MAX_DAYS * 86400000) throw new Fail(400, LONG);
    return json({ ok: true, ...(await comparison(l, from, to)) });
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
  if (a === "imports") {
    if (!mayLook(me, l.cfg?.company_name)) throw new Fail(403, LOCKED);
    if (l.status !== "connected") throw new Fail(409, `${l.message} ${l.next || ""}`.trim());
    if (!l.tally?.ok) throw new Fail(409, l.tally?.message || "Tally is not ready.");
    if (!DAY.test(b.from) || !DAY.test(b.to) || b.from > b.to || Date.parse(b.to) - Date.parse(b.from) > 220 * 86400000) throw new Fail(400, "Choose a correct From and To date, about 7 months or less.");
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const same = (await db<any[]>(`pact_tally_commands?select=id,params&op=eq.imports&status=in.(queued,running)&created_at=gte.${ago(60000)}&limit=10`)).find((x) => x.params?.from === b.from && x.params?.to === b.to);
    if (same) return json({ ok: true, id: same.id });
    const id = crypto.randomUUID();
    await db("pact_tally_commands", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id, op: "imports", params: { from: b.from, to: b.to }, asked_by: me.email }) });
    await db(`pact_tally_commands?op=eq.imports&status=eq.done&result=not.is.null&created_at=lt.${ago(3600000)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ result: null }) });   // old readings are not kept
    return json({ ok: true, id });
  }
  if (a === "books") {                                                  // read the books again for the comparison (looks only)
    if (!mayLook(me, l.cfg?.company_name)) throw new Fail(403, LOCKED);
    if (l.status !== "connected") throw new Fail(409, `${l.message} ${l.next || ""}`.trim()); if (!l.tally?.ok) throw new Fail(409, l.tally?.message || "Tally is not ready.");
    if (!DAY.test(b.from) || !DAY.test(b.to) || b.from > b.to || Date.parse(b.to) - Date.parse(b.from) > 220 * 86400000) throw new Fail(400, "Choose a correct From and To date, about 7 months or less.");
    const busy = await db<any[]>(`pact_tally_commands?select=id&op=eq.books&status=in.(queued,running)&created_at=gte.${new Date(Date.now() - 900000).toISOString()}&limit=1`); if (busy.length) return json({ ok: true, already: true });
    const list = months(b.from, b.to).map(([x]) => x.slice(0, 7)); await db("pact_tally_commands", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify([{ op: "books", params: { months: list }, asked_by: me.email }, { op: "masters", params: {}, asked_by: me.email }]) });
    return json({ ok: true });
  }
  if (a === "ledgers") {                                                // "Sync from Tally": reads ledgers only. Offline: the run waits and starts by itself
    const g = l.cfg?.company_guid; if (!g) throw new Fail(409, "No Tally company is set for this page."); if (!mayLook(me, l.cfg?.company_name)) throw new Fail(403, LOCKED);
    return json({ ok: true, ...(await rpc<any>("pact_tally_ledger_ask", { p_guid: g, p_actor: me.email })) });
  }
  if (a === "refresh") {
    if (l.status !== "connected") throw new Fail(409, `${l.message} ${l.next || ""}`.trim());
    if (!DAY.test(b.from) || !DAY.test(b.to) || b.from > b.to || Date.parse(b.to) - Date.parse(b.from) > MAX_DAYS * 86400000) throw new Fail(400, "Choose a correct From and To date, 6 months or less.");
    const busy = await db<any[]>(`pact_tally_commands?select=op,params&status=in.(queued,running)&op=in.(masters,vouchers,reference)&created_at=gte.${new Date(Date.now() - 120000).toISOString()}&order=created_at.desc&limit=20`);
    const next = busy.find((x) => x.op === "vouchers")?.params, had = next || (l.vouchers?.companyGuid === lastDest(l)?.guid ? l.vouchers : null);
    const FEED = "2026-10-12", big = !/\btest\b/i.test(l.cfg?.company_name || "test");   // invoices that can be posted start on 27 Oct 2026; six months of a full company take Tally too long
    const early = shift(b.from, -15), want = { from: big && early < FEED && b.to > FEED ? FEED : early, to: shift(b.to, 15) };
    if (busy.length && next && next.from <= (want.from > b.from ? want.from : b.from) && next.to >= b.to) return json({ ok: true, already: true });   // someone's reading already covers these dates
    const S = await settings(lastDest(l)?.guid), rows: { op: string; params: object; asked_by: string }[] = [{ op: "vouchers", params: readWindow(want, had, big ? 75 : 400), asked_by: me.email }];
    if (b.masters !== false && !busy.length) rows.push({ op: "masters", params: {}, asked_by: me.email }, { op: "reference", params: { voucherType: S["choice:voucher_type"]?.value || "Sales" }, asked_by: me.email });
    await db("pact_tally_commands", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(rows) });
    return json({ ok: true });
  }
  if (!me.canApprove && !me.signedIn) throw new Fail(401, "Sign in to approve or post.");
  if (!me.canApprove) throw new Fail(403, "You can view this page. Approving and changing links needs an admin.");
  if (a === "manual-check" || a === "manual-push") {                    // Edit & Approve: test the edited values / approve and send as an Optional voucher
    const id = String(b.id || ""); if (!DOC.test(id) || !/^SOT-/.test(id)) throw new Fail(400, SALES_AUTO); return json({ ok: true, ...(await manualPush(id, b, l, me.email, a === "manual-push")) });
  }
  if (a === "auto") {                                                   // switch automatic posting on or off; the starting day never moves back
    const patch: Record<string, unknown> = {}; if (typeof b.enabled === "boolean") patch.enabled = b.enabled; if (typeof b.edu === "boolean") patch.edu = b.edu; if (!Object.keys(patch).length) throw new Fail(400, "Nothing to change.");
    await db("pact_tally_auto?id=eq.1", { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ ...patch, changed_by: me.email, changed_at: new Date().toISOString() }) });
    await audit(me.email, "automatic posting changed", { detail: patch }); return json({ ok: true });
  }
  if (a === "setting") {
    const d = destOf(l); if (!d) throw new Fail(409, "Connect Tally first: links are saved for the open company.");
    const M = l.masters?.companyGuid === d.guid ? l.masters : null; if (!M) throw new Fail(409, "Read Tally's ledgers and items first (Test connection).");
    const key = String(b.key || ""), v = b.value || {}, name = String(v.tally || ""); let value: any;
    if (/^party:.{1,200}$/.test(key)) { await saveLink(d.guid, key, v.clear === true ? null : name, me.email); return json({ ok: true }); }
    if (key.startsWith("role:") && ROLES[key.slice(5)]) { if (!M.ledgers.some((x: any) => x.name === name)) throw new Fail(400, "Choose a ledger that exists in Tally."); value = { tally: name }; }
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
    } else if (key.startsWith("pair:") && DOC.test(key.slice(5))) {      // is this PACT document that Tally voucher? decided by a person
      if (v.clear === true) { await db(`pact_tally_settings?dest_company_guid=eq.${encodeURIComponent(d.guid)}&key=eq.${encodeURIComponent(key)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } }); await audit(me.email, "comparison decision removed", { document_id: key.slice(5), dest_company: d.name }); return json({ ok: true }); }
      const g: string[] = Array.isArray(v.guids) ? v.guids.map(String).slice(0, 5) : []; if (v.none !== true && (!g.length || g.some((x) => !/^[0-9a-f-]{20,80}$/i.test(x)) || !(await booksHave(d.guid, g)))) throw new Fail(400, "Choose a voucher that is in Tally.");
      const S = await settings(d.guid), other = Object.entries(S).find(([k, x]) => k.startsWith("pair:") && k !== key && (x.guids || []).some((y: string) => g.includes(y)));
      if (other) throw new Fail(409, `That Tally voucher is already confirmed for ${other[0].slice(5)}.`);
      value = v.none === true ? { none: true, by: me.email } : { guids: g, by: me.email };
    } else throw new Fail(400, "Unknown setting.");
    await db("pact_tally_settings?on_conflict=dest_company_guid,key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ dest_company_guid: d.guid, key, value, updated_by: me.email, updated_at: new Date().toISOString() }) });
    await audit(me.email, "link changed", { dest_company: d.name, detail: { key, value } });
    return json({ ok: true });
  }
  if (a === "approve") {
    const items: any[] = Array.isArray(b.items) ? b.items.slice(0, 20) : []; if (!items.length) throw new Fail(400, "Select at least one invoice.");
    const d = destOf(l); if (!d) throw new Fail(409, l.status === "connected" ? l.tally?.message || "Tally is not ready." : `${l.message} ${l.next || ""}`.trim());
    if (!l.vouchersAt || Date.now() - Date.parse(l.vouchersAt) > VOUCHERS_FRESH_MS) throw new Fail(409, "Tally was last checked more than 30 minutes ago. Press Test connection, then approve.");
    const got = new Map<string, Awaited<ReturnType<typeof fetchOne>>>(); for (const it of items) { const id = String(it.id || ""); if (DOC.test(id)) got.set(id, await fetchOne(id)); }
    const dates = [...got.values()].flatMap((x) => (x?.date ? [x.date] : [])).sort(), ctx = await context(l, me.email, dates.length ? { from: dates[0], to: dates[dates.length - 1] } : undefined), out: { id: string; ok: boolean; message: string; job?: string }[] = [];
    for (const it of items) {
      const id = String(it.id || ""); if (!DOC.test(id)) { out.push({ id, ok: false, message: "Bad invoice number." }); continue; }
      const inv = got.get(id); if (!inv) { out.push({ id, ok: false, message: "PACT has not sent this invoice." }); continue; }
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
