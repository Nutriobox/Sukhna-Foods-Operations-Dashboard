import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { sameInvoice, clickDay, monthGrid, QUICK, buildLibrary, filterLibrary, readPath, statusOf, fyOf, NO_FILTER } from "../src/lib/billLibrary.ts";

const item = (o = {}) => ({ name: "Salt", uploaded: false, ...o });
const bill = (id, o = {}, it = {}) => ({ id, vendor: "SS Foods", invoice: "A/" + id, dateFull: "10-Dec-2026", grandTotal: 100, voided: false, scanUrl: `https://x/storage/v1/object/public/scans/bills/179828963050${id}_a.jpg`, addedAt: `2026-12-1${id % 10}T00:00:00Z`, items: [item(it)], ...o });
const file = (id, path, name, o = {}) => ({ id, path, name, mime: "image/jpeg", size: 5, created: "2026-12-20T00:00:00Z", modified: "2026-12-20T00:00:00Z", ...o });
const ok = () => true;
const ID = (n) => "drivefile000" + n;

test("statuses come from the dashboard's records only", () => {
  const s = (o, it) => statusOf(bill(1, o, it), ok).status;
  assert.equal(s({}, {}), "Pending");
  assert.equal(s({}, { review: true }), "Under Review");
  assert.equal(statusOf(bill(1), () => false).status, "Under Review");
  assert.equal(s({ voided: true }, { uploaded: true, pactDocNo: "STI-26-27/1" }), "Posted to PACT");
  assert.equal(s({ voided: true }, { uploaded: true }), "Unknown");      // no voucher number: not verified
  assert.equal(s({ voided: true }, {}), "Rejected");
  assert.equal(s({}, { pactFailed: "no supplier" }), "Failed");
  assert.equal(s({}, { pactFailed: "x", pactSaving: "2026-12-28" }), "Unknown");
});
test("folders in the new and the old order, with and without a mark", () => {
  const want = { test: false, vendor: "SS Foods", day: "2026-12-18", invoice: "363", fy: "2026-27" };
  assert.deepEqual(readPath("FY 2026-27/SS Foods/December", "❌ 18-12-2026_363.jpg"), want);
  assert.deepEqual(readPath("SS Foods/FY 2026-27/December", "18-12-2026_363 (2).jpg"), want);
  assert.deepEqual(readPath("QA_TESTING_DATA/FY 2026-27/SS Foods/December", "✅ 18-12-2026_363.jpg"), { ...want, test: true });
  assert.deepEqual(readPath("", "scan.pdf"), { test: false, vendor: "", day: "", invoice: "", fy: "" });
  assert.equal(fyOf("2027-03-31"), "2026-27"); assert.equal(fyOf("2027-04-01"), "2027-28");
});
test("one entry per file, matched to its bill by Drive id or by folder and name", () => {
  const bills = [bill(1, {}, { driveUrl: `https://drive.google.com/file/d/${ID(1)}/view?usp=drivesdk` }), bill(2), bill(3), bill(4, { scanUrl: undefined })];
  const files = [file(ID(1), "FY 2026-27/SS Foods/December", "❌ 10-12-2026_A-1.jpg"), file(ID(2), "FY 2026-27/SS Foods/December", "10-12-2026_A-2.jpg"), file(ID(9), "FY 2026-27/New Vendor/December", "by hand.pdf", { mime: "application/pdf" }), file(ID(8), "", "notes.txt", { mime: "text/plain" })];
  const l = buildLibrary(files, bills, ok);
  assert.deepEqual(l.map((e) => [e.fileId, e.billId, e.status]).sort(), [[ID(1), 1, "Pending"], [ID(2), 2, "Pending"], [ID(9), undefined, "Unknown"], [undefined, 3, "Pending"]].sort());
  assert.equal(l.find((e) => e.fileId === ID(9)).vendor, "New Vendor");
});
test("a test-folder copy is shown only while the real folder has none; the posted twin of a bill entered twice counts", () => {
  const t = file(ID(1), "QA_TESTING_DATA/FY 2026-27/SS Foods/December", "❌ 10-12-2026_A-1.jpg"), r = file(ID(2), "FY 2026-27/SS Foods/December", "✅ 10-12-2026_A-1.jpg");
  assert.deepEqual(buildLibrary([t, r], [], ok).map((e) => e.fileId), [ID(2)]);
  assert.deepEqual(buildLibrary([t], [], ok).map((e) => [e.fileId, e.test]), [[ID(1), true]]);
  const url = `https://drive.google.com/file/d/${ID(2)}/view`, two = [bill(1, { voided: true }, { driveUrl: url, uploaded: true, pactDocNo: "STI-1" }), bill(2, { invoice: "A/1" }, { driveUrl: url })];
  const l = buildLibrary([r], two, ok);
  assert.equal(l.length, 1); assert.equal(l[0].status, "Posted to PACT"); assert.equal(l[0].open, false);
});
test("search and filters, latest first", () => {
  const l = buildLibrary([], [bill(1), bill(2, { vendor: "Wiser Foods", invoice: "WF/26-27/1592", dateFull: "05-Apr-2026" }), bill(3, { voided: true })], ok);
  assert.deepEqual(l.map((e) => e.billId), [3, 2, 1]);
  const n = (p) => filterLibrary(l, { ...NO_FILTER, ...p }).map((e) => e.billId);
  assert.deepEqual(n({ q: "wiser" }), [2]); assert.deepEqual(n({ q: "WF26-27-1592" }), [2]);
  assert.deepEqual(n({ month: "04" }), [2]); assert.deepEqual(n({ from: "2026-12-01", to: "2026-12-31" }), [3, 1]);
  assert.deepEqual(n({ status: "Rejected" }), [3]); assert.deepEqual(n({ type: "PDF" }), []); assert.deepEqual(n({ fy: "2026-27" }), [3, 2, 1]);
});

