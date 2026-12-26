// node --test tests/sticker-verify.test.mjs   (sample of 2 stickers first, owner 2026-12-25)
import test from "node:test";
import assert from "node:assert/strict";
import { heldIdOf, inScope, isOn, labelBlocks, noteOf, pinOk, readNote, restNote, sampleNote, setOn, splitJob, stickers } from "../src/lib/sticker-verify.ts";

const te = new TextEncoder(), td = new TextDecoder("latin1");
const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; };
// a picture whose bytes look like commands and line ends: must be skipped by its length
const pic = (k) => { const w = 4, h = 6, b = new Uint8Array(w * h); const fake = te.encode("\nCLS\r\nPRINT 1,1\r\n"); for (let i = 0; i < b.length; i++) b[i] = fake[(i + k) % fake.length]; return cat(te.encode(`BITMAP 10,20,${w},${h},0,`), b, te.encode("\r\n")); };
const head = te.encode("SIZE 100 mm,100 mm\r\nGAP 3 mm,0\r\nDIRECTION 0,0\r\n");
const label = (k) => cat(te.encode("CLS\r\n"), pic(k), te.encode(`TEXT 5,5,"1",0,1,1,"L${k}"\r\nPRINT 1,1\r\n`));
const job = (n, h = head) => cat(h, ...Array.from({ length: n }, (_, k) => label(k)));
const count = (b) => (td.decode(b).match(/TEXT 5,5,"1",0,1,1,"L\d+"/g) || []).length;

