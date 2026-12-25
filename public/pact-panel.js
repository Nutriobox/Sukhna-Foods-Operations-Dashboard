/* One PACT for the screens (owner 2026-12-19: "earlier it took only 40 sec, now 2 minutes").
 * On the Android screens PACT runs in a frame inside the dashboard page (see /pact-labels.js). Starting PACT fresh
 * for every print cost ~35 s (21 MB of PACT to load, then its start-up and login) before the voucher even opened.
 * Now one PACT frame is kept per page, hidden and logged in, and reused for every print; it is started early
 * (SukhnaPactPanel.warm(), called when the bills page opens) so the first print does not wait either.
 * While a print runs, the page is paused behind a card with the step, a timer and Cancel (owner 2026-12-24: only Cancel).
 * begin(title): the timer counts up from 0:00 until the run is complete (owner 2026-12-25: "timer start from 0 till
 * complete"). begin(title, limit) counts down from that many seconds and then goes away. Either way the run itself is
 * never cut off, because stopping PACT in the middle of a save can leave a voucher nobody knows about.
 * PACT itself is shown only when somebody has to log in.
 * After a run that failed, the frame is thrown away so the next run starts from a clean PACT.
 * fresh(ms): throws away a kept PACT that has sat idle longer than ms, because its PACT session may have ended
 * meanwhile (2026-12-25: a bill was posted into a PACT kept since the page was opened). */
