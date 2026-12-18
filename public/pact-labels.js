/* PACT labels from the web app (owner 2026-12-18). Shared by Closing Stock (batch-wise report) and Stock
 * Inward. PACT web runs under this site's own address (/PACTALLUSUREWEB/, next.config.mjs), so a PACT window
 * opened here can be driven from this page: open the voucher, Barcode > Print Layout > OK. PACT's label PDF
 * is then laid out one label per 50 x 50 mm page and Chrome's print box opens (printer chosen there once,
 * or no box at all on a PC set up with setup-label-printer.bat). Nothing is saved or posted in PACT. */
(function () {
  "use strict";
  var PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var vis = function (e) { return !!e && e.getBoundingClientRect().width > 0; };

  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script"); s.src = src; s.onload = res;
      s.onerror = function () { rej(new Error("could not load " + src)); }; document.head.appendChild(s);
    });
  }
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return loadScript(PDFJS + "pdf.min.js").then(function () {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js"; return window.pdfjsLib;
    });
  }

  /* Call straight from the click (before any await), or Chrome blocks the window. */
  function openWindow() {
    var n = Math.floor(Math.random() * 6);
    return window.open("/PACTALLUSUREWEB/index.html", "pact-lbl-" + Date.now(),
      "popup=yes,width=1480,height=1000,left=" + (20 + n * 40) + ",top=" + (10 + n * 30));
  }

  async function login(w, onStep) {
    var t0 = Date.now(), pressed = 0, lastPress = 0, asked = false;
    for (;;) {
      await sleep(500);
      if (w.closed) throw new Error("the PACT window was closed");
      var st = null;
      try {
        var d = w.document;
        var u = Array.prototype.find.call(d.querySelectorAll("#txtUserName"), vis);
        var p = Array.prototype.find.call(d.querySelectorAll("#txtPassword"), vis);
        st = { ready: Array.prototype.some.call(d.querySelectorAll(".PACTTabItemTitle"), vis),
               login: !!u || /#\/login/i.test(w.location.hash), filled: !!(u && u.value.trim() && p && p.value) };
      } catch (e) { /* still loading */ }
      var since = Date.now() - t0;
      if (st && st.ready && !st.login) { await sleep(1200); return; }
      if (st && st.login && since > 2000) {
        if (st.filled && pressed < 3 && Date.now() - lastPress > 6000 && !asked) {
          pressed++; lastPress = Date.now(); onStep("Logging in to PACT\u2026");
          try { var b = Array.prototype.find.call(w.document.querySelectorAll("button"), function (x) { return /^\s*log\s*in\s*$/i.test(x.innerText || "") && vis(x); }); if (b) b.click(); } catch (e) { /* retry */ }
        } else if (!st.filled || pressed >= 3) {
          asked = true; onStep("Log in to PACT in the window that opened (tick Remember me). It continues by itself.");
        }
      }
      if (since > (asked ? 5 * 60000 : 90000)) throw new Error(asked ? "nobody logged in to PACT within 5 minutes" : "PACT did not open within 90 s");
    }
  }

  /* job: { form, docNo, expectCode, labelLayout }. Resolves { ok, error, labels }. Closes the window. */
  async function runDocLabels(w, job, onStep) {
    onStep = onStep || function () {};
    try {
      onStep("Opening PACT in this Chrome\u2026");
      await login(w, onStep);
      var code = await (await fetch("/extension/pact-filler.js", { cache: "no-store" })).text();
      var s = w.document.createElement("script"); s.textContent = code; w.document.head.appendChild(s);
      w.addEventListener("message", function (e) { if (e.data && e.data.sukhnaPactStep && e.data.sukhnaPactStep.text) onStep(e.data.sukhnaPactStep.text); });
      if (typeof w.sukhnaDocLabels !== "function") throw new Error("could not start in the PACT window");
      var res = await Promise.race([
        w.sukhnaDocLabels(job),
        (async function () { while (!w.closed) await sleep(1000); return { ok: false, error: "the PACT window was closed before it finished" }; })()
      ]);
      try { w.close(); } catch (e) { /* closed */ }
      if (!res || !res.ok) return { ok: false, error: (res && res.error) || "PACT stopped" };
      onStep("Laying out the labels at 50 x 50 mm\u2026");
      var n = await printPdf(res.labelUrl);
      if (n === 0) return { ok: false, error: 'PACT made an empty label for layout "' + job.labelLayout + '" (try another layout)' };
      return { ok: true, labels: n };
    } catch (e) {
      try { w.close(); } catch (x) { /* closed */ }
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  function printFrame(html, src) {
    document.querySelectorAll("iframe[data-si-labels]").forEach(function (f) { f.remove(); });
    var f = document.createElement("iframe");
    f.setAttribute("data-si-labels", "1");
    f.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0";
    f.onload = function () { setTimeout(function () { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { if (src) window.open(src, "_blank"); } }, 600); };
    if (html != null) f.srcdoc = html; else f.src = src;
    document.body.appendChild(f);
  }

  /* PACT's label PDF: a Letter page per label, the label in one corner. Find the printed area on page 1
   * (all pages share the layout), cut every page to it and put each on its own 50 x 50 mm page.
   * Returns the number of labels (-1 = printed PACT's PDF as it is, 0 = blank). */
  async function printPdf(url) {
    var path = url;
    try { var u = new URL(url, location.origin); path = u.pathname.replace(/^.*?(\/PACTALLUSUREAPI\/)/, "$1") + u.search; } catch (e) { /* keep */ }
    try {
      var lib = await loadPdfJs();
      var pdf = await lib.getDocument({ data: await (await fetch(path, { cache: "no-store" })).arrayBuffer() }).promise;
      var box = null;
      for (var n = 1; n <= Math.min(pdf.numPages, 3) && !box; n++) box = await inkBox(await pdf.getPage(n));
      if (!box) return 0;
      var scale = Math.min(6, Math.max(2, 650 / box.w)), imgs = [];
      for (var k = 1; k <= pdf.numPages; k++) {
        var page = await pdf.getPage(k), vp = page.getViewport({ scale: scale });
        var c = document.createElement("canvas");
        c.width = Math.ceil(box.w * scale); c.height = Math.ceil(box.h * scale);
        var ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -box.x * scale, -box.y * scale] }).promise;
        imgs.push(c.toDataURL("image/png"));
      }
      printFrame('<!doctype html><html><head><title>Labels 50 x 50 mm</title><style>@page{size:50mm 50mm;margin:0}html,body{margin:0;padding:0}' +
        '.l{width:50mm;height:50mm;display:flex;align-items:center;justify-content:center;overflow:hidden;page-break-after:always;break-after:page}' +
        '.l:last-child{page-break-after:auto;break-after:auto}.l img{max-width:48mm;max-height:48mm}</style></head><body>' +
        imgs.map(function (s) { return '<div class="l"><img src="' + s + '"></div>'; }).join("") + "</body></html>", null);
      return imgs.length;
    } catch (e) {
      printFrame(null, path);
      return -1;
    }
  }
  /* printed area of one page, in PDF points from the top left */
  async function inkBox(page) {
    var s = 2, vp = page.getViewport({ scale: s });
    var c = document.createElement("canvas"); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    var ctx = c.getContext("2d", { willReadFrequently: true }); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    var d = ctx.getImageData(0, 0, c.width, c.height).data, x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (var y = 0; y < c.height; y++) for (var x = 0; x < c.width; x++) {
      var i = (y * c.width + x) * 4;
      if (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return null;
    var pad = 4;
    return { x: Math.max(0, x0 / s - pad), y: Math.max(0, y0 / s - pad), w: (x1 - x0) / s + 2 * pad, h: (y1 - y0) / s + 2 * pad };
  }

  window.SukhnaPactLabels = { openWindow: openWindow, runDocLabels: runDocLabels, printPdf: printPdf, login: login };
})();
