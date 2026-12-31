// node --test tests/fg-job-slip.test.mjs   (FG job-wise slip, owner's final approval 31 Dec 2026; isolated test data only)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { allocate, editedQty, fifoOrder, jobKey, jobSlipPrint, jobSlipView, oldCover, slipPath, slipRef, totals, typedQty, verifyReceipt } from "../src/lib/fg-job-slip.ts";
import { slipDateTime, slipLines } from "../src/lib/fg-print.ts";
import { slipTime } from "../src/lib/fg-job-slip.ts";
import { memoryIO } from "./helpers/slip-memory-io.mjs";

const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const JOB = "Created by AI - TEST JAMUN KALA KHATTA (300 ML) 31-12-2026 3BATCH";
const DEV = "11111111-2222-3333-4444-555555555555";
const NOW = "2026-12-31T09:00:00.000Z";
const post = (doc, qty, lot, at, job = JOB) => ({ voucher_no: doc, received_at: at, production_order: job, items: [{ batch: lot, quantity: qty, unit: "Gms" }] });
const rc = (doc, batch, qty, seen, extra = {}) => ({ job: JOB, doc, batch, qty, date: "2026-12-31", seen, units: "Pcs", product: "Test Jamun Kala Khatta (300 Ml)", ...extra });

function twoBatches(extra = {}) {
  return memoryIO({
    receipts: [rc("FGRN-26-27/9404", 1, 300, "2026-12-31T05:00:00Z"), rc("FGRN-26-27/9410", 2, 400, "2026-12-31T06:00:00Z")],
    challans: [
      { job: JOB, ref: "DASH-FG-10", entry_id: 10, batch: 1, qty: 300, pact_doc: "FGRN-26-27/9404", finished_at: "2026-12-31T04:59:10Z" },
      { job: JOB, ref: "DASH-FG-11", entry_id: 11, batch: 2, qty: 400, pact_doc: "FGRN-26-27/9410", finished_at: "2026-12-31T05:59:20Z" },
    ],
    posts: [post("FGRN-26-27/9404", 300, "FN0356/31122601", "2026-12-31T04:59:05Z"), post("FGRN-26-27/9410", 400, "FN0356/31122601", "2026-12-31T05:59:15Z")],
    robotProducts: { "DASH-FG-11": "Created By Ai - Test Jamun Kala Khatta (300 Ml)" },
    ...extra,
  });
}
const print = (io, qty, more = {}) => jobSlipPrint(io, { job: JOB, qty, device_id: DEV, operator: "rahul", now: NOW, ...more });

test("typed quantity: more than 0, at most 3 decimals", () => {
  assert.equal(typedQty("500"), 500);
  assert.equal(typedQty(12.5), 12.5);
  assert.equal(typedQty("0.125"), 0.125);
  for (const v of ["", "0", "-1", "1.2345", "abc", null, undefined, "1e3"]) assert.equal(typedQty(v), null, String(v));
});

test("job key / slip path / slip ref are stable and do not depend on spaces or case", () => {
  assert.equal(jobKey(JOB), jobKey("  " + JOB.toLowerCase().replace(/ /g, "  ") + " "));
  assert.match(slipPath(JOB, 3), /^_print\/job-slips\/[0-9a-f]{16}\/00003\.json$/);
  assert.match(slipRef(JOB, 3), /^FGJS-[0-9A-F]{10}-3-SLIP$/);
});

