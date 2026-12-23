/* FG robot status bar on the FG receipts page (owner 2026-12-10: "add these to the Sukhna dashboard, so I
   don't need Claude's CloudShell or RDP for normal work": online status with last-seen time and version,
   Restart, Update from GitHub, auto-fix). Reads /api/fg-robot every 15 s while #fg is open.
   Buttons only leave a command for the robot on the Lightsail box; it runs it between challans. */
(function(){
  var BAR_ID = 'fgRobotBar', timer = null, last = null, busy = false, msg = '';

  function css(){
    if (document.getElementById('fgRobotCss')) return;
    var s = document.createElement('style'); s.id = 'fgRobotCss';
    s.textContent = '#fgRobotBar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;background:#fff;border:1px solid #e6e9e6;border-radius:12px;padding:8px 12px;margin:0 0 12px;font-size:12px;color:#334155}'
      + '#fgRobotBar .dot{width:9px;height:9px;border-radius:50%;display:inline-block;margin-right:5px;vertical-align:middle}'
      + '#fgRobotBar b{color:#161a17}#fgRobotBar .mut{color:#6b746d}#fgRobotBar .warn{color:#b45309;font-weight:700}#fgRobotBar .bad{color:#b91c1c;font-weight:700}#fgRobotBar .good{color:#15803d;font-weight:700}'
      + '#fgRobotBar .btns{margin-left:auto;display:flex;gap:6px}'
      + '#fgRobotBar button{font:inherit;font-size:11.5px;font-weight:800;border:1px solid #cfd8d1;background:#fff;color:#075c2c;border-radius:7px;padding:3px 10px;cursor:pointer}'
      + '#fgRobotBar button.main{background:#075c2c;border-color:#075c2c;color:#fff}#fgRobotBar button:disabled{opacity:.5;cursor:default}'
      + '#fgRobotBar .line{flex-basis:100%;font-size:11.5px}'
      // WIP / FG (owner 2026-12-19 "this section shift at right"): on a wide screen the section sits on the empty
      // right side of the page header; on a narrow one it stays on top, full width
      + '#fgRobotBar.rbside{gap:6px 9px}#fgRobotBar.rbside .btns{display:contents}#fgRobotBar.rbside button{flex:0 0 auto;overflow:visible}#fgRobotBar.rbside .br{flex-basis:100%;height:0}'
      + '@media (min-width:1250px){#fgRobotBar.rbside{float:right;width:calc(100% - 680px);max-width:880px;box-sizing:border-box;margin:0 0 12px 20px}}'
      // hidden: only the Robot button, at the right of the page's first line
      + '#fgRobotBar.rbslim{float:right;padding:0;margin:-3px 0 4px 12px;border:0;background:none}#fgRobotBar.rbslim button.stop{background:#fef2f2;border-color:#dc2626;color:#b91c1c}#fgRobotBar.rbslim button.off{border-color:#fcd34d;color:#b45309}'
      + '@media print{#fgRobotBar{display:none!important}}';
    document.head.appendChild(s);
  }
  function esc(t){ return String(t == null ? '' : t).replace(/[&<>"]/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function ago(iso){
    var t = Date.parse(iso || ''); if (!isFinite(t)) return '?';
    var s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return s + ' s ago'; if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago'; return Math.round(s / 86400) + ' days ago';
  }
  function when(iso){ var t = new Date(iso || ''); return isNaN(t) ? '' : t.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function short(sha){ return String(sha || '').slice(0, 7); }
  // one Lightsail box (Windows user + PACT login) per module (owner 2026-12-10):
  // FG receipts #fg, Secondary Packing #sp, Material Return to Store #mr
  // 2026-12-11 WIP receipts (no hash / #date=...): the WIP robot moving to the AWS box (WIP-ROBOT-PLAN.md)
  var NAMES = { fg: 'FG robot', sp: 'Secondary Packing robot', mr: 'Material Return robot', wip: 'WIP robot' };
  function mod(){
    var m = /^#(fg|sp|mr)(&|$)/.exec(location.hash); if (m) return m[1];
    return /^(#&?(date=.*)?)?$/.test(location.hash) ? 'wip' : null;
  }
  function onFg(){ var m = mod(); return m ? document.getElementById(m === 'mr' ? 'view-matreturn' : 'view-wip') : null; }

  /* One button (owner 2026-12-19: "hide it all, or give one button if i click the button then show other wise hide").
     WIP and FG: the section is hidden for everyone; a small Robot button at the top right opens it, Hide closes it,
     and a page that is opened again starts hidden. The status is still read every 15 s: when something stops
     posting, the button turns red and says why. Posting and printing never used this section. */
  var open = {};
  function canHide(){ return mod() !== null && mod() !== 'mr'; }   // Secondary Packing too (owner 2026-12-19)
  function isHidden(){ return canHide() && !open[mod()]; }
  window.fgRobotHide = function(on){
    if (!canHide()) return;
    open[mod()] = !on; paint();
    var b = document.getElementById('fgRobotToggle'); if (b) b.focus();
  };
  // What stops posting, or ''. While the office PC robot posts WIP, the AWS robot being off is not a problem.
  function trouble(d){
    if (!d) return '';
    if (!d.ok) return 'status not available';
    var st = d.status || {};
    if (mod() === 'wip'){
      if (d.poster === 'office') return '';
      if (d.poster !== 'aws') return 'WIP switch not readable: nobody posts';
    }
    if (paused(d)) return '';   // Secondary posting off on purpose / FG stopped from this page: orange, not red
    return !d.online ? 'Offline' : !st.armed ? 'posting paused (arm file off)' : !st.pact_open ? 'PACT is not open on the box' : '';
  }
  // Secondary Packing: posting is switched off on purpose for now, so "paused" is a calm orange label, not an alarm.
  function paused(d){ var st = (d && d.ok && d.status) || {}; return (mod() === 'sp' && !!d && d.online && !!st.pact_open && !st.armed) || stopped(d); }
  // FG (owner 2026-12-23 "Stop robot, safe pause, with Start"): stopped from this page; Start takes challans again
  // Secondary Packing too (owner 2026-12-23, same buttons on its robot bar)
  function canStop(){ return mod() === 'fg' || mod() === 'sp'; }
  function stopped(d){ return canStop() && !!d && !!d.ok && !!(d.status || {}).paused; }
  function slim(d){
    var why = trouble(d), off = paused(d);
    return '<button type="button" id="fgRobotToggle" class="' + (why ? 'stop' : off ? 'off' : '') + '" aria-expanded="false" onclick="fgRobotHide(false)" title="Show the robot: status, restart, update">'
      + '<span class="dot" style="background:' + (!d ? '#9ca3af' : why ? '#dc2626' : off ? '#d97706' : '#16a34a') + '"></span>Robot' + (why ? ': ' + esc(why) : stopped(d) ? ': STOPPED (press Start)' : off ? ': posting paused' : '') + '</button>';
  }

  function bar(){
    var el = document.getElementById(BAR_ID);
    if (!el){
      el = document.createElement('div'); el.id = BAR_ID;
    }
    var host = onFg();
    if (host && el.parentNode !== host) host.insertBefore(el, host.firstChild);
    return el;
  }

  function paint(){
    var el = bar(); if (!el) return;
    if (!onFg()){ el.style.display = 'none'; return; }
    el.style.display = '';
    var d = last && last.module === mod() ? last : null;
    // WIP: the office PC robot posts until the AWS one is installed; no bar before its first heartbeat
    if (mod() === 'wip' && !(d && d.ok && d.status)){ el.style.display = 'none'; return; }
    el.className = isHidden() ? 'rbslim' : canHide() ? 'rbside' : '';
    if (isHidden()){ el.innerHTML = slim(d); return; }
    if (!d){ el.innerHTML = '<span class="mut">' + NAMES[mod()] + ': checking…</span>'; return; }
    if (!d.ok){ el.innerHTML = '<span class="mut">' + NAMES[mod()] + ' status not available (' + esc(d.error || 'error') + ').</span>'; return; }
    var st = d.status || {}, v = st.version || {}, lt = st.latest || {}, lc = st.last_command || null, cmd = d.command || null;
    var online = !!d.online;
    // WIP / FG: dates are tooltips (hover), so the section fits on the right side
    var side = canHide(), tip = function(t){ return t ? ' title="' + esc(t) + '"' : ''; };
    var parts = [];
    parts.push('<span><span class="dot" style="background:' + (online ? '#16a34a' : '#dc2626') + '"></span><b>' + NAMES[mod()] + ' (AWS Lightsail): ' + (online ? 'Online' : 'Offline') + '</b></span>');
    if (side) parts.push('<span class="mut"' + tip(when(st.last_seen)) + '>last seen ' + (st.last_seen ? esc(ago(st.last_seen)) : 'never') + '</span>');
    else parts.push('<span class="mut">last seen ' + (st.last_seen ? esc(ago(st.last_seen)) + ' (' + esc(when(st.last_seen)) + ')' : 'never') + '</span>');
    var ver = v.sha ? short(v.sha) : 'not installed by Update yet';
    if (side) parts.push('<span' + tip(v.installed_at ? 'installed ' + when(v.installed_at) : '') + '>version <b>' + esc(ver) + '</b></span>');
    else parts.push('<span>version <b>' + esc(ver) + '</b>' + (v.installed_at ? ' <span class="mut">installed ' + esc(when(v.installed_at)) + '</span>' : '') + '</span>');
    if (side && lt.sha && v.sha !== lt.sha) parts.push('<span class="warn"' + tip(when(lt.date)) + '>update available: ' + esc(short(lt.sha)) + '</span>');
    else if (lt.sha && v.sha !== lt.sha) parts.push('<span class="warn">update available: ' + esc(short(lt.sha)) + (lt.date ? ' (' + esc(when(lt.date)) + ')' : '') + '</span>');
    else if (lt.sha) parts.push('<span class="good">up to date</span>');
    if (online){
      parts.push(st.armed ? '<span class="good">posting ON</span>' : '<span class="warn">posting paused (arm file off)</span>');
      if (stopped(d)) parts.push('<span class="warn"' + tip(st.paused_at ? 'stopped ' + when(st.paused_at) : '') + '>STOPPED from this page' + (st.paused_at ? ' ' + esc(ago(st.paused_at)) : '') + ': no new challan or reprint starts</span>');

      parts.push(st.pact_open ? '<span>PACT open</span>' : '<span class="bad">PACT is not open on the box</span>');
      if (st.busy_ref) parts.push('<span>working on <b>' + esc(st.busy_ref) + '</b> since ' + esc(ago(st.busy_since)) + '</span>');
      else parts.push('<span class="mut">idle, waiting for challans</span>');
    }
    var dis = busy ? ' disabled' : '';
    // WIP handover switch (owner 2026-12-12): which robot posts WIP; read live from the dashboard table.
    if (mod() === 'wip'){
      var po = d.poster;
      parts.push(po === 'aws' ? '<span class="good">WIP posted by: <b>AWS robot</b></span>'
        : po === 'office' ? '<span class="warn">WIP posted by: <b>office PC robot</b> (AWS robot does not post)</span>'
        : '<span class="bad">WIP switch not readable: nobody posts</span>');
      parts.push('<i class="br"></i>');
      if (po === 'aws' || po === 'office')
        parts.push('<span class="btns"><button type="button"' + dis + ' onclick="wipHandover(\'' + (po === 'aws' ? 'office' : 'aws') + '\')" title="Choose which robot posts WIP challans. Only that robot takes challans; one being posted is finished first.">'
          + (po === 'aws' ? 'Hand WIP to office PC robot' : 'Hand WIP to AWS robot') + '</button></span>');
    }
    if (side && mod() !== 'wip') parts.push('<i class="br"></i>');
    parts.push('<span class="btns">'
      + (canStop() ? (stopped(d)
          ? '<button type="button" class="main"' + dis + ' onclick="fgRobotCmd(\'resume\')" title="The robot takes challans and reprints again">Start robot</button>'
          : '<button type="button"' + dis + ' onclick="fgRobotCmd(\'pause\')" title="Safe pause: the robot finishes the challan it is posting now, then takes no new challan or reprint until Start. Nothing is lost.">Stop robot</button>')
        + '<button type="button"' + dis + ' onclick="fgRobotClear()" title="Challans still waiting for the robot are not sent to PACT. They stay on the page as Cleared with a Retry button; nothing is deleted.">Clear pending queue</button>' : '')
      + '<button type="button"' + dis + ' onclick="fgRobotCmd(\'restart\')" title="Stop and start the robot\'s watcher on the box (between challans)">Restart robot</button>'
      + '<button type="button" class="main"' + dis + ' onclick="fgRobotCmd(\'update\')" title="Robot downloads the latest robot code from GitHub, checks it with its tests, installs it and restarts. If any check fails it keeps the old code.">Update robot</button>'
      + (mod() === 'wip' || mod() === 'sp' ? '<button type="button"' + dis + ' onclick="fgRobotCmd(\'dry\')" title="Robot walks one challan in PACT and stops before Save &amp; Add / Post. Nothing is claimed, typed into a saved voucher or posted.">Test run (no save)</button>' : '')
      + (mod() !== 'fg' ? '<button type="button"' + dis + ' onclick="fgRobotCmd(\'explore\')" title="Robot opens this module\'s PACT screen, records every field and button with screenshots, and closes it without saving">Explore PACT (read-only)</button>' : '')
      + (mod() === 'fg' ? '<button type="button"' + dis + ' onclick="fgRobotCmd(\'calibrate\',\'small\')" title="The sticker printer at the screen finds the gap again for the small 50 x 50 mm stickers. It feeds a few blank stickers; nothing is printed.">Calibrate small 50x50</button>'
        + '<button type="button"' + dis + ' onclick="fgRobotCmd(\'calibrate\',\'big\')" title="The sticker printer at the screen finds the gap again for the big 100 x 100 mm stickers. It feeds a few blank stickers; nothing is printed.">Calibrate big 100x100</button>' : '')
      + '<button type="button"' + dis + ' onclick="fgRobotCmd(\'rollback\')" title="Put back the robot code from before the last Update, then restart">Roll back</button>'
      + (canHide() ? '<button type="button" id="fgRobotToggle" aria-expanded="true" onclick="fgRobotHide(true)" title="Hide this section. The robot keeps working; the Robot button turns red if posting stops.">Hide</button>' : '')
      + '</span>');
    var lines = [];
    if (cmd && cmd.id && (!lc || lc.id !== cmd.id))
      lines.push('<span class="warn">' + esc(cmd.cmd) + ' sent ' + esc(ago(cmd.at)) + ': waiting for the robot' + (online ? ' (it runs it between challans)' : ' (robot is offline)') + '…</span>');
    if (lc && lc.id){
      var res = lc.result === 'running' ? 'running…' : (lc.ok === false ? '<span class="bad">' + esc(lc.result) + '</span>' : esc(lc.result));
      lines.push('Last command: <b>' + esc(lc.cmd) + '</b> ' + esc(ago(lc.at)) + ' &rarr; ' + res);
    }
    if (st.last_auto && st.last_auto.ref)
      lines.push('Auto-fix: ' + esc(st.last_auto.ref) + ' tried again by itself (' + esc(st.last_auto.n) + ' of 2) ' + esc(ago(st.last_auto.at)) + ' <span class="mut">after: ' + esc(st.last_auto.why) + '</span>');
    if (!online)
      lines.push('<span class="mut">The box starts the robot again by itself within 10 minutes. If the box was restarted, someone must sign in to it once by Remote Desktop and open PACT.</span>');
    if (msg) lines.push(msg);
    el.innerHTML = parts.join('') + lines.map(function(l){ return '<span class="line">' + l + '</span>'; }).join('');
  }

  // The screen this page runs on (owner 2026-12-23): the server shows and commands that screen's own robot.
  // A browser that is not a paired screen sends nothing and gets the module's robot, as before.
  function screenId(){ try { return (JSON.parse(localStorage.getItem('sukhna_device_v1') || '{}') || {}).id || ''; } catch (e) { return ''; } }
  function load(){
    if (!onFg()){ paint(); return; }
    var sid = screenId();
    fetch('/api/fg-robot?module=' + mod() + (sid ? '&device=' + encodeURIComponent(sid) : ''), { cache: 'no-store' }).then(function(r){ return r.json(); }).catch(function(){ return { ok: false, error: 'network' }; })
      .then(function(d){ last = d; paint(); });
  }

  window.fgRobotCmd = function(cmd, size){
    // calibrate (owner 2026-12-21): size = 'small' (50 x 50) or 'big' (100 x 100); the screen this page runs on is named
    var device; try { device = (JSON.parse(localStorage.getItem('sukhna_device_v1') || '{}') || {}).id || undefined; } catch (e) { device = undefined; }
    var ask = {
      restart: 'Restart the ' + NAMES[mod()] + ' on the AWS box?\n\nIt restarts between challans; nothing is posted or changed in PACT.',
      update: 'Update the ' + NAMES[mod()] + ' from GitHub?\n\nThe robot downloads the latest code, runs its tests, installs it and restarts. If any check fails it keeps the old code. It never updates in the middle of a challan.',
      explore: 'Let the robot read this module\'s PACT screen?\n\nIt opens the screen, records every field and button with screenshots, and closes it WITHOUT saving. Nothing is typed or posted. Takes a few minutes; do not use PACT on that box meanwhile.',
      rollback: 'Roll the ' + NAMES[mod()] + ' back to the code it had before the last Update, and restart it?',
      pause: 'Stop the ' + NAMES[mod()] + '?\n\nSafe pause: if it is posting a challan now, it finishes that one first. Then it takes no new challan or reprint until you press Start robot.\nChallans submitted meanwhile wait as Pending; nothing is lost or deleted.',
      resume: 'Start the ' + NAMES[mod()] + ' again?\n\nIt takes the waiting challans and reprints again, oldest first.',
      calibrate: 'Calibrate the sticker printer at the screen for the ' + (size === 'small' ? 'small 50 x 50 mm' : 'big 100 x 100 mm') + ' stickers? Put that sticker roll in the printer first. The printer feeds a few blank stickers to find the gap; nothing is printed and PACT is not touched.'
    }[cmd];
    var ref = '', DRY = { wip: 'DASH-WIP-', sp: 'DASH-SP-' };
    if (cmd === 'dry'){
      ref = String(window.prompt('Test run (no save): which challan? Type its ref, e.g. ' + DRY[mod()] + '123.\n\nThe robot walks it in PACT and stops before Save & Add / Post. Nothing is saved and the challan status does not change.', '') || '').trim().toUpperCase();
      if (ref.indexOf(DRY[mod()]) !== 0 || !/^DASH-(WIP|SP)-\d+$/.test(ref) || busy) return;
      ask = true;
    }
    if (!ask || busy || (cmd !== 'dry' && !window.confirm(ask))) return;
    busy = true; msg = 'Sending ' + cmd + '…'; paint();
    fetch('/api/fg-robot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd: cmd, module: mod(), ref: ref || undefined, size: cmd === 'calibrate' ? size : undefined, device: device }) })
      .then(function(r){ return r.json(); }).catch(function(){ return null; })
      .then(function(d){
        busy = false;
        msg = d && d.ok ? (cmd === 'pause' ? '<span class="warn">Stop sent: the robot stops after the challan it is on (if any). The bar says STOPPED when it has.</span>'
            : cmd === 'resume' ? '<span class="warn">Start sent: the robot takes challans again within a minute.</span>' : '')
          : d && d.error === 'needs_update' ? '<span class="bad">The robot on the box does not know Stop / Start yet: press Update robot first. Nothing changed.</span>'
          : '<span class="bad">Could not send ' + esc(cmd) + '; try again.</span>';
        load();
      });
  };

  // Owner 2026-12-23 "Clear pending queue (with confirmation, no hard delete)": shows the waiting challans, asks once,
  // then only those (if still waiting) become "Cleared" with a Retry button. A challan being posted is not touched.
  window.fgRobotClear = function(){
    if (busy || !canStop()) return;
    var M = mod();   // the page it was pressed on: its own queue only, also if the person changes page meanwhile
    busy = true; msg = 'Reading the waiting challans…'; paint();
    var post = function(body){
      return fetch('/api/fg-robot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        .then(function(r){ return r.json(); }).catch(function(){ return null; });
    };
    post({ cmd: 'clear_queue', module: M, device: screenId() || undefined }).then(function(d){
      if (!(d && d.ok && d.rows)){ busy = false; msg = '<span class="bad">Could not read the queue; nothing changed. Try again.</span>'; paint(); return; }
      if (!d.rows.length){ busy = false; msg = '<span class="good">No challan is waiting for the robot: nothing to clear.</span>'; paint(); return; }
      var list = d.rows.slice(0, 15).map(function(r){
        return '  ' + r.ref + '  ' + String(r.job_name || '').slice(0, 48) + (r.batch ? '  batch ' + r.batch : '') + (r.qty != null ? '  qty ' + r.qty : '');
      }).join('\n') + (d.rows.length > 15 ? '\n  … and ' + (d.rows.length - 15) + ' more' : '');
      var ok = window.confirm('Clear ' + d.rows.length + ' challan' + (d.rows.length > 1 ? 's' : '') + ' waiting for the ' + NAMES[M] + '?\n\n' + list
        + '\n\nThey will NOT be sent to PACT. Nothing is deleted: each stays on the page as "Cleared" with a Retry button, so it can be sent later.'
        + '\nA challan the robot is posting right now is not touched.');
      if (!ok){ busy = false; msg = ''; paint(); return; }
      msg = 'Clearing…'; paint();
      post({ cmd: 'clear_queue', module: M, device: screenId() || undefined, refs: d.rows.map(function(r){ return r.ref; }) }).then(function(x){
        busy = false;
        msg = x && x.ok ? '<span class="good">' + x.cleared + ' challan' + (x.cleared === 1 ? '' : 's') + ' cleared (Retry on each sends it again).</span>'
            + (x.skipped && x.skipped.length ? ' <span class="mut">Not cleared (the robot had already taken them): ' + esc(x.skipped.join(', ')) + '</span>' : '')
          : '<span class="bad">Could not clear; nothing changed. Try again.</span>';
        load();
        // the challan list shows Cleared at once (same reload the page does after Retry)
        if (x && x.ok && x.cleared && typeof window.wipQueueLoad === 'function') try { window.wipQueueLoad(window.wipCurrentDate, window.wipJobRefreshLists); } catch (e) {}
      });
    });
  };

  window.wipHandover = function(to){
    var ask = to === 'aws'
      ? 'Hand WIP posting to the AWS robot?\n\nFrom now on only the AWS robot takes WIP challans. The office PC robot stops taking new ones (finish any it is posting first).'
      : 'Hand WIP posting to the office PC robot?\n\nThe AWS robot finishes the challan it is posting, then takes no more WIP challans.\nThe office PC robot posts only if it is running and its ARM_WIP file is on; otherwise WIP challans wait as Pending.';
    if (busy || !window.confirm(ask)) return;
    busy = true; msg = 'Switching WIP to the ' + (to === 'aws' ? 'AWS' : 'office PC') + ' robot…'; paint();
    fetch('/api/fg-robot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd: 'handover', module: 'wip', to: to }) })
      .then(function(r){ return r.json(); }).catch(function(){ return null; })
      .then(function(d){
        busy = false;
        msg = d && d.ok ? '<span class="good">WIP is now posted by the ' + (d.poster === 'aws' ? 'AWS' : 'office PC') + ' robot.</span>' : '<span class="bad">Could not switch; nothing changed. Try again.</span>';
        load();
      });
  };

  function start(){
    css(); load();
    if (timer) clearInterval(timer);
    timer = setInterval(function(){ if (!document.hidden) load(); }, 15000);
    window.addEventListener('hashchange', function(){ setTimeout(load, 50); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
