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
