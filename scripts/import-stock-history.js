/**
 * Loads PACT's "List Of Stock Inward Reports Detailed" Excel into the stock_inward_history table.
 *
 *   node scripts/import-stock-history.js "C:\path\List Of Stock Inward Reports Detailed.xlsx"
 *       -> data/stock-history.db (SQLite, local use)
 *   node scripts/import-stock-history.js "<file.xlsx>" --supabase
 *       -> Supabase (run sql/stock_inward_history.sql first; needs SUPABASE_URL and SUPABASE_SERVICE_KEY)
 *
 * Safe to run again with a newer export: a line is identified by voucher number + line position, so it is
 * updated, not duplicated. Nothing is deleted.
 */
const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");

const ROOT = path.join(__dirname, "..");
const DB_FILE = path.join(ROOT, "data", "stock-history.db");
const SUPPLIERS = require("../src/lib/supplier-master.json");

const num = (v) => (v == null || v === "" ? null : Number(String(v).replace(/,/g, "")));
const txt = (v) => { const s = String(v ?? "").trim(); return s && s !== "-" ? s : null; };
// Same key as keyOf() in src/lib/historyMatch.ts
const keyOf = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// The export writes dates as dd/mm/yyyy text. When the day is 1-12 Excel took it as mm/dd and stored a
// date number with day and month swapped, so those are swapped back.
function toDate(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    const [y, m, d] = new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10).split("-");
    return Number(d) <= 12 ? `${y}-${d}-${m}` : `${y}-${m}-${d}`;
  }
  const m = String(v).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) throw new Error("Unexpected date: " + v);
  return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

const FIELDS = {
  doc_no: ["Doc No", txt], doc_date: ["Doc Date", toDate], vendor: ["Account Name", txt], bill_no: ["Bill No", txt],
  bill_date: ["BillDate", toDate], product_code: ["Product Code", txt], product_name: ["Product Name", txt],
  warehouse: ["Warehouse", txt], hsn: ["GST HSN/SAC Code", txt], unit_level: ["Purchase Unit Level", txt],
  unit: ["Purchase Units", txt], qty: ["Approve Qty", num], rejected_qty: ["Rejected Qty", num], base_qty: ["Base Qty", num],
  rate: ["PurchaseRate", num], batch_no: ["Batch No", txt], mfg_date: ["Mfg Date", toDate], exp_date: ["Exp Date", toDate],
  value: ["Value", num], taxable: ["TaxableAmount", num], tax_pct: ["Tax", num],
  sgst_amt: ["SGSTAmount", num], cgst_amt: ["CGSTAmount", num], igst_amt: ["IGSTAmount", num],
};

function readRows(file) {
  const wb = XLSX.readFile(file);
  const sheet = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
  const h = sheet.findIndex((r) => r.includes("Doc No") && r.includes("Product Code"));
  if (h < 0) throw new Error("This is not the Stock Inward Reports Detailed export (no Doc No / Product Code columns).");
  const cols = Object.entries(FIELDS).map(([f, [title, conv]]) => {
    const i = sheet[h].indexOf(title);
    if (i < 0) throw new Error("Missing column: " + title);
    return [f, i, conv];
  });
  const gstin = new Map(SUPPLIERS.map((s) => [keyOf(s.name), s.gstin || null]));
  const lineNo = new Map();
  const rows = [];
  let total = null;
  for (const r of sheet.slice(h + 1)) {
    if (/^REPORT TOTAL$/i.test(String(r[cols[0][1]] ?? "").trim())) { total = num(r[sheet[h].indexOf("Value")]); continue; }
    const row = Object.fromEntries(cols.map(([f, i, conv]) => [f, conv(r[i])]));
    if (!row.doc_no || !row.product_code) continue;
    row.line_no = (lineNo.get(row.doc_no) || 0) + 1;
    lineNo.set(row.doc_no, row.line_no);
    row.vendor_key = keyOf(row.vendor);
    row.bill_key = keyOf(row.bill_no) || null;
    row.vendor_gstin = gstin.get(row.vendor_key) || null;
    rows.push(row);
  }
  return { rows, total, vouchers: lineNo.size };
}

function saveSqlite(rows) {
  const { DatabaseSync } = require("node:sqlite");
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const db = new DatabaseSync(DB_FILE);
  // The same table and view as sql/stock_inward_history.sql, without the Supabase access rules.
  const ddl = fs.readFileSync(path.join(ROOT, "sql", "stock_inward_history.sql"), "utf8")
    .replace(/--.*$/gm, "").replace(/public\./g, "").replace(/create or replace view/i, "create view if not exists")
    .replace(/with \(security_invoker = on\)/i, "")
    .split(";").filter((s) => /^\s*create/i.test(s)).join(";");
  db.exec(ddl);
  const f = Object.keys(rows[0]);
  const put = db.prepare(`insert or replace into stock_inward_history (${f}) values (${f.map(() => "?")})`);
  db.exec("begin");
  try { for (const r of rows) put.run(...f.map((k) => r[k])); db.exec("commit"); } catch (e) { db.exec("rollback"); throw e; }
  const n = db.prepare("select count(*) n from stock_inward_history").get().n;
  db.close();
  return n;
}

async function saveSupabase(rows) {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_KEY first.");
  for (let i = 0; i < rows.length; i += 500) {
    const r = await fetch(`${url}/rest/v1/stock_inward_history?on_conflict=doc_no,line_no`, {
      method: "POST",
      headers: { apikey: key, authorization: "Bearer " + key, "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rows.slice(i, i + 500)),
    });
    if (!r.ok) throw new Error(`Supabase refused rows ${i + 1}-${i + 500}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
  return rows.length;
}

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!file) throw new Error('Usage: node scripts/import-stock-history.js "<file.xlsx>" [--supabase]');
  const { rows, total, vouchers } = readRows(file);
  if (!rows.length) throw new Error("No stock inward lines found in the file.");
  const sum = rows.reduce((s, r) => s + (r.value || 0), 0);
  const dates = rows.map((r) => r.doc_date).filter(Boolean).sort();
  console.log(`${rows.length} lines, ${vouchers} vouchers, ${dates[0]} to ${dates[dates.length - 1]}`);
  console.log(`Value of lines ${sum.toFixed(2)}, the report's own total ${total == null ? "not found" : total.toFixed(2)}`);
  if (total != null && Math.abs(sum - total) > Math.max(1, rows.length * 0.001)) throw new Error("The lines do not add up to the report total. Nothing was saved.");
  if (process.argv.includes("--supabase")) console.log(`Saved ${await saveSupabase(rows)} lines to Supabase.`);
  else console.log(`Saved. ${path.relative(ROOT, DB_FILE)} now holds ${saveSqlite(rows)} lines.`);
}
if (require.main === module) main().catch((e) => { console.error(String(e.message || e)); process.exitCode = 1; });
module.exports = { toDate };
