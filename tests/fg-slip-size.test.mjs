// Owner 2026-12-25: an FG slip goes to the screen's slip printer, never depends on a TSC label printer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("every FG slip is queued with size slip", () => {
  const src = readFileSync(new URL("../src/app/api/fg-print/route.ts", import.meta.url), "utf8");
  const slipRows = src.split("\n").filter((l) => /JSON\.stringify\(\{ device_id/.test(l) && /status: "queued"/.test(l) && /SLIP|slipRef/.test(l));
  assert.ok(slipRows.length >= 2, "both slip queue lines found");
  for (const l of slipRows) { assert.match(l, /size: "slip"/); assert.doesNotMatch(l, /size: "big"/); }
});
