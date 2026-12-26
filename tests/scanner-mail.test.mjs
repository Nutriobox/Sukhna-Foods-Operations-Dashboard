import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const { allowedFile, ownDomain } = await import("../src/lib/scannerMail.ts");
const PDF = "application/pdf", JPG = "image/jpeg", ME = "store@ourfirm.com";

test("mailbox: scanner files, and PDFs from our own staff only", () => {
  assert.equal(allowedFile("allsure159@gmail.com", JPG, ME), true);
  assert.equal(allowedFile("Someone@OurFirm.com", PDF, ME), true);
  assert.equal(allowedFile("someone@ourfirm.com", JPG, ME), false);
  assert.equal(allowedFile("someone@notourfirm.com", PDF, ME), false);
  assert.equal(allowedFile("someone@ourfirm.com.evil.com", PDF, ME), false);
  assert.equal(ownDomain("store@gmail.com"), "");
  assert.equal(allowedFile("anyone@gmail.com", PDF, "store@gmail.com"), false);
});

// A small stand-in for Google Drive, to run the script's arrange() on.
function folder(name, parent = null) {
  const f = { name, parent, dirs: [], files: [], gone: false };
  const it = (l) => { let i = 0; const a = l.slice(); return { hasNext: () => i < a.length, next: () => a[i++] }; };
  Object.assign(f, {
    getName: () => name, getFolders: () => it(f.dirs.filter((d) => !d.gone)), getFiles: () => it(f.files), getFilesByName: (n) => it(f.files.filter((x) => x.n === n)),
    getFoldersByName: (n) => it(f.dirs.filter((d) => !d.gone && d.name === n)),
    createFile: (b) => { f.put(b.name, b.size); return f.files.at(-1); },
    createFolder: (n) => { const d = folder(n, f); f.dirs.push(d); return d; }, setTrashed: () => { f.gone = true; },
    put: (n, size = 1) => { const x = { n, at: f, getName: () => x.n, setName: (v) => { x.n = v; }, getUrl: () => 'u', getSize: () => size, setTrashed: () => { x.at.files = x.at.files.filter((y) => y !== x); }, moveTo: (to) => { x.at.files = x.at.files.filter((y) => y !== x); to.files.push(x); x.at = to; } }; f.files.push(x); return f; },
  });
  return f;
}
const tree = (d, p = "") => [...d.files.map((x) => p + x.n), ...d.dirs.filter((x) => !x.gone).flatMap((x) => tree(x, p + x.name + "/"))].sort();
test("Drive arrange(): old order becomes year / vendor / month, nothing is lost, twice is harmless", () => {
  const base = folder("bills"), mk = (r, ...p) => p.reduce((d, n) => { const i = d.getFoldersByName(n); return i.hasNext() ? i.next() : d.createFolder(n); }, r);
  mk(base, "Calpro", "FY 2026-27", "June").put("a.jpg"); mk(base, "Calpro", "FY 2025-26", "March").put("b.jpg");
  mk(base, "FY 2026-27", "Calpro", "June").put("c.jpg").put("same.jpg", 9); mk(base, "Calpro", "FY 2026-27", "June").put("same.jpg", 9);
  mk(base, "Own folder").put("mine.txt"); mk(base, "QA_TESTING_DATA", "Hyperpure", "FY 2026-27", "May").put("d.jpg");
  const c = vm.createContext({ DriveApp: { getFolderById: () => base }, console: { log() {} } });
  vm.runInContext(readFileSync(new URL("../gmail/bill-folder.gs", import.meta.url), "utf8"), c);
  const want = ["FY 2025-26/Calpro/March/b.jpg", "FY 2026-27/Calpro/June/a.jpg", "FY 2026-27/Calpro/June/c.jpg", "FY 2026-27/Calpro/June/same.jpg", "Own folder/mine.txt", "QA_TESTING_DATA/FY 2026-27/Hyperpure/May/d.jpg"];
  c.arrange(); assert.deepEqual(tree(base), want);
  assert.equal(base.dirs.find((d) => d.name === "Calpro").gone, true);
  c.arrange(); assert.deepEqual(tree(base), want);
});

test("Drive marks: red until posted, then green, never a second file", () => {
  const base = folder("bills"), c = vm.createContext({
    DriveApp: { getFolderById: () => base }, console: { log() {} }, LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { base64Decode: (d) => Buffer.from(d, "base64"), newBlob: (b, type, name) => ({ name, size: b.length }) },
    ContentService: { MimeType: {}, createTextOutput: (t) => ({ setMimeType: () => t }) }, PropertiesService: { getScriptProperties: () => ({ getProperty: () => "s" }) },
  });
  vm.runInContext(readFileSync(new URL("../gmail/bill-folder.gs", import.meta.url), "utf8"), c);
  const send = (x) => JSON.parse(c.doPost({ postData: { contents: JSON.stringify({ secret: "s", folder: "f", folders: ["FY 2026-27", "V", "May"], name: "1.jpg", type: "image/jpeg", data: Buffer.from("abc").toString("base64"), ...x }) } }));
  const at = "FY 2026-27/V/May/";
  assert.equal(send({ secret: "x" }).ok, false);
  assert.equal(send({ onlyMark: true }).found, false); assert.deepEqual(tree(base), []);
  assert.equal(send({ posted: false }).added, true); assert.deepEqual(tree(base), [at + "\u274c 1.jpg"]);
  assert.equal(send({ posted: true }).added, false); assert.deepEqual(tree(base), [at + "\u2705 1.jpg"]);
  send({ posted: false }); assert.deepEqual(tree(base), [at + "\u2705 1.jpg"]);
  send({ data: Buffer.from("other").toString("base64") }); assert.deepEqual(tree(base), [at + "\u2705 1.jpg", at + "\u274c 1 (2).jpg"]);
  base.createFolder("V").createFolder("FY 2026-27").createFolder("May").put("1.jpg", 3); // saved in the old order, no mark
  assert.equal(send({ action: "arrange" }).moved, 0); assert.deepEqual(tree(base), [at + "\u2705 1.jpg", at + "\u274c 1 (2).jpg"]);
});
