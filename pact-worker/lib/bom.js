// Pure helpers for the BOM reader (bom_read.js). No I/O here.
//
// Ideal WIP per batch = the Stage-1 output (WIP item, WP...) of the job's BOM; Ideal FG = the
// last stage's output. Jobs are linked to BOMs by name: job name minus the " dd-mm-yyyy N-batch"
// suffix == BOM name (productKey below MUST stay identical to productKey in
// src/app/api/wip-jobs/route.ts and product_key in bom_sync.py).

function productKey(name) {
  let s = String(name || '').replace(/^\s*created by ai\s*-\s*/i, '');
  s = s.replace(
    /\s+(?:\d{1,2}(?:-|\s*\/\s*)[\d`\/-]*\d{2}\b|\d+(?:\.\d+)?\s*-?\s*batch|batch|\d+\s*-?\s*carton|carton\s+second|secondary\s+carton).*$/i,
    '',
  );
  const open = (s.match(/\(/g) || []).length - (s.match(/\)/g) || []).length;
  if (open > 0) s += ')'.repeat(open);
  return s
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*([()\/-])\s*/g, '$1')
    .replace(/[.\s]+$/, '')
    .trim();
}

// BOM list rows (GetCostCenterSummary, grid view 243: {BOMCode, BOMName, NodeID, IsGroup, Status})
// -> for each wanted key, the single active BOM whose name has that key. Ambiguous (2+ active
// BOMs with the same key) or missing keys are reported, never guessed.
function matchWanted(bomRows, wantedKeys) {
  const byKey = new Map();
  for (const b of bomRows || []) {
    if (!b || b.IsGroup || !b.BOMCode || !b.NodeID) continue;
    if (b.Status && !/^active$/i.test(String(b.Status).trim())) continue;
    const k = productKey(b.BOMName);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(b);
  }
  const found = [], missing = [], ambiguous = [];
  for (const key of new Set(wantedKeys || [])) {
    const hits = byKey.get(key) || [];
    if (hits.length === 1) found.push({ key, code: hits[0].BOMCode, id: Number(hits[0].NodeID), name: hits[0].BOMName });
    else if (hits.length) ambiguous.push({ key, codes: hits.map((h) => h.BOMCode) });
    else missing.push(key);
  }
  return { found, missing, ambiguous };
}

// GetBOM response -> { code, id, name, batch_size, wip:{code,name,qty,unit}|null, fg:{...}|null, stages }
// Tables seen 2026-12-03/04: [0] header (BOMCode, BOMName, FPQty), [5] products (StageID,
// ProductUse 2 = output, ProductCode, ProductName, Quantity, UnitName, lft), [9] stages (lft order).
function parseGetBom(json) {
  const T = json && json.Tables;
  if (!Array.isArray(T) || !T[0] || !T[0][0]) throw new Error('GetBOM response has no header table');
  const h = T[0][0];
  const stages = [...(T[9] || [])].sort((a, b) => a.lft - b.lft);
  const outs = (sid) => (T[5] || []).filter((p) => p.StageID === sid && Number(p.ProductUse) === 2).sort((a, b) => a.lft - b.lft);
  const item = (p) => (p ? { code: String(p.ProductCode || ''), name: p.ProductName || null, qty: Number(p.Quantity), unit: p.UnitName || null } : null);
  let wip = null, fg = null;
  if (stages.length) {
    const s1 = outs(stages[0].StageID);
    wip = item(s1.find((p) => /^WP/i.test(p.ProductCode)) || null);
    if (stages.length > 1) {
      const sl = outs(stages[stages.length - 1].StageID);
      fg = item(sl.find((p) => /^FG/i.test(p.ProductCode)) || sl[0] || null);
    }
  }
  if (wip && !(Number.isFinite(wip.qty) && wip.qty > 0)) wip = null;
  if (fg && !(Number.isFinite(fg.qty) && fg.qty > 0)) fg = null;
  return {
    code: String(h.BOMCode || ''), id: Number(h.BOMID), name: h.BOMName || '',
    batch_size: h.FPQty === null || h.FPQty === undefined ? null : Number(h.FPQty),
    stages: stages.length, wip, fg,
  };
}

// Parsed BOM -> pact_bom_ideal row, or null when Stage 1 has no WIP item (packing / outlet BOMs
// are skipped on purpose, owner 2026-12-03, so those jobs show "-").
function toIdealRow(b) {
  if (!b || !b.code || !b.wip) return null;
  return {
    bom_code: b.code, bom_id: b.id, bom_name: b.name, batch_size: b.batch_size,
    wip_code: b.wip.code, wip_name: b.wip.name, ideal_qty: b.wip.qty, unit: b.wip.unit,
    fg_code: b.fg ? b.fg.code : null, fg_name: b.fg ? b.fg.name : null,
    fg_qty: b.fg ? b.fg.qty : null, fg_unit: b.fg ? b.fg.unit : null,
  };
}

module.exports = { productKey, matchWanted, parseGetBom, toIdealRow };
