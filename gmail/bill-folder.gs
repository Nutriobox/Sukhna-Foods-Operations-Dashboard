/**
 * Saves each bill added in the dashboard into the Google Drive folder given by BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE:
 *   <folder> / FY 2026-27 / <Vendor> / December / ✅ 18-12-2026_363.jpg
 * ✅ before the name: the bill is posted in PACT. ❌: not posted yet; it turns to ✅ when the bill is posted.
 * Runs as the Google account that deploys it (it needs Editor access to that folder). Setup: gmail/README.md, part 5.
 * Saving a bill only adds files. arrange(), run by hand, moves bills saved in the old order (vendor / year / month) into the
 * new one; only folders left empty and spare copies of a
 * bill that is already there go to the bin.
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

/** Run by hand: puts bills saved as <Vendor> / FY 2026-27 / December into FY 2026-27 / <Vendor> / December. Safe to run again. */
function arrange() {
  var base = DriveApp.getFolderById(FOLDER_ID), qa = base.getFoldersByName('QA_TESTING_DATA'), moved = arrangeIn_(base);
  while (qa.hasNext()) moved += arrangeIn_(qa.next());
  console.log(moved + ' bill(s) moved.');
  return moved;
}

function arrangeIn_(base) {
  var isYear = /^FY \d{4}-\d{2}$/, moved = 0;
  list_(base.getFolders()).forEach(function (vendor) {
    if (isYear.test(vendor.getName())) return; // already in the new order
    list_(vendor.getFolders()).forEach(function (year) {
      if (!isYear.test(year.getName())) return; // not made by the dashboard: left alone (also QA_TESTING_DATA)
      list_(year.getFolders()).forEach(function (month) {
        var files = list_(month.getFiles());
        if (files.length) {
          var to = child_(child_(child_(base, year.getName()), vendor.getName()), month.getName());
          files.forEach(function (f) {
            // the same bill was saved again in the new order meanwhile: the spare copy goes to the bin
            var twin = named_(to, plain_(f.getName())).some(function (x) { return x.getSize() === f.getSize(); });
            if (twin) f.setTrashed(true); else { f.moveTo(to); moved++; }
          });
        }
        dropEmpty_(month);
      });
      dropEmpty_(year);
      dropEmpty_(vendor);
    });
  });
  return moved;
}
var POSTED = '\u2705 ', OPEN = '\u274C ';
function plain_(name) { return name.replace(/^[\u2705\u274C] /, ''); }
/** The files with this name, with or without a mark. */
function named_(dir, name) { return [name, POSTED + name, OPEN + name].reduce(function (all, n) { return all.concat(list_(dir.getFilesByName(n))); }, []); }
function list_(it) { var out = []; while (it.hasNext()) out.push(it.next()); return out; }
function child_(dir, name) { var it = dir.getFoldersByName(name); return it.hasNext() ? it.next() : dir.createFolder(name); }
function dropEmpty_(dir) { if (!dir.getFiles().hasNext() && !dir.getFolders().hasNext()) dir.setTrashed(true); }

function doPost(e) {
  var out;
  try {
    var q = JSON.parse(e.postData.contents), secret = secret_();
    out = !secret || q.secret !== secret ? { ok: false, error: 'The secret does not match the one in the Drive script.' } : q.action === 'arrange' ? { ok: true, moved: arrange() } : saveBill_(q);
  } catch (err) { out = { ok: false, error: String(err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function saveBill_(q) {
  if (!q.name || !Array.isArray(q.folders) || !/^(application\/pdf|image\/(jpeg|png|webp))$/.test(q.type)) return { ok: false, error: 'bad request' };
  var mark = q.posted ? POSTED : OPEN, bytes = Utilities.base64Decode(q.data), lock = LockService.getScriptLock();
  lock.waitLock(30000); // two people adding at once must not make two folders
  try {
    var dir = DriveApp.getFolderById(q.folder);
    q.folders.forEach(function (n) { dir = child_(dir, n); });
    var dot = q.name.lastIndexOf('.'), name = q.name;
    for (var i = 2; i < 100; i++) {
      var same = named_(dir, name);
      if (!same.length) {
        if (q.onlyMark) return { ok: true, found: false };
        var f = dir.createFile(Utilities.newBlob(bytes, q.type, mark + name)); return { ok: true, added: true, marked: true, url: f.getUrl() };
      }
      for (var j = 0; j < same.length; j++) if (same[j].getSize() === bytes.length) {
        // a posted bill stays posted, also when an unposted copy of it is saved again
        if (same[j].getName().indexOf(POSTED) !== 0 && same[j].getName() !== mark + name) same[j].setName(mark + name);
        return { ok: true, added: false, found: true, marked: true, url: same[j].getUrl() };
      }
      name = q.name.slice(0, dot) + ' (' + i + ')' + q.name.slice(dot); // another file for the same bill
    }
    return { ok: false, error: 'There are already 99 files for this bill.' };
  } finally { lock.releaseLock(); }
}

function secret_() { return PropertiesService.getScriptProperties().getProperty('INGEST_SECRET') || LOCAL_SECRET; }
