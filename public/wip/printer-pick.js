/* The sticker printer popup of FG and Secondary Packing (owner 2026-12-24: "when staff submit one sort pop up come and
   choose the printer"). Lists only the printers connected to that screen. Nothing is chosen for the operator and nothing
   is sent until a printer is chosen and confirmed; Cancel sends nothing. A screen whose app cannot send to one named
   printer is not asked. Not used on WIP. Server: /api/screen-printers. Nothing here touches PACT or the robots. */
(function(){
  var API = '/api/screen-printers';
  var cur = null;   // the question now open
  var esc = function(t){ return String(t == null ? '' : t).replace(/[&<>"']/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  function close(answer){
    var me = cur; if (!me) return;
    cur = null; clearTimeout(me.wait); document.removeEventListener('keydown', me.key);
    if (me.el) me.el.remove();
    me.cb(answer);
  }

  function paint(){
    var me = cur; if (!me) return;
    if (!me.el){ me.el = document.createElement('div'); me.el.id = 'prPick'; document.body.appendChild(me.el); }
    var d = me.data, o = me.o, list = (d && d.ok && d.printers) || [], screen = d && d.screen ? d.screen : 'this screen';
    var bad = d === undefined ? '' : !(d && d.ok) ? 'The printer list could not be read. Check the internet, then press Check again.'
      : d.online === false ? 'The print app of ' + screen + ' is not answering. Open Sukhna Print on that screen, then press Check again.'
      : !list.length ? 'No label printer is connected on ' + screen + '. Plug one in or switch it on, wait a minute, then press Check again.' : '';
    var ok = !bad && d !== undefined && list.some(function(p){ return p.serial && p.serial === me.pick; });
    me.el.innerHTML = '<div class="box" role="dialog" aria-modal="true" aria-labelledby="prTitle"><h3 id="prTitle">Choose the printer</h3>'
      + (d === undefined ? '<p class="hint">Looking for this screen&rsquo;s printers&hellip;</p>'
        : bad ? '<p class="bad" role="alert">' + esc(bad) + '</p>'
        : '<p class="hint">' + esc(o.what || 'The stickers') + ' will print on the printer you choose on ' + esc(screen) + '.</p>'
          + list.map(function(p, i){
              return '<label class="pr' + (p.serial && p.serial === me.pick ? ' on' : '') + (p.serial ? '' : ' no') + '"><input type="radio" name="prOne" data-i="' + i + '"' + (p.serial && p.serial === me.pick ? ' checked' : '') + (p.serial ? '' : ' disabled') + '>'
                + '<span><b>' + esc(p.name) + '</b><small>' + esc([p.model, p.serial].filter(Boolean).join(' · ')) + (p.why ? ' <em>' + esc(p.why) + '</em>' : '') + '</small></span>'
                + '<i>Connected</i></label>';
            }).join(''))
      + '<div class="acts"><button type="button" class="btn" data-a="no">Cancel</button>'
      + (d === undefined ? '' : '<button type="button" class="btn" data-a="again">Check again</button>')
      + '<button type="button" class="btn prim" data-a="go"' + (ok ? '' : ' disabled') + '>' + esc(o.go || 'Print') + '</button></div></div>';
    me.el.querySelectorAll('input[name="prOne"]').forEach(function(r){
      r.onchange = function(){ var p = list[Number(r.getAttribute('data-i'))]; me.pick = p ? p.serial : ''; paint(); };
    });
    me.el.querySelectorAll('button[data-a]').forEach(function(b){
      b.onclick = function(){
        var a = b.getAttribute('data-a');
        if (a === 'no') return close(null);
        if (a === 'again') return load();
        var p = list.filter(function(x){ return x.serial && x.serial === me.pick; })[0];
        if (p) close({ device_id: d.device_id, serial: p.serial });
      };
    });
  }

  function load(){
    var me = cur; if (!me) return;
    var run = me.run = (me.run || 0) + 1;
    me.data = undefined; if (me.el) paint();
    var q = me.o.device ? 'device=' + encodeURIComponent(me.o.device) : 'ref=' + encodeURIComponent(me.o.ref || '');
    fetch(API + '?' + q, { cache: 'no-store' })
      .then(function(r){ return r.json().catch(function(){ return null; }); }).catch(function(){ return null; })
      .then(function(d){
        if (cur !== me || me.run !== run) return;
        if (d && d.ok && !d.choose) return close(false);   // this screen is not asked: print as before
        me.data = d;
        paint();
      });
  }

  // cb(null) = cancelled, send nothing. cb(false) = this screen is not asked. cb({ device_id, serial }) = the chosen printer.
  window.pickPrinter = function(o, cb){
    if (cur) return;   // already asking: a second press does nothing
    cur = { o: o || {}, cb: cb, pick: '', el: null };
    cur.key = function(e){ if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', cur.key);
    cur.wait = setTimeout(function(){ if (cur && !cur.el) paint(); }, 250);   // a screen that is not asked answers first: no flash
    load();
  };
})();
