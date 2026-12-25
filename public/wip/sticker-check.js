/* Sticker check (owner 2026-12-25): on a screen where it is switched on, a challan's FG or Secondary stickers print a
   sample of 2 first; the rest waits until the supervisor approves the sample here. A small box at the bottom of the
   FG and Secondary Packing pages shows the challans waiting, with Approve / Reject / Print sample again. It shows only
   when something waits, so the page is as before otherwise. Settings > Sticker check switches it per screen.
   Server: /api/sticker-verify. Nothing here touches PACT, the robots or the posting. */
(function(){
  var API = '/api/sticker-verify', EVERY = 5000;
  var data = null, busy = false, shown = {}, hidden = {}, msg = '';
  var esc = function(t){ return String(t == null ? '' : t).replace(/[&<>"']/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function kind(){ return typeof WK !== 'undefined' && (WK === 'fg' || WK === 'sp') && !(typeof wipIsSample !== 'undefined' && wipIsSample) ? WK : ''; }
  function who(){ try { return (typeof wipOperator === 'function' && wipOperator()) || 'supervisor'; } catch (e) { return 'supervisor'; } }
  function ask(body){
    return fetch(API + (body ? '' : '?recent=' + kind()), body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' })
      .then(function(r){ return r.json(); }).catch(function(){ return null; });
  }
  function pin(){ if (!(data && data.pin)) return ''; var p = window.prompt('Supervisor PIN'); return p == null ? null : p; }
  var WHY = { bad_pin: 'Wrong supervisor PIN.', sample_not_printed: 'The 2 sample stickers have not printed yet: wait for them, then approve.',
    not_held: 'This was already decided (the box refreshes in a few seconds).', not_found: 'Not found any more (the box refreshes in a few seconds).',
    unavailable: 'The server could not do it now: try again.' };
  function act(body, done){
    if (busy) return; busy = true; msg = ''; paint();
    ask(body).then(function(d){
      busy = false;
      msg = d && d.ok ? (done || '') : (d && WHY[d.error]) || 'The server was not reached: check the internet and try again.';
      load();
    });
  }
  window.svApprove = function(id, rest){
    var p = pin(); if (p === null) return;
    act({ action: 'approve', id: id, by: who(), pin: p }, rest ? 'Approved: the remaining ' + rest + ' stickers print now.' : 'Approved.');
  };
  window.svReject = function(id){
    var why = window.prompt('What is wrong with the sample? (the rest will not print)'); if (why == null) return;
    var p = pin(); if (p === null) return;
    act({ action: 'reject', id: id, by: who(), why: why, pin: p }, 'Rejected: the rest will not print. Fix the problem, then press Print sample again.');
  };
  window.svResample = function(id){ act({ action: 'resample', id: id }, 'The 2 sample stickers print again.'); };
  window.svPrintAll = function(id){
    if (!window.confirm('Print all the stickers of this challan as the robot made them, without a sample?')) return;
    var p = pin(); if (p === null) return;
    act({ action: 'printall', id: id, by: who(), pin: p }, 'All stickers print now.');
  };
  window.svHide = function(id){ hidden[id] = true; paint(); };

  function open(c){   // still needs someone, or still printing its rest
    if (c.state === 'approved') return !!c.rest && c.rest.status !== 'printed' && Date.now() - Date.parse(c.at) < 6 * 3600000;
    return Date.now() - Date.parse(c.at) < 48 * 3600000;
  }
  function row(c){
    var n = String(c.n || '').split('+'), a = Number(n[0]) || 2, b = Number(n[1]) || 0;
    var head = '<b>' + esc(c.ref) + '</b> &middot; ' + esc(c.device || 'screen') + (b ? ' &middot; ' + (a + b) + ' stickers' : '');
    var dis = busy ? ' disabled' : '', s = c.sample || {}, line, btn = '';
    if (c.state === 'nosplit'){ line = 'The sample could not be made (' + esc(c.why) + '). Nothing has printed.';
      btn = '<button class="btn prim" onclick="svPrintAll(' + c.id + ')"' + dis + '>Print all</button>'; }
    else if (c.state === 'rejected'){ line = 'Rejected' + (c.by ? ' by ' + esc(c.by) : '') + (c.why ? ': ' + esc(c.why) : '') + '. The rest is not printed.';
      btn = '<button class="btn" onclick="svResample(' + c.id + ')"' + dis + '>Print sample again</button>'; }
    else if (c.state === 'approved'){ line = c.rest && c.rest.status === 'failed' ? 'Approved, but the rest did NOT print: ' + esc(c.rest.note || '') + '. Check the printer, then press Approve again.'
        : 'Approved' + (c.by ? ' by ' + esc(c.by) : '') + ': printing the remaining ' + b + '.';
      if (c.rest && c.rest.status === 'failed') btn = '<button class="btn prim" onclick="svApprove(' + c.id + ',' + b + ')"' + dis + '>Approve again</button>'; }
    else if (s.status === 'printed'){ line = 'Check the 2 sample stickers at the printer.' + (b ? ' ' + b + ' more wait for you.' : '');
      btn = '<button class="btn prim" onclick="svApprove(' + c.id + ',' + b + ')"' + dis + '>Approve' + (b ? ' &amp; print ' + b : '') + '</button> '
        + '<button class="btn" onclick="svReject(' + c.id + ')"' + dis + '>Reject</button>'; }
    else if (s.status === 'failed'){ line = 'The sample did NOT print: ' + esc(s.note || 'no reason given') + '.';
      btn = '<button class="btn" onclick="svResample(' + c.id + ')"' + dis + '>Print sample again</button>'; }
    else line = 'Printing 2 sample stickers&hellip;';
    return '<div style="padding:8px 0;border-top:1px solid #eadfb0"><div style="font-size:13px">' + head
      + ' <a href="javascript:void 0" onclick="svHide(' + c.id + ')" style="float:right;color:#8a7a3a;font-size:12px" title="Hide here (it keeps waiting)">hide</a></div>'
      + '<div style="font-size:13px;margin:3px 0 6px">' + line + '</div>' + btn + '</div>';
  }
  function paint(){
    var list = ((data && data.checks) || []).filter(function(c){ return open(c) && !hidden[c.id]; });
    var el = document.getElementById('svBox');
    if (!list.length && !msg){ if (el) el.remove(); return; }
    if (!el){
      el = document.createElement('div'); el.id = 'svBox'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Sticker check');
      el.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:8500;width:min(380px,92vw);max-height:60vh;overflow:auto;background:#fffbea;border:1px solid #e0b000;border-radius:12px;padding:10px 14px;box-shadow:0 6px 20px rgba(0,0,0,.18);color:#3d3200';
      document.body.appendChild(el);
    }
    el.innerHTML = '<div style="font-weight:700;margin-bottom:2px">Sticker check</div>'
      + (msg ? '<div role="status" style="font-size:13px;margin:4px 0;color:#5a4300">' + esc(msg) + '</div>' : '')
      + list.map(row).join('');
  }
  function load(){
    if (!kind() || document.hidden) return;
    ask(null).then(function(d){ if (d && d.ok){ data = d; paint(); } });
  }
  setInterval(load, EVERY);
  document.addEventListener('visibilitychange', load);
  setTimeout(load, 800);

  /* Settings > Sticker check: on / off per screen */
  window.svSwitchOpen = function(){
    Promise.all([fetch('/api/print-devices?devices=1', { cache: 'no-store' }).then(function(r){ return r.json(); }).catch(function(){ return null; }),
      fetch(API + '?settings=1', { cache: 'no-store' }).then(function(r){ return r.json(); }).catch(function(){ return null; })])
      .then(function(rs){
        var devs = (rs[0] && rs[0].devices) || [], st = rs[1];
        var el = document.getElementById('svSet'); if (el) el.remove();
        el = document.createElement('div'); el.id = 'svSet';
        el.style.cssText = 'position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center';
        var body = !st || !st.ok ? '<p>The setting could not be read now. Try again.</p>'
          : !devs.length ? '<p>No screen is paired.</p>'
          : devs.map(function(v){ var on = !!(st.devices || {})[v.id];
              return '<label style="display:flex;gap:8px;align-items:center;padding:6px 0"><input type="checkbox" data-dev="' + esc(v.id) + '"' + (on ? ' checked' : '') + '> '
                + esc(v.name) + (v.online ? '' : ' <span style="color:#888">(offline)</span>') + '</label>'; }).join('');
        el.innerHTML = '<div class="box" style="background:#fff;border-radius:12px;padding:16px 18px;width:min(420px,94vw)"><h3 style="margin:0 0 4px">Sticker check</h3>'
          + '<div class="hint" style="font-size:13px;color:#555;margin-bottom:8px">On a ticked screen, FG and Secondary stickers print 2 samples first. The rest prints when the supervisor approves them in the box at the bottom of this page. Untick = prints everything at once, as before.'
          + (st && st.ok && !st.pin ? '<br><b>No supervisor PIN is set yet</b> (Vercel setting STICKER_VERIFY_PIN): anyone can approve.' : '') + '</div>'
          + body + '<div id="svSetMsg" style="color:#b91c1c;margin-top:6px"></div>'
          + '<div style="margin-top:12px"><button type="button" class="btn" onclick="document.getElementById(\'svSet\').remove()">Close</button></div></div>';
        document.body.appendChild(el);
        Array.prototype.forEach.call(el.querySelectorAll('input[data-dev]'), function(cb){
          cb.onchange = function(){
            var want = cb.checked, p = st.pin ? window.prompt('Supervisor PIN') : '';
            if (p === null){ cb.checked = !want; return; }
            ask({ action: 'switch', device_id: cb.getAttribute('data-dev'), on: want, pin: p }).then(function(d){
              var m = document.getElementById('svSetMsg');
              if (d && d.ok){ cb.checked = !!d.on; if (m) m.textContent = ''; }
              else { cb.checked = !want; if (m) m.textContent = (d && WHY[d.error]) || 'Not saved: try again.'; }
            });
          };
        });
      });
  };
})();
