// node --test tests/sp-data.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as D from "../src/lib/sp-data.ts";
import * as S from "../src/lib/sp-punched.ts";

const HEAD = "JOB,Production Date,Batch Allocation,Product Code,Product Name,Warehouse,Request No,Request Unit,Request Qty,Issue No,Issue Units,Issue Qty,Receipt No,Receipt Units,Receipt Qty,RMIssueNo,RM Units,RM Qty,WIP No,WIP Unit,WIP Qty,PMIssue No,PM Unit,PM Qty,FG No,FG Units,FG Qty,Excess No,Excess Unit,Excess Qty,Secondary No,Secondary Unit,SecondryQty,Scrap No,Scrap Unit,Scrap Qty";
function line(o) {
  return HEAD.split(",").map((c) => {
    const v = o[c] === undefined ? "" : String(o[c]);
    return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }).join(",");
}
const rowsOf = (...lines) => S.parseCsv([HEAD, ...lines].join("\r\n") + "\r\n");
const CHICKEN = "CHICKEN FRIED FOR CHICKEN 65 (10 PKT/CARTON) 24 Carton Secondry 10-12-2026";
const LAL = "LAL MIRCH PARANTHA-APNI MANDI (150 GMS/750 /6 PKT) 115 carton secondry 10-12-2026";
const D10 = { "Production Date": "10/12/2026", "Batch Allocation": "Batch 1" };

test("planned cartons come from the number in the job name", () => {
  assert.equal(D.idealFromJobName(CHICKEN), 24); // not the 10 of "10 PKT/CARTON"
  assert.equal(D.idealFromJobName("HARA BHARA KABAB - APNI MANDI  (40GMS/480 GMS/ 12 BOX) 10-12-2026 26-CARTON SECONDARY"), 26);
  assert.equal(D.idealFromJobName("LAL MIRCH PARANTHA-APNI MANDI (150 GMS/750 /6 PKT) 10-12-2026 117-carton secondary"), 117);
  assert.equal(D.idealFromJobName("ALOO TIKKI CHAT WALI - APNI MANDI (500 GMS/20 PACK) 2 Carton Secondry 10-12-2026"), 2);
  assert.equal(D.idealFromJobName("PANEER FOR CURRIES (8 PKT/CARTON) - APNI MANDI Carton Secondary"), null);
  assert.equal(D.idealFromJobName("PIZZA BASE (150 GMS/4 PCS) 10-12-2026 2-batch"), null);
  assert.equal(D.isCartonJob(CHICKEN), true);
  assert.equal(D.isCartonJob("PIZZA BASE (150 GMS/4 PCS) 10-12-2026 2-batch"), false);
});

test("one carton job: issued, planned, SSP voucher, punched and pending", () => {
  const rows = rowsOf(
    line({ JOB: CHICKEN, ...D10, "Product Code": "RM0498", "Request No": "PMR-26-27/10855", "Request Qty": 24, "Issue No": "SIP-26-27/5329", "Issue Qty": 24 }),
    line({ JOB: CHICKEN, ...D10, "Product Code": "FGO505", "Product Name": "Chicken Fried for Chicken 65 (10 Pkt/Carton)", "Secondary No": "SSP-26-27/4497", "Secondary Unit": "Carton", SecondryQty: 24 }),
    line({ JOB: "PIZZA BASE (150 GMS/4 PCS) 10-12-2026 2-batch", ...D10, "Product Code": "FG0069", "FG No": "FGRN-26-27/8487", "FG Qty": 25 }),
  );
  assert.deepEqual(D.buildSnapshot(rows, "2026-12-10", { [CHICKEN.toUpperCase()]: "A003860" }), [{
    job_code: "A003860", job_name: CHICKEN, batch: "Batch 1", batch_no: 1, issued: true,
    product_code: "FGO505", product_name: "Chicken Fried for Chicken 65 (10 Pkt/Carton)", unit: "Carton",
    ideal: 24, ideal_source: "job name", punched: 24, pending: 0,
    ssp: [{ doc: "SSP-26-27/4497", date: "2026-12-10", qty: 24 }],
  }]);
});

