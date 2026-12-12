/**
 * Secondary Packing: "Punched Packing" from PACT (owner 2026-12-12: "Keep carton jobs, read PACT").
 *
 * In PACT the packing of a "... Carton Secondary" job is posted as a Stock Secondary Packing
 * voucher (SSP-26-27/4497). The Process Flow report lists it on that job in its three columns
 * "Secondary No", "Secondary Unit", "SecondryQty" (PACT's own spelling), e.g. on 10-12-2026:
 *   CHICKEN FRIED FOR CHICKEN 65 (10 PKT/CARTON) 24 Carton Secondry 10-12-2026 | Batch 1 |
 *   FGO505 | SSP-26-27/4497 | Carton | 24
 * The worker already saves that report per production date (bucket "pact-reports",
 * <date>/process-flow.csv), so the numbers are read from that file. Pure functions only: no
 * network, nothing written.
 */

export type SpEntry = { doc: string; date: string; qty: number };
export type SpPunched = {
  job_name: string;
  batch: string; // as PACT writes it, e.g. "Batch 1"
  batch_no: number;
  qty: number; // total of SecondryQty over the job + batch
  unit: string | null;
  docs: number; // number of different SSP vouchers
  entries: SpEntry[]; // one per SSP voucher, in the order the report lists them
};

/** RFC 4180 reader: quoted fields may hold commas, line breaks and doubled quotes. */
export function parseCsv(text: string): string[][] {
  const s = String(text || "").replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.length > 1 || row[0] !== "") rows.push(row);
  return rows;
}

const norm = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** "Batch 3" / "Batch 13." / "" -> 3 / 13 / 1 (same rule as the jobs list). */
export function batchNo(batch: unknown): number {
  const n = parseInt(String(batch ?? "").replace(/\D+/g, ""), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function num(v: unknown): number {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

/** Key the page and the route share: job name (trimmed, upper case) + batch number. */
export function spKey(jobName: unknown, batch: unknown): string {
  return `${String(jobName ?? "").trim().toUpperCase()}|${batchNo(batch)}`;
}

/**
 * Saved Process Flow CSV of one production date -> one row per job + batch that has a Stock
 * Secondary Packing voucher. Only lines whose "Secondary No" is filled count. Every such line is
 * one voucher line, so quantities are added (a voucher with two lines gives their total).
 * Returns null when the file has no Secondary columns (an old 16-column report): "not known",
 * which is different from "nothing posted" ([]).
 */
export function secondaryByJobBatch(csvText: string, date: string): SpPunched[] | null {
  const rows = parseCsv(csvText);
  if (!rows.length) return null;
  const head = rows[0].map(norm);
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const cJob = col("job");
  const cBatch = col("batchallocation");
  const cNo = col("secondaryno");
  const cUnit = col("secondaryunit");
  const cQty = col("secondryqty", "secondaryqty");
  if (cJob < 0 || cNo < 0 || cQty < 0) return null;
  const out = new Map<string, SpPunched>();
  for (const r of rows.slice(1)) {
    const doc = String(r[cNo] ?? "").trim();
    const job = String(r[cJob] ?? "").trim();
    if (!doc || !job) continue;
    const batch = (cBatch >= 0 ? String(r[cBatch] ?? "").trim() : "") || "Batch 1";
    const key = spKey(job, batch);
    let g = out.get(key);
    if (!g) {
      g = { job_name: job, batch, batch_no: batchNo(batch), qty: 0, unit: null, docs: 0, entries: [] };
      out.set(key, g);
    }
    const qty = num(r[cQty]);
    const unit = cUnit >= 0 ? String(r[cUnit] ?? "").trim() : "";
    if (unit && !g.unit) g.unit = unit;
    g.qty += qty;
    const e = g.entries.find((x) => x.doc === doc);
    if (e) e.qty += qty;
    else g.entries.push({ doc, date, qty });
  }
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return [...out.values()].map((g) => ({
    ...g,
    qty: r3(g.qty),
    docs: g.entries.length,
    entries: g.entries.map((e) => ({ ...e, qty: r3(e.qty) })),
  }));
}
