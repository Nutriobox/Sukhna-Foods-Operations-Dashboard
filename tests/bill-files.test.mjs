import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const { billPath, safeName, storeBill } = await import("../src/lib/billFiles.ts");

test("vendor, financial year, month, then date and invoice number", () => {
  assert.deepEqual(billPath("Suguna Foods Pvt Ltd", "2026-12-18", "PFPJIN27/12340"), { folders: ["Suguna Foods Pvt Ltd", "FY 2026-27", "December"], name: "18-12-2026_PFPJIN27-12340" });
  assert.equal(billPath("A", "2026-03-31", "1").folders[1], "FY 2025-26");
  assert.equal(billPath("A", "2026-04-01", "1").folders[1], "FY 2026-27");
  assert.equal(billPath("A", "2100-01-01", "1").folders[1], "FY 2099-00");
  assert.equal(billPath("A", "", "1"), null);
  assert.equal(billPath("..", "2026-04-01", "1"), null);
});
test("names never leave the folder", () => {
  assert.equal(safeName("../../Windows"), "-..-Windows");
  assert.equal(safeName("Quaria's Pvt. Ltd."), "Quaria's Pvt. Ltd");
  assert.equal(safeName("CON"), "_CON");
});
test("the same file is kept once, a different one gets its own name", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "bills-")), w = billPath("V", "2026-12-18", "7");
  try {
    assert.equal((await storeBill(root, w, ".pdf", Buffer.from("a"))).added, true);
    assert.equal((await storeBill(root, w, ".pdf", Buffer.from("a"))).added, false);
    await storeBill(root, w, ".pdf", Buffer.from("b"));
    assert.deepEqual((await readdir(path.join(root, "V", "FY 2026-27", "December"))).sort(), ["18-12-2026_7 (2).pdf", "18-12-2026_7.pdf"]);
  } finally { await rm(root, { recursive: true }); }
});
