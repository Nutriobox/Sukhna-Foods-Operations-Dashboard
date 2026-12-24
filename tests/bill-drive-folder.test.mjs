import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
const { folderId, saveInDrive } = await import("../src/lib/billDriveFolder.ts");
const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
test("the folder id from a share link", () => {
  for (const s of [`https://drive.google.com/drive/folders/${ID}?usp=drive_link`, `"https://drive.google.com/drive/u/0/folders/${ID}"`, `https://drive.google.com/open?id=${ID}`, ID]) assert.equal(folderId(s), ID);
  assert.equal(folderId("C:/Bills"), "");
});
test("sends the bill with its folders; says what is missing", async () => {
  let got;
  const srv = http.createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { got = JSON.parse(b); r.end(got.secret === "s" ? '{"ok":true,"added":true,"url":"u"}' : "<html>"); }); });
  await new Promise((z) => srv.listen(0, z));
  const env = { BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE: ID, GOOGLE_DRIVE_SCRIPT_URL: `http://localhost:${srv.address().port}/exec`, INGEST_SECRET: "s" }, where = { folders: ["A", "FY 2026-27"], name: "18-12-2026_363" };
  assert.deepEqual(await saveInDrive(env, where, ".jpg", Buffer.from("hi")), { ok: true, added: true, url: "u", qa: false });
  assert.deepEqual([got.folder, got.folders, got.name, got.type, Buffer.from(got.data, "base64").toString()], [ID, where.folders, "18-12-2026_363.jpg", "image/jpeg", "hi"]);
  for (const [v, first] of [["YES", "QA_TESTING_DATA"], [" yes ", "QA_TESTING_DATA"], ["NO", "A"], ["", "A"]]) {
    await saveInDrive({ ...env, IS_INVOICE_QA_TEST_DATA: v }, where, ".jpg", Buffer.from("hi"));
    assert.equal(got.folders[0], first, v);
    assert.equal(got.folders.at(-1), "FY 2026-27");
  }
  assert.match((await saveInDrive({ ...env, INGEST_SECRET: "x" }, where, ".jpg", Buffer.from("hi"))).error, /did not answer/);
  srv.close();
  assert.equal(await saveInDrive({}, where, ".jpg", Buffer.from("")), null);
  assert.match((await saveInDrive({ ...env, GOOGLE_DRIVE_SCRIPT_URL: "" }, where, ".jpg", Buffer.from(""))).error, /not set/);
});
