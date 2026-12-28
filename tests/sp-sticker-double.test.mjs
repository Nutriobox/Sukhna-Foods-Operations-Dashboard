// node --test tests/sp-sticker-double.test.mjs   (Secondary: two stickers per carton)
import test from "node:test";
import assert from "node:assert/strict";
import { doubleLabels, doubleOn, doubledPath, isSpFirstPrint } from "../src/lib/sp-sticker-double.ts";

const B = (s) => Uint8Array.from(Buffer.from(s, "latin1"));
const S = (u) => Buffer.from(u).toString("latin1");
const label = (i) => "SIZE 101.6 mm,100 mm\r\nGAP 3 mm,0 mm\r\nCLS\r\nBITMAP 1,1,2,1,1,\xff\x00PRINT 1,1\x01\r\nPRINT 1,1\r\n";

test("only the first print of a real Secondary challan is doubled", () => {
  assert.equal(isSpFirstPrint({ ref: "DASH-SP-948", size: "big" }), true);
  assert.equal(isSpFirstPrint({ ref: "SSP-4642", size: "big" }), false);            // reprint
  assert.equal(isSpFirstPrint({ ref: "DASH-SP-99004642030030", size: "big" }), false); // robot test run
  assert.equal(isSpFirstPrint({ ref: "DASH-FG-934", size: "big" }), false);
  assert.equal(isSpFirstPrint({ ref: "FGRN-9299", size: "big" }), false);
  assert.equal(isSpFirstPrint({ ref: "DASH-WIP-951-SLIP", size: "slip" }), false);
  assert.equal(isSpFirstPrint({ ref: "DASH-SP-948-SLIP", size: "slip" }), false);
  assert.equal(isSpFirstPrint({ ref: "DASH-SP-948", size: "small" }), false);
  assert.equal(isSpFirstPrint({ ref: null, size: "big" }), false);
});

test("30 cartons -> 30 sticker pictures, each printed twice = 60", () => {
  const src = B(Array.from({ length: 30 }, (_, i) => label(i)).join(""));
  const r = doubleLabels(src);
  assert.equal(r.labels, 30);
  assert.equal(r.out.length, src.length);
  const t = S(r.out);
  assert.equal(t.split("\nPRINT 1,2\r\n").length - 1, 30);
  assert.equal(t.split("\nPRINT 1,1\r\n").length - 1, 0);
  assert.equal(t.split("PRINT 1,1\x01").length - 1, 30);   // the same letters inside a picture are not touched
  assert.equal(S(src).includes("PRINT 1,2"), false);        // the source is not changed
});

test("a job that is not understood is left alone", () => {
  assert.equal(doubleLabels(B("SIZE 100 mm,100 mm\r\nCLS\r\n")), null);
  assert.equal(doubleLabels(B("CLS\r\nPRINT 2,1\r\n")), null);
  assert.equal(doubleLabels(B("CLS\r\nPRINT 1,1\r\nCLS\r\nPRINT 1\r\n")), null);
  assert.equal(doubleLabels(new Uint8Array(0)), null);
});

test("switch and file name", () => {
  for (const v of [undefined, "", "on", "1"]) assert.equal(doubleOn(v), true);
  for (const v of ["off", "0", "no", "FALSE", " off "]) assert.equal(doubleOn(v), false);
  assert.equal(doubledPath("_print/jobs/d/DASH-SP-948-big-1.prn"), "_print/jobs/d/DASH-SP-948-big-1.x2.prn");
});
