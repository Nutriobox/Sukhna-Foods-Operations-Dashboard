/**
 * Saves every bill fetched in the dashboard into Google Drive, once in each folder below.
 * Runs in the Google account that owns the folders (script.google.com). Setup steps: gmail/README.md, part 4
 * It only adds files: nothing in Drive is ever changed, moved or deleted.
 */
var FOLDERS = ['Scan_Bill', 'Sukhna Purchase']; // names as they stand in My Drive
var LOCAL_SECRET = '';                          // leave empty in this file; INGEST_SECRET in Script properties is used first

/** Run once by hand: gives the script access to Drive, and shows whether both folders were found. */
function setup() {
  FOLDERS.forEach(function (name) { console.log('Found: ' + name + '  ' + folder_(name).getUrl()); });
  if (!secret_()) throw new Error('Add INGEST_SECRET under Project Settings > Script properties.');
  console.log('Ready. Now: Deploy > New deployment > Web app.');
}

function doPost(e) {
  var out;
  try {
    var q = JSON.parse(e.postData.contents), secret = secret_();
    if (!secret || q.secret !== secret) out = { ok: false, error: 'The secret does not match the one in the Drive script.' };
    else if (q.action === 'save') out = save_(q);
    else out = { ok: false, error: 'bad request' };
  } catch (err) { out = { ok: false, error: String(err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function save_(q) {
  if (!q.name || !/^(application\/pdf|image\/(jpeg|png|webp))$/.test(q.type)) return { ok: false, error: 'Only PDFs and images are saved.' };
  var bytes = Utilities.base64Decode(q.data), lock = LockService.getScriptLock();
  lock.waitLock(20000); // two people fetching the same bill at once must not make two copies
  try {
    var folders = FOLDERS.map(folder_); // both must be there before anything is saved
    return { ok: true, folders: folders.map(function (f, i) {
      var same = f.getFilesByName(q.name), there = false;
      while (same.hasNext() && !there) there = same.next().getSize() === bytes.length;
      if (!there) f.createFile(Utilities.newBlob(bytes, q.type, q.name));
      return { name: FOLDERS[i], url: f.getUrl(), added: !there };
    }) };
  } finally { lock.releaseLock(); }
}

function folder_(name) {
  var it = DriveApp.getRootFolder().getFoldersByName(name);
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) return f; }
  throw new Error('The folder "' + name + '" is not in My Drive of this Google account.');
}

function secret_() { return PropertiesService.getScriptProperties().getProperty('INGEST_SECRET') || LOCAL_SECRET; }
