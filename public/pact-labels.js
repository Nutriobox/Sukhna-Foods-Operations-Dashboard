/* PACT labels from the web app (owner 2026-12-18). Shared by Closing Stock (batch-wise report) and Stock
 * Inward. PACT web runs under this site's own address (/PACTALLUSUREWEB/, next.config.mjs), so a PACT window
 * opened here can be driven from this page: open the voucher, Barcode > Print Layout > OK. PACT's label PDF
 * is then cut into its labels and laid out for the sticker roll chosen here (50 x 50 two across, or 100 x 100) and Chrome's print box opens (printer chosen there once,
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


  /* PACT in a panel on the screens / Android: one kept, logged-in PACT, see /pact-panel.js. */
  function pactInPanel() { return !!(window.SukhnaPactPanel && window.SukhnaPactPanel.inPanel()); }
  function openPactPanel(url, title) { return window.SukhnaPactPanel.begin(title); }

  /* Call straight from the click (before any await), or Chrome blocks the window. */
  function openWindow(title) {
    if (pactInPanel()) return openPactPanel("/PACTALLUSUREWEB/index.html", title || "Printing labels");
    var n = Math.floor(Math.random() * 6);
    return window.open("/PACTALLUSUREWEB/index.html", "pact-lbl-" + Date.now(),
      "popup=yes,width=1480,height=1000,left=" + (20 + n * 40) + ",top=" + (10 + n * 30));
  }

  /* PACT keeps the saved password itself (Remember me); the box can look empty. Saved user + Remember me ticked
   * is enough to press Log in (2026-12-19). If the press does not log in, the person is asked as before. */
  function rememberOn(d) { return Array.prototype.some.call(d.querySelectorAll("input[type=checkbox]"), function (c) { var l = c.closest("label") || c.parentElement; return c.checked && /remember/i.test((l && l.textContent) || ""); }); }


  /* Speed check (owner 2026-12-19: "do not print anything, just check speed"). Every label run records how long
   * each part took (PACT ready, PACT's label file, stickers made, printed) in client_logs (src si-speed).
   * "Test speed, don't print" (Roll settings, per device) does the whole run except printing. */
  var NOPRINT_KEY = "si-no-print", SPEED = null;
  function noPrint() { try { return localStorage.getItem(NOPRINT_KEY) === "1"; } catch (e) { return false; } }
  function setNoPrint(on) { try { if (on) localStorage.setItem(NOPRINT_KEY, "1"); else localStorage.removeItem(NOPRINT_KEY); } catch (e) { /* no storage */ } }
  function speedStart(what) { SPEED = { t0: Date.now(), what: what || "", marks: [] }; }
  function speedMark(n) { if (SPEED) SPEED.marks.push([n, Date.now()]); }
  function speedText() {
    if (!SPEED) return "";
    var prev = SPEED.t0, parts = SPEED.marks.map(function (m) { var t = Math.round((m[1] - prev) / 100) / 10; prev = m[1]; return m[0] + " " + t + " s"; });
    return parts.join(", ") + " = " + Math.round((Date.now() - SPEED.t0) / 100) / 10 + " s";
  }
  function speedEnd(ok, note) {
    if (!SPEED) return "";
    var t = speedText(), line = (noPrint() ? "TEST " : "") + SPEED.what + " " + (ok ? "ok" : "failed") + ": " + t + (note ? " | " + String(note).slice(0, 200) : "") + (SPEED.server ? " | server: " + SPEED.server : "");
    try { fetch("/api/client-log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ src: "si-speed", msgs: [line] }), keepalive: true }); } catch (e) { /* offline */ }
    SPEED = null; return t;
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
        st = { ready: Array.prototype.some.call(d.querySelectorAll(".PACTTabItemTitle"), vis) && !Array.prototype.some.call(d.querySelectorAll("modal-container"), vis),
               login: !!u || /#\/login/i.test(w.location.hash), filled: !!(u && u.value.trim() && p && (p.value || rememberOn(d))) };
      } catch (e) { /* still loading */ }
      var since = Date.now() - t0;
      if (st && st.ready && !st.login) { if (asked && w.__isPanel) w.__panelHide(); await sleep(1200); return; }
      if (st && st.login && since > 2000) {
        // In the screens' panel, PACT's own page presses Log in (see /PACTALLUSUREWEB/index.html); pressing here too
        // raced it and PACT answered 500 (2026-12-19). Wait for it, then ask a person if still on the login.
        if (w.__isPanel && since < 60000) { /* PACT's page is logging in */ }
        else if (st.filled && !w.__isPanel && pressed < 3 && Date.now() - lastPress > 6000 && !asked) {
          pressed++; lastPress = Date.now(); onStep("Logging in to PACT\u2026");
          try { var b = Array.prototype.find.call(w.document.querySelectorAll("button"), function (x) { return /^\s*log\s*in\s*$/i.test(x.innerText || "") && vis(x); }); if (b) b.click(); } catch (e) { /* retry */ }
        } else if (!st.filled || pressed >= 3 || w.__isPanel) {
          if (!asked && w.__isPanel) w.__panelShow("Log in to PACT (tick Remember me). It continues by itself.");
          asked = true; onStep("Log in to PACT in the window that opened (tick Remember me). It continues by itself.");
        }
      }
      if (since > (asked ? 5 * 60000 : 90000)) throw new Error(asked ? "nobody logged in to PACT within 5 minutes" : "PACT did not open within 90 s");
    }
  }

  /* job: { form, docNo, expectCode, labelLayout }. Resolves { ok, error, labels }. Closes the window. */
  async function runDocLabels(w, job, onStep) {
    var step0 = onStep || function () {}, onMsg = null;
    onStep = function (t) { try { if (w.__isPanel) w.__panelStep(t); } catch (e) { /* closed */ } step0(t); };
    try {
      var pre = job.sheetPreset && SHEET_PRESETS[job.sheetPreset], cur = labelSheet();
      if (pre && !(pre.w === cur.w && pre.h === cur.h && pre.across === cur.across)) SHEET_ONCE = pre;
      speedStart((job.form || "") + " " + (job.docNo || ""));
      onStep("Opening PACT in this Chrome\u2026");
      await login(w, onStep);
      speedMark("PACT ready");
      var code = await (await fetch("/extension/pact-filler.js", { cache: "no-store" })).text();
      var s = w.document.createElement("script"); s.textContent = code; w.document.head.appendChild(s);
      onMsg = function (e) { if (e.data && e.data.sukhnaPactStep && e.data.sukhnaPactStep.text) onStep(e.data.sukhnaPactStep.text); };
      w.addEventListener("message", onMsg);
      if (typeof w.sukhnaDocLabels !== "function") throw new Error("could not start in the PACT window");
      var res = await Promise.race([
        w.sukhnaDocLabels(job),
        (async function () { while (!w.closed) await sleep(1000); return { ok: false, error: "the PACT window was closed before it finished" }; })()
      ]);
      // The panel (screens) stays up, paused with its timer, until the labels are printed.
      if (!w.__isPanel) { try { w.close(); } catch (e) { /* closed */ } }
      speedMark("PACT label file");
      if (!res || !res.ok) { speedEnd(false, res && res.error); return { ok: false, error: (res && res.error) || "PACT stopped" }; }
      try { if (w.__isPanel) w.__keep(true); } catch (e) { /* closed */ }
      onStep("Laying out the labels for " + sheetText() + " stickers\u2026");
      var pr = await printPdfEx(res.labelUrl, job.docNo, onStep);
      var took = speedEnd(!pr.error && pr.labels > 0, pr.error);
      // "Small Label" / "Sticker_Small" print as many stickers as the voucher line's Box_LabelQty (PACT field dcNum17),
      // not its Quantity; when nobody filled Box_LabelQty, PACT makes a blank page (2026-12-19).
      if (pr.labels === 0) return { ok: false, error: /small/i.test(job.labelLayout || "")
        ? 'PACT made 0 stickers: layout "' + job.labelLayout + '" prints the number in Box_LabelQty on the voucher line, and it is empty or 0 on ' + job.docNo + '. Fill Box_LabelQty in PACT, or use FG Label.'
        : 'PACT made an empty label for layout "' + job.labelLayout + '" (try another layout)' };
      if (pr.error) return { ok: false, error: pr.error };
      if (noPrint()) return { ok: false, error: "speed test, nothing printed (" + pr.labels + " stickers): " + took };
      return { ok: true, labels: pr.labels, via: pr.via };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    } finally {
      SHEET_ONCE = null;
      try { if (onMsg) w.removeEventListener("message", onMsg); } catch (x) { /* closed */ }
      try { w.close(); } catch (x) { /* closed */ }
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

  /* ---------------------------------------------------------------- sticker roll (owner 2026-12-18)
   * From the owner's label-print.js. PACT's label PDF can hold several labels side by side on a page, and
   * the roll can be several stickers across. So: every PACT page is cut into its separate labels (PACT's
   * own artwork, nothing redrawn), each label fills its own sticker, and one ROW of stickers is one
   * printed page, as wide as the roll. Sheet settings are per PC (localStorage "si-label-sheet"), in mm:
   *   across  stickers side by side     w, h  sticker size     gap  between the columns
   *   pad     white border inside each sticker     dx, dy  fine shift of the print (right / down) */
  var SHEET_KEY = "si-label-sheet";
  var SHEET_PRESETS = {
    "50x50x2": { across: 2, w: 50, h: 50, gap: 3, pad: 2, dx: 0, dy: 0 },    /* page 103 x 50 mm */
    "100x100": { across: 1, w: 100, h: 100, gap: 0, pad: 3, dx: 0, dy: 0 }   /* page 100 x 100 mm */
  };
  var SHEET_DEFAULTS = SHEET_PRESETS["50x50x2"];
  /* One print on another sticker size (owner 2026-12-19, Closing Stock > Finished Goods: "both 50x50 and 100x100
   * can be printed"): job.sheetPreset uses that preset for this run only; the saved roll is not changed. */
  var SHEET_ONCE = null;
  function labelSheet() {
    if (SHEET_ONCE) { var o = {}; Object.keys(SHEET_ONCE).forEach(function (k) { o[k] = SHEET_ONCE[k]; }); return o; }
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(SHEET_KEY) || "null"); } catch (e) { /* defaults */ }
    if (!saved && SERVER.si && SERVER.si.sheet) saved = SERVER.si.sheet;     /* the roll saved for every screen */
    saved = saved || {};
    var s = {};
    Object.keys(SHEET_DEFAULTS).forEach(function (k) { var v = Number(saved[k]); s[k] = saved[k] != null && saved[k] !== "" && isFinite(v) ? v : SHEET_DEFAULTS[k]; });
    s.across = Math.min(4, Math.max(1, Math.round(s.across)));
    s.w = Math.max(10, s.w); s.h = Math.max(10, s.h); s.gap = Math.max(0, s.gap); s.pad = Math.max(0, s.pad);
    return s;
  }
  function saveLabelSheet(patch) {
    var s = labelSheet(); Object.keys(patch || {}).forEach(function (k) { s[k] = patch[k]; });
    try { localStorage.setItem(SHEET_KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
    try { window.dispatchEvent(new Event("si-label-sheet")); } catch (e) { /* ignore */ }
  }
  function paperOf(s) { return { w: s.across * s.w + (s.across - 1) * s.gap, h: s.h }; }
  function sheetText(s) { s = s || labelSheet(); return s.w + " \u00d7 " + s.h + " mm" + (s.across > 1 ? ", " + s.across + " across" : ""); }

  /* Cut one rendered page into its labels: they sit side by side with a clear white strip between. */
  function splitPageIntoLabels(canvas) {
    var W = canvas.width, H = canvas.height;
    var px = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    var ink = function (x, y) { var i = (y * W + x) * 4; return px[i] < 235 || px[i + 1] < 235 || px[i + 2] < 235; };
    var colInk = new Uint32Array(W), x0 = W, x1 = -1, y0 = H, y1 = -1, x, y;
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) if (ink(x, y)) { colInk[x]++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return [];
    var quiet = Math.max(2, Math.round((y1 - y0 + 1) * 0.012));      /* lets a thin ruled line through */
    var minStrip = Math.max(6, Math.round((x1 - x0 + 1) * 0.025));
    var parts = [], start = x0, run = 0;
    for (x = x0; x <= x1 + 1; x++) {
      var blank = x <= x1 && colInk[x] <= quiet;
      if (blank) { run++; continue; }
      if (run >= minStrip && x <= x1) { parts.push([start, x - run - 1]); start = x; }
      run = 0;
    }
    parts.push([start, x1]);
    /* only trust the cut when the pieces look like copies of one label (similar widths) */
    var widths = parts.map(function (p) { return p[1] - p[0] + 1; }), widest = Math.max.apply(null, widths);
    if (parts.length > 1 && widths.some(function (w) { return w < widest * 0.6; })) parts = [[x0, x1]];
    var pad = 8, out = [];
    parts.forEach(function (p) {
      var a = p[0], b = p[1], t = H, btm = -1;
      for (var yy = y0; yy <= y1; yy++) for (var xx = a; xx <= b; xx++) if (ink(xx, yy)) { if (yy < t) t = yy; btm = yy; break; }
      if (btm < 0) return;
      var sx = Math.max(0, a - pad), sy = Math.max(0, t - pad), ex = Math.min(W - 1, b + pad), ey = Math.min(H - 1, btm + pad);
      var c = document.createElement("canvas"); c.width = ex - sx + 1; c.height = ey - sy + 1;
      var g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(canvas, sx, sy, c.width, c.height, 0, 0, c.width, c.height);
      out.push(c);
    });
    return out;
  }

  /* The print page: one row of stickers per printed page, as wide as the roll. */
  function labelsHtml(images, sheet) {
    var s = sheet || labelSheet(), pageW = paperOf(s).w, rows = [];
    for (var i = 0; i < images.length; i += s.across) rows.push(images.slice(i, i + s.across));
    var css = "@page{size:" + pageW + "mm " + s.h + "mm;margin:0}html,body{margin:0;padding:0}" +
      ".r{width:" + pageW + "mm;height:" + s.h + "mm;display:flex;gap:" + s.gap + "mm;overflow:hidden;page-break-after:always;break-after:page;position:relative;left:" + s.dx + "mm;top:" + s.dy + "mm}" +
      ".r:last-child{page-break-after:auto;break-after:auto}" +
      ".l{flex:none;box-sizing:border-box;width:" + s.w + "mm;height:" + s.h + "mm;padding:" + s.pad + "mm;overflow:hidden}" +
      ".l img{display:block;width:100%;height:100%;object-fit:contain}";
    var body = rows.map(function (r) { return '<div class="r">' + r.map(function (src) { return '<div class="l"><img src="' + src + '"></div>'; }).join("") + "</div>"; }).join("");
    return "<!doctype html><html><head><title>Labels " + s.w + " x " + s.h + " mm, " + s.across + " across</title><style>" + css + "</style></head><body>" + body + "</body></html>";
  }

  /* The same rows as a PDF of exact millimetres, for Chrome's print box on a PC (owner 2026-12-28: a web page printed with
   * Chrome's date, title, address and page number, on the printer's own paper size). A PDF has no browser header, footer
   * or margins, whatever is ticked in the print box, and asks for no scaling. One page = one row of the roll. */
  async function pdfOfRows(images, sheet) {
    var s = sheet || labelSheet(), K = 72 / 25.4, W = paperOf(s).w * K, H = s.h * K, n2 = function (v) { return (Math.round(v * 1000) / 1000).toString(); };
    var enc = new TextEncoder(), objs = [], pics = {}, zip = async function (u8) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer()); };
    var add = function (head, data) { objs.push({ head: head, data: data || null }); return objs.length; };
    add(""); add("");                                             /* 1 catalog, 2 pages: filled in below */
    for (var i = 0; i < images.length; i++) {
      if (pics[images[i]]) continue;                              /* stickers of one batch are the same picture: stored once */
      var im = new Image(); im.src = images[i]; await im.decode();
      var c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight;
      var g = c.getContext("2d", { willReadFrequently: true }); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0);
      var px = g.getImageData(0, 0, c.width, c.height).data, gray = new Uint8Array(c.width * c.height);
      for (var k = 0; k < gray.length; k++) gray[k] = Math.round(px[k * 4] * 0.299 + px[k * 4 + 1] * 0.587 + px[k * 4 + 2] * 0.114);
      var z = await zip(gray);
      pics[images[i]] = { id: add("<</Type/XObject/Subtype/Image/Width " + c.width + "/Height " + c.height + "/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode/Length " + z.length + ">>", z), w: c.width, h: c.height };
    }
    var kids = [], bw = (s.w - 2 * s.pad) * K, bh = (s.h - 2 * s.pad) * K;
    for (var a = 0; a < images.length; a += s.across) {
      var ops = "", res = "";
      images.slice(a, a + s.across).forEach(function (src, col) {
        var q = pics[src], f = Math.min(bw / q.w, bh / q.h), w = q.w * f, h = q.h * f, left = (col * (s.w + s.gap) + s.dx) * K, top = s.dy * K;
        ops += "q " + n2(left) + " " + n2(H - top - s.h * K) + " " + n2(s.w * K) + " " + n2(s.h * K) + " re W n " + n2(w) + " 0 0 " + n2(h) + " " + n2(left + s.pad * K + (bw - w) / 2) + " " + n2(H - top - s.pad * K - (bh - h) / 2 - h) + " cm /P" + q.id + " Do Q\n";
        res += "/P" + q.id + " " + q.id + " 0 R";
      });
      var body = enc.encode(ops), cid = add("<</Length " + body.length + ">>", body);
      kids.push(add("<</Type/Page/Parent 2 0 R/MediaBox[0 0 " + n2(W) + " " + n2(H) + "]/Resources<</XObject<<" + res + ">>>>/Contents " + cid + " 0 R>>"));
    }
    objs[0].head = "<</Type/Catalog/Pages 2 0 R/ViewerPreferences<</PrintScaling/None/PickTrayByPDFSize true>>>>";
    objs[1].head = "<</Type/Pages/Count " + kids.length + "/Kids[" + kids.map(function (x) { return x + " 0 R"; }).join(" ") + "]>>";
    var out = [], at = 0, put = function (x) { var u = typeof x === "string" ? enc.encode(x) : x; out.push(u); at += u.length; }, xref = [];
    put("%PDF-1.7\n");
    objs.forEach(function (o, ix) { xref.push(at); put((ix + 1) + " 0 obj\n" + o.head + "\n"); if (o.data) { put("stream\n"); put(o.data); put("\nendstream\n"); } put("endobj\n"); });
    var start = at;
    put("xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + xref.map(function (x) { return String(x).padStart(10, "0") + " 00000 n \n"; }).join("") + "trailer\n<</Size " + (objs.length + 1) + "/Root 1 0 R>>\nstartxref\n" + start + "\n%%EOF");
    return new Blob(out, { type: "application/pdf" });
  }

  /* Opens the print box for rows of stickers. Stock Inward in Chrome on a PC: the PDF above. Elsewhere: the page as before. */
  var lastPdf = "";
  async function printRows(images, sheet) {
    if (chromeOnly() && navigator.pdfViewerEnabled && typeof CompressionStream === "function") {
      try {
        var url = URL.createObjectURL(await pdfOfRows(images, sheet));
        if (lastPdf) URL.revokeObjectURL(lastPdf);
        lastPdf = url; printFrame(null, url); return;
      } catch (e) { /* the page instead */ }
    }
    printFrame(labelsHtml(images, sheet), null);
  }

  /* Two stickers first (owner 2026-12-28, after 148 wrong rows): until a person has said that one row came out right on this
   * PC with this roll, only the first row is printed and the rest waits for the answer. They are the bill's own stickers, so none
   * is wasted or printed twice. Nothing here touches PACT. */
  var ROW_OK_KEY = "si-label-row-ok";
  function rowSign() { var s = labelSheet(); return ["across", "w", "h", "gap", "pad", "dx", "dy"].map(function (k) { return s[k]; }).join("x"); }
  function rowOk() { try { return localStorage.getItem(ROW_OK_KEY) === rowSign(); } catch (e) { return false; } }
  function setRowOk(on) { try { if (on) localStorage.setItem(ROW_OK_KEY, rowSign()); else localStorage.removeItem(ROW_OK_KEY); } catch (e) { /* asked again next time */ } }
  function printerSteps() {
    var s = labelSheet(), p = paperOf(s), size = p.w + " \u00d7 " + p.h + " mm";
    return '<ol style="margin:6px 0 12px;padding-left:20px">' +
      "<li><b>Windows</b>: Settings \u203a Bluetooth &amp; devices \u203a Printers \u203a the label printer \u203a Printing preferences. Paper / stock: width <b>" + p.w + " mm</b>, height <b>" + p.h + " mm</b>, gap between rows <b>3 mm</b>, orientation <b>Portrait</b>, no rotation. If the size is not in the list, press Label printer setup in Stock Inward and run add-label-paper.</li>" +
      "<li><b>Chrome\u2019s print box</b>: Destination = the label printer. More settings \u203a Paper size = <b>" + size + "</b>, Scale = <b>Default</b> or Custom 100 (not Fit to paper), Pages per sheet 1. Chrome remembers it. Do not use \u201cPrint using system dialog\u201d.</li>" +
      "<li>Moved a little to one side? Roll \u2699 \u203a Shift right / Shift down. Creeps a little more on every row? Calibrate the printer: hold its FEED button as in its manual, so it measures the gap again.</li></ol>";
  }
  function askRow(images, sheet) {
    var old = document.getElementById("si-row-box"); if (old) old.remove();
    var n = sheet.across, rest = images.slice(n), wrap = document.createElement("div"); wrap.id = "si-row-box";
    wrap.style.cssText = "position:fixed;inset:0;background:rgba(16,24,40,.45);z-index:2147483000;display:flex;align-items:center;justify-content:center;font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif;color:#101828";
    var B = "padding:9px 14px;border-radius:8px;cursor:pointer;font:inherit;";
    wrap.innerHTML = '<div role="dialog" aria-label="Check the first stickers" style="background:#fff;border-radius:12px;padding:20px 22px;width:min(560px,94vw);max-height:92vh;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.3)">' +
      '<b style="font-size:17px">Check the first ' + (n > 1 ? n + " stickers" : "sticker") + '</b>' +
      '<p style="margin:8px 0 12px">Only the first row was sent to the print box. Look at it on the roll: is everything inside its own sticker, upright, with the whole QR code, and no date or web address? The other <b>' + rest.length + "</b> print after your answer. This is asked once on this PC for this roll.</p>" +
      '<div data-a="steps" hidden style="border:1px solid #eaecf0;border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:13px"><b>Set this once on this PC, then print the row again</b>' + printerSteps() + "</div>" +
      '<div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button data-a="stop" style="' + B + 'border:1px solid #d0d5dd;background:#fff">Stop here</button><button data-a="no" style="' + B + 'border:1px solid #d0d5dd;background:#fff">No, it is wrong</button>' +
      '<button data-a="again" hidden style="' + B + 'border:1px solid #1E4221;color:#1E4221;background:#fff">Print the row again</button><button data-a="yes" style="' + B + 'border:0;background:#1E4221;color:#fff;font-weight:600">Yes, print the other ' + rest.length + "</button></div></div>";
    document.body.appendChild(wrap);
    wrap.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest("button[data-a]"); if (!b) return;
      var a = b.dataset.a;
      if (a === "stop") wrap.remove();
      else if (a === "no") { wrap.querySelector('[data-a="steps"]').hidden = false; wrap.querySelector('[data-a="again"]').hidden = false; }
      else if (a === "again") printRows(images.slice(0, n), sheet);
      else if (a === "yes") { setRowOk(true); wrap.remove(); printRows(rest, sheet); }
    });
  }
  /* All stickers of a voucher: the first row alone until this PC's row is approved, else everything. */
  async function printStickers(images) {
    var s = labelSheet();
    if (chromeOnly() && images.length > s.across && !rowOk()) { await printRows(images.slice(0, s.across), s); askRow(images, s); return; }
    await printRows(images, s);
  }

  /* PACT's label PDF -> separate label pictures. The printed part of the page is found once (pages share
   * the layout) and only that part is drawn. Speed (owner 2026-12-19, 56 labels took ~60 s on the screens): each
   * page is drawn at about twice the printer's dots (was ~6x, then shrunk), and with onLabel the label canvases
   * go straight to the printer code (no PNG pictures in between), one by one as they are drawn. */
  async function readPactLabels(data, onLabel) {
    var lib = await loadPdfJs();
    var pdf = await lib.getDocument({ data: data }).promise, images = [], box = null, count = 0;
    for (var n = 1; n <= Math.min(pdf.numPages, 3) && !box; n++) box = await inkBox(await pdf.getPage(n));
    if (!box) return onLabel ? 0 : images;
    box = { x: Math.max(0, box.x - 6), y: Math.max(0, box.y - 6), w: box.w + 12, h: box.h + 12 };
    var target = onLabel ? Math.max(700, Math.min(1400, 2 * paperOf(labelSheet()).w * DOTS)) : 2400;
    var scale = Math.max(1.5, Math.min(8, target / Math.max(box.w, box.h)));
    for (var k = 1; k <= pdf.numPages; k++) {
      var page = await pdf.getPage(k);
      var c = document.createElement("canvas"); c.width = Math.ceil(box.w * scale); c.height = Math.ceil(box.h * scale);
      var g = c.getContext("2d", { willReadFrequently: true }); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: page.getViewport({ scale: scale }), transform: [1, 0, 0, 1, -box.x * scale, -box.y * scale] }).promise;
      var parts = splitPageIntoLabels(c);
      for (var j = 0; j < parts.length; j++) {
        count++;
        if (onLabel) await onLabel(parts[j], count, pdf.numPages); else images.push(parts[j].toDataURL("image/png"));
      }
      try { page.cleanup(); } catch (e) { /* old pdf.js */ }
    }
    return onLabel ? count : images;
  }

  /* ---------------------------------------------------------------- USB print bridge (owner 2026-12-18)
   * Android screens: Chrome's print box cannot reach the label printer there. The printer hangs on the
   * "USB Print Bridge" (an address on the Wi-Fi, port 9100), the same one WIP slips use. So the rows of
   * stickers are turned into printer commands here (TSPL, 203 dpi, one picture per row), sent to
   * /api/si-print, and the office print program passes them to the bridge. Per device (localStorage):
   *   si-print-via = { mode: "box" | "bridge", ip }      box = this device's own print box (PCs) */
  var VIA_KEY = "si-print-via", DOTS = 8;
  /* Owner 2026-12-18 "same as the FG print label setting": the Android screens run the Sukhna Print app, like for
   * FG stickers. A page opened inside that app knows its screen (localStorage "sukhna_device_v1", set by the app);
   * other browsers use the screen saved for everyone in Roll settings (server: _print/si-settings.json).
   * Modes: device = that screen's app prints it (default when a screen is known), box = this computer's print box,
   * bridge = through the office print program. A choice made on one browser wins on that browser. */
  var SERVER = { loaded: false, si: { device_id: "", sheet: null }, devices: [], ip: "" };
  function loadServer() {
    if (SERVER.loading) return SERVER.loading;
    SERVER.loading = fetch("/api/si-print?settings=1", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (d) {
      if (d && d.ok) { SERVER.si = d.si || SERVER.si; SERVER.devices = d.devices || []; SERVER.ip = d.ip || ""; }
      SERVER.loaded = true;
      try { window.dispatchEvent(new Event("si-label-sheet")); } catch (e) { /* ignore */ }
      return SERVER;
    }).catch(function () { SERVER.loaded = true; return SERVER; });
    return SERVER.loading;
  }
  function appDevice() { try { var d = JSON.parse(localStorage.getItem("sukhna_device_v1") || "null"); return d && d.id ? d : null; } catch (e) { return null; } }
  /* Stock Inward in Chrome on a PC (owner 2026-12-25: "the in-house app code and setting is different, do not merge
   * anything"): always this computer's own Chrome print box. The in-house app's screens and printers (P1, P2) are not
   * looked at. Inside the in-house app (Android: "; wv)", Windows: Electron) and on Android nothing changes, and the
   * other pages that use this file (Closing Stock, PMR, Outlet dispatch) do not set the flag. */
  function chromeOnly() { return !!window.SUKHNA_LABELS_IN_CHROME && !/; wv\)|Android|Electron/i.test(navigator.userAgent || ""); }
  function printVia() {
    if (chromeOnly()) return { mode: "box", ip: "", device: "", inApp: false, chrome: true };
    var v = {}; try { v = JSON.parse(localStorage.getItem(VIA_KEY) || "{}") || {}; } catch (e) { /* default */ }
    var app = appDevice();
    // A screen that was unpaired (or re-paired under a new id) is skipped, so one re-pairing does not stop every label
    // print (2026-12-19: the Cold Section screen was re-paired and all FG prints failed with "no longer paired").
    var live = function (id) { return !!id && (!SERVER.loaded || SERVER.devices.some(function (x) { return x.id === id; }) || (app && app.id === id)); };
    var tsc = SERVER.devices.filter(function (x) { return x.kind === "android" && (x.printers || []).some(function (p) { return p.connected && /tsc/i.test(p.name + " " + p.maker); }); });
    var dev = [typeof v.device === "string" && v.device, app && app.id, SERVER.si.device_id].filter(live)[0] || (tsc.length === 1 ? tsc[0].id : "") || "";
    var mode = v.mode === "bridge" || v.mode === "box" || v.mode === "device" ? v.mode : (dev ? "device" : "box");
    return { mode: mode, ip: typeof v.ip === "string" && v.ip ? v.ip : SERVER.ip, device: dev, inApp: !!app };
  }
  function deviceName(id) { var d = SERVER.devices.filter(function (x) { return x.id === id; })[0]; return d ? d.name : (appDevice() && appDevice().id === id ? appDevice().name || "this screen" : "screen"); }
  function authHeader() {
    try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (/^sb-.+-auth-token$/.test(k)) { var j = JSON.parse(localStorage.getItem(k) || "null"); var t = j && (j.access_token || (j.currentSession && j.currentSession.access_token)); if (t) return { authorization: "Bearer " + t }; } } } catch (e) { /* none */ }
    return {};
  }
  function saveServer(patch) {
    var si = { device_id: SERVER.si.device_id, sheet: SERVER.si.sheet };
    Object.keys(patch).forEach(function (k) { si[k] = patch[k]; });
    SERVER.si = si;
    return fetch("/api/si-print", { method: "POST", headers: Object.assign({ "content-type": "application/json" }, authHeader()), body: JSON.stringify({ action: "si-settings", si: si }) })
      .then(function (r) { return r.json(); }).catch(function () { return { ok: false, error: "not reachable" }; });
  }
  loadServer();
  function savePrintVia(patch) {
    var v = printVia(); Object.keys(patch || {}).forEach(function (k) { v[k] = patch[k]; });
    try { localStorage.setItem(VIA_KEY, JSON.stringify(v)); } catch (e) { /* ignore */ }
    try { window.dispatchEvent(new Event("si-label-sheet")); } catch (e) { /* ignore */ }
  }
  function loadImg(src) { return new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = function () { rej(new Error("label picture not read")); }; i.src = src; }); }
  /* One row of stickers -> TSPL: black and white picture of the whole row, as wide as the roll. */
  async function rowTspl(srcs, s) {
    var pageW = paperOf(s).w, W = Math.ceil(pageW * DOTS / 8) * 8, H = Math.round(s.h * DOTS), wb = W / 8;
    var c = document.createElement("canvas"); c.width = W; c.height = H;
    var g = c.getContext("2d", { willReadFrequently: true }); g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
    for (var i = 0; i < srcs.length; i++) {
      var img = typeof srcs[i] === "string" ? await loadImg(srcs[i]) : srcs[i];
      var bx = (i * (s.w + s.gap) + s.pad + s.dx) * DOTS, by = (s.pad + s.dy) * DOTS, bw = (s.w - 2 * s.pad) * DOTS, bh = (s.h - 2 * s.pad) * DOTS;
      var k = Math.min(bw / img.width, bh / img.height), dw = img.width * k, dh = img.height * k;
      g.drawImage(img, Math.round(bx + (bw - dw) / 2), Math.round(by + (bh - dh) / 2), Math.round(dw), Math.round(dh));
    }
    var px = g.getImageData(0, 0, W, H).data, bits = new Uint8Array(wb * H);   /* TSPL: bit 1 = white, 0 = black dot */
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var p = (y * W + x) * 4, lum = px[p] * 0.299 + px[p + 1] * 0.587 + px[p + 2] * 0.114;
      if (lum >= 150) bits[y * wb + (x >> 3)] |= 0x80 >> (x & 7);
    }
    var enc = function (t) { var a = new Uint8Array(t.length); for (var j = 0; j < t.length; j++) a[j] = t.charCodeAt(j) & 255; return a; };
    var head = enc("SIZE " + pageW + " mm," + s.h + " mm\r\nGAP 3 mm,0 mm\r\nDIRECTION 1\r\nREFERENCE 0,0\r\nCLS\r\nBITMAP 0,0," + wb + "," + H + ",0,"), tail = enc("\r\nPRINT 1,1\r\n");
    var out = new Uint8Array(head.length + bits.length + tail.length); out.set(head, 0); out.set(bits, head.length); out.set(tail, head.length + bits.length);
    return out;
  }
  function b64(bytes) { var t = "", n = 0x8000; for (var i = 0; i < bytes.length; i += n) t += String.fromCharCode.apply(null, bytes.subarray(i, i + n)); return btoa(t); }
  /* Builds the printer bytes for all rows (one job, at most ~2.6 MB; more rows = several jobs). */
  async function rowsToJobs(images, onStep) {
    var s = labelSheet(), rows = [], jobs = [];
    for (var i = 0; i < images.length; i += s.across) rows.push(images.slice(i, i + s.across));
    var per = Math.max(1, Math.floor(2600000 / (Math.ceil(paperOf(s).w) * Math.round(s.h * DOTS) + 200)));
    for (var a = 0; a < rows.length; a += per) {
      var part = rows.slice(a, a + per), chunks = [], total = 0;
      for (var r = 0; r < part.length; r++) { var t = await rowTspl(part[r], s); chunks.push(t); total += t.length; }
      var all = new Uint8Array(total), o = 0; chunks.forEach(function (ch) { all.set(ch, o); o += ch.length; });
      jobs.push({ rows: part.length, first: a + 1, last: Math.min(rows.length, a + per), total: rows.length, bytes: all });
    }
    return jobs;
  }
  /* Sends label pictures to a screen's Sukhna Print app (like FG stickers). Resolves { ok, error }. */
  /* Which label printer of the screen (owner 2026-12-25: the Cold Section screen has two, and its app prints nothing when
   * a job does not name one). Chosen once per screen and sticker size, remembered in this Chrome, shown next to the
   * label layout. Asked with the popup of the FG page (/wip/printer-pick.js) when none is chosen, or the chosen one is
   * not connected any more. A screen whose app cannot send to one named printer is not asked: as before. */
  var PRN_KEY = "si-print-printer", PICKING = null, PRN_NAMES = {};   // serial -> "P1 (TE244)", for the messages
  function sentTo(name, prn) { return (PRN_NAMES[prn] ? PRN_NAMES[prn] + " on " : "") + name; }
  function prnMap() { try { return JSON.parse(localStorage.getItem(PRN_KEY) || "{}") || {}; } catch (e) { return {}; } }
  function prnId(device) { return device + "|" + (labelSheet().w > 60 ? "big" : "small"); }
  function savePrinter(serial) {
    var via = printVia(), m = prnMap(); if (serial) m[prnId(via.device)] = serial; else delete m[prnId(via.device)];
    try { localStorage.setItem(PRN_KEY, JSON.stringify(m)); } catch (e) { /* no storage: asked each time */ }
    try { window.dispatchEvent(new Event("si-label-sheet")); } catch (e) { /* ignore */ }
  }
  /* { list: [{ serial, name, model }], chosen } of the screen the labels go to; an empty list = nothing to choose. */
  async function printerChoices() {
    await loadServer();
    var via = printVia(), none = { list: [], chosen: "", ask: false };
    if (via.mode !== "device" || !via.device) return none;
    var d = null; try { d = await (await fetch("/api/screen-printers?device=" + encodeURIComponent(via.device), { cache: "no-store" })).json(); } catch (e) { return none; }
    if (!d || !d.ok || !d.choose) return none;
    var list = (d.printers || []).filter(function (p) { return p.serial; }), was = prnMap()[prnId(via.device)] || "";
    list.forEach(function (p) { PRN_NAMES[p.serial] = p.name + (p.model ? " (" + p.model + ")" : ""); });
    if (!d.online) list = [];   // the screen is not answering: what it said last is not a printer that is there now
    return { list: list, ask: true, online: !!d.online, screen: d.screen, chosen: list.some(function (p) { return p.serial === was; }) ? was : list.length === 1 ? list[0].serial : "" };
  }
  /* The serial to print on; "" = the screen is not asked; null = Cancel was pressed. */
  function wantedPrinter() {
    if (PICKING) return PICKING;
    PICKING = (async function () {
      var c = await printerChoices();
      if (c.chosen || !c.ask) return c.chosen;
      // Said at once, never a box that waits: a bill just posted must still be marked as posted.
      NO_PRINTER = "no printer was chosen, nothing was sent";
      if (!c.list.length) { NO_PRINTER = c.online ? "no label printer is plugged into " + c.screen + " by USB: plug it in, switch it on, wait a minute" : c.screen + " is not answering: open the Sukhna Print app on that screen"; return null; }
      if (!window.pickPrinter) await loadScript("/wip/printer-pick.js");
      if (!document.getElementById("prPickCss")) {
        var st = document.createElement("style"); st.id = "prPickCss";
        st.textContent = "#prPick{position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:2147483600;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#101828}#prPick .box{background:#fff;border-radius:14px;padding:18px 20px;width:min(460px,94vw);max-height:90vh;overflow:auto;font-size:14px;box-sizing:border-box}#prPick h3{margin:0 0 4px;font-size:18px}#prPick .hint{color:#6b7280;font-size:12.5px;margin:0 0 10px}#prPick .bad{color:#b91c1c;font-weight:700;line-height:1.45}#prPick .pr{display:flex;align-items:center;gap:12px;border:2px solid #e2e8e4;border-radius:12px;padding:13px 14px;margin:8px 0;cursor:pointer}#prPick .pr.on{border-color:#1E4221;background:#f0fdf4}#prPick .pr.no{opacity:.6;cursor:default}#prPick .pr input{width:22px;height:22px;flex:none;margin:0}#prPick .pr span{flex:1;min-width:0}#prPick .pr b{display:block;font-size:16px}#prPick .pr small{color:#6b7280;font-size:12px}#prPick .pr em{color:#b91c1c;font-style:normal}#prPick .pr i{color:#15803d;font-style:normal;font-weight:700;font-size:12px}#prPick .acts{display:flex;gap:8px;justify-content:flex-end;margin-top:14px;flex-wrap:wrap}#prPick .acts button{border:1px solid #d0d5dd;background:#fff;color:#344054;border-radius:9px;padding:9px 16px;font:600 14px system-ui,Arial,sans-serif;cursor:pointer}#prPick .acts button.prim{background:#1E4221;border-color:#1E4221;color:#fff}#prPick .acts button:disabled{opacity:.45;cursor:default}";
        document.head.appendChild(st);
      }
      var p = await new Promise(function (res) { window.pickPrinter({ device: printVia().device, what: "The " + sheetText() + " stickers", go: "Print" }, res); });
      if (p === null) return null;
      if (!p) return "";
      savePrinter(p.serial);
      return p.serial;
    })();
    var end = function () { PICKING = null; };
    PICKING.then(end, end);
    return PICKING;
  }
  var NO_PRINTER = "no printer was chosen, nothing was sent";

  async function printOnDevice(images, ref, onStep) {
    await loadServer();
    var via = printVia(), s = labelSheet();
    if (!via.device) return { ok: false, error: "no screen chosen for labels (Roll settings)" };
    var prn = await wantedPrinter(); if (prn === null) return { ok: false, error: NO_PRINTER };
    var name = deviceName(via.device), ids = [];
    var jobs = await rowsToJobs(images, onStep);
    for (var j = 0; j < jobs.length; j++) {
      if (onStep) onStep("Sending rows " + jobs[j].first + " to " + jobs[j].last + " of " + jobs[j].total + " to " + name + "\u2026");
      var d;
      try { d = await (await fetch("/api/si-print", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "device", device_id: via.device, printer: prn, ref: ref || "labels", rows: jobs[j].rows, size: s.w > 60 ? "big" : "small", b64: b64(jobs[j].bytes) }) })).json(); }
      catch (e) { return { ok: false, error: "the labels did not reach the dashboard (internet?)" }; }
      if (!d || !d.ok) return { ok: false, error: d && d.error === "screen_not_paired" ? "the screen chosen for labels is no longer paired (Roll settings)" : "the dashboard did not take the labels (" + ((d && d.error) || "error") + ")" };
      ids.push(d.id);
    }
    var t0 = Date.now(), left = ids.slice();
    while (left.length && Date.now() - t0 < 120000) {
      await sleep(2000);
      if (onStep) onStep("Printing on " + name + "\u2026");
      for (var q = left.length - 1; q >= 0; q--) {
        var st = null; try { st = await (await fetch("/api/si-print?req=" + left[q], { cache: "no-store" })).json(); } catch (e) { continue; }
        if (st && st.status === "printed") left.splice(q, 1);
        else if (st && st.status === "failed") return { ok: false, error: name + ": " + (st.note || "did not print") };
      }
    }
    if (left.length) return { ok: false, error: name + " did not print within 2 minutes (is its Sukhna Print app open and online?)" };
    return { ok: true, device: name };
  }

  /* Screens (owner 2026-12-19: "earlier 40 seconds"): stream PACT's labels to the screen's app as they are drawn.
   * The first 2 rows go out at once, then 8 rows a job, so the printer is already printing while the rest are drawn.
   * Resolves { ok, labels, device, error }. */
  async function streamToDevice(data, ref, onStep) {
    await loadServer();
    var via = printVia(), s = labelSheet();
    if (!via.device) return { ok: false, labels: -1, error: "no screen chosen for labels (Roll settings)" };
    var prn = await wantedPrinter(); if (prn === null) return { ok: false, labels: -1, error: NO_PRINTER };
    var name = deviceName(via.device), ids = [], row = [], rows = [], rowNo = 0, sentErr = "";
    var post = async function (part, first) {
      var chunks = [], total = 0;
      for (var r = 0; r < part.length; r++) { var t = await rowTspl(part[r], s); chunks.push(t); total += t.length; }
      var all = new Uint8Array(total), o = 0; chunks.forEach(function (ch) { all.set(ch, o); o += ch.length; });
      var d;
      try { d = await (await fetch("/api/si-print", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "device", device_id: via.device, printer: prn, ref: ref || "labels", rows: part.length, size: s.w > 60 ? "big" : "small", b64: b64(all) }) })).json(); }
      catch (e) { sentErr = "the labels did not reach the dashboard (internet?)"; return; }
      if (!d || !d.ok) { sentErr = d && d.error === "screen_not_paired" ? "the screen chosen for labels is no longer paired (Roll settings)" : "the dashboard did not take the labels (" + ((d && d.error) || "error") + ")"; return; }
      ids.push(d.id);
      if (onStep) onStep("Printing on " + name + ": rows " + first + " to " + (first + part.length - 1) + " sent\u2026");
    };
    var flush = async function (final) {
      var want = ids.length ? 8 : 2;
      while (!sentErr && (rows.length >= want || (final && rows.length))) { var part = rows.splice(0, want); await post(part, rowNo - rows.length - part.length + 1); want = 8; }
    };
    var count = await readPactLabels(data, async function (canvas, n) {
      row.push(canvas);
      if (row.length === s.across) { rows.push(row); row = []; rowNo++; }
      if (n === 1 && onStep) onStep("Drawing the stickers\u2026");
      await flush(false);
    });
    if (row.length) { rows.push(row); rowNo++; }
    await flush(true);
    if (!count) return { ok: false, labels: 0, error: "" };
    if (sentErr) return { ok: false, labels: count, error: sentErr };
    var t0 = Date.now(), left = ids.slice();
    while (left.length && Date.now() - t0 < 120000) {
      await sleep(1000);
      if (onStep) onStep("Printing on " + name + " (" + (ids.length - left.length) + " of " + ids.length + " parts printed)\u2026");
      for (var q = left.length - 1; q >= 0; q--) {
        var st = null; try { st = await (await fetch("/api/si-print?req=" + left[q], { cache: "no-store" })).json(); } catch (e) { continue; }
        if (st && st.status === "printed") left.splice(q, 1);
        else if (st && st.status === "failed") return { ok: false, labels: count, error: name + ": " + (st.note || "did not print") };
      }
    }
    if (left.length) return { ok: false, labels: count, error: name + " did not print within 2 minutes (is its Sukhna Print app open and online?)" };
    return { ok: true, labels: count, device: name, to: sentTo(name, prn) };
  }

  /* Sends label pictures to the bridge through the office print program. Resolves { ok, error }. */
  async function printOnBridge(images, ref, onStep) {
    var s = labelSheet(), via = printVia();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(via.ip)) return { ok: false, error: "the print bridge address is not set (Roll settings)" };
    var rows = [];
    for (var i = 0; i < images.length; i += s.across) rows.push(images.slice(i, i + s.across));
    var per = Math.max(1, Math.floor(2600000 / (Math.ceil(paperOf(s).w) * Math.round(s.h * DOTS) + 200)));   /* ~2.6 MB of printer bytes a job */
    var ids = [];
    for (var a = 0; a < rows.length; a += per) {
      var part = rows.slice(a, a + per), chunks = [], total = 0;
      for (var r = 0; r < part.length; r++) { var t = await rowTspl(part[r], s); chunks.push(t); total += t.length; }
      var all = new Uint8Array(total), o = 0; chunks.forEach(function (ch) { all.set(ch, o); o += ch.length; });
      if (onStep) onStep("Sending rows " + (a + 1) + " to " + Math.min(rows.length, a + per) + " of " + rows.length + " to the printer\u2026");
      var d;
      try { d = await (await fetch("/api/si-print", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "print", ref: ref || "labels", ip: via.ip, rows: part.length, b64: b64(all) }) })).json(); }
      catch (e) { return { ok: false, error: "the labels did not reach the dashboard (internet?)" }; }
      if (!d || !d.ok) return { ok: false, error: "the dashboard did not take the labels (" + ((d && d.error) || "error") + ")" };
      ids.push(d.id);
    }
    var t0 = Date.now(), left = ids.slice();
    while (left.length && Date.now() - t0 < 120000) {
      await sleep(2000);
      if (onStep) onStep("Waiting for the printer\u2026");
      for (var q = left.length - 1; q >= 0; q--) {
        var st = null; try { st = await (await fetch("/api/si-print?id=" + left[q], { cache: "no-store" })).json(); } catch (e) { continue; }
        if (st && st.status === "done") left.splice(q, 1);
        else if (st && st.status === "failed") return { ok: false, error: st.note || "the printer did not print" };
      }
    }
    if (left.length) return { ok: false, error: "the office print program did not pick the labels up within 2 minutes (is it running, and updated?)" };
    return { ok: true };
  }

  /* PACT's label PDF -> stickers made on the dashboard server -> the screen's Sukhna Print app. null = not done there. */
  async function serverPrint(path, ref, onStep) {
    if (!/^\/PACTALLUSUREAPI\/Attachments\//i.test(path)) return null;
    var via = printVia(), s = labelSheet();
    if (!via.device) return null;
    var prn = noPrint() ? "" : await wantedPrinter(); if (prn === null) return { labels: -1, via: "bridge", error: NO_PRINTER };
    var name = deviceName(via.device), d;
    if (onStep) onStep("Sending the labels to " + name + "\u2026");
    try { d = await (await fetch("/api/si-print", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "pdf", device_id: via.device, printer: prn, ref: ref || "labels", path: path.split("?")[0], sheet: s, dry: noPrint() }) })).json(); }
    catch (e) { return null; }
    speedMark("stickers made");
    if (d && d.timing && SPEED) SPEED.server = d.timing + ", " + (path.split("?")[0].split("/").pop());
    if (!d || !d.ok) return d && d.error === "screen_not_paired" ? { labels: -1, via: "bridge", error: "the screen chosen for labels is no longer paired (Roll settings)" } : null;
    if (!d.labels) return { labels: 0, via: "bridge" };
    if (d.dry) return { labels: d.labels, via: "bridge", device: name, error: "" };
    // Wait only for the first part to print (proves the printer works); the rest keep printing on the screen's
    // app while this screen is free again (owner 2026-12-19: 558 stickers take minutes on the printer itself).
    var t0 = Date.now(), left = (d.ids || []).slice(0, 1);
    while (left.length && Date.now() - t0 < 120000) {
      await sleep(1000);
      if (onStep) onStep("Starting to print " + d.labels + " stickers on " + name + "\u2026");
      for (var q = left.length - 1; q >= 0; q--) {
        var st = null; try { st = await (await fetch("/api/si-print?req=" + left[q], { cache: "no-store" })).json(); } catch (e) { continue; }
        if (st && st.status === "printed") left.splice(q, 1);
        else if (st && st.status === "failed") return { labels: d.labels, via: "bridge", device: name, error: name + ": " + (st.note || "did not print") };
      }
    }
    if (left.length) return { labels: d.labels, via: "bridge", device: name, error: name + " did not print within 2 minutes (is its Sukhna Print app open and online?)" };
    speedMark("printed");
    return { labels: d.labels, via: "bridge", device: name, to: sentTo(name, prn), error: "" };
  }

  /* Opens the print box for PACT's label PDF on the chosen sticker roll.
   * Returns the number of stickers (0 = PACT made an empty PDF, -1 = PDF opened as it is). */
  async function printPdfEx(url, ref, onStep) {
    var path = url;
    try { var u = new URL(url, location.origin); path = u.pathname.replace(/^.*?(\/PACTALLUSUREAPI\/)/, "$1") + u.search; } catch (e) { /* keep */ }
    await loadServer();
    var viaMode = printVia().mode, bridge = viaMode === "bridge" || viaMode === "device", images;
    if (viaMode === "device") {
      // Owner 2026-12-19 ("just print", like FG): the dashboard server makes the stickers from PACT's PDF and
      // queues them for the screen's app; this device draws nothing. Falls back to drawing here if that fails.
      var sv = await serverPrint(path, ref, onStep);
      if (sv) return sv;
      if (noPrint()) return { labels: -1, via: "bridge", error: "speed test: the dashboard could not make the stickers" };
      var data;
      try { data = await (await fetch(path, { cache: "no-store" })).arrayBuffer(); }
      catch (e) { return { labels: -1, via: "bridge", error: "PACT's label file could not be read on this device" }; }
      var sr = await streamToDevice(data, ref, onStep);
      return { labels: sr.labels, via: "bridge", device: sr.device || "", to: sr.to || "", error: sr.ok ? "" : sr.error };
    }
    try { images = await readPactLabels(await (await fetch(path, { cache: "no-store" })).arrayBuffer()); }
    catch (e) {
      if (bridge) return { labels: -1, via: "bridge", error: "PACT's label file could not be read on this device" };
      printFrame(null, path); return { labels: -1, via: "box" };
    }
    if (!images.length) return { labels: 0, via: bridge ? "bridge" : "box" };
    if (bridge) {
      var r = viaMode === "device" ? await printOnDevice(images, ref, onStep) : await printOnBridge(images, ref, onStep);
      return { labels: images.length, via: "bridge", device: r.device || "", error: r.ok ? "" : r.error };
    }
    speedMark("stickers made");
    if (noPrint()) return { labels: images.length, via: "box" };
    await printStickers(images);
    return { labels: images.length, via: "box" };
  }
  async function printPdf(url) { return (await printPdfEx(url)).labels; }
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
    return { x: x0 / s, y: y0 / s, w: (x1 - x0) / s, h: (y1 - y0) / s };
  }

  /* Test row: prints one row of sample stickers (outline + cross) to check size and position. */
  function printTestRow() {
    var s = labelSheet(), imgs = [];
    for (var i = 0; i < s.across; i++) {
      var c = document.createElement("canvas"); c.width = 600; c.height = Math.round(600 * s.h / s.w);
      var g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.strokeStyle = "#000"; g.lineWidth = 6; g.strokeRect(3, 3, c.width - 6, c.height - 6);
      g.beginPath(); g.moveTo(c.width / 2, 20); g.lineTo(c.width / 2, c.height - 20); g.moveTo(20, c.height / 2); g.lineTo(c.width - 20, c.height / 2); g.lineWidth = 2; g.stroke();
      g.fillStyle = "#000"; g.font = "bold 44px Arial"; g.textAlign = "center";
      g.fillText("Sticker " + (i + 1), c.width / 2, c.height / 2 - 60); g.font = "34px Arial"; g.fillText(s.w + " x " + s.h + " mm", c.width / 2, c.height / 2 + 80);
      imgs.push(c.toDataURL("image/png"));
    }
    if (printVia().mode === "device") return printOnDevice(imgs, "TEST ROW");
    if (printVia().mode === "bridge") return printOnBridge(imgs, "TEST ROW");
    if (chromeOnly()) setRowOk(false);     /* a new test: the next bill asks again */
    printRows(imgs, s);
    return Promise.resolve({ ok: true });
  }

  /* Sticker roll settings box (same for Stock Inward and Closing Stock; saved in this Chrome). */
  function openSheetSettings() {
    var old = document.getElementById("si-sheet-box"); if (old) old.remove();
    var wrap = document.createElement("div"); wrap.id = "si-sheet-box";
    wrap.style.cssText = "position:fixed;inset:0;background:rgba(16,24,40,.45);z-index:100000;display:flex;align-items:center;justify-content:center;font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif;color:#101828";
    var F = [["across", "Stickers across", 1, 1], ["w", "Sticker width", 10, .5], ["h", "Sticker height", 10, .5], ["gap", "Gap between columns", 0, .5], ["pad", "White border", 0, .5], ["dx", "Shift right", null, .5], ["dy", "Shift down", null, .5]];
    wrap.innerHTML = '<div style="background:#fff;border-radius:12px;padding:20px 22px;width:min(560px,94vw);max-height:92vh;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.3)">' +
      '<div style="display:flex;align-items:center;margin-bottom:10px"><b style="font-size:17px">Sticker roll</b><span style="flex:1"></span><button data-a="x" style="border:0;background:none;font-size:20px;cursor:pointer">\u00d7</button></div>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">' +
      '<button data-p="50x50x2" style="flex:1;text-align:left;padding:10px 12px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;cursor:pointer"><b>50 \u00d7 50 mm, 2 across</b><br><small style="color:#667085">paper 103 \u00d7 50 mm</small></button>' +
      '<button data-p="100x100" style="flex:1;text-align:left;padding:10px 12px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;cursor:pointer"><b>100 \u00d7 100 mm, 1 across</b><br><small style="color:#667085">paper 100 \u00d7 100 mm</small></button></div>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px">' +
      F.map(function (f) { return '<label style="font-size:12px;color:#667085">' + f[1] + (f[0] === "across" ? "" : " (mm)") + '<input type="number" data-k="' + f[0] + '" step="' + f[3] + '"' + (f[2] != null ? ' min="' + f[2] + '"' : "") + ' style="display:block;width:100%;box-sizing:border-box;margin-top:3px;padding:7px 8px;border:1px solid #d0d5dd;border-radius:7px;font:inherit;color:#101828"></label>'; }).join("") + "</div>" +
      '<p data-a="paper" style="margin:12px 0 4px;font-weight:600"></p>' +
      '<div data-a="viabox"' + (chromeOnly() ? ' hidden' : '') + ' style="border:1px solid #eaecf0;border-radius:8px;padding:10px 12px;margin:8px 0"><b>Print on</b>' +
      '<label style="display:block;margin-top:6px"><input type="radio" name="si-via" value="device"> Screen with the Sukhna Print app (like FG stickers): <select data-a="dev" style="padding:5px 7px;border:1px solid #d0d5dd;border-radius:7px;font:inherit;max-width:230px"></select></label>' +
      '<label style="display:block;margin-top:4px"><input type="radio" name="si-via" value="box"> This computer\u2019s print box</label>' +
      '<label style="display:block;margin-top:4px"><input type="radio" name="si-via" value="bridge"> Office print program to bridge address <input data-a="ip" placeholder="192.168.1.179" style="width:130px;padding:5px 7px;border:1px solid #d0d5dd;border-radius:7px;font:inherit"></label>' +
      '<small data-a="vianote" style="color:#667085;display:block;margin-top:4px"></small></div>' +
      '<ul style="margin:4px 0 12px;padding-left:18px;color:#667085;font-size:13px"><li>In the print box: the <b>label printer</b>, Paper size = the paper shown above' + (chromeOnly() ? ', Scale <b>Default</b> (not Fit to paper).' : ', Margins <b>None</b>, Scale <b>100</b>, no headers and footers.') + '</li><li>The printer\u2019s paper size must be the paper shown above, Portrait, no rotation (Label printer setup adds it).</li><li>If the print sits a little off the sticker, correct it with Shift right / Shift down.</li></ul>' +
      '<label style="display:flex;align-items:center;gap:8px;margin:0 0 12px;padding:9px 11px;border:1px dashed #d0d5dd;border-radius:8px;font-size:13px;cursor:pointer"><input type="checkbox" data-a="noprint"> <span><b>Test speed, don\u2019t print</b> (this device only): Print labels runs PACT and makes the stickers, prints nothing, and shows how long each part took.</span></label>' +
      '<div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button data-a="saveall"' + (chromeOnly() ? " hidden" : "") + ' style="padding:9px 14px;border:1px solid #1E4221;color:#1E4221;border-radius:8px;background:#fff;cursor:pointer" title="Roll and screen become the default on every computer and screen">Save for all screens</button><button data-a="test" style="padding:9px 14px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;cursor:pointer">Print a test row</button><button data-a="ok" style="padding:9px 16px;border:0;border-radius:8px;background:#1E4221;color:#fff;font-weight:600;cursor:pointer">Done</button></div></div>';
    document.body.appendChild(wrap);
    var fill = function () {
      var s = labelSheet(), p = paperOf(s);
      wrap.querySelectorAll("input[data-k]").forEach(function (i) { if (document.activeElement !== i) i.value = s[i.dataset.k]; });
      wrap.querySelector('[data-a="paper"]').textContent = "Paper for the printer: " + p.w + " \u00d7 " + p.h + " mm  (" + sheetText(s) + ")";
      wrap.querySelectorAll("button[data-p]").forEach(function (b) { var q = SHEET_PRESETS[b.dataset.p]; var on = q.across === s.across && q.w === s.w && q.h === s.h; b.style.borderColor = on ? "#1E4221" : "#d0d5dd"; b.style.background = on ? "#f0f7f1" : "#fff"; });
    };
    fill();
    var ipBox = wrap.querySelector('[data-a="ip"]'), vnote = wrap.querySelector('[data-a="vianote"]'), devSel = wrap.querySelector('[data-a="dev"]');
    var fillVia = function () {
      var via = printVia();
      wrap.querySelectorAll('input[name="si-via"]').forEach(function (r) { r.checked = r.value === via.mode; });
      if (document.activeElement !== ipBox) ipBox.value = via.ip;
      devSel.innerHTML = '<option value="">Choose a screen\u2026</option>' + SERVER.devices.map(function (d) {
        var pr = (d.printers || []).filter(function (p) { return /TSC/i.test(p.name); });
        return '<option value="' + d.id + '"' + (d.id === via.device ? " selected" : "") + '>' + d.name + (d.online ? "" : " (offline)") + (pr.length ? (pr.some(function (p) { return p.connected; }) ? " \u00b7 TSC ok" : " \u00b7 TSC not connected") : "") + '</option>';
      }).join("");
      vnote.textContent = via.inApp ? "This page is open in the Sukhna Print app on " + (appDevice().name || "this screen") + "." : (via.mode === "device" ? "Labels print on the chosen screen through its Sukhna Print app, the same way as FG stickers." : "");
    };
    loadServer().then(fillVia); fillVia();
    wrap.querySelectorAll('input[name="si-via"]').forEach(function (r) { r.addEventListener("change", function () { if (r.checked) { savePrintVia({ mode: r.value }); fillVia(); } }); });
    devSel.addEventListener("change", function () { savePrintVia({ mode: "device", device: devSel.value }); fillVia(); });
    var npBox = wrap.querySelector('input[data-a="noprint"]'); npBox.checked = noPrint();
    npBox.addEventListener("change", function () { setNoPrint(npBox.checked); });
    ipBox.addEventListener("input", function (e) { e.stopPropagation(); savePrintVia({ ip: ipBox.value.trim() }); });
    wrap.addEventListener("input", function (e) { var k = e.target.dataset && e.target.dataset.k; if (!k || e.target.value === "") return; var o = {}; o[k] = Number(e.target.value); saveLabelSheet(o); fill(); });
    wrap.addEventListener("click", function (e) {
      if (e.target === wrap) { wrap.remove(); return; }
      var b = e.target.closest("button"); if (!b) return;
      if (b.dataset.p) { saveLabelSheet(SHEET_PRESETS[b.dataset.p]); fill(); }
      else if (b.dataset.a === "saveall") {
        var via = printVia(); b.disabled = true;
        saveServer({ device_id: via.mode === "device" ? via.device : SERVER.si.device_id, sheet: labelSheet() }).then(function (r) {
          b.disabled = false; vnote.textContent = r && r.ok ? "Saved for every screen: " + sheetText() + (via.mode === "device" && via.device ? ", printed on " + deviceName(via.device) : "") + "." : "Not saved for all: " + ((r && r.error) || "error") + " (sign in to the dashboard first).";
        });
      }
      else if (b.dataset.a === "test") { b.disabled = true; var tx = b.textContent; b.textContent = "Printing\u2026"; Promise.resolve(printTestRow()).then(function (r) { b.disabled = false; b.textContent = tx; if (r && r.ok === false) vnote.textContent = "Test row not printed: " + r.error; else if (r && r.device) vnote.textContent = "Test row printed on " + r.device + "."; else if (printVia().mode === "bridge") vnote.textContent = "Test row sent to the printer."; }); }
      else if (b.dataset.a === "ok" || b.dataset.a === "x") wrap.remove();
    });
  }

  window.SukhnaPactLabels = { noPrint: noPrint, speedStart: speedStart, speedMark: speedMark, speedEnd: speedEnd, warm: function () { if (window.SukhnaPactPanel) window.SukhnaPactPanel.warm(); }, openWindow: openWindow, pactInPanel: pactInPanel, openPactPanel: openPactPanel, runDocLabels: runDocLabels, printPdf: printPdf, printPdfEx: printPdfEx, printVia: printVia, savePrintVia: savePrintVia, loadServer: loadServer, saveServer: saveServer, printOnDevice: printOnDevice, printerChoices: printerChoices, savePrinter: savePrinter, login: login, labelSheet: labelSheet, saveLabelSheet: saveLabelSheet, sheetText: sheetText, openSheetSettings: openSheetSettings, printTestRow: printTestRow, pdfOfRows: pdfOfRows, SHEET_PRESETS: SHEET_PRESETS };
})();