test("one date range: quick picks, two clicks in either order, both days included", () => {
  const q = Object.fromEntries(QUICK.map(([n, f]) => [n, f("2027-01-03")]));
  assert.deepEqual(q, { Today: { from: "2027-01-03", to: "2027-01-03" }, Yesterday: { from: "2027-01-02", to: "2027-01-02" }, "Last 7 Days": { from: "2026-12-28", to: "2027-01-03" }, "This Month": { from: "2027-01-01", to: "2027-01-03" } });
  const none = { from: "", to: "" }, one = clickDay(none, "2026-12-10");
  assert.deepEqual(one, { from: "2026-12-10", to: "" });
  assert.deepEqual(clickDay(one, "2026-12-01"), { from: "2026-12-01", to: "2026-12-10" });
  assert.deepEqual(clickDay(one, "2026-12-10"), { from: "2026-12-10", to: "2026-12-10" });
  assert.deepEqual(clickDay({ from: "2026-12-01", to: "2026-12-10" }, "2026-12-05"), { from: "2026-12-05", to: "" });
  const g = monthGrid(2026, 11); assert.equal(g.length % 7, 0); assert.equal(g[1], "2026-12-01"); assert.equal(g.filter(Boolean).length, 31);
  const l = buildLibrary([], [bill(1, { dateFull: "01-Dec-2026" }), bill(2, { dateFull: "28-Dec-2026" }), bill(3, { dateFull: "29-Dec-2026" })], ok);
  assert.deepEqual(filterLibrary(l, { ...NO_FILTER, from: "2026-12-01", to: "2026-12-28" }).map((e) => e.billId), [2, 1]);
});

test("the button: added for every record whatever its status, open for a new file, a look first when unsure", () => {
  const alias = (v) => (/^s\.?s\.? food/i.test(v) ? "SS Foods" : v);
  const st = (files, bills) => Object.fromEntries(buildLibrary(files, bills, ok, alias).map((e) => [e.fileId || "b" + e.billId, e.saved ? "added" : e.maybe ? "review" : "add"]));
  const url = (n) => `https://drive.google.com/file/d/${ID(n)}/view`, F = (n, v, name, p = "") => file(ID(n), `${p}FY 2026-27/${v}/December`, name);
  // pending, under review, rejected, posted, posted without a number: all are records
  assert.deepEqual(st([1, 2, 3, 4, 5].map((n) => F(n, "X", `0${n}-12-2026_N${n}.jpg`)), [bill(1, {}, { driveUrl: url(1) }), bill(2, {}, { driveUrl: url(2), review: true }), bill(3, { voided: true }, { driveUrl: url(3) }), bill(4, { voided: true }, { driveUrl: url(4), uploaded: true, pactDocNo: "STI-1" }), bill(5, { voided: true }, { driveUrl: url(5), uploaded: true })]),
    { [ID(1)]: "added", [ID(2)]: "added", [ID(3)]: "added", [ID(4)]: "added", [ID(5)]: "added" });
  // no Drive id on the record: the scan's own name, or vendor + number + year, also with another date, spelling or PACT name
  assert.deepEqual(st([F(6, "New", "06-12-2026_Q.jpg")], [bill(9, { scanUrl: `https://x/scans/bills/drive_${ID(6)}.jpg` })]), { [ID(6)]: "added" });
  assert.deepEqual(st([F(7, "S.S. Foods Pvt Ltd", "11-12-2026_a-1.jpg")], [bill(1)]), { [ID(7)]: "added" });
  assert.deepEqual(st([F(7, "SS Foods", "11-05-2025_A-1.jpg").path ? { ...F(7, "SS Foods", "11-05-2025_A-1.jpg") } : 0], [bill(1)]), { [ID(7)]: "add", b1: "added" });   // another year: another bill
  // a look first: vendor alike with the same number; a long number from somebody else. A short number of somebody else is a new bill
  assert.deepEqual(st([F(8, "Amal Armaan Sea Food", "10-12-2026_056.jpg")], [bill(1, { vendor: "Amal Arman Sea-Food", invoice: "056" })]), { [ID(8)]: "review", b1: "added" });
  assert.deepEqual(st([F(8, "Wiser", "10-12-2026_WF-26-27-1592.jpg")], [bill(1, { vendor: "Zeta", invoice: "WF/26-27/1592" })]), { [ID(8)]: "review", b1: "added" });
  assert.deepEqual(st([F(8, "Wiser", "10-12-2026_056.jpg")], [bill(1, { vendor: "Zeta", invoice: "056" })]), { [ID(8)]: "add", b1: "added" });
  assert.deepEqual(st([file(ID(9), "", "scan.pdf", { mime: "application/pdf" })], [bill(1)]), { [ID(9)]: "add", b1: "added" });
  // a PDF with several bills: open until every page is added
  const pg = (id, n, all) => bill(id, { scanUrl: `https://x/scans/bills/drive_${ID(5)}.pdf#page=${n}` }, { driveUrl: url(5), drivePages: all }), pdf = [F(5, "X", "05-12-2026_P.pdf")];
  assert.deepEqual(st(pdf, [pg(1, 1, 3)]), { [ID(5)]: "review" });
  assert.deepEqual(st(pdf, [pg(1, 1, 3), pg(2, 2, 3), pg(3, 3, 3)]), { [ID(5)]: "added" });
});
test("the same invoice is found before adding", () => {
  const recs = [{ id: 1, vendor: "Cosmos Ecofriends", invoice: "26/769", dateFull: "28-Oct-2026" }], v = (x) => (/cosmos/i.test(x) ? "Cosmos Ecofriends" : x);
  const find = (o) => sameInvoice({ id: -1, vendor: "COSMOS ECO FRIENDS", invoice: "26/769..", dateFull: "28-Oct-2026", ...o }, recs, v)?.id;
  assert.equal(find({}), 1); assert.equal(find({ invoice: "26/770" }), undefined); assert.equal(find({ dateFull: "28-Oct-2025" }), undefined); assert.equal(find({ vendor: "SS Foods" }), undefined); assert.equal(find({ invoice: "" }), undefined);
});

