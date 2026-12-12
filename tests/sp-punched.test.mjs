// node --test tests/sp-punched.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as S from "../src/lib/sp-punched.ts";

const HEAD = "JOB,Production Date,Batch Allocation,Product Code,Product Name,Warehouse,Request No,Request Unit,Request Qty,Issue No,Issue Units,Issue Qty,Receipt No,Receipt Units,Receipt Qty,RMIssueNo,RM Units,RM Qty,WIP No,WIP Unit,WIP Qty,PMIssue No,PM Unit,PM Qty,FG No,FG Units,FG Qty,Excess No,Excess Unit,Excess Qty,Secondary No,Secondary Unit,SecondryQty,Scrap No,Scrap Unit,Scrap Qty";
// One report line: only the columns a test needs are filled.
function line(o) {
  const cols = HEAD.split(",");
  return cols.map((c) => {
    const v = o[c] === undefined ? "" : String(o[c]);
    return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }).join(",");
}
const CHICKEN = "CHICKEN FRIED FOR CHICKEN 65 (10 PKT/CARTON) 24 Carton Secondry 10-12-2026";
const csv = (...lines) => [HEAD, ...lines].join("\r\n") + "\r\n";

test("parseCsv: quoted commas, doubled quotes, line breaks inside a cell, BOM", () => {
  const rows = S.parseCsv('﻿a,b,c\r\n"x, y","say ""hi""","two\nlines"\r\n1,,3\n');
  assert.deepEqual(rows, [["a", "b", "c"], ["x, y", 'say "hi"', "two\nlines"], ["1", "", "3"]]);
});

test("batchNo and spKey follow the jobs list", () => {
  assert.equal(S.batchNo("Batch 13."), 13);
  assert.equal(S.batchNo(""), 1);
  assert.equal(S.spKey("  Veg. Galouti 59-carton secondary ", "Batch 1"), "VEG. GALOUTI 59-CARTON SECONDARY|1");
});

test("a carton job's SSP voucher is its Punched Packing (as PACT listed it on 10-12-2026)", () => {
  const text = csv(
    line({ JOB: CHICKEN, "Production Date": "10/12/2026", "Batch Allocation": "Batch 1", "Product Code": "RM0400", "PMIssue No": "ISP2-26-27/9240", "PM Unit": "Pcs", "PM Qty": 240 }),
    line({ JOB: CHICKEN, "Production Date": "10/12/2026", "Batch Allocation": "Batch 1", "Product Code": "FGO505", "Product Name": "Chicken Fried for Chicken 65 (10 Pkt/Carton)", "Secondary No": "SSP-26-27/4497", "Secondary Unit": "Carton", SecondryQty: 24 }),
    line({ JOB: "PIZZA BASE (150 GMS/4 PCS) 10-12-2026 2-batch", "Batch Allocation": "Batch 1", "Product Code": "FG0069", "FG No": "FGRN-26-27/8487", "FG Units": "Pkt", "FG Qty": 25 }),
  );
  assert.deepEqual(S.secondaryByJobBatch(text, "2026-12-10"), [{
    job_name: CHICKEN, batch: "Batch 1", batch_no: 1, qty: 24, unit: "Carton", docs: 1,
    entries: [{ doc: "SSP-26-27/4497", date: "2026-12-10", qty: 24 }],
  }]);
});

test("two vouchers and two lines of one voucher are added; an FG receipt is never counted", () => {
  const text = csv(
    line({ JOB: CHICKEN, "Batch Allocation": "Batch 1", "Secondary No": "SSP-26-27/4497", "Secondary Unit": "Carton", SecondryQty: "1,000.5" }),
    line({ JOB: CHICKEN, "Batch Allocation": "Batch 1", "Secondary No": "SSP-26-27/4497", "Secondary Unit": "Carton", SecondryQty: 4 }),
    line({ JOB: CHICKEN, "Batch Allocation": "Batch 1", "Secondary No": "SSP-26-27/4501", "Secondary Unit": "Carton", SecondryQty: 2 }),
    line({ JOB: CHICKEN, "Batch Allocation": "Batch 2", "Secondary No": "SSP-26-27/4502", "Secondary Unit": "CARTON", SecondryQty: 3 }),
    line({ JOB: CHICKEN, "Batch Allocation": "Batch 1", "FG No": "FGRN-26-27/9000", "FG Units": "Carton", "FG Qty": 99 }),
  );
  const rows = S.secondaryByJobBatch(text, "2026-12-10");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { job_name: CHICKEN, batch: "Batch 1", batch_no: 1, qty: 1006.5, unit: "Carton", docs: 2,
    entries: [{ doc: "SSP-26-27/4497", date: "2026-12-10", qty: 1004.5 }, { doc: "SSP-26-27/4501", date: "2026-12-10", qty: 2 }] });
  assert.equal(rows[1].batch_no, 2);
  assert.equal(rows[1].qty, 3);
});

test("no voucher posted -> [] ; a report without the Secondary columns -> null (not known)", () => {
  assert.deepEqual(S.secondaryByJobBatch(csv(line({ JOB: CHICKEN, "Batch Allocation": "Batch 1", "PMIssue No": "ISP2-26-27/1" })), "2026-12-10"), []);
  assert.equal(S.secondaryByJobBatch("JOB,Production Date,Batch Allocation,Issue No\r\nX,10/12/2026,Batch 1,SIP-1\r\n", "2026-12-10"), null);
  assert.equal(S.secondaryByJobBatch("", "2026-12-10"), null);
});

// Optional check against real saved reports: SP_PFR_DIR=<folder with 2026-12-10.csv ...>
test("real saved Process Flow files (only when SP_PFR_DIR is set)", { skip: !process.env.SP_PFR_DIR }, () => {
  const dir = process.env.SP_PFR_DIR;
  const read = (d) => S.secondaryByJobBatch(fs.readFileSync(path.join(dir, d + ".csv"), "utf8"), d);
  const d10 = read("2026-12-10");
  assert.equal(d10.length, 8);
  const chicken = d10.find((r) => r.job_name === CHICKEN);
  assert.deepEqual({ qty: chicken.qty, unit: chicken.unit, docs: chicken.docs, doc: chicken.entries[0].doc }, { qty: 24, unit: "Carton", docs: 1, doc: "SSP-26-27/4497" });
  assert.equal(read("2026-12-09").length, 9);
  assert.equal(read("2026-12-11").length, 7);
  for (const r of d10) assert.match(r.job_name, /carton\s*-?\s*sec/i);
});
