// FG + Secondary test label, display only (owner 1 Jan 2027): stage 1 = the button alone, stage 2 = "Verify with MIS
// Code" + "Sample printed successfully", stage 3 = the quantity box alone. The page's own two functions (fgOsApply and
// wipJobGate) are taken out of public/wip/index.html and run on a stand-in page: nothing reaches the live site.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../public/wip/index.html", import.meta.url), "utf8");
function fn(name) {
  const at = page.indexOf("function " + name + "(");
  assert.ok(at > 0, name + " is in the page");
  let i = page.indexOf("{", at), depth = 0;
  for (; i < page.length; i++) { if (page[i] === "{") depth++; else if (page[i] === "}" && --depth === 0) break; }
  return page.slice(at, i + 1);
}

/** One batch row on a stand-in page, in the given module and test label step. */
function draw(WK, view, opts = {}) {
  const box = { value: "", disabled: false, placeholder: "", style: { display: "" } };
  const cell = { html: "", attrs: {}, getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; },
    set innerHTML(v) { this.html = v; }, get innerHTML() { return this.html; } };
  const r = { key: "A1", batch: 1, j: 0, issued: opts.issued !== false, entries: [], rfps: [] };
  const document = { getElementById: (id) => id === "jchal-0" ? box : id === "jos-0" ? (opts.noCell ? null : cell) : null };
  const make = new Function("WK", "document", "r", "view", "item", `
    var wipIsSample = false, wipCurrentDate = "2027-01-01", wipJobRows = [r];
    var FG_OS_LOCK = { none: 1, unknown: 1, posting: 1, post_failed: 1, printing: 1, print_failed: 1, ready: 1 };
    function fgOsOn(){ return WK === 'fg' || WK === 'sp'; }
    function fgOsU(){ return WK === 'sp' ? 'carton' : 'unit'; }
    function fgOsView(){ return view; }
    function fgOsItem(){ return item; }
    function fgRpEsc(s){ return String(s); }
    function fgOsLoad(){} function wipJobPending(){}
    function fgConfirmedOf(){ return 0; } function wipJobPunched(){ return 0; } function wipJobTyped(){ return 0; }
    ${fn("wipJobGate")}
    ${fn("fgOsApply")}
    return { apply: function(){ fgOsApply("2027-01-01", false); }, gate: wipJobGate };`);
  const p = make(WK, document, r, view, opts.item || {});
  if (WK === "wip") p.gate(); else p.apply();
  return { box, html: cell.html, r };
}
const shown = (d) => d.box.style.display !== "none";
const hasStart = (d) => /fgOsStart\(0\)/.test(d.html), hasVerify = (d) => /fgOsVerify\(0\)/.test(d.html);

for (const WK of ["fg", "sp"]) {
  test(`${WK}: stage 1, before the sample: only the Print Test Label & Verify button; the quantity box is not shown`, () => {
    const d = draw(WK, "none");
    assert.equal(shown(d), false);
    assert.ok(hasStart(d) && !hasVerify(d));
    assert.match(d.html, /Print Test Label &amp; Verify/);
    assert.doesNotMatch(d.html, /<div/);   // no text under the button
  });
  test(`${WK}: stage 2, sample printed: only Verify with MIS Code and "Sample printed successfully"; the box stays hidden`, () => {
    const d = draw(WK, "ready");
    assert.equal(shown(d), false);
    assert.ok(hasVerify(d) && !hasStart(d));
    assert.match(d.html, />Verify with MIS Code</);
    assert.match(d.html, /Sample printed successfully/);
  });
  test(`${WK}: stage 3, verified: the quantity box alone, open for typing; no button, no sample message`, () => {
    const d = draw(WK, "verified");
    assert.equal(shown(d), true);
    assert.equal(d.box.disabled, false);
    assert.equal(d.html, "");
  });
  test(`${WK}: in between (posting, printing, checking, failed): the box stays hidden and neither main button shows with it`, () => {
    for (const v of ["unknown", "posting", "printing", "post_failed", "print_failed"]) {
      const d = draw(WK, v, { item: { note: "x" } });
      assert.equal(shown(d), false, v);
      assert.ok(!hasStart(d) && !hasVerify(d), v);
    }
    assert.match(draw(WK, "print_failed").html, /fgOsPrintAgain\(0\)/);   // the existing recovery button is kept
  });
  test(`${WK}: after the first quantity, and on batches with no test label: the box as before`, () => {
    for (const v of ["adjusted", "free"]) { const d = draw(WK, v); assert.equal(shown(d), true, v); assert.equal(d.html, "", v); }
  });
  test(`${WK}: the three are never together, in any step`, () => {
    for (const v of ["none", "unknown", "posting", "post_failed", "printing", "print_failed", "ready", "verified", "adjusted", "free"]) {
      const d = draw(WK, v);
      assert.ok([shown(d), hasStart(d), hasVerify(d)].filter(Boolean).length <= 1, v);
    }
  });
  test(`${WK}: a batch that is not open yet keeps its greyed box exactly as before`, () => {
    const d = draw(WK, "free", { issued: false });
    assert.equal(shown(d), true); assert.equal(d.box.disabled, true);
  });
}

test("WIP: the quantity box is never hidden and no test label step is drawn", () => {
  const d = draw("wip", "none");
  assert.equal(shown(d), true);
  assert.equal(d.html, "");
});
