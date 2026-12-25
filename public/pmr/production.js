/* PMR page > Production tab (owner 2026-12-22): one folder per production date, every product of that day's PACT jobs
 * with its batch-wise RM job allocation, and an Excel in the owner's own format ("RM Job Allocation"):
 *   Production Schedule | Consolidated RM | one sheet per product (Issue Qty / Used Qty for every batch, TOTAL, OUTPUT).
 * Jobs: /api/wip-jobs (PACT jobs by production date) + jobs this page made. Quantities: Stage Wise BOM x batch size;
 * Issue = Raw Qty (with wastage), Used = Usage Qty. Warehouse: as on PACT's Job Batch Allocation rows (P.learnWh).
 * Also per date: total material required and the dairy order (Dahi, Milk, Paneer Soft) from PACT's Club RM Report. */
(function () {
  var P = window.PmrProduction = { days: null, wh: {}, open: '', openP: {}, loading: false, err: '' };

  // ---------- job name -> product + batches ----------
  var nz = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };
  var DATE = /\d{1,2}\s*[-`.\/]+\s*\d{1,2}\s*[-`.\/]+\s*\d{2,4}/g;
  var CTN = '(?:car+t[a-z]*n|ctn)s?';
  P.isTest = function (n) { return /^\s*(?:created by ai\s*-\s*)+(test|dry)\b/i.test(n || ''); };
  // "2-BATCH" / "Batch - 2" / "0.6 Batch" / "76-carton secondary" / "33 Secondary Carton"; dates are taken out first
  P.sizeOf = function (name, rows) {
    var s = String(name || '').replace(DATE, ' | '), m;
    if ((m = new RegExp('(\\d+(?:\\.\\d+)?)\\s*-?\\s*(?:secondary\\s*)?' + CTN + '(?![a-z])', 'i').exec(s.replace(/\([^)]*\)?/g, ' '))) && /second/i.test(s)) return { n: +m[1], pack: true, sure: true };
    if ((m = /(\d+(?:\.\d+)?)\s*-?\s*batch/i.exec(s)) || (m = /batch(?:es)?\s*-?\s*(\d+(?:\.\d+)?)/i.exec(s))) return { n: +m[1], pack: false, sure: true };
    return { n: rows || 1, pack: /second/i.test(s), sure: false };
  };
  P.productOf = function (name) {
    var s = String(name || '').replace(/^\s*(?:created by ai\s*-\s*)+/i, '');
    var cut = s.search(new RegExp('\\s*(?:\\(\\s*final\\s*-\\s*)?\\d{1,2}\\s*[-`.\\/]+\\s*\\d{1,2}\\s*[-`.\\/]+\\s*\\d{2,4}|\\s+\\d+(?:\\.\\d+)?\\s*-?\\s*(?:batch|' + CTN + '|secondary)|\\s*-?\\s*\\bbatch\\b', 'i'));
    return (cut > 0 ? s.slice(0, cut) : s).replace(/[\s\-.]+$/, '').trim();
  };
  P.model = function (day, boms, wh) {
    var byCode = {}, byName = {};
    boms.forEach(function (b) { byCode[b.bomCode] = b; var k = nz(b.name); if (!byName[k] || /^BOM_O/i.test(byName[k].bomCode)) byName[k] = b; });   // BOM_O.. = outlet BOM of the same name
    var out = [], idx = {}, missing = [];
    day.jobs.forEach(function (j) {
      if (P.isTest(j.name)) return;
      var nm = P.productOf(j.name), bom = byName[nz(nm)] || byCode[j.bom || ''], sz = P.sizeOf(j.name, j.rows);
      if (!bom) { missing.push({ name: j.name, code: j.code }); return; }
      var p = idx[bom.bomCode];
      if (!p) { p = idx[bom.bomCode] = { bom: bom, name: bom.name, jobs: [], batches: [], pack: sz.pack || !!bom.isPackBom, unsure: false }; out.push(p); }
      p.jobs.push(j); if (!sz.sure) p.unsure = true;
      (p.pack ? [sz.n] : batchSizes(sz.n)).forEach(function (q) { p.batches.push({ q: q, job: j }); });
    });
    out.forEach(function (p) {
      p.total = +p.batches.reduce(function (n, x) { return n + x.q; }, 0).toFixed(3);
      p.lines = bomLines(p.bom, wh).map(function (l) { l.iss = p.batches.map(function (b) { return l.issue * b.q; }); l.usd = p.batches.map(function (b) { return l.used * b.q; }); return l; });
    });
    return finish({ date: day.date, products: out, missing: missing, src: 'bom' });
  };
  // materials of one batch: Stage-2 WIP transfer left out (not a store issue)
  var wipCodes = function (b) { var w = {}; (b.outputs || []).forEach(function (o) { if (o.stage === 1 && b.stage2.length) w[o.code] = 1; }); return w; };
  var bomLines = function (b, wh) {
    var w = wipCodes(b), line = function (st) { return function (l) { return { code: l.materialCode, name: l.materialName, stage: st, wh: wh[l.materialCode] || '-', uom: l.uom, issue: l.qtyPerBatch, used: l.usedPerBatch || l.qtyPerBatch }; }; };
    return b.stage1.map(line(1)).concat(b.stage2.filter(function (l) { return !w[l.materialCode]; }).map(line(2)));
  };

  // ---------- from PACT's "Job Batch Allocation - Report" ----------
  // rows: PMR No, Doc Date, Job, Batch, BOM, Stage, Warehouse, Line, Product Code, Product Name, Units, Wastage %, Qty
  // Batch size = the PMR/BOM ratio most materials agree on. On a tie: a whole number if there are only two materials, else the middle one.
  P.factorOf = function (rs) {
    if (!rs.length) return 1;
    rs = rs.slice().sort(function (x, y) { return x - y; });
    var mid = rs[Math.floor(rs.length / 2)], best = null;
    rs.forEach(function (r) {
      var n = rs.filter(function (x) { return Math.abs(x - r) <= r * 0.005; }).length;
      var d = rs.length < 3 ? Math.abs(r - Math.round(r)) + (r < 0.5 ? 1 : 0) : Math.abs(r - mid);
      if (!best || n > best.n || (n === best.n && d < best.d - 1e-9)) best = { r: r, n: n, d: d };
    });
    var q = +best.r.toFixed(3); if (Math.abs(q - Math.round(q)) < 0.004) q = Math.round(q) || q;
    return q;
  };
  // One job, one key: the page's own jobs are listed by the name it planned ("VADA PAO ... 10BATCH") while PACT's report
  // gives the name in PACT ("Created by AI - VADA PAO ... 10BATCH"). Compared as they were, every job this page made
  // was shown as "Not in PACT's report" although its PMRs were listed just above (owner 23-12-2026).
  var jk = P.jobKey = function (n) { return nz(String(n || '').replace(/^\s*(?:created by ai\s*-\s*)+/i, '')); };
  // the date a job name carries ("... 19-12-2026 1-batch" -> 2026-12-19): the date of the PACT folder it is kept in
  P.dateIn = function (name) {
    var m = String(name || '').match(/(?:^|[^\d])(\d{1,2})\s*[-.\/]\s*(\d{1,2})\s*[-.\/]\s*(20\d\d|\d\d)(?!\d)/);
    if (!m || +m[1] < 1 || +m[1] > 31 || +m[2] < 1 || +m[2] > 12) return '';
    return (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  };
  P.allocModel = function (day, data, boms) {
    var byName = {}, idx = {}, out = [], jobsDone = {};
    boms.forEach(function (b) { var k = nz(b.name); if (!byName[k] || /^BOM_O/i.test(byName[k].bomCode)) byName[k] = b; });
    var codeOf = {}; ((day && day.jobs) || []).forEach(function (j) { codeOf[jk(j.name)] = j.code; });
    data.slice(1).forEach(function (r) {
      if (P.isTest(r[2])) return;
      var nm = r[4] || P.productOf(r[2]), k = nz(nm), p = idx[k]; jobsDone[jk(r[2])] = 1;
      if (!p) { var bom = byName[k] || byName[nz(P.productOf(r[2]))] || null; p = idx[k] = { bom: bom || { bomCode: '-', name: nm, stage1: [], stage2: [], outputs: [], batchSize: 0, batchUom: '' }, noBom: !bom, name: bom ? bom.name : nm, jobs: [], js: {}, batches: [], bs: {}, by: {}, pack: /second/i.test(r[2]) || !!(bom && bom.isPackBom), unsure: false }; out.push(p); }
      if (!p.js[r[2]]) { p.js[r[2]] = { name: r[2], code: codeOf[jk(r[2])] || '' }; p.jobs.push(p.js[r[2]]); }
      var bk = r[2] + '|' + r[3], b = p.bs[bk];
      if (!b) { b = p.bs[bk] = { job: p.js[r[2]], no: parseInt(String(r[3]).replace(/\D+/g, ''), 10) || 1, pmr: {}, n: {}, rows: [] }; p.batches.push(b); }
      b.pmr[r[0]] = 1; b.rows.push(r);
    });
    out.forEach(function (p) {
      p.batches.sort(function (a, b) { return p.jobs.indexOf(a.job) - p.jobs.indexOf(b.job) || a.no - b.no; });
      var w = wipCodes(p.bom), base = {}, cnt = {};
      p.lines = bomLines(p.bom, {}).map(function (l) { l.wh = ''; l.iss = []; l.usd = []; var k = l.stage + '|' + l.code; cnt[k] = (cnt[k] || 0) + 1; base[k + '|' + cnt[k]] = l; return l; });
      p.batches.forEach(function (b, bi) {
        var c = {}, rs = [];
        b.rows.sort(function (x, y) { return x[0].localeCompare(y[0]) || x[7] - y[7]; }).forEach(function (r) {
          var st = /2/.test(r[5]) ? 2 : 1; if (st === 2 && w[r[8]]) return;
          var k = st + '|' + r[8], ck = r[0] + '|' + k; c[ck] = (c[ck] || 0) + 1; var l = base[k + '|' + c[ck]];   // a batch can have two PMRs: count within one
          if (!l) { l = base[k + '|' + c[ck]] = { code: r[8], name: r[9], stage: st, wh: '', uom: r[10], issue: 0, used: 0, iss: [], usd: [], extra: true }; p.lines.push(l); }
          l.wh = l.wh || r[6]; l.uom = r[10] || l.uom;
          l.iss[bi] = (l.iss[bi] || 0) + r[12]; l.usd[bi] = (l.usd[bi] || 0) + r[12] * (1 - (r[11] || 0) / 100);
        });
        p.lines.forEach(function (l) { if (l.issue > 0 && l.iss[bi] > 0) rs.push(l.iss[bi] / l.issue); });
        var q = P.factorOf(rs);
        b.q = q;
      });
      p.lines.forEach(function (l) { l.wh = l.wh || '-'; p.batches.forEach(function (_b, k) { l.iss[k] = l.iss[k] || 0; l.usd[k] = l.usd[k] || 0; }); });
      p.lines.sort(function (a, b) { return a.stage - b.stage; });
      p.total = +p.batches.reduce(function (n, x) { return n + x.q; }, 0).toFixed(3);
      p.pmrs = Object.keys(p.batches.reduce(function (o, b) { return Object.assign(o, b.pmr); }, {})).sort();
    });
    var waiting = ((day && day.jobs) || []).filter(function (j) { return !P.isTest(j.name) && !jobsDone[jk(j.name)]; });
    return finish({ date: day.date, products: out, missing: [], waiting: waiting, src: 'pact' });
  };
  var same = function (a, b) { return Math.abs(a - b) <= Math.max(0.02, Math.abs(b) * 0.0005); };
  var finish = function (M) {
    var out = M.products;
    out.sort(function (a, b) { return (a.pack - b.pack) || a.name.localeCompare(b.name); });
    var used = {};
    out.forEach(function (p, i) {
      var b = p.bom;
      p.lines.forEach(function (l) { l.tI = l.iss.reduce(function (n, x) { return n + x; }, 0); l.tU = l.usd.reduce(function (n, x) { return n + x; }, 0);
        l.offI = p.batches.map(function (x, k) { return !same(l.iss[k], l.issue * x.q); }); l.offU = p.batches.map(function (x, k) { return !same(l.usd[k], l.used * x.q); }); });
      p.diff = p.lines.filter(function (l) { return l.offI.some(Boolean); }).length;
      p.out = (b.outputs || []).map(function (o) { return { code: o.code, name: o.name, stage: o.stage, kind: o.stage === 1 && b.stage2.length ? 'WIP' : 'FG', uom: o.uom, qty: o.qty || 0 }; }).sort(function (x, y) { return x.stage - y.stage; });
      p.wip = p.out.find(function (o) { return o.kind === 'WIP'; }) || null;
      p.fg = p.out.find(function (o) { return o.kind === 'FG'; }) || null;
      var no = 'RM' + ('0' + (i + 1)).slice(-2) + ' ';
      p.tab = no + (p.pack ? 'Ctn ' : '') + p.name.replace(/\(.*$/, '').replace(/[\[\]:*?\/\\']/g, ' ').replace(/\s*-\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); });
      p.tab = p.tab.slice(0, 31).trim();
      if (used[p.tab.toLowerCase()]) p.tab = p.tab.slice(0, 28) + ' ' + (i + 1);
      used[p.tab.toLowerCase()] = 1;
    });
    return M;
  };

  // ---------- total material of the day + dairy order (owner 2026-12-22) ----------
  // From PACT's Club RM Report when it is synced (requested / issued / PACT stock per material), else added up from the
  // Job Batch Allocation rows, else from the plan. Code and unit come from the allocation rows (Club RM has only names).
  var BIG = { gms: ['kg', 1000], gm: ['kg', 1000], g: ['kg', 1000], ml: ['L', 1000] };
  P.big = function (q, uom) { var b = BIG[String(uom || '').toLowerCase()]; return b ? { q: q / b[1], u: b[0] } : { q: q, u: uom || '' }; };
  // the dairy vendor's daily order: Dahi, Milk, Paneer Soft
  P.isDairy = function (m) { return /(curd|dahi|\bmilk\b|paneer\s*soft)/i.test(m.name) && !/(coconut|powder|kebab|\bwip\b|masala|cake)/i.test(m.name) && (!m.wh || m.wh === '-' || /dairy/i.test(m.wh)); };
  P.totals = function (M, alloc, club, boms) {
    var info = {}, by = {}, list, src;
    (alloc || []).slice(1).forEach(function (r) { var k = nz(r[9]); if (k && !info[k]) info[k] = { code: r[8], uom: r[10], wh: r[6] }; });
    // a material whose PMR came after the allocation report was read: code and unit from the BOM master
    (boms || []).forEach(function (b) { b.stage1.concat(b.stage2).forEach(function (l) { var k = nz(l.materialName); if (k && !info[k]) info[k] = { code: l.materialCode, uom: l.uom, wh: '' }; }); });
    if (club && club.length > 1) {
      src = 'club';
      club.slice(1).forEach(function (r) {
        if (P.isTest(r[7])) return;
        var k = nz(r[0]), o = by[k] = by[k] || { name: String(r[0]).trim(), req: 0, iss: 0, stock: +r[2] || 0, whs: {}, pmr: {}, jobs: {} };
        o.req += +r[1] || 0; o.iss += +r[3] || 0; if (r[6] && r[6] !== '-') o.whs[r[6]] = (o.whs[r[6]] || 0) + 1; o.pmr[r[4]] = 1; o.jobs[r[7]] = 1;
      });
      list = Object.keys(by).map(function (k) { var o = by[k], i = info[k] || {}; return { code: i.code || '', name: o.name, uom: i.uom || '', wh: Object.keys(o.whs).sort(function (a, b) { return o.whs[b] - o.whs[a]; })[0] || i.wh || '-', req: o.req, iss: o.iss, stock: o.stock, pmrs: Object.keys(o.pmr).length, jobs: Object.keys(o.jobs).length }; });
    } else if (alloc && alloc.length > 1) {
      src = 'alloc';
      alloc.slice(1).forEach(function (r) {
        if (P.isTest(r[2])) return;
        var k = r[8] + '|' + r[10], o = by[k] = by[k] || { code: r[8], name: r[9], uom: r[10], wh: r[6], req: 0, iss: null, stock: null, pmr: {}, jobs: {} };
        o.req += +r[12] || 0; o.pmr[r[0]] = 1; o.jobs[r[2]] = 1;
      });
      list = Object.keys(by).map(function (k) { var o = by[k]; o.pmrs = Object.keys(o.pmr).length; o.jobs = Object.keys(o.jobs).length; delete o.pmr; return o; });
    } else {
      src = 'plan';
      M.products.forEach(function (p) { p.lines.forEach(function (l) {
        var k = l.code + '|' + l.uom, o = by[k] = by[k] || { code: l.code, name: l.name, uom: l.uom, wh: l.wh, req: 0, iss: null, stock: null, pmrs: 0, jobs: 0 };
        o.req += l.tI || 0; o.jobs++; }); });
      list = Object.keys(by).map(function (k) { return by[k]; });
    }
    list = list.filter(function (m) { return m.req > 0 || m.iss > 0; }).sort(function (a, b) { return String(a.wh).localeCompare(String(b.wh)) || a.name.localeCompare(b.name); });
    return { src: src, list: list, dairy: list.filter(P.isDairy).sort(function (a, b) { return a.name.localeCompare(b.name); }) };
  };
  P.dairyText = function (M) {
    var dd = M.date.split('-').reverse().join('-');
    return 'Dairy order for production of ' + dd + '\n' + M.tot.dairy.map(function (m) { var b = P.big(m.req, m.uom); return m.name + ': ' + (+b.q.toFixed(3)) + ' ' + b.u; }).join('\n');
  };

  // ---------- Excel, in the owner's format ----------
  var colL = function (n) { var s = ''; while (n > 0) { var r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = (n - 1 - r) / 26; } return s; };
  var r3 = function (n) { return +(+n || 0).toFixed(4); };
  // kind: 'primary' = the production (batch) products only, 'secondary' = the secondary packing (carton) products only,
  // anything else = the club file with both (owner 24-12-2026: three Excel files). A part file adds its material up
  // from its own products; PACT's Club RM figures (issued, stock) are for the whole day and stay in the club file.
  P.KIND = { primary: 'Primary', secondary: 'Secondary' };
  P.workbook = function (ExcelJS, M, kind) {
    var part = P.KIND[kind] || '';
    if (part) { var some = M.products.filter(function (p) { return !!p.pack === (kind === 'secondary'); }); M = Object.assign({}, M, { products: some }); M.tot = P.totals(M, null, null); M.tot.src = 'part'; }
    var partTx = part ? ' — ' + part.toUpperCase() + (kind === 'secondary' ? ' (cartons)' : ' (batches)') : '';
    var wb = new ExcelJS.Workbook(); wb.creator = 'Sukhna PMR'; wb.calcProperties = { fullCalcOnLoad: true };
    var NF = '#,##0.00;(#,##0.00);-', T = { style: 'thin', color: { argb: 'FFBFBFBF' } }, B = { left: T, right: T, top: T, bottom: T };
    var F = function (o) { return Object.assign({ name: 'Arial', size: 10 }, o || {}); };
    var fill = function (c) { return { type: 'pattern', pattern: 'solid', fgColor: { argb: c } }; };
    var BLUE = { argb: 'FF0000FF' }, GREEN = { argb: 'FF008000' }, GREY = { argb: 'FF595959' };
    var set = function (ws, ref, v, o) {
      var c = ws.getCell(ref); o = o || {}; c.value = v; c.font = F(o.font);
      if (o.head) { c.font = F({ bold: true, color: { argb: 'FFFFFFFF' } }); c.fill = fill('FF2F5597'); c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; }
      if (o.fill) c.fill = fill(o.fill);
      if (o.al) c.alignment = { horizontal: o.al, vertical: 'middle' };
      if (o.nf) c.numFmt = o.nf;
      if (!o.plain) c.border = B;
      return c;
    };
    var fx = function (f, v) { return { formula: f, result: r3(v) }; };
    var ddmm = M.date.split('-').reverse().join('-');
    var widths = function (ws, a) { a.forEach(function (w, i) { ws.getColumn(i + 1).width = w; }); };
    var land = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } };
    var s1 = wb.addWorksheet('Production Schedule', { pageSetup: land }), s2 = wb.addWorksheet('Consolidated RM', { pageSetup: land, views: [{ state: 'frozen', xSplit: 3, ySplit: 3 }] });
    // Total material of the day and the dairy order (PACT's Club RM Report when synced)
    if (M.tot && M.tot.list.length) {
      var T2 = M.tot, club = T2.src === 'club', s3 = wb.addWorksheet('Total Material', { pageSetup: land, views: [{ state: 'frozen', ySplit: 3 }] }), s4 = part && !T2.dairy.length ? null : wb.addWorksheet('Dairy Order', { pageSetup: land });
      var srcTx = T2.src === 'part' ? (M.src === 'pact' ? 'Added up from the PACT PMR quantities of the ' + part.toLowerCase() + ' products in this file. PACT stock and issued figures are in the Club file.' : 'NOT SYNCED: planned quantities (BOM x batches), not PACT figures.') : club ? 'Source: PACT Club RM Report' + (M.clubSynced ? ' (synced ' + M.clubSynced + ')' : '') + '. Stock = PACT Available Qty when it was read.' : T2.src === 'alloc' ? 'Source: PACT Job Batch Allocation - Report (Club RM Report not synced: no stock figures).' : 'NOT SYNCED: planned quantities (BOM x batches), not PACT figures.';
      widths(s3, [6, 11, 42, 18, 8, 15, 15, 16, 15, 9]);
      set(s3, 'A1', 'Total material required — production of ' + ddmm + partTx + ' — ' + T2.list.length + ' materials', { plain: 1, font: { bold: true, size: 13 } });
      set(s3, 'A2', srcTx, { plain: 1, font: { italic: true, size: 9, color: GREY } });
      ['S.No', 'RM Code', 'Material', 'Warehouse', 'Units', 'Required', 'Issued', 'PACT Stock', 'To Issue', 'PMRs'].forEach(function (h, i) { set(s3, colL(i + 1) + '3', h, { head: 1 }); });
      T2.list.forEach(function (m, i) {
        var R = 4 + i;
        set(s3, 'A' + R, i + 1, { al: 'center' }); set(s3, 'B' + R, m.code, { al: 'center' }); set(s3, 'C' + R, m.name, { al: 'left' }); set(s3, 'D' + R, m.wh, { al: 'center' }); set(s3, 'E' + R, m.uom, { al: 'center' });
        set(s3, 'F' + R, r3(m.req), { nf: NF, font: { bold: true } }); set(s3, 'G' + R, m.iss == null ? null : r3(m.iss), { nf: NF }); set(s3, 'H' + R, m.stock == null ? null : r3(m.stock), { nf: NF });
        set(s3, 'I' + R, m.iss == null ? null : fx('F' + R + '-G' + R, m.req - m.iss), { nf: NF }); set(s3, 'J' + R, m.pmrs || null, { al: 'center' });
      });
      if (s4) {
      widths(s4, [6, 11, 38, 16, 8, 15, 15, 10, 16]);
      set(s4, 'A1', 'Dairy order — production of ' + ddmm, { plain: 1, font: { bold: true, size: 13 } });
      set(s4, 'A2', 'Dahi, Milk and Paneer Soft. ' + srcTx, { plain: 1, font: { italic: true, size: 9, color: GREY } });
      ['S.No', 'RM Code', 'Item', 'Warehouse', 'Units', 'Required', 'Order Qty', 'Order Unit', 'PACT Stock'].forEach(function (h, i) { set(s4, colL(i + 1) + '3', h, { head: 1 }); });
      T2.dairy.forEach(function (m, i) {
        var R = 4 + i, b = P.big(m.req, m.uom), div = b.u !== m.uom ? Math.round(m.req / b.q) || 1 : 1;
        set(s4, 'A' + R, i + 1, { al: 'center' }); set(s4, 'B' + R, m.code, { al: 'center' }); set(s4, 'C' + R, m.name, { al: 'left' }); set(s4, 'D' + R, m.wh, { al: 'center' }); set(s4, 'E' + R, m.uom, { al: 'center' });
        set(s4, 'F' + R, r3(m.req), { nf: NF }); set(s4, 'G' + R, m.req ? fx('F' + R + '/' + div, b.q) : 0, { nf: '#,##0.000', font: { bold: true } }); set(s4, 'H' + R, b.u, { al: 'center' }); set(s4, 'I' + R, m.stock == null ? null : r3(m.stock), { nf: NF });
      });
      if (!T2.dairy.length) set(s4, 'A4', 'No Dahi, Milk or Paneer Soft in the material of this date.', { plain: 1, font: { size: 10 } });
      }
    }

    // one sheet per product
    M.products.forEach(function (p) {
      var ws = wb.addWorksheet(p.tab, { pageSetup: land, views: [{ state: 'frozen', xSplit: 3, ySplit: 6 }] });
      var nb = p.batches.length, unit = p.pack ? 'carton' : 'batch', c0 = 7, cZ = c0 + nb * 2 - 1, num = function (v) { return String(Number(v) || 0); };
      widths(ws, [6, 10, 38, 9, 16, 7].concat(Array(nb * 2).fill(11.5)));
      set(ws, 'A1', p.name + '  —  ' + p.total + ' ' + unit, { plain: 1, font: { bold: true, size: 13 } });
      set(ws, 'A2', 'Production date ' + ddmm + ' · BOM ' + p.bom.bomCode + ' · FP per batch (BOM header) ' + (p.bom.batchSize || '-') + ' ' + (p.bom.batchUom || '') + ' · Job ' + p.jobs.map(function (j) { return j.code || j.name; }).join(', ') + (p.pmrs && p.pmrs.length ? ' · ' + (p.pmrs.length > 2 ? p.pmrs[0] + ' to ' + p.pmrs[p.pmrs.length - 1].split('/').pop() : p.pmrs.join(', ')) : ''), { plain: 1, font: { italic: true, size: 9, color: GREY } });
      ws.getRow(4).height = 20;
      ['S.No', 'RM Code', 'Raw Material', 'Stage', 'Warehouse', 'Units'].forEach(function (h, i) {
        var L = colL(i + 1); [4, 5, 6].forEach(function (r) { set(ws, L + r, r === 4 ? h : null, { head: 1 }); }); ws.mergeCells(L + '4:' + L + '6');
      });
      p.batches.forEach(function (b, k) {
        var a = colL(c0 + k * 2), z = colL(c0 + k * 2 + 1);
        set(ws, a + '4', 'Batch ' + (k + 1) + (b.q !== 1 ? ' (' + b.q + (p.pack ? ' ctn' : '') + ')' : ''), { head: 1 }); set(ws, z + '4', null, { head: 1 }); ws.mergeCells(a + '4:' + z + '4');
        [a, z].forEach(function (L) { set(ws, L + '5', L === a ? b.q : null, { font: { color: BLUE }, fill: 'FFDDEBF7', al: 'center', nf: '0.00" × batch"' }); }); ws.mergeCells(a + '5:' + z + '5');
        set(ws, a + '6', 'Issue Qty', { head: 1 }); set(ws, z + '6', 'Used Qty', { head: 1 });
      });
      var r = 7;
      p.lines.forEach(function (l, i) {
        set(ws, 'A' + r, i + 1, { al: 'center' }); set(ws, 'B' + r, l.code, { al: 'center' }); set(ws, 'C' + r, l.name, { al: 'left' });
        set(ws, 'D' + r, 'Stage ' + l.stage, { al: 'center' }); set(ws, 'E' + r, l.wh, { al: 'center' }); set(ws, 'F' + r, l.uom, { al: 'center' });
        p.batches.forEach(function (b, k) {
          var a = colL(c0 + k * 2), z = colL(c0 + k * 2 + 1);
          set(ws, a + r, l.offI[k] ? r3(l.iss[k]) : fx(num(l.issue) + '*' + a + '$5', l.iss[k]), l.offI[k] ? { nf: NF, fill: 'FFFCE4D6' } : { nf: NF });
          set(ws, z + r, l.offU[k] ? r3(l.usd[k]) : fx(num(l.used) + '*' + a + '$5', l.usd[k]), l.offU[k] ? { nf: NF, fill: 'FFFCE4D6' } : { nf: NF });
        });
        r++;
      });
      p.r0 = 7; p.r1 = r - 1; p.c0 = colL(c0); p.cZ = colL(cZ); r++;
      set(ws, 'A' + r, 'OUTPUT (ideal as per BOM)', { plain: 1, font: { bold: true } }); r++;
      p.out.forEach(function (o) {
        for (var c = 1; c <= cZ; c++) set(ws, colL(c) + r, null, { fill: 'FFFFF2CC' });
        set(ws, 'B' + r, o.code, { fill: 'FFFFF2CC', al: 'center' }); set(ws, 'C' + r, o.name + (o.kind === 'WIP' && !/WIP\s*$/i.test(o.name) ? ' WIP' : ''), { fill: 'FFFFF2CC' });
        set(ws, 'D' + r, 'Stage ' + o.stage + ' · ' + o.kind, { fill: 'FFFFF2CC' }); set(ws, 'F' + r, o.uom, { fill: 'FFFFF2CC', al: 'center' });
        p.batches.forEach(function (b, k) { var a = colL(c0 + k * 2); set(ws, a + r, fx(num(o.qty) + '*' + a + '$5', o.qty * b.q), { fill: 'FFFFF2CC', nf: NF }); });
        o.row = r; r++;
      });
      r++;
      set(ws, 'A' + r, 'Blue = batch factor (editable): each quantity is the BOM per-batch quantity × this factor. Issue = Raw Qty (with wastage), Used = Usage Qty. Stage-2 WIP transfer line excluded (not a store issue).' + (M.src === 'pact' ? ' Orange = the PMR quantity in PACT is not BOM × batch.' : ''), { plain: 1, font: { italic: true, size: 9, color: GREY } });
    });

    // Production Schedule
    widths(s1, [6, 44, 12, 12, 9, 14, 14, 10, 13, 13, 30]);
    set(s1, 'A1', 'Production Schedule & RM Job Allocation — ' + ddmm + partTx, { plain: 1, font: { bold: true, size: 13 } });
    set(s1, 'A2', (M.src === 'pact' ? 'Source: PACT Job Batch Allocation - Report of ' + ddmm + (M.synced ? ' (synced ' + M.synced + ')' : '') + '; per-batch quantities from the Stage Wise BOM.' : 'NOT SYNCED: planned quantities (BOM x batches in the job names), not PACT PMR figures.'), { plain: 1, font: { italic: true, size: 9, color: GREY } });
    ['S.No', 'Product Name', 'BOM Code', 'Batches as per Production', 'WIP UOM', 'Ideal WIP / Batch', 'Total WIP (ideal)', 'FG UOM', 'Ideal FG / Batch', 'Total FG (ideal)', 'RM tab'].forEach(function (h, i) { set(s1, colL(i + 1) + '4', h, { head: 1 }); });
    s1.getRow(4).height = 32;
    var y = 5;
    M.products.forEach(function (p, i) {
      var q = "'" + p.tab + "'!", tot = function (o, v) { return o ? fx('SUMPRODUCT((' + q + '$' + p.c0 + '$6:$' + p.cZ + '$6="Issue Qty")*' + q + '$' + p.c0 + '$' + o.row + ':$' + p.cZ + '$' + o.row + ')', v) : null; };
      set(s1, 'A' + y, i + 1, { al: 'center' }); set(s1, 'B' + y, p.name, { al: 'left' }); set(s1, 'C' + y, p.bom.bomCode, { al: 'center' });
      set(s1, 'D' + y, p.total, { al: 'center' }); set(s1, 'E' + y, p.wip ? p.wip.uom : '', { al: 'center' });
      set(s1, 'F' + y, p.wip ? p.wip.qty : null, { nf: NF }); set(s1, 'G' + y, tot(p.wip, p.wip && p.wip.qty * p.total), { nf: NF, font: { color: GREEN } });
      set(s1, 'H' + y, p.fg ? p.fg.uom : '', { al: 'center' });
      set(s1, 'I' + y, p.fg ? p.fg.qty : null, { nf: NF }); set(s1, 'J' + y, tot(p.fg, p.fg && p.fg.qty * p.total), { nf: NF, font: { color: GREEN } });
      set(s1, 'K' + y, { text: p.tab, hyperlink: "#'" + p.tab + "'!A1" }, { font: { color: BLUE, underline: true } });
      y++;
    });
    y++;
    set(s1, 'A' + y, (M.src === 'pact' ? 'Batches are the PMRs made in PACT. ' : 'Batch counts come from the PACT job names. ') + 'Change a batch factor on an RM tab to re-scale that batch. Totals link to the RM tabs (green).', { plain: 1, font: { italic: true, size: 9, color: GREY } }); y++;
    M.products.filter(function (p) { return p.unsure; }).forEach(function (p) { set(s1, 'A' + y, 'Check batches: the job name of "' + p.name + '" does not say how many.', { plain: 1, font: { size: 9, color: { argb: 'FFC00000' } } }); y++; });
    (M.waiting || []).forEach(function (m) { set(s1, 'A' + y, 'Not in PACT\u2019s report (no PMR yet, or the job is in another date folder): ' + (m.code ? m.code + ' ' : '') + m.name, { plain: 1, font: { size: 9, color: { argb: 'FFC00000' } } }); y++; });
    M.missing.forEach(function (m) { set(s1, 'A' + y, 'No BOM found, not in this file: ' + (m.code ? m.code + ' ' : '') + m.name, { plain: 1, font: { size: 9, color: { argb: 'FFC00000' } } }); y++; });

    // Consolidated RM
    var np = M.products.length, cI = 6 + np, cU = cI + 1;
    widths(s2, [6, 10, 40, 17, 7].concat(Array(np).fill(15), [14, 14]));
    set(s2, 'A1', 'Consolidated RM Requirement — ' + (part ? part.toLowerCase() + ': ' : 'all ') + np + (np === 1 ? ' product' : ' products') + ' — ' + ddmm, { plain: 1, font: { bold: true, size: 13 } });
    ['S.No', 'RM Code', 'Raw Material', 'Warehouse', 'Units'].concat(M.products.map(function (p) { return p.tab.replace(/^RM\d+ /, '') + ' Issue'; }), ['TOTAL Issue', 'TOTAL Used']).forEach(function (h, i) { set(s2, colL(i + 1) + '3', h, { head: 1 }); });
    s2.getRow(3).height = 45;
    var mats = {};
    M.products.forEach(function (p, i) { p.lines.forEach(function (l) {
      var k = l.code + '|' + l.uom, m = mats[k] = mats[k] || { code: l.code, name: l.name, wh: l.wh, uom: l.uom, by: {}, used: 0 };
      m.by[i] = (m.by[i] || 0) + l.tI; m.used += l.tU; }); });
    var list = Object.keys(mats).map(function (k) { return mats[k]; }).sort(function (a, b) { return a.wh.localeCompare(b.wh) || a.name.localeCompare(b.name); });
    M.materials = list;
    list.forEach(function (m, i) {
      var R = 4 + i, sumOf = function (p, what) { var q = "'" + p.tab + "'!"; return 'SUMPRODUCT((' + q + '$B$' + p.r0 + ':$B$' + p.r1 + '=$B' + R + ')*(' + q + '$' + p.c0 + '$6:$' + p.cZ + '$6="' + what + '")*' + q + '$' + p.c0 + '$' + p.r0 + ':$' + p.cZ + '$' + p.r1 + ')'; };
      set(s2, 'A' + R, i + 1, { al: 'center' }); set(s2, 'B' + R, m.code, { al: 'center' }); set(s2, 'C' + R, m.name, { al: 'left' }); set(s2, 'D' + R, m.wh, { al: 'center' }); set(s2, 'E' + R, m.uom, { al: 'center' });
      M.products.forEach(function (p, k) { set(s2, colL(6 + k) + R, fx(sumOf(p, 'Issue Qty'), m.by[k] || 0), { nf: NF, font: { color: GREEN } }); });
      set(s2, colL(cI) + R, fx('SUM(F' + R + ':' + colL(5 + np) + R + ')', Object.keys(m.by).reduce(function (n, k) { return n + m.by[k]; }, 0)), { nf: NF, font: { bold: true } });
      var uses = M.products.filter(function (_p, k) { return m.by[k] != null; });
      set(s2, colL(cU) + R, fx(uses.map(function (p) { return sumOf(p, 'Used Qty'); }).join('+'), m.used), { nf: NF, font: { bold: true } });
    });
    return wb;
  };

  // ---------- data ----------
  var getJson = async function (u) { var r = await fetch(u, { cache: 'no-store' }); if (r.status === 401) { var e = new Error('Sign in needed'); e.signIn = true; throw e; } if (!r.ok) throw new Error(u.split('?')[0] + ' HTTP ' + r.status); return r.json(); };
  P.daysFrom = function (wip, subs) {
    var days = {}, day = function (d) { return days[d] = days[d] || { date: d, jobs: [], seen: {} }; };
    (wip.jobs || []).forEach(function (g) {
      (g.jobs || []).forEach(function (j) {
        var D = day(g.date), k = nz(j.name);
        if (D.seen[k]) { D.seen[k].rows++; return; }
        D.seen[k] = { code: j.code || '', name: j.name, rows: 1, bom: j.bom_code || '' }; D.jobs.push(D.seen[k]);
      });
    });
    // PACT's list starts on this day here; before it only a few robot jobs are known, which would look like a full day
    var first = Object.keys(days).sort()[0] || '';
    (subs.items || []).forEach(function (it) {   // jobs made from this page that PACT's daily list does not have yet
      var made = {}; ((it.result || {}).jobs || []).forEach(function (j) { if (j.jobNo) made[j.bomCode] = j.jobNo; });
      (((it.payload || {}).jobs) || []).forEach(function (j) {
        if (!/^[A-Z]\d{5,}$/.test(made[j.bomCode] || '') || !it.production_date || it.production_date < first) return;
        var D = day(it.production_date), k = nz(j.docName); if (D.seen[k] || D.jobs.some(function (x) { return x.code === made[j.bomCode] || nz(x.name) === nz('Created by AI - ' + j.docName); })) return;
        D.seen[k] = { code: made[j.bomCode], name: j.docName, rows: 1, bom: j.bomCode }; D.jobs.push(D.seen[k]);
      });
    });
    return Object.keys(days).map(function (k) { return days[k]; }).filter(function (d) { return d.jobs.some(function (j) { return !P.isTest(j.name); }); }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  };
  // Which store a material is issued from. Until 23-12-2026 this came from the Costing dashboard's process-flow
  // report (/api/costing/pf), so an expired Costing sign-in stopped this whole tab (owner: "i dont want to dependent
  // on costing app"). The Job Batch Allocation rows this tab already syncs through PACT in Chrome carry the store of
  // every line: learn it from them and keep it in this browser for the days that are not synced yet.
  var WH_KEY = 'sukhna_pmr_wh_v1';
  P.whN = {};
  P.learnWh = function (rows) {
    var h = (rows || [])[0] || [], c = h.indexOf('Product Code'), w = h.indexOf('Warehouse');
    if (c < 0 || w < 0 || rows.length < 2) return;
    rows.slice(1).forEach(function (r) { if (!r[c] || !r[w]) return; var o = P.whN[r[c]] = P.whN[r[c]] || {}; o[r[w]] = (o[r[w]] || 0) + 1; });
    Object.keys(P.whN).forEach(function (k) { var n = P.whN[k]; P.wh[k] = Object.keys(n).sort(function (a, b) { return n[b] - n[a]; })[0]; });
    try { localStorage.setItem(WH_KEY, JSON.stringify(P.wh)); } catch (e) { /* storage off: learnt again next time */ }
  };
  try { var wh0 = JSON.parse(localStorage.getItem(WH_KEY) || '{}'); if (wh0 && typeof wh0 === 'object') P.wh = wh0; } catch (e) { /* none kept */ }
  P.load = async function () {
    if (P.loading) return; P.loading = true; P.err = ''; P.render();
    try {
      if (!state.boms.length) await loadBoms();
      if (!state.boms.length) throw new Error('The BOM list is not read yet. Open the Plan tab and press Sync from PACT.');
      var r = await Promise.all([getJson('/api/job-allocation'), getJson('/api/wip-jobs').catch(function () { return {}; }), getJson('/api/pmr-status').catch(function () { return {}; })]);
      P.setDays(r[0], r[1].source === 'pact' ? r[1] : {}, r[2]);
      // stores for the days not synced yet: the two latest synced days tell where each material is issued from
      var seen = P.days.filter(function (d) { return d.synced; }).slice(0, 2);
      await Promise.all(seen.map(function (d) { return getJson('/api/job-allocation?date=' + d.date).then(function (j) { P.learnWh(j.data); }).catch(function () { /* the day itself says so when opened */ }); }));
    } catch (e) { P.err = e.signIn ? 'SIGNIN' : String(e.message || e); }
    P.loading = false; P.render();
  };
  // every date PACT has a folder for (after the first sync), else the dates of the jobs list
  P.tookText = function () {
    try { var t = JSON.parse(localStorage.getItem('sukhna_pmr_sync_took') || 'null'); if (!t || !t.parts) return ''; return ' · last sync ' + new Date(t.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' took ' + t.secs + ' s (' + t.parts.join('; ') + ')'; } catch (e) { return ''; }
  };
  P.setDays = function (ja, wip, subs) {
    P.foldersAt = (ja.folders || {}).synced_at || '';
    var by = {}; P.daysFrom(wip, subs).forEach(function (d) { by[d.date] = d; });
    ((ja.folders || {}).data || []).forEach(function (f) { if (!/\btest\b/i.test(f.name)) by[f.date] = by[f.date] || { date: f.date, jobs: [], seen: {} }; });
    (ja.dates || []).forEach(function (x) { var d = by[x.date] = by[x.date] || { date: x.date, jobs: [], seen: {} }; d.synced = x.synced_at; d.rows = x.rows; });
    // Jobs read from PACT's Jobs screen at Sync (sukhnaJobsOf): manual jobs and tomorrow's jobs too, which the daily
    // list (AWS) does not have yet. Owner 23-12-2026: the day said "6 jobs" while PACT had 9.
    var has = function (d, code, name) { return d.jobs.find(function (x) { return (code && x.code === code) || jk(x.name) === jk(name); }); };
    Object.keys(ja.jobs || {}).forEach(function (date) {
      (ja.jobs[date] || []).forEach(function (r) {
        var code = String(r[0] || ''), name = String(r[1] || ''), nd = P.dateIn(name);
        if (!name || (nd && nd !== date)) return;   // kept in another date's folder: it is listed there
        var d = by[date] = by[date] || { date: date, jobs: [], seen: {} }, old = has(d, code, name);
        if (old) { old.code = old.code || code; return; }
        d.jobs.push(d.seen[nz(name)] = { code: code, name: name, rows: 1, bom: '' });
      });
    });
    // A job is kept in the folder of the date in its name. One with another Production Date typed in PACT (23-12-2026:
    // A004125 "... 19-12-2026 1-batch" dated 25-Dec) made a day of its own here, "25-12-2026", that PACT has no folder for.
    Object.keys(by).forEach(function (date) {
      var d = by[date];
      d.jobs = d.jobs.filter(function (j) {
        var nd = P.dateIn(j.name); if (!nd || nd === date) return true;
        var to = by[nd] = by[nd] || { date: nd, jobs: [], seen: {} };
        if (!has(to, j.code, j.name)) to.jobs.push(to.seen[nz(j.name)] = Object.assign({}, j, { dated: date }));
        return false;
      });
      if (!d.jobs.length && !d.synced && !((ja.folders || {}).data || []).some(function (f) { return f.date === date; })) delete by[date];
    });
    P.days = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    P.cache = {}; P.hasFolders = !!ja.folders;
  };
  var dayOf = function (date) { return P.days.find(function (d) { return d.date === date; }); };
  P.get = async function (date) {
    if (P.cache[date]) return P.cache[date];
    var d = dayOf(date), M;
    if (d.synced) {
      var j = await getJson('/api/job-allocation?date=' + date);
      P.learnWh(j.data);
      M = P.allocModel(d, j.data || [], state.boms); M.synced = new Date(j.synced_at).toLocaleString();
      if (j.club_synced_at) M.clubSynced = new Date(j.club_synced_at).toLocaleString();
      M.tot = P.totals(M, j.data, j.club, state.boms);
    } else { M = P.model(d, state.boms, P.wh); M.tot = P.totals(M, null, null); }
    return P.cache[date] = M;
  };

  // ---------- sync: PACT's report, read in this Chrome ----------
  // quiet = the hourly auto-sync: no message boxes (nobody may be there to close them); the reason is kept in P.syncErr
  P.sync = async function (dates, quiet) {
    P.syncErr = '';
    var tSync = Date.now(), took = [];
    var say = function (t) { P.syncErr = t; if (!quiet) alert(t); };
    if (state.running || state.syncing) { say('PACT is busy in this Chrome (posting or reading). Wait until it has finished.'); return false; }
    var w = null, onMsg = null, ok = false, ttl = quiet ? 'Hourly auto-sync: reading PACT production reports' : 'Reading PACT production reports';
    try { w = window.SukhnaPactPanel.begin(ttl); } catch (e) { /* below */ }
    if (!w && !quiet) { try { w = window.SukhnaPactLabels.openWindow(ttl); } catch (e) { /* below */ } }
    if (!w) { say('Chrome blocked the PACT window. Allow pop-ups for this site and try again.'); return false; }
    var head = '', step = function (t) { try { if (w.__isPanel) w.__panelStep(head + t); } catch (e) { /* closed */ } };
    var title0 = document.title, onVis = function () { document.title = document.hidden && !(window.sukhnaAwake && window.sukhnaAwake.ok()) ? '\u23f8 Open this tab - PACT is waiting' : title0; };
    document.addEventListener('visibilitychange', onVis);
    state.running = 'ja'; if (window.sukhnaAwake) window.sukhnaAwake.on();   // full speed also when this tab is not in front
    try {
      await window.SukhnaPactLabels.login(w, step);
      var code = await (await fetch('/extension/pact-pmr.js', { cache: 'no-store' })).text(), sc = w.document.createElement('script');
      sc.textContent = code; w.document.head.appendChild(sc);
      if (typeof w.sukhnaAllocation !== 'function') throw new Error('could not start in the PACT window');
      onMsg = function (e) { if (e.data && e.data.sukhnaPactStep && e.data.sukhnaPactStep.text) step(e.data.sukhnaPactStep.text); };
      w.addEventListener('message', onMsg);
      var closed = (async function () { while (!w.closed) await new Promise(function (r) { setTimeout(r, 1000); }); return { ok: false, error: 'stopped' }; })();
      for (var i = 0; i < dates.length; i++) {
        head = dates.length > 1 ? (i + 1) + ' of ' + dates.length + ': ' : '';
        // the whole folder tree (12 s more) only for the Sync button or when the list of dates is a day old
        var whole = i === 0 && (!quiet || !P.foldersAt || Date.now() - Date.parse(P.foldersAt) > 20 * 3600 * 1000), tk = [];
        var r = await Promise.race([w.sukhnaAllocation({ date: dates[i], full: whole }), closed]);
        tk.push('Job Batch Allocation ' + Math.round((r && r.ms || 0) / 1000) + ' s');
        if (!r || !r.ok) throw new Error((r && r.error) || 'PACT stopped');
        if (r.folders && r.folders.length && i === 0) await post({ folders: r.folders });
        took.push({ d: dates[i].split('-').reverse().join('-'), tk: tk, none: !r.data });
        if (!r.data) { if (dates.length === 1 && !quiet) alert('PACT has no job folder for ' + dates[i].split('-').reverse().join('-') + '.'); continue; }
        await post({ date: dates[i], data: r.data });
        // the Club RM Report of the same date: total material with PACT's stock, and the dairy order
        if (typeof w.sukhnaClub === 'function') {
          var c = await Promise.race([w.sukhnaClub({ date: dates[i] }), closed]);
          if (!c || !c.ok) throw new Error('Club RM Report: ' + ((c && c.error) || 'PACT stopped'));
          tk.push('Club RM ' + Math.round((c.ms || 0) / 1000) + ' s');
          if (c.data) await post({ date: dates[i], club: c.data });
        }
        // every job PACT has for the date, with or without a PMR (not worth stopping the sync for)
        if (typeof w.sukhnaJobsOf === 'function') {
          var jr = await Promise.race([w.sukhnaJobsOf({ date: dates[i] }), closed]);
          if (jr && jr.ok && jr.jobs) await post({ date: dates[i], jobs: jr.jobs }).catch(function () { /* next sync */ });
          tk.push('Jobs list ' + Math.round(((jr && jr.ms) || 0) / 1000) + ' s');
        }
      }
      ok = true;
    } catch (e) { say('Sync stopped: ' + (e.message || e)); }
    try { if (took.length) localStorage.setItem('sukhna_pmr_sync_took', JSON.stringify({ at: Date.now(), secs: Math.round((Date.now() - tSync) / 1000), parts: took.map(function (e) { return e.d + ': ' + e.tk.join(', ') + (e.none ? ' (no folder)' : ''); }) })); } catch (e) { /* storage off */ }
    finally {
      if (onMsg) try { w.removeEventListener('message', onMsg); } catch (e) { /* closed */ }
      try { if (w.__isPanel) w.__keep(ok); w.close(); } catch (e) { /* closed */ }
      document.removeEventListener('visibilitychange', onVis); document.title = title0; state.running = null; if (window.sukhnaAwake) window.sukhnaAwake.off();
    }
    P.loading = false; await P.load();
    if (P.open) await P.show(P.open);
    return ok;
  };
  var post = async function (body) {
    var r = await fetch('/api/job-allocation', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), j = await r.json().catch(function () { return {}; });
    if (r.status === 401) throw new Error('your sign-in has expired. Sign in again, then sync.');
    if (!r.ok || !j.ok) throw new Error('could not save the report: ' + (j.error || 'HTTP ' + r.status));
  };
  P.syncOne = function (d) { P.open = d; return P.sync([d]); };
  // After a posting run (owner 24-12-2026: "job allocation report is auto sync from pact once all job is posted so it
  // is also updated"): the report the run has just read is saved, the Club RM Report and the jobs of the date are read
  // in the same PACT window, and the tab is drawn again. Returns '' or the reason it could not.
  P.afterPost = async function (w, guard, date, alloc) {
    try {
      var r = alloc && alloc.ok ? alloc : await guard(w.sukhnaAllocation({ date: date }));
      if (!r || !r.ok) return (r && r.error) || 'PACT stopped';
      if (!r.data) return 'PACT has no job folder for this date';
      await post({ date: date, data: r.data });
      if (typeof w.sukhnaClub === 'function') { var c = await guard(w.sukhnaClub({ date: date })); if (c && c.ok && c.data) await post({ date: date, club: c.data }); }
      if (typeof w.sukhnaJobsOf === 'function') { var jr = await guard(w.sukhnaJobsOf({ date: date })); if (jr && jr.ok && jr.jobs) await post({ date: date, jobs: jr.jobs }).catch(function () { /* next sync */ }); }
      try { P.cache = {}; P.loading = false; await P.load(); if (P.open) await P.show(P.open); } catch (e) { /* drawn at the next visit */ }
      return '';
    } catch (e) { return String((e && e.message) || e); }
  };

  // ---------- auto-sync every hour (owner 2026-12-22: "add report autosync every hour") ----------
  // The reports are read in the operator's own Chrome, so this runs while this page is open and in front: every minute
  // it looks whether today's or tomorrow's reports are an hour old (whichever Chrome read them last) and reads them again.
  // It waits while someone is posting, typing or clicking, and it never opens a message box.
  var AUTO_KEY = 'pmr:autosync', HOUR = 60 * 60000, lastAct = Date.now(), armed = false, autoBusy = false, autoHold = 0;
  P.autoTried = {}; P.autoAt = null; P.autoMsg = '';
  P.autoOn = function () { try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch (e) { return true; } };
  P.setAuto = function (on) { try { localStorage.setItem(AUTO_KEY, on ? '1' : '0'); } catch (e) { /* no storage */ } P.autoMsg = ''; autoHold = 0; armed = true; P.autoInfo(); };
  P._idle = function (ms) { lastAct = Date.now() - ms; armed = true; };   // for the page tests
  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      lastAct = Date.now();
      // starts only once the page itself has been used (it is open and unlocked)
      if (!armed && ev !== 'mousemove' && e.target && e.target.closest && e.target.closest('#main')) armed = true;
    }, { passive: true, capture: true });
  });
  P.autoDates = function () { var t = todayIso(); return [t, addDays(t, 1)]; };
  var hhmm = function (ms) { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
  P.autoInfo = function () {
    var cb = $('prodAutoCb'), tx = $('prodAutoTx'); if (!cb || !tx) return;
    cb.checked = P.autoOn();
    if (!P.autoOn()) { tx.textContent = 'off'; return; }
    if (autoBusy && state.running === 'ja') { tx.textContent = 'reading now…'; return; }
    if (P.autoMsg) { tx.textContent = 'last try: ' + P.autoMsg + (autoHold > Date.now() ? ' · next try ' + hhmm(autoHold) : ''); return; }
    var at = P.autoAt || {}, last = P.autoDates().map(function (d) { var x = dayOf2(d); return Math.max(at[d] || 0, x && x.synced ? +new Date(x.synced) : 0, P.autoTried[d] || 0); });
    var next = Math.min.apply(null, last) + HOUR;
    tx.textContent = !Math.min.apply(null, last) || next <= Date.now() ? 'due: starts when this tab is in front and nobody is working on it' : 'next about ' + hhmm(next);
  };
  var dayOf2 = function (d) { return P.days ? dayOf(d) : null; };
  P.autoTick = async function () {
    if (autoBusy || !P.autoOn() || !armed || !state.operator || state.running || state.syncing || P.loading || document.hidden || Date.now() < autoHold || Date.now() - lastAct < 20000) return;
    autoBusy = true;
    try {
      if (!P.days) { await P.load(); if (P.err) throw new Error(P.err === 'SIGNIN' ? 'sign-in needed (e-mail code)' : P.err); }
      var ja = await getJson('/api/job-allocation'), at = {}, now = Date.now();
      (ja.dates || []).forEach(function (x) { at[x.date] = +new Date(x.synced_at); });
      P.autoAt = at;
      var due = P.autoDates().filter(function (d) { return now - Math.max(at[d] || 0, P.autoTried[d] || 0) >= HOUR; });
      if (!due.length || state.running || state.syncing) return;
      due.forEach(function (d) { P.autoTried[d] = now; });
      var ok = await P.sync(due, true);
      if (!ok) throw new Error(String(P.syncErr || 'stopped').replace(/^Sync stopped: /, ''));
      P.autoMsg = '';
    } catch (e) {
      P.autoMsg = e && e.signIn ? 'sign-in needed (e-mail code)' : String((e && e.message) || e).slice(0, 140);
      autoHold = Date.now() + 15 * 60000;   // try again in 15 minutes
    } finally { autoBusy = false; P.autoInfo(); }
  };
  setInterval(function () { P.autoTick(); }, 60000);
  setInterval(function () { if (!autoBusy) P.autoInfo(); }, 20000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) setTimeout(function () { P.autoTick(); }, 25000); });
  P.syncRecent = function () {
    var t = todayIso(), l = P.days.filter(function (d) { return d.date <= addDays(t, 1); }).slice(0, 7).map(function (d) { return d.date; });
    if (confirm('Read ' + l.length + ' dates from PACT now (' + l[l.length - 1].split('-').reverse().join('-') + ' to ' + l[0].split('-').reverse().join('-') + ')?\n\nKeep this tab in front until it finishes.')) P.sync(l);
  };

  // ---------- screen ----------
  var num = function (n) { return (+n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }); };
  P.toggle = function (d) { if (P.open === d) { P.open = ''; P.render(); } else P.show(d); };
  P.show = async function (d) { P.open = d; P.dayErr = ''; P.render(); if (!P.cache[d]) { try { await P.get(d); } catch (e) { P.dayErr = e.signIn ? 'Your sign-in has expired. Press Refresh.' : String(e.message || e); } if (P.open === d) P.render(); } };
  P.more = function () { P.limit = (P.limit || 30) + 60; P.render(); };
  P.goto = function (v) { if (!v) return; if (!dayOf(v)) { P.days.push({ date: v, jobs: [], seen: {} }); P.days.sort(function (a, b) { return a.date < b.date ? 1 : -1; }); } P.limit = Math.max(P.limit || 30, P.days.findIndex(function (d) { return d.date === v; }) + 1); P.show(v); setTimeout(function () { var e = $('day' + v); if (e) e.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 60); };
  P.toggleP = function (k) { P.openP[k] = !P.openP[k]; P.render(); };
  P.copyDairy = function (date, btn) {
    var M = P.cache[date]; if (!M || !M.tot) return;
    var t = P.dairyText(M), done = function () { if (btn) { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy'; }, 1500); } };
    var old = function () { var a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select(); try { document.execCommand('copy'); done(); } catch (e) { /* no clipboard */ } a.remove(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, old); else old();
  };
  var qtyBig = function (m) { var b = P.big(m.req, m.uom); return (+b.q || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' ' + esc(b.u); };
  var totalsHtml = function (d, M) {
    var T = M.tot; if (!T || !T.list.length) return '';
    var kd = d.date + '#dairy', kt = d.date + '#total', od = P.openP[kd] !== false, ot = !!P.openP[kt], club = T.src === 'club';
    var from = club ? 'PACT Club RM Report' + (M.clubSynced ? ', ' + esc(M.clubSynced) : '') : T.src === 'alloc' ? 'PMR lines; press Sync for PACT stock' : 'plan only, not synced';
    var h = '<div class="pr-p pr-w"><button class="pr-f" data-k="' + kd + '" onclick="PmrProduction.openP[this.dataset.k]=' + (od ? 'false' : 'true') + ';PmrProduction.render()">' + (od ? '▾' : '▸') + ' 🥛 <b>Dairy order</b></button><span class="muted">' +
      (T.dairy.length ? T.dairy.map(function (m) { return esc(m.name.replace(/\s*\(.*$/, '')) + ' ' + qtyBig(m); }).join(' · ') : 'no Dahi, Milk or Paneer Soft') + '</span>' + (T.dairy.length ? '<button class="btn" onclick="PmrProduction.copyDairy(\'' + d.date + '\',this)">Copy</button>' : '') + '</div>';
    if (od && T.dairy.length) h += '<div class="pr-scroll"><table class="pr-t"><thead><tr><th>#</th><th>RM code</th><th class="l">Item</th><th>Required</th><th>Units</th><th>Order</th>' + (club ? '<th>PACT stock</th>' : '') + '</tr></thead><tbody>' +
      T.dairy.map(function (m, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(m.code) + '</td><td class="l">' + esc(m.name) + '</td><td class="n">' + num(m.req) + '</td><td>' + esc(m.uom) + '</td><td class="n b">' + qtyBig(m) + '</td>' + (club ? '<td class="n">' + num(m.stock) + '</td>' : '') + '</tr>'; }).join('') + '</tbody></table></div>';
    h += '<div class="pr-p pr-w"><button class="pr-f" data-k="' + kt + '" onclick="PmrProduction.toggleP(this.dataset.k)">' + (ot ? '▾' : '▸') + ' 📦 <b>Total material required</b></button><span class="muted">' + T.list.length + ' materials · ' + from + '</span></div>';
    if (ot) h += '<div class="pr-scroll"><table class="pr-t"><thead><tr><th>#</th><th>RM code</th><th class="l">Material</th><th>Warehouse</th><th>Units</th><th>Required</th>' + (club ? '<th>Issued</th><th>PACT stock</th>' : '') + '<th>PMRs</th></tr></thead><tbody>' +
      T.list.map(function (m, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(m.code) + '</td><td class="l">' + esc(m.name) + '</td><td>' + esc(m.wh) + '</td><td>' + esc(m.uom) + '</td><td class="n b">' + num(m.req) + '</td>' + (club ? '<td class="n">' + num(m.iss) + '</td><td class="n' + (m.stock < m.req - m.iss ? ' off" title="PACT stock is less than what is still to issue' : '') + '">' + num(m.stock) + '</td>' : '') + '<td>' + (m.pmrs || '') + '</td></tr>'; }).join('') + '</tbody></table></div>';
    return h;
  };
  var table = function (p) {
    var h = '<div class="pr-scroll"><table class="pr-t"><thead><tr><th rowspan="2">#</th><th rowspan="2">RM code</th><th rowspan="2" class="l">Raw material</th><th rowspan="2">Stage</th><th rowspan="2">Warehouse</th><th rowspan="2">Units</th>' +
      p.batches.map(function (b, i) { return '<th colspan="2">Batch ' + (i + 1) + (b.q !== 1 ? ' (' + b.q + ')' : '') + '</th>'; }).join('') + '<th colspan="2">TOTAL (' + p.total + ')</th></tr><tr>' +
      p.batches.concat([0]).map(function () { return '<th>Issue</th><th>Used</th>'; }).join('') + '</tr></thead><tbody>';
    p.lines.forEach(function (l, i) {
      h += '<tr><td>' + (i + 1) + '</td><td>' + esc(l.code) + '</td><td class="l">' + esc(l.name) + '</td><td>' + l.stage + '</td><td>' + esc(l.wh) + '</td><td>' + esc(l.uom) + '</td>' +
        p.batches.map(function (_b, k) { var o = l.offI[k] ? ' off" title="BOM: ' + num(l.issue * p.batches[k].q) : ''; return '<td class="n' + o + '">' + num(l.iss[k]) + '</td><td class="n">' + num(l.usd[k]) + '</td>'; }).join('') + '<td class="n b">' + num(l.tI) + '</td><td class="n b">' + num(l.tU) + '</td></tr>';
    });
    p.out.forEach(function (o) {
      h += '<tr class="o"><td></td><td>' + esc(o.code) + '</td><td class="l">' + esc(o.name) + '</td><td>' + o.kind + '</td><td></td><td>' + esc(o.uom) + '</td>' + p.batches.map(function (b) { return '<td class="n">' + num(o.qty * b.q) + '</td><td></td>'; }).join('') + '<td class="n b">' + num(o.qty * p.total) + '</td><td></td></tr>';
    });
    return h + '</tbody></table></div>';
  };
  P.render = function () {
    var el = $('prodList'); if (!el) return;
    P.autoInfo();
    $('prodInfo').textContent = P.loading ? 'Loading…' : (P.days ? P.days.filter(function (d) { return d.synced; }).length + ' of ' + P.days.length + ' dates synced from PACT\u2019s Job Batch Allocation report' + P.tookText() : '');
    if (P.err) { el.innerHTML = '<p class="err">' + (P.err === 'SIGNIN' ? 'The saved production reports need your e-mail code sign-in (lasts 12 hours). <a style="font-weight:700;text-decoration:underline" href="/tools-login?next=' + encodeURIComponent('/pmr/index.html') + '">Sign in</a>' : esc(P.err)) + '</p>'; return; }
    if (!P.days) { el.innerHTML = '<p class="empty">Loading…</p>'; return; }
    var lim = P.limit || 30;
    el.innerHTML = P.days.slice(0, lim).map(function (d) {
      var on = P.open === d.date, M = on ? P.cache[d.date] : null, dd = d.date.split('-').reverse().join('-'), nj = d.jobs.filter(function (j) { return !P.isTest(j.name); }).length;
      var h = '<div class="pr-day" id="day' + d.date + '"><div class="pr-h"><button class="pr-f" onclick="PmrProduction.toggle(\'' + d.date + '\')">' + (on ? '📂' : '📁') + ' <b>' + dd + '</b><span class="muted">' + (nj ? ' · ' + nj + ' jobs' : '') +
        (d.synced ? ' · <span style="color:var(--ok)">synced ' + new Date(d.synced).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) + '</span>' : ' · not synced') + '</span></button>' +
        '<button class="btn" onclick="PmrProduction.syncOne(\'' + d.date + '\')">⟳ Sync</button><button class="btn" id="xlp' + d.date + '" title="Excel of the primary production (batch) products only" onclick="PmrProduction.excel(\'' + d.date + '\',\'primary\')">⬇ Excel Primary</button>' +
        '<button class="btn" id="xls' + d.date + '" title="Excel of the secondary packing (carton) products only" onclick="PmrProduction.excel(\'' + d.date + '\',\'secondary\')">⬇ Excel Secondary</button>' +
        '<button class="btn prim" id="xl' + d.date + '" title="Excel with primary and secondary together" onclick="PmrProduction.excel(\'' + d.date + '\')">⬇ Excel Club</button>' +
        [['primary', 'p', '⬇ PDF Primary', 'the primary production (batch) jobs'], ['secondary', 's', '⬇ PDF Secondary', 'the secondary packing (carton) jobs'], ['', 'c', '⬇ PDF Club', 'all jobs, primary and secondary']].map(function (k) {
          return '<button class="btn" id="pd' + k[1] + d.date + '" title="PDF of ' + k[3] + ': one job on one page" onclick="PmrProduction.pdfFile(\'' + d.date + '\',\'' + k[0] + '\')">' + k[2] + '</button>'; }).join('') + '</div>';
      if (on && P.dayErr) h += '<div class="pr-p err">' + esc(P.dayErr) + '</div>';
      else if (on && !M) h += '<div class="pr-p muted">Loading…</div>';
      else if (on) {
        if (M.src !== 'pact') h += '<div class="pr-p"><span class="err">' + (M.products.length ? 'Plan only: BOM × batches in the job names. ' : '') + 'Press Sync to read PACT\u2019s Job Batch Allocation report for this date.</span></div>';
        else if (!M.products.length) h += '<div class="pr-p muted">PACT has no PMR for this date.</div>';
        h += totalsHtml(d, M);
        h += M.products.map(function (p) {
          var k = d.date + p.name, o = P.openP[k];
          return '<div class="pr-p"><button class="pr-f" data-k="' + esc(k) + '" onclick="PmrProduction.toggleP(this.dataset.k)">' + (o ? '▾' : '▸') + ' ' + esc(p.name) + '</button><span class="muted">' + p.total + (p.pack ? ' carton' : ' batch') + (p.fg ? ' · ' + num(p.fg.qty * p.total) + ' ' + esc(p.fg.uom) : '') +
            (M.src === 'pact' && p.diff && !p.noBom ? ' · <span style="color:#b45309">' + p.diff + ' differ from BOM</span>' : '') + (p.noBom ? ' · <span class="err">no BOM</span>' : '') + (p.unsure ? ' · <span class="err">check batches</span>' : '') + '</span></div>' + (o ? table(p) : '');
        }).join('') + ((M.waiting || []).length ? '<div class="pr-p err">Jobs in PACT without a PMR yet: ' + M.waiting.map(function (m) { return esc((m.code ? m.code + ' ' : '') + m.name) + (m.dated ? ' (Production Date in PACT: ' + m.dated.split('-').reverse().join('-') + ')' : ''); }).join('; ') + '</div>' : '') + (M.missing.length ? '<div class="pr-p err">No BOM found: ' + M.missing.map(function (m) { return esc(m.name); }).join('; ') + '</div>' : '');
      }
      return h + '</div>';
    }).join('') + (P.days.length > lim ? '<button class="btn" onclick="PmrProduction.more()">Show older dates (' + (P.days.length - lim) + ')</button>' : '') || '<p class="empty">No dates yet. Press “Sync last 7 dates”.</p>';
  };
  var loadExcelJS = function () {
    if (window.ExcelJS) return Promise.resolve();
    return ['https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js', 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js'].reduce(function (pr, src) {
      return pr.catch(function () { return new Promise(function (ok, bad) { var s = document.createElement('script'); s.src = src; s.onload = function () { window.ExcelJS ? ok() : bad(new Error('x')); }; s.onerror = function () { bad(new Error('The Excel maker could not be loaded. Check the internet and try again.')); }; document.head.appendChild(s); }); });
    }, Promise.reject());
  };
  P.excel = async function (date, kind) {
    var part = P.KIND[kind] || '';
    if (!dayOf(date).synced) { if (confirm('This date is not synced yet.\n\nOK = read it from PACT first (about 30 seconds), then make the Excel\nCancel = make a plan-only Excel (BOM × batches)') && !(await P.syncOne(date))) return; }
    var b = $('xl' + (part ? kind.charAt(0) : '') + date), was = b && b.textContent; if (b) { b.disabled = true; b.textContent = 'Making…'; }
    try {
      await loadExcelJS();
      var M = await P.get(date); if (!M.products.length) throw new Error('No product on this date.');
      if (part && !M.products.some(function (p) { return !!p.pack === (kind === 'secondary'); })) throw new Error(kind === 'secondary' ? 'No secondary packing (carton) job on this date.' : 'No primary (batch) job on this date.');
      var buf = await P.workbook(window.ExcelJS, M, kind).xlsx.writeBuffer(), a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      a.download = 'RM_Job_Allocation_' + (part ? part + '_' : '') + date.split('-').reverse().join('-') + '.xlsx'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
    } catch (e) { alert('Excel: ' + (e.message || e)); }
    if (b) { b.disabled = false; b.textContent = was; }
  };

  // ---------- PDF: one job on one page (owner 25-12-2026: "for all primary job i need pdf 1 job 1 page i need in
  // pdf option as well") ----------
  // The same figures as a product tab of the Excel (batch columns only), drawn so that a job never runs over its page:
  // the batches go side by side, or in blocks one under the other when that gives bigger letters, and the whole table
  // is scaled to the page. kind as in P.workbook: 'primary', 'secondary' or the club file.
  P.pdf = function (JsPDF, M, kind) {
    var part = P.KIND[kind] || '', prods = part ? M.products.filter(function (p) { return !!p.pack === (kind === 'secondary'); }) : M.products;
    var doc = new JsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    var PW = 297, PH = 210, MX = 8, W = PW - 2 * MX, TOP = 7, HEAD = 13, FOOT = 10, H = PH - TOP - HEAD - FOOT;
    var ddmm = M.date.split('-').reverse().join('-'), nf = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    var num = function (v) { v = +v || 0; return Math.abs(v) < 0.005 ? '-' : nf.format(v); };
    // the PDF's own letters are Latin only
    var lat = function (t) { return String(t == null ? '' : t).replace(/[\u2013\u2014]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u00B7/g, '-').replace(/\u00D7/g, 'x').replace(/\u2026/g, '...').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?'); };
    var NAVY = [47, 84, 150], GRID = [150, 150, 150], YEL = [255, 242, 204], ORA = [252, 228, 214], LITE = [221, 235, 247];
    // one cell: border, fill, and its text made smaller and then cut so that it never leaves the cell
    var cell = function (x, y, w, h, t, o) {
      o = o || {}; doc.setDrawColor(GRID[0], GRID[1], GRID[2]); doc.setLineWidth(0.1);
      if (o.fill) { doc.setFillColor(o.fill[0], o.fill[1], o.fill[2]); doc.rect(x, y, w, h, o.plain ? 'F' : 'FD'); } else if (!o.plain) doc.rect(x, y, w, h, 'S');
      t = lat(t); if (!t) return;
      var fs = o.size, pad = Math.min(1.2, w * 0.06), max = w - 2 * pad;
      doc.setFont('helvetica', o.bold ? 'bold' : 'normal'); doc.setFontSize(fs);
      var tw = doc.getTextWidth(t);
      if (tw > max) {
        doc.setFontSize(Math.max(fs * 0.7, fs * max / tw));
        if (doc.getTextWidth(t) > max) { var u = t; while (u.length > 1 && doc.getTextWidth(u + '..') > max) u = u.slice(0, -1); t = u + '..'; }
      }
      var c = o.color || [0, 0, 0]; doc.setTextColor(c[0], c[1], c[2]);
      doc.text(t, o.align === 'right' ? x + w - pad : o.align === 'center' ? x + w / 2 : x + pad, y + h / 2, { align: o.align || 'left', baseline: 'middle' });
    };
    if (!prods.length) throw new Error(kind === 'secondary' ? 'No secondary packing (carton) job on this date.' : kind === 'primary' ? 'No primary (batch) job on this date.' : 'No product on this date.');
    prods.forEach(function (p, pi) {
      if (pi) doc.addPage();
      var unit = p.pack ? 'carton' : 'batch', nb = Math.max(1, p.batches.length), nl = p.lines.length, no = p.out.length;
      // title, the line under it, the foot
      cell(MX, TOP, W, 7, p.name + '  -  ' + p.total + ' ' + unit, { plain: 1, bold: 1, size: 13 });
      cell(MX, TOP + 7, W, 4.5, 'Production date ' + ddmm + ' - BOM ' + p.bom.bomCode + ' - FP per batch (BOM header) ' + (p.bom.batchSize || '-') + ' ' + (p.bom.batchUom || '') + ' - Job ' + p.jobs.map(function (j) { return j.code || j.name; }).join(', ') +
        (p.pmrs && p.pmrs.length ? ' - ' + (p.pmrs.length > 2 ? p.pmrs[0] + ' to ' + p.pmrs[p.pmrs.length - 1].split('/').pop() : p.pmrs.join(', ')) : ''), { plain: 1, size: 7.5, color: [90, 90, 90] });
      cell(MX, PH - 6.5, W, 4, 'RM Job Allocation - production of ' + ddmm + (part ? ' - ' + part : '') + '      Page ' + (pi + 1) + ' of ' + prods.length, { plain: 1, size: 7, color: [90, 90, 90], align: 'center' });
      if (M.src === 'pact' && p.lines.some(function (l) { return l.offI.some(Boolean) || l.offU.some(Boolean); })) cell(MX, PH - 10, W, 3.5, 'Orange = the PMR quantity in PACT is not BOM x batch.', { plain: 1, size: 6.5, color: [90, 90, 90] });
      // sizes at scale 1 (mm), then the arrangement that gives the biggest letters on one page
      var fix = [8, 15, 60, 13, 27, 11], fixW = fix.reduce(function (a, b) { return a + b; }, 0), bw = 19, rh = 5.2, gap = 3;
      var blkH = (2 + Math.max(1, nl)) * rh + (no ? (1.3 + no) * rh : 0), best = null;
      for (var K = nb; K >= 1; K--) {
        var nblk = Math.ceil(nb / K), sc = Math.min(W / (fixW + K * 2 * bw), H / (nblk * blkH + (nblk - 1) * gap), 1.3);
        if (!best || sc > best.sc + 1e-6) best = { K: K, sc: sc, nblk: nblk };
      }
      var s = best.sc, K2 = best.K, fs = 8 * s, r = rh * s;
      // spare width goes to the material name
      var spare = W / s - (fixW + Math.min(K2, nb) * 2 * bw); if (spare > 0) { fix = fix.slice(); fix[2] += Math.min(spare, 40); }
      var y = TOP + HEAD;
      for (var blk = 0; blk < best.nblk; blk++) {
        var from = blk * K2, upto = Math.min(nb, from + K2), x = MX, xs = [], hd = { fill: NAVY, color: [255, 255, 255], bold: 1, align: 'center', size: fs };
        ['S.No', 'RM Code', 'Raw Material', 'Stage', 'Warehouse', 'Units'].forEach(function (h, i) { cell(x, y, fix[i] * s, 2 * r, h, hd); xs.push(x); x += fix[i] * s; });
        var bx = x;
        for (var k = from; k < upto; k++) {
          var b = p.batches[k] || { q: 1 }, x0 = bx + (k - from) * 2 * bw * s;
          cell(x0, y, 2 * bw * s, r, 'Batch ' + (k + 1) + (b.q !== 1 ? ' (' + b.q + (p.pack ? ' ctn' : ' x batch') + ')' : ''), hd);
          cell(x0, y + r, bw * s, r, 'Issue Qty', hd); cell(x0 + bw * s, y + r, bw * s, r, 'Used Qty', hd);
        }
        y += 2 * r;
        p.lines.forEach(function (l, i) {
          [i + 1, l.code, l.name, 'Stage ' + l.stage, l.wh, l.uom].forEach(function (t, c) { cell(xs[c], y, fix[c] * s, r, t, { size: fs, align: c === 2 ? 'left' : 'center' }); });
          for (var k = from; k < upto; k++) {
            var x0 = bx + (k - from) * 2 * bw * s;
            cell(x0, y, bw * s, r, num(l.iss[k]), { size: fs, align: 'right', fill: l.offI[k] ? ORA : null });
            cell(x0 + bw * s, y, bw * s, r, num(l.usd[k]), { size: fs, align: 'right', fill: l.offU[k] ? ORA : null });
          }
          y += r;
        });
        if (!nl) { cell(MX, y, (fixW + (upto - from) * 2 * bw) * s, r, 'No BOM lines for this job.', { size: fs }); y += r; }
        if (no) {
          cell(MX, y + 0.3 * r, 80 * s, r, 'OUTPUT (ideal as per BOM)', { plain: 1, bold: 1, size: fs }); y += 1.3 * r;
          p.out.forEach(function (o) {
            ['', o.code, o.name + (o.kind === 'WIP' && !/WIP\s*$/i.test(o.name) ? ' WIP' : ''), '', 'Stage ' + o.stage + ' - ' + o.kind, o.uom].forEach(function (t, c) { cell(xs[c], y, fix[c] * s, r, t, { size: fs, fill: YEL, align: c === 2 ? 'left' : 'center' }); });
            for (var k = from; k < upto; k++) {
              var x0 = bx + (k - from) * 2 * bw * s, b = p.batches[k] || { q: 1 };
              cell(x0, y, bw * s, r, num(o.qty * b.q), { size: fs, align: 'right', fill: YEL }); cell(x0 + bw * s, y, bw * s, r, '', { fill: YEL });
            }
            y += r;
          });
        }
        y += gap * s;
      }
      p.pdfScale = s;   // for the checks
    });
    return doc;
  };
  var loadJsPDF = function () {
    if (window.jspdf && window.jspdf.jsPDF) return Promise.resolve();
    return ['https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'].reduce(function (pr, src) {
      return pr.catch(function () { return new Promise(function (ok, bad) { var s = document.createElement('script'); s.src = src; s.onload = function () { window.jspdf && window.jspdf.jsPDF ? ok() : bad(new Error('x')); }; s.onerror = function () { bad(new Error('The PDF maker could not be loaded. Check the internet and try again.')); }; document.head.appendChild(s); }); });
    }, Promise.reject());
  };
  P.pdfFile = async function (date, kind) {
    var part = P.KIND[kind] || '';
    if (!dayOf(date).synced) { if (confirm('This date is not synced yet.\n\nOK = read it from PACT first (about 30 seconds), then make the PDF\nCancel = make a plan-only PDF (BOM × batches)') && !(await P.syncOne(date))) return; }
    var b = $('pd' + (part ? kind.charAt(0) : 'c') + date), was = b && b.textContent; if (b) { b.disabled = true; b.textContent = 'Making…'; }
    try {
      await loadJsPDF();
      var M = await P.get(date), blob = P.pdf(window.jspdf.jsPDF, M, kind).output('blob'), a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'RM_Job_Allocation_' + (part ? part + '_' : '') + date.split('-').reverse().join('-') + '.pdf'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
    } catch (e) { alert('PDF: ' + (e.message || e)); }
    if (b) { b.disabled = false; b.textContent = was; }
  };
})();