test("not packed yet, packed less, packed more, not issued, another date's line", () => {
  const rows = rowsOf(
    line({ JOB: CHICKEN, ...D10, "Product Code": "RM0498", "Request No": "PMR-1", "Request Qty": 24 }), // requested, not issued
    line({ JOB: LAL, ...D10, "Issue No": "SIP-2", "Product Code": "RM5041" }),
    line({ JOB: LAL, ...D10, "Product Code": "FGO917", "Secondary No": "SSP-26-27/4498", "Secondary Unit": "Carton", SecondryQty: 40 }),
    line({ JOB: "VEG. GALOUTI (40 GMS/480 GMS/16 PACK) 16 Carton Secondry 10-12-2026", ...D10, "Secondary No": "SSP-26-27/4495", "Secondary Unit": "CARTON", SecondryQty: "30" }),
    line({ JOB: "VEG. GALOUTI (40 GMS/480 GMS/16 PACK) 16 Carton Secondry 10-12-2026", ...D10, "Secondary No": "SSP-26-27/4601", "Secondary Unit": "CARTON", SecondryQty: "19" }),
    line({ JOB: CHICKEN, "Production Date": "11/12/2026", "Batch Allocation": "Batch 1", "Secondary No": "SSP-OTHER-DAY", SecondryQty: 99 }),
  );
  const [chicken, lal, veg] = D.buildSnapshot(rows, "2026-12-10");
  assert.deepEqual([chicken.issued, chicken.ideal, chicken.punched, chicken.pending, chicken.ssp, chicken.product_code, chicken.unit], [false, 24, 0, 24, [], null, "Carton"]);
  assert.deepEqual([lal.issued, lal.ideal, lal.punched, lal.pending], [true, 115, 40, 75]);
  assert.deepEqual([veg.ideal, veg.punched, veg.pending, veg.unit, veg.ssp.length], [16, 49, -33, "CARTON", 2]);
});

test("a job with two batches: the one number in its name is not split", () => {
  const rows = rowsOf(
    line({ JOB: CHICKEN, "Production Date": "10/12/2026", "Batch Allocation": "Batch 1", "Secondary No": "SSP-1", SecondryQty: 10 }),
    line({ JOB: CHICKEN, "Production Date": "10/12/2026", "Batch Allocation": "Batch 2", "Secondary No": "SSP-2", SecondryQty: 14 }),
  );
  const out = D.buildSnapshot(rows, "2026-12-10");
  assert.deepEqual(out.map((r) => [r.batch_no, r.ideal, r.pending, r.punched]), [[1, null, null, 10], [2, null, null, 14]]);
  assert.match(out[0].ideal_source, /several batches/);
});

test("a file that is not a Process Flow report -> null; no carton jobs -> []", () => {
  assert.equal(D.buildSnapshot(S.parseCsv("a,b\r\n1,2\r\n"), "2026-12-10"), null);
  assert.equal(D.buildSnapshot([], "2026-12-10"), null);
  assert.deepEqual(D.buildSnapshot(rowsOf(line({ JOB: "PIZZA BASE 2-batch", ...D10 })), "2026-12-10"), []);
});

test("what the page is served: same field names as the jobs list, newest snapshot per date", () => {
  const snap = (date, at, rows) => ({ production_date: date, synced_at: at, data: rows });
  const base = D.buildSnapshot(rowsOf(
    line({ JOB: CHICKEN, ...D10, "Issue No": "SIP-1" }),
    line({ JOB: CHICKEN, ...D10, "Product Code": "FGO505", "Secondary No": "SSP-26-27/4497", "Secondary Unit": "Carton", SecondryQty: 24 }),
    line({ JOB: LAL, ...D10, "Issue No": "SIP-2" }),
  ), "2026-12-10");
  const groups = D.groupsFrom([
    snap("2026-12-10", "2026-12-14T04:00:00Z", []),            // older snapshot of the same date
    snap("2026-12-10", "2026-12-14T05:00:00Z", base),
    snap("2026-12-12", "2026-12-14T05:00:00Z", []),            // a date with no carton jobs stays listed
  ], { [CHICKEN.toUpperCase()]: "A003860" });
  assert.deepEqual(groups.map((g) => [g.date, g.jobs.length]), [["2026-12-12", 0], ["2026-12-10", 2]]);
  assert.deepEqual(groups[1].jobs[0], {
    code: "A003860", name: CHICKEN, batch: "Batch 1", issue_to_production: true,
    ideal_fg: 24, ideal_fg_unit: "Carton", punched_sp: 24, punched_sp_docs: 1,
    sp_challans: [{ doc: "SSP-26-27/4497", date: "2026-12-10", qty: 24 }],
    sp_pending: 0, sp_product_code: "FGO505", sp_product_name: null, sp_ideal_source: "job name",
  });
  // no SSP voucher yet: punched is "not known in PACT" (null), never 0
  assert.deepEqual([groups[1].jobs[1].punched_sp, groups[1].jobs[1].punched_sp_docs, groups[1].jobs[1].sp_challans, groups[1].jobs[1].ideal_fg, groups[1].jobs[1].sp_pending], [null, null, null, 115, 115]);
});

