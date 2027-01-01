// SS Foods, handwritten, 2027-01-01: eleven products, quantities only. And the PACT grid that draws its rows anew.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(s.startsWith("./") && !/\.\w+$/.test(s) ? s + ".ts" : s, c), load: (u, c, next) => next(u, u.endsWith(".json") ? { ...c, importAttributes: { type: "json" } } : c) });
const { noMoney, noRate, quantityOnly } = await import("../src/lib/slip.ts");
const { convFactor, lineFactor, needsCount, pactPack } = await import("../src/lib/units.ts");
const L = (a, b, c) => ({ levels: { L1: { u: a[0], s: a[1] }, ...(b ? { L2: { u: b[0], s: b[1] } } : {}), ...(c ? { L3: { u: c[0], s: c[1] } } : {}) } });
const gms = (...c) => L(["Gms", 1], ["Kg", 1000], c.length ? c : undefined);
const banana = L(["Gms", 1], ["Pcs", 140], ["Dozen", 1680]), kiwi = L(["Pcs", 1], ["Box", 12], ["Kg", 1000]), tomato = gms("Crate (35Kg)", 35000);

test("the SS Foods slip: every quantity goes to PACT in the unit written", () => {
  const slip = [["Apple", 50, "kg", gms("Crate (30Kg)", 30000), "Kg"], ["Banana", 16, "Dozens", banana, "Dozen"], ["Anar", 15, "kg", gms("Crate (25 Kg)", 25000), "Kg"], ["Onion", 600, "kg", gms("Bag (50Kg)", 50000), "Kg"],
    ["Tomato", 400, "kg", tomato, "Kg"], ["Spinach", 300, "kg", gms("Crate (15Kg)", 15000), "Kg"], ["Colliflor", 200, "kg", gms("Bag", 50000), "Kg"], ["Green cabbage", 300, "kg", gms("Crate (25Kg)", 25000), "Kg"],
    ["Kiwi", 30, "Pcs", kiwi, "Pcs"], ["Malta", 40, "kg", gms("Crate (10 Kg)", 10000), "Kg"], ["Avacado", 40, "kg", gms("Crate (30Kg)", 30000), "Kg"]];
  for (const [name, qty, uom, p, unit] of slip) { assert.deepEqual(pactPack(p, qty, uom, name), { unit, qty }, name); assert.equal(lineFactor(p, { name, qty, uom }, unit), 1, name); }
});
test("units as written by hand", () => {
  for (const u of ["Dozen", "dozens", "doz", "Doz.", "dz"]) assert.equal(convFactor(banana, u, "Dozen"), 1, u);
  assert.equal(convFactor(banana, "Dozens", "Pcs"), 12); assert.equal(convFactor(kiwi, "doz", "Pcs"), 12); assert.equal(convFactor(kiwi, "doz", "Box"), 1);
  assert.equal(convFactor(gms(), "dozen", "Kg"), null); assert.ok(needsCount(gms(), "dozen", "Kg"));   // what a dozen weighs is asked, never guessed
  assert.equal(convFactor(tomato, "kilo", "Kg"), 1); assert.equal(convFactor(tomato, "K.G.", "Kg"), 1); assert.equal(convFactor(tomato, "Gms", "Kg"), 0.001);
  assert.deepEqual(pactPack(tomato, 10, "Crates", "Tomato"), { unit: "Crate (35Kg)", qty: 10 });
  assert.equal(pactPack(tomato, 10, "Crate", "Tomato 20 Kg"), null);   // another size is on the bill: a person decides
  assert.equal(pactPack(L(["Gms", 1], ["Crate (10 Kg)", 10000], ["Crate (20 Kg)", 20000]), 3, "Crate", "Malta"), null);   // two crates: not guessed
});
test("a rate that is not written stays empty, a written 0 stays 0", () => {
  const a = { taxable: 0, gstTotal: null, grandTotal: 0, items: [{ price: 0, net: 0 }, { price: null, net: 0 }] };
  assert.ok(noMoney(a)); assert.deepEqual(a.items, [{ price: null, net: null }, { price: null, net: null }]); assert.equal(a.grandTotal, null);
  const b = { taxable: 100, gstTotal: 0, grandTotal: 100, items: [{ price: 10, net: 100 }, { price: 0, net: 0 }] };
  assert.ok(!noMoney(b)); assert.equal(b.items[1].price, 0);
  assert.ok(noRate({ price: null, net: 0 })); assert.ok(!noRate({ price: 0, net: 0 })); assert.ok(!noRate({ price: null, net: 250 }));
  assert.ok(quantityOnly({ grandTotal: 0, items: [{ price: null, net: 0 }] })); assert.ok(!quantityOnly({ grandTotal: 0, items: [{ price: 0, net: 0 }] }));
});

// The grid helpers of the filler, cut out of the file itself, on a grid that behaves as PACT's did on 1 January: only rows near the
// screen exist, and bringing a row up throws all of them away and draws new ones a moment later.
test("PACT grid: a row is found by its place, and its box again after PACT has drawn the rows anew", async () => {
  const src = readFileSync(new URL("../public/extension/pact-filler.js", import.meta.url), "utf8");
  const part = src.slice(src.indexOf("  const rowEls = "), src.indexOf("  // Packing (owner 2027-01-01)"));
  let drawn = [], open = null, clicks = 0;
  const H = 28, N = 20;
  const g = { clientHeight: 200, _t: 0, get scrollTop() { return this._t; }, set scrollTop(v) { this._t = Math.max(0, Math.min(v, N * H - 200)); }, dispatchEvent() { setTimeout(draw, 20); }, querySelectorAll: () => drawn };
  const mk = (i) => { const c = { scrollIntoView() {}, innerText: "r" + i, dispatchEvent(e) { if (e.type === "click") { clicks++; setTimeout(() => { open = i; draw(); }, 30); setTimeout(draw, 90); } }, querySelector: () => (open === i && drawn.includes(row) ? box : null) }; const box = { row: i }; const row = { style: { top: i * H + "px" }, offsetHeight: H, querySelector: () => c }; return row; };
  const draw = () => { const a = Math.max(0, Math.floor(g._t / H) - 2); drawn = Array.from({ length: 11 }, (_, k) => a + k).filter((i) => i < N).map(mk).reverse(); };
  draw();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await sleep(10); } throw new Error("timed out"); };
  const K = new Function("grid", "sleep", "until", "checkError", "step", "fail", "MouseEvent", "Event", "window", part + "; return { cell, cellText, showRow, openEditor };")(() => g, sleep, until, () => {}, () => {}, (m) => { throw new Error(m); }, class { constructor(t) { this.type = t; } }, class {}, {});
  for (const r of [0, 7, 8, 15, 19, 0]) { const box = await K.openEditor(r, 2, "input", "box"); assert.equal(box.row, r); assert.ok(K.cell(r, 2).querySelector("input") === box, "the box that is on the screen now"); }
  assert.equal(clicks, 6);
  assert.equal(await K.showRow(25), false);
});