// ---- the Google script itself, on a small pretend Drive
function drive() {
  const all = {}, it = (a) => { let i = 0; return { hasNext: () => i < a.length, next: () => a[i++] }; };
  const node = (id, name, parent, mime) => { const n = { id, name, kids: [], up: parent ? [parent] : [], mime, getId: () => id, getName: () => name, getParents: () => it(n.up), getFolders: () => it(n.kids.filter((k) => !k.mime)), getFiles: () => it(n.kids.filter((k) => k.mime)), getMimeType: () => mime, getSize: () => 3, isTrashed: () => false, getDateCreated: () => new Date(0), getLastUpdated: () => new Date(0), getBlob: () => ({ getBytes: () => [1, 2, 3] }), getThumbnail: () => ({ getContentType: () => "image/png", getBytes: () => [1] }), changed: [] };
    for (const k of ["setName", "setTrashed", "moveTo", "createFile", "createFolder"]) n[k] = () => { throw new Error("changed " + name); };
    all[id] = n; if (parent) parent.kids.push(n); return n; };
  const top = node("OUTSIDE", "My Drive"), root = node("ROOT", "Bills", top), fy = node("FY", "FY 2026-27", root), v = node("V", "SS Foods", fy), m = node("M", "December", v);
  node("f1", "❌ 10-12-2026_1.jpg", m, "image/jpeg"); node("f2", "notes.txt", m, "text/plain"); node("secret", "salary.pdf", top, "application/pdf");
  const box = { DriveApp: { getFolderById: (i) => all[i], getFileById: (i) => all[i], searchFiles: () => it([all.f1, all.secret, all.f2]) }, Utilities: { base64Encode: (b) => Buffer.from(b).toString("base64") }, PropertiesService: { getScriptProperties: () => ({ getProperty: () => "s" }) }, ContentService: { MimeType: {}, createTextOutput: (t) => ({ setMimeType: () => JSON.parse(t) }) } };
  vm.runInNewContext(readFileSync(new URL("../gmail/bill-folder.gs", import.meta.url), "utf8"), box);
  return (q) => box.doPost({ postData: { contents: JSON.stringify({ secret: "s", folder: "ROOT", ...q }) } });
}
test("the Drive script lists and gives only bills inside the folder, and changes nothing", () => {
  const post = drive();
  const l = post({ action: "list" });
  assert.deepEqual([l.ok, l.todo, l.files.map((f) => [f.id, f.path])], [true, [], [["f1", "FY 2026-27/SS Foods/December"]]]);
  assert.deepEqual(post({ action: "recent", since: "2026-12-28T00:00:00" }).files.map((f) => f.id), ["f1"]);
  assert.equal(post({ action: "get", id: "f1" }).data, "AQID");
  assert.equal(post({ action: "get", id: "secret" }).ok, false);
  assert.deepEqual(post({ action: "thumbs", ids: ["f1", "secret"] }).thumbs, { f1: "data:image/png;base64,AQ==", secret: "" });
  assert.equal(post({ action: "get", id: "f1", secret: "x" }).ok, false);
  assert.equal(post({ action: "toString" }).ok, false);
});
