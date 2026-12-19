// node --test tests/fg-pm-load.test.mjs   (FG page: one packing-material read per date, every asker gets drawn)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(process.env.WIP_PAGE || new URL("../public/wip/index.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const from = html.indexOf("  var fgPm = {}"), end = html.indexOf("  // Marks each job of the date with pm_issued", from);
assert.ok(from > 0 && end > from);
function setup() {
  const asked = [], answer = [];
  const fetch = (u) => { asked.push(u); return new Promise((ok, no) => answer.push({ ok, no })); };
  const api = new Function("fetch", html.slice(from, end) + "\nreturn { fgPmLoad, fgPm };")(fetch);
  return { ...api, asked, answer };
}
const good = { ok: true, json: async () => ({ ok: true, jobs: [1] }) };
const settle = () => new Promise((r) => setTimeout(r, 5));

test("job page opened while the list is still reading that date: one read, both are drawn", async () => {
  const s = setup(), drawn = [];
  s.fgPmLoad("2026-12-17", () => drawn.push("list"), "list");
  s.fgPmLoad("2026-12-17", () => drawn.push("job"), "job");
  assert.equal(s.asked.length, 1);
  s.answer[0].ok(good); await settle();
  assert.deepEqual(drawn, ["list", "job"]);
  assert.deepEqual(s.fgPm["2026-12-17"].jobs, [1]);
});

test("asking many times while it is on its way draws once each, and never again later", async () => {
  const s = setup(); let list = 0, job = 0;
  for (let i = 0; i < 5; i++) s.fgPmLoad("d", () => list++, "list");
  for (let i = 0; i < 3; i++) s.fgPmLoad("d", () => job++, "job");
  s.answer[0].ok(good); await settle();
  assert.deepEqual([list, job], [1, 1]);
  s.fgPmLoad("d", null); assert.equal(s.asked.length, 2);   // the quiet re-read every 2 min
  s.answer[1].ok(good); await settle();
  assert.deepEqual([list, job], [1, 1]);
});

test("a read that fails in any way still draws the page, and the next read works", async () => {
  for (const bad of [(a) => a.no(new Error("network")), (a) => a.ok({ ok: false }), (a) => a.ok({ ok: true, json: async () => { throw new Error("not JSON"); } })]) {
    const s = setup(); let job = 0;
    s.fgPmLoad("d", () => job++, "job"); bad(s.answer[0]); await settle();
    assert.equal(job, 1); assert.equal(s.fgPm.d.error, true);
    s.fgPmLoad("d", () => job++, "job"); s.answer[1].ok(good); await settle();
    assert.equal(job, 2); assert.ok(s.fgPm.d.jobs);
  }
});

test("dates do not mix", async () => {
  const s = setup(), drawn = [];
  s.fgPmLoad("a", () => drawn.push("a"), "job"); s.fgPmLoad("b", () => drawn.push("b"), "job");
  s.answer[1].ok(good); await settle(); assert.deepEqual(drawn, ["b"]);
  s.answer[0].ok(good); await settle(); assert.deepEqual(drawn, ["b", "a"]);
});