test("a job with several batches: its number is the Ideal for the whole job (owner 2026-12-14)", () => {
  const PAP = "PAPRIKA & OVERLOADED CHEESE SPRING ROLL - APNI MANDI (500 GMS/12 PACK) 27 Carton secondry 08-12-2026";
  const D8 = (b) => ({ "Production Date": "08/12/2026", "Batch Allocation": "Batch " + b });
  const stored = D.buildSnapshot(rowsOf(
    line({ JOB: PAP, ...D8(6) }),
    line({ JOB: PAP, ...D8(1), "Issue No": "SIP-1" }),
    line({ JOB: PAP, ...D8(1), "Secondary No": "SSP-26-27/4477", "Secondary Unit": "Carton", SecondryQty: 20 }),
    line({ JOB: PAP, ...D8(7), "Secondary No": "SSP-26-27/4999", "Secondary Unit": "Carton", SecondryQty: 5 }),
    line({ JOB: CHICKEN, ...D8(1), "Secondary No": "SSP-1", "Secondary Unit": "Carton", SecondryQty: 24 }),
  ), "2026-12-08");
  // stored rows: no number per batch
  assert.deepEqual(stored.filter((r) => r.job_name === PAP).map((r) => r.ideal), [null, null, null]);
  // served: 27 on the first batch (Batch 1), pending for the whole job = 27 - (20 + 5)
  const jobs = D.groupsFrom([{ production_date: "2026-12-08", synced_at: "2026-12-14T06:00:00Z", data: stored }])[0].jobs;
  assert.deepEqual(jobs.filter((j) => j.name === PAP).map((j) => [j.batch, j.ideal_fg, j.punched_sp, j.sp_pending]),
    [["Batch 1", 27, 20, 2], ["Batch 6", null, null, null], ["Batch 7", null, 5, null]]);
  // what the page adds up for the job: Ideal 27, Punched 25
  const pap = jobs.filter((j) => j.name === PAP);
  assert.equal(pap.reduce((n, j) => n + (j.ideal_fg || 0), 0), 27);
  assert.equal(pap.reduce((n, j) => n + (j.punched_sp || 0), 0), 25);
  // a job with one batch is untouched
  assert.deepEqual(jobs.filter((j) => j.name === CHICKEN).map((j) => [j.ideal_fg, j.punched_sp, j.sp_pending, j.sp_ideal_source]), [[24, 24, 0, "job name"]]);
  // several batches but no number in the name: still not known
  const none = D.wholeJobIdeal(D.buildSnapshot(rowsOf(
    line({ JOB: "PANEER FOR CURRIES Carton Secondary", ...D8(1) }), line({ JOB: "PANEER FOR CURRIES Carton Secondary", ...D8(2) })), "2026-12-08"));
  assert.deepEqual(none.map((r) => r.ideal), [null, null]);
});

// Optional check against real saved reports: SP_PFR_DIR=<folder with 2026-12-10.csv ...>
test("real saved Process Flow files (only when SP_PFR_DIR is set)", { skip: !process.env.SP_PFR_DIR }, () => {
  const dir = process.env.SP_PFR_DIR;
  const text = (d) => fs.readFileSync(path.join(dir, d + ".csv"), "utf8");
  const counts = {};
  for (const d of ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]) {
    const rows = D.buildSnapshot(S.parseCsv(text(d)), d);
    counts[d] = rows.length;
    // every carton job has a planned number in its name, and one batch
    for (const r of rows) assert.equal(typeof r.ideal, "number", d + " " + r.job_name);
    // Punched agrees with the route that is live today (/api/sp-punched reads the same columns)
    const live = new Map(S.secondaryByJobBatch(text(d), d).map((x) => [S.spKey(x.job_name, x.batch), x]));
    for (const r of rows) {
      const l = live.get(S.spKey(r.job_name, r.batch));
      assert.equal(r.punched, l ? l.qty : 0, d + " " + r.job_name);
      assert.deepEqual(r.ssp, l ? l.entries : []);
    }
    assert.equal(rows.filter((r) => r.ssp.length).length, live.size);
  }
  assert.deepEqual(counts, { "2026-12-09": 9, "2026-12-10": 8, "2026-12-11": 7, "2026-12-12": 2 });
  const d10 = D.buildSnapshot(S.parseCsv(text("2026-12-10")), "2026-12-10");
  const pick = (re) => d10.filter((r) => re.test(r.job_name)).map((r) => [r.ideal, r.punched, r.pending, r.issued]);
  assert.deepEqual(pick(/CHICKEN FRIED/), [[24, 24, 0, true]]);
  assert.deepEqual(pick(/115 carton/), [[115, 40, 75, true]]);
  assert.deepEqual(pick(/VEG\. GALOUTI/), [[16, 49, -33, true]]);
});
