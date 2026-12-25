// "Sync product master from PACT" has to change the list this page works from (2026-12-25: it only renewed the
// server's copy, and the page kept the list bundled with the code on 2 Nov 2026).
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ load: (u, c, next) => next(u, u.endsWith(".json") ? { ...c, importAttributes: { type: "json" } } : c) });

test("PACT's current master replaces the bundled one in place", async () => {
  const m = await import("../src/lib/pact.ts");
  const list = m.CATALOG, before = list.length, v = m.catalogVersion();
  const live = m.fromLiveMaster([
    ...list.map((p) => ({ code: p.code, name: p.code === "RM0001" ? "Butter (Renamed)" : p.name, printLevel: p.printLevel, levels: p.levels, idealWarehouse: p.idealWarehouse, scanBatches: p.scanBatches, group: p.group })),
    { code: "RM9999", name: "Zzqx Testfruit", printLevel: "L2", levels: { L1: { u: "Gms", s: 1 }, L2: { u: "Crate", s: 5000 }, L3: { u: "", s: null } }, group: "Raw Material" },
    { code: "", name: "No code row", levels: {} },
    { code: "GH1", name: "Sheet only", levels: {}, isGhost: true },
  ]);
  assert.equal(m.setCatalog(live), true);
  assert.equal(m.CATALOG, list);                       // same array: everything that imported it sees the new master
  assert.equal(m.catalogVersion(), v + 1);
  assert.equal(m.productByCode("rm9999")?.name, "Zzqx Testfruit");
  assert.deepEqual(m.productByCode("RM9999")?.units, ["Gms", "Crate"]);
  assert.equal(m.productByName("Butter (Renamed)")?.code, "RM0001");
  assert.equal(m.productByName("Butter")?.name, "Butter (Renamed)");   // the old name still finds it, by its code
  assert.equal(m.matchProduct("zzqx testfruit 5 kg").product.code, "RM9999");
  assert.ok(m.ALL_UNITS.includes("Crate"));
  assert.equal(m.productByCode("GH1"), undefined);
  assert.ok(Math.abs(m.CATALOG.length - before) <= 2);
});

test("a list that cannot be the whole master is refused", async () => {
  const m = await import("../src/lib/pact.ts");
  const n = m.CATALOG.length, v = m.catalogVersion();
  assert.equal(m.setCatalog([]), false);
  assert.equal(m.setCatalog(m.CATALOG.slice(0, 20)), false);
  assert.equal(m.CATALOG.length, n);
  assert.equal(m.catalogVersion(), v);
});