test("single batch: the slip is today's FG slip, only the quantity is the typed one", async () => {
  const { io, db } = memoryIO({
    receipts: [rc("FGRN-26-27/9448", 2, 51, "2026-12-31T04:38:30Z", { units: "Pkt" })],
    challans: [{ job: JOB, ref: "DASH-FG-1312", entry_id: 1312, batch: 2, qty: 51, pact_doc: "FGRN-26-27/9448", finished_at: "2026-12-31T04:37:50Z" }],
    posts: [post("FGRN-26-27/9448", 51, "FNO652/31122601", "2026-12-31T04:37:45Z")],
    robotProducts: { "DASH-FG-1312": "Created By Ai - Methi Poori - Apni Mandi (40 Gms/320 Gms)" },
  });
  const r = await print(io, 20);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual({ ...r.values }, {
    fgrn: "FGRN-26-27/9448", product: "Created By Ai - Methi Poori - Apni Mandi (40 Gms/320 Gms)", batch_alloc: "Batch 2", batch_no: "FNO652/31122601",
    mfg: "", exp: "", mfg_iso: "", exp_iso: "", net_weight: "", qty: "20.000", uom: "Pkt", date_time: "31/12/2026 10:07:50", qr: "",
  });
  // same lines as the approved slip DASH-FG-1312-slip.pdf (only the values differ)
  const t = slipLines(r.values).map((l) => l.text);
  assert.deepEqual(t.slice(0, 4), ["Allsure Services Pvt. Ltd.", "Plot A-181, Sector 63, Gautam Buddha", "Nagar, Noida, Uttar Pradesh - 201301", "-".repeat(48)]);
  assert.ok(t.includes("Voucher No      : FGRN-26-27/9448"));
  assert.ok(t.includes("Batch Allocation: Batch 2"));
  assert.ok(t.includes("Quantity        : 20.000"));
  assert.ok(t.includes("*** verify before sign-off ***"));
  // one print request, size slip, on the chosen screen; nothing else written
  assert.equal(db.printed.length, 1);
  assert.equal(db.printed[0].device, DEV);
  assert.equal(db.files.size, 1);
  assert.equal(r.view.issued, 20);
  assert.equal(r.view.available, 31);
});

test("two batches, first in first out: slip 1 covers both receipts, slip 2 only the rest of the second", async () => {
  const { io } = twoBatches();
  const a = await print(io, 500);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.values.fgrn, "FGRN-26-27/9404, FGRN-26-27/9410");
  assert.equal(a.values.batch_alloc, "Batch 1, Batch 2");
  assert.equal(a.values.batch_no, "FN0356/31122601");          // the same lot once
  assert.equal(a.values.date_time, "31/12/2026 11:29:20");      // the newest covered receipt (robot post time of 9410)
  assert.equal(a.values.product, "Created By Ai - Test Jamun Kala Khatta (300 Ml)");
  const b = await print(io, 200);
  assert.equal(b.ok, true);
  assert.equal(b.no, 2);
  assert.equal(b.values.fgrn, "FGRN-26-27/9410");
  assert.equal(b.values.batch_alloc, "Batch 2");
  assert.equal(b.view.issued, 700);
  assert.equal(b.view.available, 0);
  const c = await print(io, 1);
  assert.deepEqual({ ok: c.ok, error: c.error, available: c.available }, { ok: false, error: "over_available", available: 0 });
});

test("more than available is refused and nothing is written", async () => {
  const { io, db } = twoBatches();
  const r = await print(io, 700.001);
  assert.deepEqual({ ok: r.ok, error: r.error, available: r.available }, { ok: false, error: "over_available", available: 700 });
  assert.equal(db.files.size, 0);
  assert.equal(db.printed.length, 0);
});

test("the total issued never passes Total Punched FG (many random slips)", async () => {
  const { io } = twoBatches();
  let issued = 0;
  for (let i = 0; i < 60; i++) {
    const q = Math.round((Math.random() * 90 + 0.001) * 1000) / 1000;
    const r = await print(io, q);
    if (r.ok) issued = Math.round((issued + q) * 1000) / 1000;
    const v = await jobSlipView(io, JOB);
    assert.ok(v.issued <= v.punched + 1e-9, `issued ${v.issued} > punched ${v.punched}`);
    assert.equal(v.issued, issued);
    assert.equal(Math.round((v.punched - v.issued) * 1000) / 1000, v.available);
  }
});

test("old automatic batch slips count as issued (once per slip, reprints too); failed ones do not", async () => {
  const { io } = twoBatches({
    requests: [
      { ref: "DASH-FG-10-SLIP", status: "printed", created_at: "2026-12-31T05:00:00Z", device_id: DEV, note: null },
      { ref: "DASH-FG-10-SLIP", status: "printed", created_at: "2026-12-31T05:10:00Z", device_id: DEV, note: "slip reprint requested on the FG page" },
      { ref: "DASH-FG-11-SLIP", status: "failed", created_at: "2026-12-31T06:00:00Z", device_id: DEV, note: null },
    ],
  });
  const v = await jobSlipView(io, JOB);
  assert.equal(v.punched, 700);
  assert.equal(v.issued, 300);
  assert.equal(v.available, 400);
  assert.equal(v.rows.filter((r) => r.kind === "batch").length, 2);
  const r = await print(io, 400);
  assert.equal(r.ok, true);
  assert.equal(r.values.fgrn, "FGRN-26-27/9410");    // 9404 was already on its own slip
});

