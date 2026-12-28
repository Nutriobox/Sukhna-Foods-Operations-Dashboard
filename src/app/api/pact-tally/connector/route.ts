import { CONNECTOR, connectorTokenOk, db, Fail, json, rpc } from "@/lib/pactTally/server";
/**
 * POST /api/pact-tally/connector : the Windows connector calls here (outbound HTTPS from the Tally PC), nobody else.
 *   header x-connector-token = PACT_TALLY_CONNECTOR_TOKEN
 *   { action: "poll", state }                -> heartbeat; answers with at most one command from the fixed list
 *   { action: "result", command, result }    -> what came out of it
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const s = (v: unknown, n = 300) => String(v ?? "").slice(0, n);
export async function POST(req: Request) {
  const ok = connectorTokenOk(req.headers.get("x-connector-token"));
  if (ok === null) return json({ error: "The connector key is not set on the server." }, 503);
  if (!ok) return json({ error: "Wrong connector key." }, 401);
  try {
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object") throw new Fail(400, "Bad request.");
    const now = new Date().toISOString();
    if (b.action === "poll") {
      const t = b.state || {}, c = t.company || {};
      const state = { ok: t.ok === true, code: s(t.code, 40), message: s(t.message, 600), company: t.ok === true ? { name: s(c.name), guid: s(c.guid, 80), from: s(c.from, 10), booksFrom: s(c.booksFrom, 10), state: s(c.state, 60) } : null,
        writeMode: t.writeMode === "test" ? "test" : "off", otherImporter: t.otherImporter === true, version: s(b.version, 20) };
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
    throw new Fail(400, "Bad request.");
  } catch (e) { return json({ error: e instanceof Fail ? e.message : "Server error." }, e instanceof Fail ? e.status : 500); }
}
