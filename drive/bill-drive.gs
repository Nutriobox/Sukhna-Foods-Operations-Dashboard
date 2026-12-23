/**
 * Copies every purchase bill as a PDF into the Drive folder "Sukhna Purchase": one folder a day, the file named with the
 * invoice number. Runs as the owner of that folder, every 5 minutes. Setup: drive/README.md
 */
var FOLDER_ID = '1KVSlQODUgueNWqp9P6yBsUG9uqAQcFme';
var API = 'https://sukhna-purchase-invoice.vercel.app/api/purchase-invoices/drive';

/** Run once by hand and allow access. */
function setup() {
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

function call_(body) {
  var r = UrlFetchApp.fetch(API, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), headers: { Authorization: 'Bearer ' + ScriptApp.getIdentityToken() }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 120));
  return r;
}
