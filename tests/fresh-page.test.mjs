// node --experimental-strip-types --test tests/fresh-page.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { outdated } from "../src/lib/freshPage.ts";
test("an open page is outdated when the server gives another page file", () => {
  const mine = ["https://x/_next/static/chunks/117-aa.js", "https://x/_next/static/chunks/app/page-111.js?dpl=1"], html = (h) => `<script src="/_next/static/chunks/app/layout-9.js"></script><script src="/_next/static/chunks/app/page-${h}.js" async>`;
  assert.equal(outdated(mine, html("222")), true); assert.equal(outdated(mine, html("111")), false);
  assert.equal(outdated(mine, "Bad gateway"), false); assert.equal(outdated([], html("222")), false);
});
