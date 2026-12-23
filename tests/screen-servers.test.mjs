// node --test tests/   (Node 22.18+ / 23.6+ runs the .ts file directly)
import test from "node:test";
import assert from "node:assert/strict";
import * as S from "../src/lib/screen-servers.ts";

const MIS = "24cbff2b-5270-4c5c-91b2-4738b2671895", COLD = "911d2096-2405-43e9-bc19-c84346ae85c7", OTHER = "36423e37-7c7a-4e36-8df9-f8ceb9a2b34f";
const ROWS = [{ device_id: MIS, server: "sukhna-dev-1-ls" }, { device_id: COLD, server: "sukhna-dev-2-ls" }];

test("device id from the page: an id or nothing, never an error", () => {
  assert.equal(S.screenIdOf(MIS.toUpperCase()), MIS);
  assert.equal(S.screenIdOf(" " + MIS + " "), MIS);
  for (const bad of [null, undefined, "", "abc", 5, {}, MIS + "x"]) assert.equal(S.screenIdOf(bad), null);
});

test("each screen maps to its own server only", () => {
  const m = S.serverMap(ROWS);
  assert.deepEqual(S.serversFor(m, [MIS, COLD]), ["sukhna-dev-1-ls", "sukhna-dev-2-ls"]);
  assert.deepEqual(S.serversFor(m, [OTHER, null, undefined, "junk"]), [null, null, null, null]);   // not mapped / browser
});

test("a row with an unknown server or a bad id is ignored", () => {
  const m = S.serverMap([...ROWS, { device_id: OTHER, server: "some-other-box" }, { device_id: "x", server: "sukhna-dev-1-ls" }, null]);
  assert.deepEqual(Object.keys(m).sort(), [MIS, COLD].sort());
  assert.deepEqual(S.serverMap(null), {});
  assert.deepEqual(S.serverMap("oops"), {});
});

test("no server known: the queue rows are untouched (the insert is what it always was)", () => {
  const q = [{ entry_id: 1, ref: "DASH-FG-1" }, { entry_id: 2, ref: "DASH-FG-2" }];
  assert.equal(S.withServer(q, []), q);
  assert.equal(S.withServer(q, [null, undefined]), q);
  assert.equal(S.withServer(q), q);
});

test("server known: every row carries the column, null where there is none", () => {
  const q = [{ entry_id: 1, ref: "DASH-SP-1" }, { entry_id: 2, ref: "DASH-SP-2" }];
  assert.deepEqual(S.withServer(q, ["sukhna-dev-2-ls", null]),
    [{ entry_id: 1, ref: "DASH-SP-1", server: "sukhna-dev-2-ls" }, { entry_id: 2, ref: "DASH-SP-2", server: null }]);
  assert.deepEqual(q[0], { entry_id: 1, ref: "DASH-SP-1" });   // the given rows are not changed
});

test("loadServers: one read for the mapped ids; any problem records nothing", async () => {
  const asked = [];
  const sb = async (path) => { asked.push(path); return { ok: true, json: async () => ROWS }; };
  assert.deepEqual(await S.loadServers([MIS, null, COLD, MIS], sb), ["sukhna-dev-1-ls", null, "sukhna-dev-2-ls", "sukhna-dev-1-ls"]);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^screen_servers\?select=device_id,server&device_id=in\.\(/);
  assert.deepEqual(await S.loadServers([null, undefined], sb), [null, null]);
  assert.equal(asked.length, 1);                                   // no device = no read at all
  assert.deepEqual(await S.loadServers([MIS], async () => ({ ok: false, json: async () => ({}) })), [null]);   // table not there yet
  assert.deepEqual(await S.loadServers([MIS], async () => { throw new Error("network"); }), [null]);
});

const CONF = (enforce) => ({ hosts: { "EC2AMAZ-VCVQVG2": "sukhna-dev-1-ls", "EC2AMAZ-RP2TKB1": "sukhna-dev-2-ls" }, home: { fg: "sukhna-dev-1-ls", sp: "sukhna-dev-2-ls" }, enforce });
const D1 = "sukhna-dev-1-ls", D2 = "sukhna-dev-2-ls";

test("robot bar: no file, switch off or bad file = the module's robot and the whole queue, as before", () => {
  for (const conf of [null, undefined, "junk", {}, CONF(false), CONF("yes"), { enforce: true }, { enforce: true, home: { fg: "elsewhere" } }])
    for (const srv of [D1, D2, null, "x"])
      assert.deepEqual(S.robotScope(conf, "fg", srv), { dir: "fg", filter: "", server: null, home: true });
});

test("robot bar, switch on: each screen gets its own server's robot and rows", () => {
  assert.deepEqual(S.robotScope(CONF(true), "fg", D1), { dir: "fg", filter: "&or=(server.eq.sukhna-dev-1-ls,server.is.null)", server: D1, home: true });
  assert.deepEqual(S.robotScope(CONF(true), "fg", D2), { dir: "fg@sukhna-dev-2-ls", filter: "&server=eq.sukhna-dev-2-ls", server: D2, home: false });
  assert.deepEqual(S.robotScope(CONF(true), "sp", D2), { dir: "sp", filter: "&or=(server.eq.sukhna-dev-2-ls,server.is.null)", server: D2, home: true });
  assert.deepEqual(S.robotScope(CONF(true), "sp", D1), { dir: "sp@sukhna-dev-1-ls", filter: "&server=eq.sukhna-dev-1-ls", server: D1, home: false });
  // a browser / an unmapped screen: the module's home robot, as before
  assert.equal(S.robotScope(CONF(true), "fg", null).dir, "fg");
  assert.equal(S.robotScope(CONF(true), "sp", "junk").dir, "sp");
});

test("robot bar: the switch per module; WIP and modules without a home never change", () => {
  const c = CONF({ fg: true, sp: false });
  assert.equal(S.robotScope(c, "fg", D2).dir, "fg@sukhna-dev-2-ls");
  assert.equal(S.robotScope(c, "sp", D1).dir, "sp");
  assert.deepEqual(S.robotScope(CONF(true), "wip", D2), { dir: "wip", filter: "", server: null, home: true });
  assert.deepEqual(S.robotScope(CONF(true), "mr", D1), { dir: "mr", filter: "", server: null, home: true });
});
