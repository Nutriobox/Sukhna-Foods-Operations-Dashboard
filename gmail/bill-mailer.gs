/**
 * Sends the scanner's bill PDFs from this Gmail to the Sukhna Foods dashboard, where they appear in the bill inbox.
 * Runs in the mailbox that receives the scans (script.google.com), every 5 minutes. Setup steps: gmail/README.md
 */
var SENDER = 'allsure159';       // who the scans come from
var LOCAL_SECRET = '';            // leave empty in this file; INGEST_SECRET in Script properties is used first
var MAX_RUN_MS = 4 * 60 * 1000;  // Google stops a run after 6 minutes; the rest continues in the next one
var MAX_TRIES = 12;              // about an hour for a page the dashboard cannot read, then it is skipped

/** Run once by hand. Bills received from today onwards are sent. */
function setup() {
  config_();
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'sendBills') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendBills').timeBased().everyMinutes(5).create();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('START')) props.setProperty('START', String(new Date().setHours(0, 0, 0, 0)));
  sendBills();
}

function sendBills() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // the previous run is still working
  try {
    var began = Date.now(), props = PropertiesService.getScriptProperties(), start = Number(props.getProperty('START') || 0);
    var threads = GmailApp.search('from:' + SENDER + ' has:attachment filename:pdf newer_than:14d', 0, 100);
    var mails = [];
    threads.forEach(function (th) {
      th.getMessages().forEach(function (m) {
        if (m.getDate().getTime() >= start && fromScanner_(m)) mails.push({ m: m, th: th });
      });
    });
    mails.sort(function (a, b) { return a.m.getDate() - b.m.getDate(); }); // oldest first
    for (var i = 0; i < mails.length; i++) {
      if (Date.now() - began > MAX_RUN_MS) return;
      sendMail_(mails[i].m, mails[i].th, props, began);
    }
  } finally { lock.releaseLock(); }
}

// Progress is kept per message as {file, page, tries, check}, so a stopped run carries on where it was.
function sendMail_(mail, thread, props, began) {
  var key = 'mail_' + mail.getId(), saved = props.getProperty(key);
  if (saved === 'done') return;
  var at = saved ? JSON.parse(saved) : { file: 0, page: 1, tries: 0, check: false };
  var pdfs = mail.getAttachments({ includeInlineImages: false }).filter(function (a) { return /\.pdf$/i.test(a.getName()); });
  try {
    for (; at.file < pdfs.length; at.file++, at.page = 1) {
      var up = call_({ action: 'upload', message: mail.getId(), file: at.file });
      var put = UrlFetchApp.fetch(up.uploadUrl, { method: 'put', contentType: 'application/pdf', payload: pdfs[at.file].getBytes(), headers: { 'x-upsert': 'true' }, muteHttpExceptions: true });
      if (put.getResponseCode() >= 300) throw new Error('PDF not stored: HTTP ' + put.getResponseCode());
      for (var pages = at.page; at.page <= pages; ) {
        if (Date.now() - began > MAX_RUN_MS) return;
        var r = call_({ action: 'read', message: mail.getId(), file: at.file, page: at.page });
        pages = r.pages;
        if (r.result === 'not_a_bill') at.check = true;
        at.page++; at.tries = 0;
        props.setProperty(key, JSON.stringify(at));
      }
    }
  } catch (e) {
    console.error(mail.getSubject() + ' ' + mail.getDate() + ', PDF ' + (at.file + 1) + ' page ' + at.page + ': ' + e.message);
    // Only a page the dashboard opened but could not read is ever skipped. If the site is down, keep trying.
    if (e.page && ++at.tries >= MAX_TRIES) { at.page++; at.tries = 0; at.check = true; }
    props.setProperty(key, JSON.stringify(at));
    return; // continues in the next run
  }
  props.setProperty(key, 'done');
  label_(thread, at.check ? 'Bill - check by hand' : 'Bill sent');
}

function call_(body) {
  var c = config_();
  var r = UrlFetchApp.fetch(c.url + '/api/email-bills', { method: 'post', contentType: 'application/json', headers: { 'x-ingest-secret': c.secret }, payload: JSON.stringify(body), muteHttpExceptions: true });
  var j; try { j = JSON.parse(r.getContentText()); } catch (e) { throw new Error('dashboard answered HTTP ' + r.getResponseCode()); }
  if (!j.ok) { var err = new Error(j.error || 'HTTP ' + r.getResponseCode()); err.page = !!j.pages; throw err; }
  return j;
}

function config_() {
  var p = PropertiesService.getScriptProperties(), url = (p.getProperty('DASHBOARD_URL') || '').replace(/\/+$/, ''), secret = p.getProperty('INGEST_SECRET') || LOCAL_SECRET;
  if (!/^https:\/\//.test(url) || !secret) throw new Error('Add DASHBOARD_URL and INGEST_SECRET under Project Settings > Script properties.');
  return { url: url, secret: secret };
}

function label_(thread, name) { thread.addLabel(GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name)); }

/**
 * "Fetch Email" in the dashboard asks here (Deploy > New deployment > Web app). Needs the shared secret, and only
 * gives out PDFs and images from the scanner's own mails of the last 30 days.
 */
function doPost(e) {
  var out;
  try {
    var q = JSON.parse(e.postData.contents), secret = PropertiesService.getScriptProperties().getProperty('INGEST_SECRET') || LOCAL_SECRET;
    if (!secret || q.secret !== secret) out = { ok: false, error: 'The secret does not match the one in the mailbox script.' };
    else if (q.action === 'list') out = { ok: true, files: list_() };
    else if (q.action === 'get') out = get_(q.message, q.file);
    else out = { ok: false, error: 'bad request' };
  } catch (err) { out = { ok: false, error: String(err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function list_() {
  var files = [], since = Date.now() - 30 * 24 * 3600 * 1000;
  GmailApp.search('from:' + SENDER + ' has:attachment newer_than:30d', 0, 50).forEach(function (th) {
    th.getMessages().forEach(function (m) {
      if (!fromScanner_(m) || m.getDate().getTime() < since) return;
      m.getAttachments({ includeInlineImages: false }).forEach(function (a, i) {
        var type = typeOf_(a.getName());
        if (type) files.push({ message: m.getId(), file: i, name: a.getName(), type: type, size: a.getSize(), date: m.getDate().getTime() });
      });
    });
  });
  return files.sort(function (a, b) { return b.date - a.date; }).slice(0, 60);
}

function get_(id, file) {
  var m = GmailApp.getMessageById(id), a = m && fromScanner_(m) && m.getAttachments({ includeInlineImages: false })[file];
  var type = a && typeOf_(a.getName());
  return type ? { ok: true, name: a.getName(), type: type, data: Utilities.base64Encode(a.getBytes()) } : { ok: false, error: 'This attachment is no longer in the mailbox.' };
}

function fromScanner_(m) { return m.getFrom().toLowerCase().indexOf(SENDER) >= 0; }
function typeOf_(name) {
  var x = (/\.(pdf|jpe?g|png|webp)$/i.exec(name) || [])[1];
  return x ? { pdf: 'application/pdf', png: 'image/png', webp: 'image/webp' }[x.toLowerCase()] || 'image/jpeg' : null;
}
