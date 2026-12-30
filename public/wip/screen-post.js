/* WIP posted from the screen's own PACT (owner 2026-12-30: "if I submit a WIP command from the Momo Screen, Chrome
 * should open on the Momo Screen, not on my personal laptop"; then "build stage 2, post only on Momo").
 * Stage 1, test: "Screen test (no save)" on a WIP challan (screens in TEST_SCREENS) runs /extension/pact-wip.js with
 *   dry:true in the PACT this screen keeps in its page (/pact-panel.js). Nothing can be saved.
 * Stage 2, real post: after Submit, the challans the SERVER gave this screen (items with poster "screen"; the list of
 *   posting screens is SCREEN_POSTERS in src/lib/wip-screen-post-rules.ts, empty = off) are posted here one after the
 *   other, and the result is reported back (/api/wip-inbox screen_done / screen_back). If this screen cannot post a
 *   challan before Post is pressed, it goes back to the office robot; once Post is pressed it is never handed back.
 * Every run is written to client_logs (src "wip-screen-test") so it can be read from the office. */
(function () {
  "use strict";
  // Screens that show the test button (print_devices.id). Momo Area only for now (owner 2026-12-30).
  var TEST_SCREENS = { "b7cd0ab9-ce0c-4e9e-aa5e-a85f5cb8e075": "Momo Area" };
  var DEV_LS = "sukhna_device_v1";   // = FG_DEVICE_LS in /wip/index.html

  function device() {
    try {
      if (typeof window.fgDevice === "function") { var d = window.fgDevice(); if (d && d.id) return d; }
      var x = JSON.parse(localStorage.getItem(DEV_LS) || "null"); return x && x.id ? x : null;
    } catch (e) { return null; }
  }
  function on() { var d = device(); return !!(d && TEST_SCREENS[d.id]); }

  function logLine(msgs) {
    try { fetch("/api/client-log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ src: "wip-screen-test", msgs: msgs }), keepalive: true }); } catch (e) { /* offline */ }
  }
  function esc(t) { return String(t == null ? "" : t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function showResult(title, html, good) {
    var old = document.getElementById("wst-box"); if (old) old.remove();
    var b = document.createElement("div"); b.id = "wst-box";
    b.style.cssText = "position:fixed;inset:0;z-index:2147483600;background:rgba(10,25,14,.55);display:flex;align-items:center;justify-content:center;font:14px system-ui,Segoe UI,Roboto,Arial,sans-serif";
    b.innerHTML = '<div style="background:#fff;border-radius:14px;max-width:640px;width:92vw;max-height:86vh;overflow:auto;padding:20px 22px;box-shadow:0 20px 60px rgba(0,0,0,.4)">'
      + '<div style="font-weight:700;font-size:17px;color:' + (good ? "#1E4221" : "#b42318") + ';margin-bottom:8px">' + esc(title) + '</div>' + html
      + '<div style="text-align:right;margin-top:14px"><button type="button" style="border:0;background:#1E4221;color:#fff;border-radius:8px;padding:8px 18px;font:600 14px inherit;cursor:pointer">Close</button></div></div>';
    b.querySelector("button").onclick = function () { b.remove(); };
    document.body.appendChild(b);
  }

  // The PACT panel + login helper are loaded only when a test is started (other screens load nothing extra).
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script"); s.src = src; s.onload = res;
      s.onerror = function () { rej(new Error("could not load " + src)); }; document.head.appendChild(s);
    });
  }
  async function loadPact() {
    if (!window.SukhnaPactPanel) await loadScript("/pact-panel.js");
    if (!window.SukhnaPactLabels) await loadScript("/pact-labels.js");
  }

  var running = false;
  async function run(entryId) {
    if (running) return;
    var dev = device();
    if (!dev || !TEST_SCREENS[dev.id]) { alert("The screen test is switched on only for: " + Object.keys(TEST_SCREENS).map(function (k) { return TEST_SCREENS[k]; }).join(", ")); return; }
    running = true;
    try { await loadPact(); } catch (e) { running = false; alert("PACT could not be started on this page (" + e.message + "). Reload the page and try again."); return; }
    if (!window.SukhnaPactPanel || !window.SukhnaPactLabels) { running = false; alert("PACT could not be started on this page. Reload the page and try again."); return; }
    var w = window.SukhnaPactPanel.begin("WIP screen test (nothing is saved)");
    var step = function (t) { try { w.__panelStep(t); } catch (e) { /* closed */ } };
    var t0 = Date.now(), res = null, row = null, onMsg = null, ok = false;
    try {
      step("Reading the challan\u2026");
      var r = await fetch("/api/wip-inbox?entry_id=" + encodeURIComponent(entryId), { cache: "no-store" }).then(function (x) { return x.json(); }).catch(function () { return null; });
      if (!r || !r.ok || !r.row) throw new Error("this challan is not in the PACT queue (" + ((r && r.error) || "no answer") + ")");
      row = r.row;
      step("Opening PACT on this screen\u2026");
      await window.SukhnaPactLabels.login(w, step);
      if (typeof w.sukhnaWipPost !== "function") {
        var code = await (await fetch("/extension/pact-wip.js", { cache: "no-store" })).text();
        var sc = w.document.createElement("script"); sc.textContent = code; w.document.head.appendChild(sc);
      }
      if (typeof w.sukhnaWipPost !== "function") throw new Error("the WIP robot could not start inside PACT");
      onMsg = function (e) { if (e.data && e.data.sukhnaPactStep && e.data.sukhnaPactStep.text) step(e.data.sukhnaPactStep.text); };
      w.addEventListener("message", onMsg);
      res = await Promise.race([
        w.sukhnaWipPost({ ref: row.ref, job_name: row.job_name, batch: row.batch, qty: row.qty, production_date: String(row.production_date).slice(0, 10), dry: true }),
        (async function () { while (!w.closed) await new Promise(function (z) { setTimeout(z, 1000); }); return { ok: false, error: "PACT was closed before the test finished" }; })(),
      ]);
      ok = !!(res && res.ok && res.closed !== false);
    } catch (e) {
      res = { ok: false, error: String((e && e.message) || e) };
    } finally {
      if (onMsg) try { w.removeEventListener("message", onMsg); } catch (e) { /* closed */ }
      try { w.__keep(ok); } catch (e) { /* closed */ }
      try { w.close(); } catch (e) { /* closed */ }
      running = false;
    }
    var secs = Math.round((Date.now() - t0) / 1000);
    var head = (row ? row.ref + " " + row.job_name + " Batch " + row.batch + " qty " + row.qty : "entry " + entryId);
    logLine([JSON.stringify({ screen: dev.name, device: dev.id, entry: entryId, head: head, secs: secs, res: res })]);
    var good = !!(res && res.ok);
    var what = !res ? "No answer" : res.status === "not_pending" ? "Job not in PACT's Pending List" : res.ok ? "Test reached its end (nothing saved)" : "Test stopped (nothing saved)";
    var html = '<div style="color:#374151;margin-bottom:8px">' + esc(head) + " &middot; " + secs + " s on this screen</div>"
      + '<div style="margin-bottom:8px"><b>' + esc((res && (res.note || res.error)) || "") + "</b></div>"
      + (res && res.blocked && res.blocked.length ? '<div style="font-size:12px;color:#6b7280;margin-bottom:6px">PACT asked to save ' + res.blocked.length + " time(s); the guard stopped it: " + esc(res.blocked.join(", ")) + "</div>" : "")
      + (res && res.log ? '<details><summary style="cursor:pointer;color:#1E4221">Steps</summary><pre style="white-space:pre-wrap;font-size:12px;color:#374151">' + esc(res.log.join("\n")) + "</pre></details>" : "")
      + '<div style="font-size:12px;color:#6b7280;margin-top:8px">The office robot still posts this challan as before. This test saved nothing in PACT.</div>';
    showResult(what, html, good);
  }

  // ---------- stage 2: real post of the challans the server gave this screen (src/lib/wip-screen-post.ts) ----------
  // The server decides (its list of posting screens); this page only posts what it was given (items with poster "screen").
  var postQ = [], posting = false;
  function report(body) {
    return fetch("/api/wip-inbox", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); }).catch(function () { return null; });
  }
  async function postOne(entryId) {
    var dev = device(); if (!dev) return;
    await loadPact();
    var w = window.SukhnaPactPanel.begin("Posting WIP in PACT on this screen");
    var step = function (t) { try { w.__panelStep(t); } catch (e) { /* closed */ } };
    var t0 = Date.now(), res = null, row = null, onMsg = null;
    try {
      step("Reading the challan\u2026");
      var r = await fetch("/api/wip-inbox?entry_id=" + encodeURIComponent(entryId), { cache: "no-store" }).then(function (x) { return x.json(); }).catch(function () { return null; });
      if (!r || !r.ok || !r.row) throw new Error("challan not found (" + ((r && r.error) || "no answer") + ")");
      row = r.row;
      if (row.status !== "processing") throw new Error("challan is " + row.status + ", not waiting for this screen");
      step("Opening PACT on this screen\u2026");
      await window.SukhnaPactLabels.login(w, step);
      if (typeof w.sukhnaWipPost !== "function") {
        var code = await (await fetch("/extension/pact-wip.js", { cache: "no-store" })).text();
        var sc = w.document.createElement("script"); sc.textContent = code; w.document.head.appendChild(sc);
      }
      if (typeof w.sukhnaWipPost !== "function") throw new Error("the WIP robot could not start inside PACT");
      onMsg = function (e) {
        if (!(e.data && e.data.sukhnaPactStep && e.data.sukhnaPactStep.text)) return;
        var t = e.data.sukhnaPactStep.text; step(t);
        if (/^Posting in PACT/.test(t)) try { w.__panelNoCancel(); } catch (x) { /* closed */ }   // never stop PACT in the middle of a save
      };
      w.addEventListener("message", onMsg);
      res = await Promise.race([
        w.sukhnaWipPost({ ref: row.ref, job_name: row.job_name, batch: row.batch, qty: row.qty, production_date: String(row.production_date).slice(0, 10), dry: false, real: true }),
        (async function () { while (!w.closed) await new Promise(function (z) { setTimeout(z, 1000); }); return { ok: false, posted: "unknown", error: "PACT was closed before it finished" + (w.__endedBy ? " (" + w.__endedBy + ")" : "") }; })(),
      ]);
    } catch (e) {
      res = { ok: false, posted: "no", error: String((e && e.message) || e) };   // before PACT's steps: nothing in PACT
    } finally {
      if (onMsg) try { w.removeEventListener("message", onMsg); } catch (e) { /* closed */ }
      try { w.__keep(!!(res && res.ok)); } catch (e) { /* closed */ }
      try { w.close(); } catch (e) { /* closed */ }
    }
    var ans;
    if (res && res.ok && res.status === "posted") ans = await report({ action: "screen_done", entry_id: entryId, device_id: dev.id, doc: res.doc, readback: res.readback });
    else ans = await report({ action: "screen_back", entry_id: entryId, device_id: dev.id, posted: res && res.posted === "unknown" ? "unknown" : "no", error: (res && res.error) || "stopped" });
    logLine([JSON.stringify({ kind: "post", screen: dev.name, device: dev.id, entry: entryId, ref: row && row.ref, secs: Math.round((Date.now() - t0) / 1000), res: res, server: ans })]);
  }
  async function drain() {
    if (posting) return; posting = true;
    try { while (postQ.length) { var id = postQ.shift(); try { await postOne(id); } catch (e) { /* reported by the server's own stale rule */ } } }
    finally { posting = false; }
  }
  function afterSubmit(items) {
    (items || []).forEach(function (it) { if (it && it.poster === "screen" && it.id && postQ.indexOf(it.id) < 0) postQ.push(it.id); });
    if (postQ.length) drain();
  }

  window.WipScreenPost = { on: on, run: run, device: device, TEST_SCREENS: TEST_SCREENS, afterSubmit: afterSubmit };
  window.wipScreenTest = function (id) { run(id); };
})();
