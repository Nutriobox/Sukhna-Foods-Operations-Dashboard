/**
 * Saves each bill added in the dashboard into the Google Drive folder given by BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE:
 *   <folder> / <Vendor> / FY 2026-27 / December / 18-12-2026_363.jpg
 * Runs as the Google account that deploys it (it needs Editor access to that folder). Setup: gmail/README.md, part 5.
 * It only adds files: nothing in Drive is changed, moved or deleted.
 */
var FOLDER_ID = '1Gm36VyoNMFKFOc6C8z8lTZsjHLJA7hSx'; // only used by setup, to test the access
var LOCAL_SECRET = ''; // leave empty in this file; INGEST_SECRET in Script properties is used first

/** Run once by hand: allows access to Drive and tests that this account may add files to the folder. */
function setup() {
  var me = Session.getEffectiveUser().getEmail(), f;
  try { f = DriveApp.getFolderById(FOLDER_ID); } catch (e) { throw new Error(me + ' cannot open the bills folder. Share it with ' + me + ' as Editor.'); }
  var t = f.createFile('access test.txt', 'test'); t.setTrashed(true); // fails when the account may only view
  if (!secret_()) throw new Error('The secret is missing.');
  console.log('Ready: ' + me + ' can save in "' + f.getName() + '". Now: Deploy > New deployment > Web app.');
}

function doPost(e) {
  var out;
  try {
    var q = JSON.parse(e.postData.contents), secret = secret_();
    out = !secret || q.secret !== secret ? { ok: false, error: 'The secret does not match the one in the Drive script.' } : saveBill_(q);
  } catch (err) { out = { ok: false, error: String(err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function saveBill_(q) {
  if (!q.name || !Array.isArray(q.folders) || !/^(application\/pdf|image\/(jpeg|png|webp))$/.test(q.type)) return { ok: false, error: 'bad request' };
  var bytes = Utilities.base64Decode(q.data), lock = LockService.getScriptLock();
  lock.waitLock(30000); // two people adding at once must not make two folders
  try {
    var dir = DriveApp.getFolderById(q.folder);
    q.folders.forEach(function (n) { var it = dir.getFoldersByName(n); dir = it.hasNext() ? it.next() : dir.createFolder(n); });
    var dot = q.name.lastIndexOf('.'), name = q.name;
    for (var i = 2; i < 100; i++) {
      var same = dir.getFilesByName(name);
      if (!same.hasNext()) { var f = dir.createFile(Utilities.newBlob(bytes, q.type, name)); return { ok: true, added: true, url: f.getUrl() }; }
      while (same.hasNext()) { var s = same.next(); if (s.getSize() === bytes.length) return { ok: true, added: false, url: s.getUrl() }; }
      name = q.name.slice(0, dot) + ' (' + i + ')' + q.name.slice(dot); // another file for the same bill
    }
    return { ok: false, error: 'There are already 99 files for this bill.' };
  } finally { lock.releaseLock(); }
}

function secret_() { return PropertiesService.getScriptProperties().getProperty('INGEST_SECRET') || LOCAL_SECRET; }
