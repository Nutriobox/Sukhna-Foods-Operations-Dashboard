/**
 * Copies every purchase bill as a PDF into the Drive folder "Sukhna Purchase": one folder a day, the file named with the
 * invoice number. The bills' items are listed in the Google Sheet "Sukhna Purchase data" in the same folder. Runs as the owner of that folder, every 5 minutes. Setup: drive/README.md
 */
var FOLDER_ID = '1KVSlQODUgueNWqp9P6yBsUG9uqAQcFme';
var OWNER = 'shayali@nutriobox.com';
var API = 'https://sukhna-purchase-invoice.vercel.app/api/purchase-invoices/drive';

/** Run once by hand and allow access. */
function setup() {
  var me = Session.getEffectiveUser().getEmail();
  if (me !== OWNER) throw new Error('You are signed in as ' + me + '. Open this project as ' + OWNER + ' and run setup again.');
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'copyBills') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('copyBills').timeBased().everyMinutes(5).create();
  copyBills();
}

function copyBills() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // the previous run is still working
  try {
    var began = Date.now(), root = DriveApp.getFolderById(FOLDER_ID), failed = [];
    var jobs = JSON.parse(call_({ action: 'list' }).getContentText()).jobs;
    for (var i = 0; i < jobs.length && Date.now() - began < 240000; i++) { // Google stops a run after 6 minutes
      try { copy_(jobs[i], root); } catch (e) { failed.push('bill ' + jobs[i].id + ': ' + e.message); }
    }
    try { sheet_(root); } catch (e) { failed.push('data sheet: ' + e.message); }
    console.log(jobs.length + ' to do, ' + failed.length + ' failed ' + failed.join('; '));
  } finally { lock.releaseLock(); }
}

function copy_(job, root) {
  var file;
  if (job.fileId) file = DriveApp.getFileById(job.fileId).setName(job.name); // the invoice number was corrected
  else {
    var days = root.getFoldersByName(job.folder), day = days.hasNext() ? days.next() : root.createFolder(job.folder);
    var there = day.getFilesByName(job.name); // saved before, but the server was not told
    file = there.hasNext() ? there.next() : day.createFile(call_({ action: 'file', id: job.id }).getBlob().setName(job.name));
  }
  call_({ action: 'saved', id: job.id, fileId: file.getId(), name: job.name, folder: job.folder });
}

/** Writes the bills' items into the sheet's "Bills" tab, only when something changed. That tab is rewritten: notes go in another tab. */
function sheet_(root) {
  var d = JSON.parse(call_({ action: 'data' }).getContentText()), props = PropertiesService.getScriptProperties();
  var sum = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify([d.head, d.rows]), Utilities.Charset.UTF_8));
  var id = props.getProperty('SHEET_ID'), book = null;
  if (id) try { if (!DriveApp.getFileById(id).isTrashed()) book = SpreadsheetApp.openById(id); } catch (e) { /* deleted: make a new one */ }
  if (book && props.getProperty('SHEET_SUM') === sum) return;
  if (!book) {
    book = SpreadsheetApp.create('Sukhna Purchase data');
    DriveApp.getFileById(book.getId()).moveTo(root);
    book.getSheets()[0].setName('Bills');
    props.setProperty('SHEET_ID', book.getId());
  }
  var tab = book.getSheetByName('Bills') || book.insertSheet('Bills', 0), all = [d.head].concat(d.rows).map(function (r) {
    return r.map(function (v) { return typeof v === 'string' && /^[=+\-@']/.test(v) ? "'" + v : v; }); // text, never a formula
  });
  tab.clearContents();
  var box = tab.getRange(1, 1, all.length, d.head.length);
  // Text columns stay text: invoice "1-12" must not turn into a date.
  box.setNumberFormats(all.map(function (r) { return r.map(function (v) { return typeof v === 'number' ? '#,##0.00' : '@'; }); }));
  box.setValues(all);
  tab.setFrozenRows(1);
  props.setProperty('SHEET_SUM', sum);
}

function call_(body) {
  var r = UrlFetchApp.fetch(API, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), headers: { Authorization: 'Bearer ' + ScriptApp.getIdentityToken() }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 120));
  return r;
}