test("big: 20 stickers -> sample 2, rest 18, every label kept once and in order", () => {
  const s = splitJob(job(20), "big");
  assert.equal(s.ok, true);
  assert.equal(s.labels, 20); assert.equal(s.sampleLabels, 2); assert.equal(s.restLabels, 18);
  assert.equal(count(s.sample), 2); assert.equal(count(s.rest), 18);
  assert.ok(td.decode(s.sample).startsWith("SIZE 100 mm"), "sample has the set-up");
  assert.ok(td.decode(s.rest).startsWith("SIZE 100 mm"), "rest has the set-up again");
  assert.match(td.decode(s.rest), /"L2"[\s\S]*"L19"/);
  assert.doesNotMatch(td.decode(s.rest), /"L0"|"L1"/);
  // sample + rest minus the repeated set-up = the original job, byte for byte
  assert.equal(s.sample.length + s.rest.length - head.length, job(20).length);
});
test("small: one label = one row of 2 stickers -> sample is 1 label", () => {
  const s = splitJob(job(10, te.encode("SIZE 100 mm,50 mm\r\n")), "small");
  assert.equal(s.sampleLabels, 1); assert.equal(s.restLabels, 9);
  assert.equal(stickers(s.sampleLabels, "small"), 2); assert.equal(stickers(s.restLabels, "small"), 18);
});
test("2 or fewer stickers: nothing left to hold", () => {
  const s = splitJob(job(2), "big");
  assert.equal(s.ok, true); assert.equal(s.rest, null); assert.equal(s.restLabels, 0);
  assert.equal(splitJob(job(1), "big").rest, null);
});
test("set-up lines between labels stay with their label", () => {
  const b = cat(head, label(0), te.encode("SIZE 100 mm,100 mm\r\n"), label(1), te.encode("SIZE 100 mm,100 mm\r\n"), label(2));
  const s = splitJob(b, "big");
  assert.equal(s.restLabels, 1);
  assert.match(td.decode(s.rest), /SIZE 100 mm,100 mm\r\nCLS[\s\S]*"L2"/);
});
test("anything not understood is never split", () => {
  assert.equal(splitJob(te.encode("hello"), "big").ok, false);
  assert.equal(splitJob(cat(head, te.encode("CLS\r\nTEXT 1,1,\"1\",0,1,1,\"x\"\r\nPRINT 1,20\r\n")), "big").ok, false);  // copies inside
  assert.equal(splitJob(cat(head, te.encode("CLS\r\nCLS\r\nPRINT 1,1\r\n")), "big").ok, false);
  assert.equal(splitJob(cat(head, te.encode("DOWNLOAD \"A.BMP\",10,0123456789\r\n"), label(0)), "big").ok, false);
  assert.equal(splitJob(cat(head, te.encode("CLS\r\nBITMAP 1,1,100,100,0,abc")), "big").ok, false);   // picture cut short
  assert.equal(splitJob(cat(head, te.encode("CLS\r\nTEXT 1,1,\"1\",0,1,1,\"x\"\r\n")), "big").ok, false); // no PRINT
  assert.ok("why" in labelBlocks(new Uint8Array(0)));
});
test("which jobs get a sample", () => {
  const j = (o) => ({ ref: "DASH-FG-12", size: "big", status: "queued", attempts: 0, note: null, ...o });
  assert.equal(inScope(j({})), true);
  assert.equal(inScope(j({ ref: "DASH-SP-40", size: "small" })), true);
  // owner 2026-12-25: Reprint stickers of a receipt / voucher entered in PACT by hand gets a sample too
  assert.equal(inScope(j({ ref: "FGRN-9205" })), true);
  assert.equal(inScope(j({ ref: "SSP-4591" })), true);
  for (const o of [{ ref: "DASH-FG-12-SLIP" }, { size: "slip" }, { ref: "FGRN-26-27/9256-SLIP" }, { ref: "SI STI-26-27/2985" }, { ref: "SI FGRN-26-27/1" }, { ref: "CALIBRATE-1@X" },
    { ref: "DASH-SP-9926122503" + "0001" }, { status: "sending" }, { attempts: 1 }, { note: "reprint requested on the FG page" },
    { note: sampleNote(5) }, { note: restNote(5) }]) assert.equal(inScope(j(o)), false, JSON.stringify(o));
});
test("switch per screen", () => {
  const D = "911d2096-2405-43e9-bc19-c84346ae85c7";
  assert.equal(isOn(null, D), false);
  const s = setOn({ devices: { junk: true } }, D, true);
  assert.deepEqual(s, { devices: { [D]: true } });
  assert.equal(isOn(s, D), true);
  assert.equal(isOn(setOn(s, D, false), D), false);
});
test("notes round-trip and cannot be broken by a reason", () => {
  const h = noteOf({ state: "held", sample: "_print/jobs/a/x-sample.prn", rest: "_print/jobs/a/x-rest.prn", n: "2+18" });
  assert.deepEqual(readNote(h), { state: "held", by: "", why: "", sample: "_print/jobs/a/x-sample.prn", rest: "_print/jobs/a/x-rest.prn", all: "", n: "2+18" });
  const r = readNote(noteOf({ ...readNote(h), state: "rejected", by: "Rahul", why: "date wrong|rest=evil\nx" }));
  assert.equal(r.state, "rejected"); assert.equal(r.by, "Rahul"); assert.equal(r.why, "date wrong rest=evil x");
  assert.equal(r.rest, "_print/jobs/a/x-rest.prn");
  assert.equal(readNote(noteOf({ state: "approved", by: "A", sample: "s" })).state, "approved");
  assert.equal(readNote(noteOf({ state: "nosplit", why: "no label", all: "f" })).all, "f");
  assert.equal(readNote("reprint requested"), null);
  assert.equal(heldIdOf(sampleNote(281)), 281); assert.equal(heldIdOf(restNote(7)), 7); assert.equal(heldIdOf("VERIFY held"), null);
});
test("supervisor PIN", () => {
  assert.equal(pinOk("", undefined), true);
  assert.equal(pinOk("1234", "1234"), true);
  assert.equal(pinOk("1235", "1234"), false);
  assert.equal(pinOk("", "1234"), false);
  assert.equal(pinOk("12345", "1234"), false);
});