(function () {
  if (window.SukhnaPactPanel) return;
  var URL_ = "/PACTALLUSUREWEB/index.html";
  var FONT = "system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif";
  var P = null;   // the kept PACT: { wrap, box, f, card, q, barText, barTime, run }

  function inPanel() {
    var ua = navigator.userAgent || "";
    var app = false; try { app = !!localStorage.getItem("sukhna_device_v1"); } catch (e) { /* no storage */ }
    return app || /Android|; wv\)|Mobile/i.test(ua);
  }
  function alive() { return !!(P && P.wrap.isConnected && P.f.contentWindow); }

  function build() {
    var wrap = document.createElement("div");
    wrap.setAttribute("data-pact-panel", "1");
    // Idle: kept in the page at full size but invisible and untouchable (PACT needs real layout to work).
    wrap.style.cssText = "position:fixed;inset:0;z-index:2147483000;background:rgba(10,25,14,.62);touch-action:none;visibility:hidden;pointer-events:none";
    var box = document.createElement("div");
    box.style.cssText = "position:absolute;inset:3vh 3vw;background:#fff;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.45);display:flex;flex-direction:column;overflow:hidden;opacity:0;pointer-events:none";
    var bar = document.createElement("div");
    bar.style.cssText = "display:flex;align-items:center;gap:10px;padding:8px 12px;background:#1E4221;color:#fff;font:600 14px " + FONT;
    var barText = document.createElement("span"); barText.style.cssText = "flex:1"; barText.textContent = "PACT";
    var barTime = document.createElement("span"); barTime.style.cssText = "font-variant-numeric:tabular-nums;opacity:.85";
    var stopBtn = document.createElement("button");
    stopBtn.textContent = "Cancel"; stopBtn.style.cssText = "border:0;border-radius:7px;padding:6px 12px;font:600 13px " + FONT + ";cursor:pointer";
    bar.appendChild(barText); bar.appendChild(barTime); bar.appendChild(stopBtn);
    var f = document.createElement("iframe");
    f.style.cssText = "flex:1;border:0;width:100%;background:#fff";
    f.src = URL_;
    box.appendChild(bar); box.appendChild(f);
    var card = document.createElement("div");
    card.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:min(440px,90vw);background:#fff;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.4);padding:26px 24px 20px;text-align:center;font:14px " + FONT + ";color:#1f2937";
    card.innerHTML =
      '<style>@keyframes sk-spin{to{transform:rotate(360deg)}}</style>' +
      '<div style="width:46px;height:46px;margin:0 auto 14px;border-radius:50%;border:4px solid #d9e8dc;border-top-color:#1E4221;animation:sk-spin 1s linear infinite"></div>' +
      '<div data-k="title" style="font-weight:700;font-size:17px;color:#1E4221"></div>' +
      '<div data-k="time" style="font:700 40px ' + FONT + ';font-variant-numeric:tabular-nums;margin:10px 0 4px;color:#111">0:00</div>' +
      '<div data-k="step" style="min-height:38px;color:#4b5563;line-height:1.4"></div>' +
      '<div data-k="note" style="font-size:12px;color:#9ca3af;margin:6px 0 16px">Please wait. The screen is paused until this finishes.</div>' +
      '<div style="display:flex;gap:10px;justify-content:center">' +
      '<button data-k="cancel" style="border:0;background:#fee2e2;color:#b91c1c;border-radius:9px;padding:9px 16px;font:600 14px ' + FONT + ';cursor:pointer">Cancel</button>' +
      '<button data-k="save" style="display:none;border:0;background:#059669;color:#fff;border-radius:9px;padding:9px 22px;font:600 14px ' + FONT + ';cursor:pointer">Save</button></div>';
    wrap.appendChild(box); wrap.appendChild(card);
    document.body.appendChild(wrap);
    var p = { wrap: wrap, box: box, f: f, card: card, barText: barText, barTime: barTime, run: null, at: Date.now(),
      q: function (k) { return card.querySelector('[data-k="' + k + '"]'); } };
    p.q("cancel").onclick = stopBtn.onclick = function () { if (p.run) p.run.end(false, "cancel"); };
    return p;
  }
  function kbd(on) { try { P.f.contentWindow.__sukhnaSetKbd(on); } catch (e) { /* not loaded yet */ } }
  function show(why) { if (!P) return; kbd(true); P.box.style.opacity = "1"; P.box.style.pointerEvents = "auto"; P.card.style.display = "none"; P.barText.textContent = why || "PACT"; }
  function hide() { if (!P) return; kbd(false); P.box.style.opacity = "0"; P.box.style.pointerEvents = "none"; P.card.style.display = "block"; }
  function idle() { if (!P) return; P.at = Date.now(); hide(); P.wrap.style.visibility = "hidden"; P.wrap.style.pointerEvents = "none"; }
  function drop() { if (!P) return; try { P.wrap.remove(); } catch (e) { /* gone */ } P = null; }

  /** Start PACT in the background (hidden), so it is loaded and logged in before the first print. */
  function warm() { if (inPanel() && !alive()) { drop(); P = build(); } }
  function fresh(ms) { if (P && !P.run && Date.now() - (P.at || 0) > ms) drop(); }

  /** One run (a print or a post): pauses the page and returns a Window-like handle on the kept PACT.
   *  handle.close() ends the run; it keeps PACT for the next run if the run went well (handle.__keep(true)). */
  function begin(title, limit) {
    if (!alive()) { drop(); P = build(); }
    if (P.run) P.run.end(false, "another");
    var p = P, t0 = Date.now(), gone = false, keep = false, why = "";
    p.q("title").textContent = title || "Working in PACT";
    p.q("step").textContent = "Opening PACT\u2026";
    function clock(s) { return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2); }
    p.q("time").textContent = clock(limit || 0); p.q("time").style.display = ""; p.barTime.textContent = "";
    p.q("note").textContent = "Please wait. The screen is paused until this finishes.";
    var asking = false; p.q("save").style.display = "none"; p.q("save").onclick = null;
    hide(); p.wrap.style.visibility = "visible"; p.wrap.style.pointerEvents = "auto";
    var tick = setInterval(function () {
      var s = Math.floor((Date.now() - t0) / 1000), t = clock(limit ? Math.max(0, limit - s) : s);
      if (limit && s >= limit) {
        t = ""; p.q("time").style.display = "none";
        if (!asking) p.q("note").textContent = "PACT is still working and needs a little longer. Please keep this page open.";
      }
      p.q("time").textContent = t; p.barTime.textContent = t;
    }, 1000);
    var run = { end: function (ok, by) {
      if (gone) return; gone = true; why = by || ""; clearInterval(tick); if (p.run === run) p.run = null;
      if (ok && P === p) idle(); else if (P === p) drop();
    } };
    p.run = run;
    var api = {
      __isPanel: true, __panelShow: show, __panelHide: hide,
      __panelStep: function (t) { if (t && !gone) p.q("step").textContent = String(t); },
      __panelTitle: function (t) { if (t) p.q("title").textContent = String(t); },
      /* Cancel / Save on the card (owner 2026-12-24, instead of Ctrl+S): cb runs once, when Save is pressed. */
      __panelSave: function (cb) {
        if (gone) return;
        var b = p.q("save"); asking = true; b.style.display = "";
        p.q("note").textContent = "Nothing is saved in PACT until you press Save.";
        b.onclick = function () { b.onclick = null; b.style.display = "none"; asking = false; p.q("note").textContent = "Saving. Please keep this page open."; cb(); };
        try { b.focus(); } catch (e) { /* ignore */ }
      },
      __keep: function (ok) { keep = !!ok; },
    };
    return new Proxy({}, {
      get: function (_t, k) {
        if (k === "closed") return gone || !p.wrap.isConnected;
        if (k === "__endedBy") return why;   /* "cancel" = Cancel was pressed, "another" = another job began on this page */
        if (k === "close") return function () { run.end(keep); };
        if (Object.prototype.hasOwnProperty.call(api, k)) return api[k];
        var w = p.f.contentWindow;
        if (!w) return undefined;
        var v = w[k];
        return typeof v === "function" ? v.bind(w) : v;
      },
      set: function (_t, k, v) { if (p.f.contentWindow) p.f.contentWindow[k] = v; return true; },
    });
  }

  window.SukhnaPactPanel = { inPanel: inPanel, warm: warm, fresh: fresh, begin: begin };
})();
