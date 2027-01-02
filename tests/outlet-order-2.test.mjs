// Outlet Stock Receiving and Scanning (first named Outlet Order Creation 2) shares no storage with Outlet Order Creation (owner 2 Jan 2027).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const a = read("public/outlet-dispatch/index.html"), b = read("public/outlet-dispatch-2/index.html");
const own = b.indexOf("const OC2_STORE="), end = b.indexOf("</script>", own), rest = b.slice(0, own) + b.slice(end);
test("the copy reaches browser storage only through its own store", () => {
  assert.equal(rest.match(/\blocalStorage\.(getItem|setItem|removeItem|key|length)/), null);
  assert.ok(!/sessionStorage/.test(rest));
  const dbs = [...b.matchAll(/indexedDB\.open\('([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(dbs.sort(), ["oc2_files", "oc2_nbx", "oc2_nbx_hist"]);
});
test("its shared copy has its own address and table", () => {
  assert.ok(b.includes("EP='/api/dispatch-ref-2'")); assert.ok(!/\/api\/dispatch-ref(?!-2)'/.test(b));
  const r = read("src/app/api/dispatch-ref-2/route.ts");
  assert.ok(!/rest\/v1\/dispatch_ref(?!_2)/.test(r)); assert.ok(/rest\/v1\/dispatch_ref_2/.test(r));
});
test("the first module knows nothing of the copy", () => { assert.ok(!/oc2:|oc2_|OC2_STORE|dispatch-ref-2/.test(a)); assert.ok(!/dispatch_ref_2/.test(read("src/app/api/dispatch-ref/route.ts"))); });
