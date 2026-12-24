/* "Calibrate Printer" button beside Settings on the FG and Secondary Packing pages (owner 2026-12-24); not on WIP.
   Lists the sticker printers connected now, sends the calibration to the chosen one only, then says success or failure.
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
  function find(k){ return ((data && data.printers) || []).filter(function(p){ return p.key === k; })[0] || null; }

  function paint(){
    var el = box(); if (!el) return;
    var ps = (data && data.printers) || [], mine = screenId(), dis = busy ? ' disabled' : '';
    el.innerHTML = '<div class="box" role="dialog" aria-modal="true" aria-labelledby="calTitle"><h3 id="calTitle">Calibrate Printer</h3>'
      + '<div class="hint">Choose the printer. It feeds a few blank labels, measures the label size by itself and stops. Only the chosen printer is calibrated.</div>'
      + (!data ? '<p class="hint">Looking for connected printers…</p>'
        : !ps.length ? '<p class="bad">No sticker printer is connected now. Check that the printer is on, its USB cable is in, and the Sukhna Print app is open on that screen.</p>'
        : ps.map(function(p, i){
          return '<div class="calrow' + (p.key === pick ? ' on' : '') + (p.can ? '' : ' no') + '"><label><input type="radio" name="calPick" value="' + i + '"' + (p.key === pick ? ' checked' : '') + (p.can ? dis : ' disabled') + ' onchange="calPick(' + i + ')">'
            + '<span><b>' + esc(p.role || 'Role not set') + '</b> <span class="good">Connected</span><br><span class="hint">' + esc(p.name) + ' on ' + esc(p.screen) + (p.device_id === mine ? ' (this screen)' : '') + '</span>'
            + (p.can ? '' : '<br><span class="bad">' + esc(p.why) + '</span>') + '</span></label>'
            + '<select aria-label="Role of ' + esc(p.name) + ' on ' + esc(p.screen) + '"' + dis + ' onchange="calRole(' + i + ',this.value)"><option value="">Set role…</option>'
            + (data.roles || []).map(function(r){ return '<option' + (r === p.role ? ' selected' : '') + '>' + esc(r) + '</option>'; }).join('') + '</select></div>';
        }).join(''))
      + note
      + '<div class="acts"><button type="button" class="btn"' + dis + ' onclick="calLoad()">Refresh list</button><button type="button" class="btn" onclick="calClose()">Close</button>'
      + '<button type="button" class="btn prim"' + (busy || !find(pick) ? ' disabled' : '') + ' onclick="calSend()">' + (busy ? 'Working…' : 'Calibrate') + '</button></div></div>';
  }

  function load(keep){
    var me = ++run; data = null; if (!keep) note = ''; paint();
    return ask(API).then(function(d){
      if (me !== run || !box()) return;
      data = d && d.ok ? d : { printers: [], roles: [] };
      var can = data.printers.filter(function(p){ return p.can; }), own = can.filter(function(p){ return p.device_id === screenId(); });
      if (!can.some(function(p){ return p.key === pick; })) pick = own.length === 1 ? own[0].key : can.length === 1 ? can[0].key : '';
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
  window.calPick = function(i){ var p = data && data.printers[i]; if (p && p.can && !busy){ pick = p.key; note = ''; paint(); } };
  window.calRole = function(i, role){
    var p = data && data.printers[i]; if (!p || busy) return;
    var me = run; busy = true; paint();
    ask(API, { action: 'role', key: p.key, role: role }).then(function(d){
      if (me !== run) return;
      busy = false;
      note = d && d.ok ? '' : '<div class="calmsg bad" role="status">Role not saved: ' + esc(reason(d)) + '</div>';
      load(true);
    });
  };
  window.calSend = function(){
    var p = find(pick); if (!p || !p.can || busy) return;
    var me = run, who = '<b>' + esc(p.role || p.name) + '</b> on ' + esc(p.screen), t0 = Date.now();
    busy = true; say('wait', 'Sending to ' + who + '…');
    var end = function(ok, html){ if (me !== run) return; busy = false; say(ok ? 'good' : 'bad', html); };
    var fail = function(why){ end(false, '<b>Failed:</b> ' + who + ' was not calibrated: ' + esc(why)); };
    ask(API, { action: 'calibrate', key: p.key }).then(function(d){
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
