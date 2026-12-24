/* "Calibrate Printer" button beside Settings on the FG and Secondary Packing pages (owner 2026-12-24); not on WIP.
   Lists only the sticker printers connected right now to the screen the page is on (owner 2026-12-24: "only physically
   present printer show, just like printing option"); a browser with no screen chosen sees every connected one.
   Sends the calibration to the chosen one only, then says success or failure.
   The printer finds the label length and gap by itself, so no size is asked. Server: /api/printer-calibrate.
   Nothing here touches PACT or the robots. */
(function(){
  var API = '/api/printer-calibrate', EVERY = 2000, MAX = 90000;   // the server gives up after 60 s; 90 s = server not reachable
  var data = null, pick = '', busy = false, note = '', run = 0;
  var esc = function(t){ return String(t == null ? '' : t).replace(/[&<>"']/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var WHY = {
    busy: 'a calibration is already running on this screen. Wait a minute and try again.',
    not_connected_now: 'this printer is not connected any more. Press Refresh list.',
    not_connected: 'the dashboard is not connected to its database.'
  };
  function screenId(){ try { return (JSON.parse(localStorage.getItem('sukhna_device_v1') || '{}') || {}).id || ''; } catch (e) { return ''; } }
  function ask(url, body){
    return fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' })
      .then(function(r){ return r.json(); }).catch(function(){ return null; });
  }
  function reason(d){ return !d ? 'the dashboard server was not reached. Check the internet and try again.' : d.why || WHY[d.error] || 'the server could not do it (' + (d.error || 'error') + '). Try again.'; }
  function say(kind, html){ note = '<div class="calmsg ' + kind + '" role="status">' + html + '</div>'; paint(); }
  function box(){ return document.getElementById('calBox'); }
  function find(k){ return ((data && data.printers) || []).filter(function(p){ return p.serial === k; })[0] || null; }
  function known(k){ return ((data && data.all) || []).filter(function(p){ return p.serial === k; })[0] || { name: 'Printer', model: '' }; }   // also one not connected now

  function paint(){
    var el = box(); if (!el) return;
    var ps = (data && data.printers) || [], un = (data && data.unnamed) || [], mine = screenId(), dis = busy ? ' disabled' : '';
    var where = function(x){ return esc(x.screen) + (x.device_id === mine ? ' (this screen)' : ''); };
    el.innerHTML = '<div class="box" role="dialog" aria-modal="true" aria-labelledby="calTitle"><h3 id="calTitle">Calibrate Printer</h3>'
      + '<div class="hint">Select the printer, then press Calibrate. It feeds a few blank labels, measures the label size by itself and stops. No other printer is calibrated.</div>'
      + (!data ? '<p class="hint">Looking for printers…</p>'
        : (ps.length ? '<table><thead><tr><th></th><th>Printer</th><th>Model</th><th>Serial no.</th><th>Status</th></tr></thead><tbody>' + ps.map(function(p, i){
            return '<tr class="' + (p.serial === pick ? 'on' : '') + (p.can ? '' : ' no') + '"' + (p.can && !busy ? ' onclick="calPick(' + i + ')"' : '') + '><td><input type="radio" name="calPick" aria-label="' + esc(p.name + ' ' + p.serial) + '"' + (p.serial === pick ? ' checked' : '') + (p.can ? dis : ' disabled') + '></td>'
              + '<td><b>' + esc(p.name) + '</b></td><td>' + esc(p.model) + '</td><td>' + esc(p.serial) + '</td><td>'
              + (p.key ? '<span class="good">Connected</span> <span class="hint">' + where(p) + '</span>' + (p.told ? '' : ' <button type="button" class="lnk"' + dis + ' onclick="event.stopPropagation();calForget(' + i + ')" title="Another printer is plugged in there now: choose again which one it is">Change</button>')
                : '<span class="hint">Not connected</span>') + (p.why ? '<br><span class="bad">' + esc(p.why) + '</span>' : '') + '</td></tr>';
          }).join('') + '</tbody></table>'
          : un.length ? '' : '<p class="calmsg bad">No sticker printer is connected' + (mine ? ' on this screen' : '') + '. Plug one in or switch it on, wait a minute, then press Refresh list.</p>')
        + un.map(function(u, i){
            return '<div class="calnew"><b>' + esc(u.model || 'TSC') + ' printer on ' + where(u) + '</b> ' + (u.why ? '<span class="bad">' + esc(u.why) + '</span>'
              : !u.fits.length ? '<span class="bad">It is none of the printers in the list.</span>'
              : 'Which one is it? <span class="hint">Read the serial number on the printer.</span><div class="calfits">' + u.fits.map(function(n){
                  var p = known(n); return '<button type="button" class="btn"' + dis + ' onclick="calName(' + i + ',\'' + esc(n) + '\')">' + esc(p.name) + ' &middot; ' + esc(n) + '</button>'; }).join('') + '</div>') + '</div>';
          }).join('')
        + ((data.screens) || []).map(function(x, i){
            var sel = function(size, label){
              return '<label>' + label + ' <select' + dis + ' onchange="calUse(' + i + ',\'' + size + '\',this.value)"><option value="">Not chosen</option>' + x.serials.map(function(n){
                var p = known(n); return '<option value="' + esc(n) + '"' + (x[size] === n ? ' selected' : '') + '>' + esc(p.name + ' · ' + p.model + ' · ' + n) + '</option>'; }).join('')
                + (x[size] && x.serials.indexOf(x[size]) < 0 ? '<option value="' + esc(x[size]) + '" selected>' + esc(known(x[size]).name + ' · ' + x[size]) + ' (not connected)</option>' : '') + '</select></label>';
            };
            return '<div class="caluse"><b>Stickers on ' + esc(x.name) + (x.device_id === mine ? ' (this screen)' : '') + '</b>' + sel('big', 'Big 100 x 100 print on') + sel('small', 'Small 50 x 50 print on')
              + '<div class="hint">A sticker prints only on the printer chosen here. With more than one printer on the screen, a size with no printer chosen is not printed.</div></div>';
          }).join(''))
      + note
      + '<div class="acts"><button type="button" class="btn"' + dis + ' onclick="calLoad()">Refresh list</button><button type="button" class="btn" onclick="calClose()">Close</button>'
      + '<button type="button" class="btn prim"' + (busy || !find(pick) ? ' disabled' : '') + ' onclick="calSend()">' + (busy ? 'Working…' : 'Calibrate') + '</button></div></div>';
  }

  function load(keep){
    var me = ++run; data = null; if (!keep) note = ''; paint();
    return ask(API).then(function(d){
      if (me !== run || !box()) return;
      data = d && d.ok ? d : { printers: [], unnamed: [], screens: [] };
      // only what is physically connected, and on a screen only that screen's own printers
      var id = screenId(), here = function(x){ return !id || x.device_id === id; };
      data.all = data.printers || [];
      data.printers = data.all.filter(function(p){ return p.key && here(p); });
      data.unnamed = (data.unnamed || []).filter(here);
      data.screens = (data.screens || []).filter(here);
      var can = data.printers.filter(function(p){ return p.can; }), own = can.filter(function(p){ return p.device_id === screenId(); });
      if (!can.some(function(p){ return p.serial === pick; })) pick = own.length === 1 ? own[0].serial : '';
      if (!(d && d.ok)) say('bad', 'The printer list could not be read: ' + esc(reason(d))); else paint();
    });
  }

  window.calLoad = function(){ if (!busy) load(); };
  window.calOpen = function(){
    if (box()) return;
    var el = document.createElement('div'); el.id = 'calBox'; document.body.appendChild(el);
    busy = false; pick = ''; load();
  };
  window.calClose = function(){ run++; busy = false; var el = box(); if (el) el.remove(); };
  window.calPick = function(i){ var p = data && data.printers[i]; if (p && p.can && !busy){ pick = p.serial; note = ''; paint(); } };
  function name(key, serial){
    if (busy) return;
    var me = run; busy = true; paint();
    ask(API, { action: 'name', key: key, serial: serial }).then(function(d){
      if (me !== run) return;
      busy = false; pick = d && d.ok ? serial : pick;
      note = d && d.ok ? '' : '<div class="calmsg bad" role="status">Not saved: ' + esc(reason(d)) + '</div>';
      load(true);
    });
  }
  window.calUse = function(i, size, serial){
    var x = data && data.screens && data.screens[i]; if (!x || busy) return;
    var me = run; busy = true; paint();
    ask(API, { action: 'use', device_id: x.device_id, size: size, serial: serial }).then(function(d){
      if (me !== run) return;
      busy = false;
      note = d && d.ok ? '' : '<div class="calmsg bad" role="status">Not saved: ' + esc(reason(d)) + '</div>';
      load(true);
    });
  };
  window.calName = function(i, serial){ var u = data && data.unnamed[i]; if (u) name(u.key, serial); };
  window.calForget = function(i){ var p = data && data.printers[i]; if (p && p.key) name(p.key, ''); };
  window.calSend = function(){
    var p = find(pick); if (!p || !p.can || busy) return;
    var me = run, who = '<b>' + esc(p.name) + '</b> (' + esc(p.model + ', ' + p.serial) + ') on ' + esc(p.screen), t0 = Date.now();
    busy = true; say('wait', 'Sending to ' + who + '…');
    var end = function(ok, html){ if (me !== run) return; busy = false; say(ok ? 'good' : 'bad', html); };
    var fail = function(why){ end(false, '<b>Failed:</b> ' + who + ' was not calibrated: ' + esc(why)); };
    ask(API, { action: 'calibrate', serial: p.serial, key: p.key }).then(function(d){
      if (!(d && d.ok)) return fail(reason(d));
      (function look(){
        ask(API + '?id=' + d.id).then(function(s){
          if (me !== run) return;
          if (s && s.ok && s.status === 'done') return end(true, '<b>Success:</b> the calibration was sent to ' + who + '. It feeds a few blank labels and stops at the start of a label. If it did not move or its light is red, check the roll and try again.');
          if (s && s.ok && s.status === 'failed') return fail(s.note);
          if (Date.now() - t0 > MAX) return end(false, '<b>Not confirmed:</b> no answer from the dashboard server. Look at the printer before trying again.');
          setTimeout(look, EVERY);
        });
      })();
    });
  };
})();