test("an old slip with an edited quantity counts that quantity; a hand-entered receipt's slip counts too", async () => {
  assert.equal(editedQty("slip reprint requested on the FG page, quantity edited to 120"), 120);
  assert.equal(editedQty("nothing"), null);
  const rs = [{ doc: "FGRN-26-27/1", batch: 1, qty: 300, date: "2026-12-31" }, { doc: "FGRN-26-27/2", batch: 2, qty: 50, date: "2026-12-31" }];
  const ch = [{ ref: "DASH-FG-1", entry_id: 1, batch: 1, qty: 300, pact_doc: "FGRN-26-27/1", finished_at: "x" }];
  const o = oldCover(rs, ch, [
    { ref: "DASH-FG-1-SLIP", status: "printed", created_at: "a", device_id: DEV, note: "quantity edited to 120" },
    { ref: "FGRN-26-27/2-SLIP", status: "queued", created_at: "b", device_id: DEV, note: null },
  ]);
  assert.equal(o.byDoc.get("26-27/1"), 120);
  assert.equal(o.byDoc.get("26-27/2"), 50);
  const t = totals(rs, o.byDoc, [], new Set());
  assert.deepEqual([t.punched, t.issued, t.available], [350, 170, 180]);
});

test("lots are checked against PACT's own receipt posts; any doubt blocks and nothing prints", async () => {
  const cases = [
    ["no PACT post", (db) => { db.posts = db.posts.filter((p) => p.voucher_no !== "FGRN-26-27/9410"); }, /PACT has not sent/],
    ["another job", (db) => { db.posts[1] = post("FGRN-26-27/9410", 400, "FN0356/31122601", "x", "OTHER JOB"); }, /under another job/],
    ["quantity differs", (db) => { db.posts[1] = post("FGRN-26-27/9410", 399, "FN0356/31122601", "x"); }, /quantity differs/],
    ["no lot", (db) => { db.posts[1] = post("FGRN-26-27/9410", 400, "", "x"); }, /no lot/],
  ];
  for (const [name, spoil, why] of cases) {
    const { io, db } = twoBatches();
    spoil(db);
    const r = await print(io, 500);
    assert.equal(r.ok, false, name);
    assert.equal(r.error, "not_verified", name);
    assert.match(r.why.join(" "), why, name);
    assert.equal(db.files.size, 0, name);
    assert.equal(db.printed.length, 0, name);
  }
  // a slip that covers only the verified receipt still prints
  const { io, db } = twoBatches();
  db.posts = db.posts.filter((p) => p.voucher_no !== "FGRN-26-27/9410");
  assert.equal((await print(io, 300)).ok, true);
});

test("PACT feed not readable: blocked, nothing written", async () => {
  const { io, db } = twoBatches();
  db.feedDown = true;
  const r = await print(io, 10);
  assert.equal(r.error, "pact_unavailable");
  assert.equal(db.files.size, 0);
});

test("a receipt entered in PACT by hand: its time is when PACT sent it; product from PACT's report when no robot challan", async () => {
  const { io } = memoryIO({
    receipts: [rc("FGRN-26-27/9500", 1, 80, "2026-12-31T07:00:00Z")],
    posts: [post("FGRN-26-27/9500", 80, "FN0356/31122602", "2026-12-31T06:58:01Z"), post("FGRN-26-27/9500", 80, "FN0356/31122602", "2026-12-31T07:30:00Z")],
  });
  const r = await print(io, 80);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.values.date_time, "31/12/2026 12:28:01");
  assert.equal(r.values.product, "Test Jamun Kala Khatta (300 Ml)");
  assert.equal(r.values.batch_no, "FN0356/31122602");
});

test("receipts in different units cannot share a slip", async () => {
  const { io, db } = twoBatches();
  db.receipts[1].units = "Kg";
  const r = await print(io, 500);
  assert.equal(r.error, "not_verified");
  assert.match(r.why.join(" "), /unit/);
});

