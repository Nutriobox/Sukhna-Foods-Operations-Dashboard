// node --test tests/fg-pm.test.mjs  (owner 2026-12-15: FG page PM issued check)
import test from "node:test";
import assert from "node:assert/strict";
import * as P from "../src/lib/fg-pm.ts";

const CSV = [
  '\uFEFFJOB,Production Date,Batch Allocation,Product Code,PMIssue No,FG No',
  'ALOO SABJI (1 KG) 15-12-2026 3-batch,15/12/2026,Batch 1,RM0270,ISP2-26-27/9475,',
  'ALOO SABJI (1 KG) 15-12-2026 3-batch,15/12/2026,Batch 1,RM0388,ISP2-26-27/9475,',
  'ALOO SABJI (1 KG) 15-12-2026 3-batch,15/12/2026,Batch 2,RM0388,ISP2-26-27/9476,',
  '"VADA PAO (70 GMS, 8 PCS) 15-12-2026 3-batch",15/12/2026,Batch 3,FG0001,,FGRN-26-27/1',
  'no pm job 15-12-2026,15/12/2026,Batch 1,FG0002,,',
].join("\r\n");

test("PM issue numbers by job and batch, quoted commas, every job listed", () => {
  const j = P.pmByJobBatch(CSV);
  assert.deepEqual(j["ALOO SABJI (1 KG) 15-12-2026 3-BATCH"], { 1: ["ISP2-26-27/9475"], 2: ["ISP2-26-27/9476"] });
  assert.deepEqual(j["VADA PAO (70 GMS, 8 PCS) 15-12-2026 3-BATCH"], {});
  assert.deepEqual(j["NO PM JOB 15-12-2026"], {});
});

test("missing columns are an error, not an empty answer", () => {
  assert.throws(() => P.pmByJobBatch("JOB,Batch Allocation\nA,Batch 1"));
});

test("CSV quotes and line ends", () => {
  assert.deepEqual(P.parseCsv('a,"b ""x"", c"\r\n1,2\n'), [["a", 'b "x", c'], ["1", "2"]]);
});
