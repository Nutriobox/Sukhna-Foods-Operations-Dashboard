// node --test tests/fg-pm-no-lock.test.mjs
// Owner 2026-12-24: on the FG page "WIP not done (locked) is okay but ... PM not issued (locked) so remove this
// validation". Packing material not issued is shown as a tag only; it no longer locks an FG batch.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(process.env.WIP_PAGE || new URL("../public/wip/index.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const line = (name) => {
  const m = html.match(new RegExp("\\n  function " + name + "\\(b\\)\\{[^\\n]*\\}\\n"));
  assert.ok(m, name + " not found");
  return m[0];
};
const open = (WK, b) => new Function("WK", "b",
  ["wkIssued", "wkWipDone", "wkProduced", "spFgPassed", "wkOpen"].map(line).join("") + "\nreturn wkOpen(b);")(WK, b);

const issued = { issue_to_production: "Yes" };

test("FG: PM not issued does not lock a batch whose WIP is done", () => {
  assert.equal(open("fg", { ...issued, punched_wip: 5, pm_issued: "no" }), true);
  assert.equal(open("fg", { ...issued, wip_entered: 2, pm_issued: "no" }), true);
  assert.equal(open("fg", { ...issued, punched_wip: 5, pm_issued: "yes" }), true);
  assert.equal(open("fg", { ...issued, punched_wip: 5, pm_issued: null }), true);
});

test("FG: WIP not done and Not issued still lock", () => {
  assert.equal(open("fg", { ...issued, punched_wip: 0, wip_entered: 0, pm_issued: "yes" }), false);
  // owner 2026-12-25: a WIP challan that is only entered (pending / failed in PACT) does not unlock FG
  assert.equal(open("fg", { ...issued, wip_entered: 2, wip_posted: 0 }), false);
  assert.equal(open("fg", { ...issued, wip_entered: 2, wip_posted: 2 }), true);
  assert.equal(open("fg", { ...issued, pm_issued: "no" }), false);
  assert.equal(open("fg", { issue_to_production: "No", punched_wip: 5, pm_issued: "yes" }), false);
});

test("WIP and Secondary pages: unchanged by the PM state", () => {
  for (const pm of ["no", "yes", null]) {
    assert.equal(open("wip", { ...issued, pm_issued: pm }), true);
    assert.equal(open("wip", { issue_to_production: "No", pm_issued: pm }), false);
    assert.equal(open("wip", { ...issued, stock_production: false, pm_issued: pm }), false);
    assert.equal(open("sp", { ...issued, pm_issued: pm }), true);
    assert.equal(open("sp", { issue_to_production: "No", sp_fg_lot: { status: "no_fg" }, pm_issued: pm }), false);
  }
});

// Owner 2 Jan 2027: the "PM not issued" text under the batch status is removed (text only); "PM issued" stays.
test("the PM tag: PM issued stays, the PM not issued text is not shown", () => {
  assert.ok(!html.includes("PM not issued</div>"));
  assert.ok(html.includes("b.pm_issued === 'no' ? ''"));
  assert.ok(html.includes('">PM issued\''));
});