test("two screens at the same moment: the slip number is taken once, the quantity is checked again", async () => {
  const { io, db } = twoBatches();
  const [a, b] = await Promise.all([print(io, 400), print(io, 400)]);
  const ok = [a, b].filter((r) => r.ok);
  assert.equal(ok.length, 1, JSON.stringify([a, b]));
  const bad = [a, b].find((r) => !r.ok);
  assert.deepEqual({ error: bad.error, available: bad.available }, { error: "over_available", available: 300 });
  assert.equal(db.files.size, 1);
  assert.equal(db.printed.length, 1);
  // another screen takes slip 1 just before this one writes: this one becomes slip 2 after checking again
  const t = twoBatches();
  t.db.beforeCreate = async () => { await print(t.io, 100); };
  const c = await print(t.io, 600);
  assert.equal(c.ok, true);
  assert.equal(c.no, 2);
  assert.equal(c.view.issued, 700);
});

test("a job slip whose print failed at the screen is not counted; one not queued is kept as not sent", async () => {
  const { io, db } = twoBatches();
  const a = await print(io, 700);
  assert.equal(a.ok, true);
  db.requests.find((q) => q.ref === a.ref).status = "failed";
  let v = await jobSlipView(io, JOB);
  assert.equal(v.issued, 0);
  assert.equal(v.available, 700);
  assert.equal(v.rows[0].status, "failed");
  assert.equal(v.rows[0].counted, false);
  db.queueDown = true;
  const b = await print(io, 10);
  assert.equal(b.error, "unavailable");
  v = await jobSlipView(io, JOB);
  assert.equal(v.issued, 0);
  assert.equal(v.rows.find((r) => r.no === 2).status, "not sent");
});

test("history rows: slip no., quantity + UOM, time, operator, screen, status; totals", async () => {
  const { io } = twoBatches();
  await print(io, 250, { operator: "rahul" });
  await print(io, 100, { operator: "amit" });
  const v = await jobSlipView(io, JOB);
  assert.deepEqual([v.count, v.issued, v.available, v.uom], [2, 350, 350, "Pcs"]);
  const r2 = v.rows.find((r) => r.no === 2);
  assert.deepEqual([r2.qty, r2.uom, r2.operator, r2.device, r2.status, r2.counted], [100, "Pcs", "amit", "MIS Screen", "queued", true]);
  assert.equal(r2.at, NOW);
});

test("bad input: no quantity, no screen, unknown screen", async () => {
  const { io } = twoBatches();
  assert.equal((await print(io, "0")).error, "bad_qty");
  assert.equal((await print(io, 5, { device_id: null })).error, "no_screen");
  assert.equal((await print(io, 5, { device_id: "99999999-2222-3333-4444-555555555555" })).error, "no_screen");
  assert.equal((await jobSlipPrint(io, { job: " ", qty: 5, device_id: DEV, now: NOW })).error, "bad_input");
});

test("the slip time is written exactly as today's slip writes it", () => {
  for (const t of ["2026-12-31T04:37:50Z", "2026-01-01T18:29:59.999Z", "2027-03-05T23:00:00+05:30", "", null, "junk"]) assert.equal(slipTime(t), slipDateTime(t), String(t));
});

test("pure helpers: FIFO order and allocation", () => {
  const rs = [{ doc: "FGRN-26-27/12", batch: 2, qty: 5, date: "2026-12-31", seen: "b" }, { doc: "FGRN-26-27/9", batch: 1, qty: 5, date: "2026-12-31", seen: "a" }];
  assert.deepEqual(fifoOrder(rs).map((r) => r.doc), ["FGRN-26-27/9", "FGRN-26-27/12"]);
  const left = new Map([["26-27/9", 5], ["26-27/12", 5]]);
  assert.deepEqual(allocate(rs, left, 7), [{ doc: "FGRN-26-27/9", batch: 1, qty: 5 }, { doc: "FGRN-26-27/12", batch: 2, qty: 2 }]);
  assert.equal(allocate(rs, new Map([["26-27/9", 1]]), 2), null);
  assert.deepEqual(verifyReceipt(JOB, rs[1], undefined), { why: "FGRN-26-27/9: PACT has not sent this receipt (no FG receipt post found)" });
});

test("route: read is a GET action, print is an operator POST action before the challan lookup", () => {
  const r = src("src/app/api/fg-print/route.ts");
  assert.match(r, /sp\.get\("job_slips"\)/);
  // a job slip has no entry_id: it must be handled before EVERY entry_id check of the POST handler (31 Dec live bug:
  // the page showed "The server did not take the slip" because an entry_id check came first)
  const post = r.slice(r.indexOf("export async function POST"));
  const at = post.indexOf('body?.action === "job_slip_print"');
  assert.ok(at > 0);
  for (const m of post.matchAll(/entryId < 1\) return json/g)) assert.ok(m.index > at, "an entry_id check comes before the job slip action");
});

