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

test("a product switched off in PACT is never suggested, only shown where it was bought", async () => {
  const m = await import("../src/lib/pact.ts"), { exactProduct } = await import("../src/lib/confirmedPicks.ts").catch(() => ({}));
  const off = { code: "RM5055", name: "INACTIVE - 500ml Plain Flat Bowl (50 Pcs/Pkt) - old mat", units: ["Pcs"], levels: { L1: { u: "Pcs", s: 1 } }, printLevel: "L1" };
  m.setCatalog([...m.CATALOG.filter((p) => p.code !== "RM5055"), off, { ...off, code: "FG0171", name: "Veg Momo inactivec 20 Pack" }]);
  assert.notEqual(m.matchProduct("skm mat").product.code, "RM5055"); assert.ok(!m.matchProduct("500ml Plain Flat Bowl old mat").product.name.startsWith("INACTIVE"));
  assert.ok(!m.candidates("500ml Plain Flat Bowl old mat", 0.1, 5000).some((c) => /inactiv/i.test(c.name)));
  assert.equal(m.productByCode("RM5055")?.code, "RM5055"); assert.equal(m.activeByCode("RM5055"), undefined); assert.ok(m.isInactive({ name: "Veg Momo inactivec 20 Pack" })); assert.ok(!m.isInactive({ name: "Active Dry Yeast" }));
  if (exactProduct) assert.equal(exactProduct([off], off.name), undefined);
});
