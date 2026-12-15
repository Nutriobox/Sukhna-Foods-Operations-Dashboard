/** FG page PM check helpers (owner 2026-12-15); used by src/app/api/fg-pm/route.ts. */

export type PmJobs = Record<string, Record<string, string[]>>;

/** RFC 4180 CSV -> rows of cells (quoted cells may hold commas, quotes and new lines). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Process Flow CSV -> { JOB: { batchNo: [PM issue nos] } } (every job of the file is listed). */
export function pmByJobBatch(text: string): PmJobs {
  const rows = parseCsv(text);
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  const iJob = head.indexOf("job"), iBatch = head.indexOf("batch allocation"), iPm = head.indexOf("pmissue no");
  if (iJob < 0 || iBatch < 0 || iPm < 0) throw new Error("columns JOB / Batch Allocation / PMIssue No not found");
  const out: PmJobs = {};
  for (const r of rows) {
    const job = String(r[iJob] || "").trim().toUpperCase();
    if (!job) continue;
    const j = (out[job] = out[job] || {});
    const pm = String(r[iPm] || "").trim();
    if (!pm) continue;
    const bn = String(parseInt(String(r[iBatch] || "").replace(/\D+/g, ""), 10) || 1);
    const list = (j[bn] = j[bn] || []);
    if (!list.includes(pm)) list.push(pm);
  }
  return out;
}