test("page: job slip controls on the FG job header; batch-wise Reprint slip buttons gone from FG only", () => {
  const p = src("public/wip/index.html");
  const has = (t) => p.includes(t);
  assert.ok(has(`id="jsq-' + j + '"`) && has("fgJsCell(jIdx, job.name)"), "Slip Qty box");
  assert.ok(has("Print Slip") && has("Slip History"), "Print Slip + Slip History");
  assert.ok(!has('onclick="fgReprintSlip('), "challan Reprint slip button removed");
  assert.ok(!has("fgRcptOpen(' + i + ',\\'slip\\')"), "hand-entered receipt Reprint slip button removed");
  assert.ok(has("wipRcptOpen("), "WIP's own Reprint slip stays");
});

// ---- FG Jobs List columns (owner 31 Dec 2026): display only ----
import { jobSlipTotals } from "../src/lib/fg-job-slip.ts";

test("list totals: quantities per job, same numbers as Slip History; reprints once; failed prints not counted", async () => {
  const { io, db } = twoBatches({
    requests: [
      { ref: "DASH-FG-10-SLIP", status: "printed", created_at: "2026-12-31T05:00:00Z", device_id: DEV, note: null },
      { ref: "DASH-FG-10-SLIP", status: "printed", created_at: "2026-12-31T05:10:00Z", device_id: DEV, note: "slip reprint requested on the FG page" },
    ],
  });
  const a = await print(io, 150);
  assert.equal(a.ok, true);
  const b = await print(io, 50);
  db.requests.find((q) => q.ref === b.ref).status = "failed";
  const r = await jobSlipTotals(io, [JOB, " " + JOB + " ", "NO SUCH JOB"]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.jobs[JOB], { punched: 700, issued: 450, available: 250, uom: "Pcs", count: 3 });
  assert.deepEqual(r.jobs["NO SUCH JOB"], { punched: 0, issued: 0, available: 0, uom: "", count: 0 });
  const v = await jobSlipView(io, JOB);
  assert.deepEqual([v.punched, v.issued, v.available], [700, 450, 250]);
});

test("list totals: bad input refused; a job that cannot be read is null", async () => {
  const { io } = twoBatches();
  for (const bad of [null, "x", [], new Array(81).fill(0).map((_, i) => "J" + i)]) assert.equal((await jobSlipTotals(io, bad)).ok, false);
  const broken = { ...io, receipts: async () => null };
  const r = await jobSlipTotals(broken, [JOB]);
  assert.equal(r.jobs[JOB], null);
});

test("page: the two list columns are FG only; Secondary has its own one column; WIP keeps its five columns", () => {
  const p = src("public/wip/index.html");
  const has = (t) => p.includes(t);
  assert.ok(has('id="fgListThI" style="display:none">Ideal FG vs Punched FG</th>'));
  assert.ok(has('id="fgListThS" style="display:none">Slip Qty vs Punched FG</th>'));
  assert.ok(has("e.style.display = WK === 'fg' ? '' : 'none'"));
  assert.ok(has("(WK === 'fg' ? '<td class=\"fglc\">' + fgListIdealCell(g, j.name)"));
  assert.ok(has("(WK === 'fg' ? '<td class=\"fglc\"></td><td class=\"fglc\"></td>' : WK === 'sp' ? '<td class=\"fglc\"></td>' : '')"));
  assert.ok(has("'<td colspan=\"' + (WK === 'fg' ? 7 : WK === 'sp' ? 6 : 5) + '\" class=\"nores\">'"));
  assert.ok(has("/api/fg-print?job_slip_totals="));
  // owner 31 Dec: Secondary Jobs List "Ideal vs Punched Packing" (display only)
  assert.ok(has('id="spListThI" style="display:none">Ideal vs Punched Packing</th>'));
  assert.ok(has("spTh.style.display = WK === 'sp' ? '' : 'none'"));
  assert.ok(has(": WK === 'sp' ? '<td class=\"fglc\">' + spListIdealCell(g, j.name) + '</td>' : '')"));
});

test("route: list totals is a read-only GET", () => {
  const r = src("src/app/api/fg-print/route.ts");
  const get = r.slice(r.indexOf("export async function GET"), r.indexOf("export async function POST"));
  assert.match(get, /sp\.get\("job_slip_totals"\)/);
  assert.match(get, /jobSlipTotals\(liveSlipIO, names\)/);
});
