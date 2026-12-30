import test from "node:test";
import assert from "node:assert/strict";
import { fromDmy, toDmy, typing } from "../src/lib/dmy.ts";
test("day first, always", () => {
  assert.equal(toDmy("2026-06-04"), "04/06/2026"); assert.equal(toDmy(""), "");
  for (const [t, iso] of [["04/06/2026", "2026-06-04"], ["4/6/26", "2026-06-04"], ["04-06-2026", "2026-06-04"], ["04062026", "2026-06-04"], ["28/12/2026", "2026-12-28"], ["12/28/2026", ""], ["31/02/2026", ""], ["04/06", ""], ["", ""]]) assert.equal(fromDmy(t), iso, t);
});
test("slashes come by themselves, and can be deleted", () => {
  let t = ""; for (const c of "04062026") t = typing(t + c, t);
  assert.equal(t, "04/06/2026"); assert.equal(typing("04/0", "04/06/"), "04/0"); assert.equal(typing("04", "04/"), "04"); assert.equal(typing("4-", "4"), "4/");
});
