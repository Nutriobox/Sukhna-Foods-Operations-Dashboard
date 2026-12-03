// jobs_read.js — READ-ONLY dump of the PACT "Jobs" list for the cache sync.
//
// Reuses lib/job-pmr.js (login + readJobsList), which captures PACT's own
// /api/Common/GetCostCenterSummary response behind lib/pact-web-guard.js — a
// guard that ABORTS every request not on an exact read-only allowlist (no Save /
// Post / Delete / Edit is possible). Nothing here writes to PACT.
//
// Output: a single JSON object on STDOUT (logs go to STDERR), so jobs_sync.py can
// parse it:  { ok, source:"pact", rows:[ {NodeID,Code,Name,IsGroup,ccAlpha49,
// ParentNodeID,CreatedDate} ], blocked:<count>, login:[...] }
//
// Run on the Linux web worker (pact-sync-worker):
//   node --env-file=.env jobs_read.js
// Env: PACT_URL, PACT_USER, PACT_PASSWORD  (same .env the read-only explorer uses).

const path = require("path");
const J = require("./lib/job-pmr");

(async () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = process.env.PMR_WEB_OUT || path.join(__dirname, "run-output", stamp);
  const log = (...a) => console.error(...a); // STDERR only; STDOUT is JSON
  let sess;
  try {
    sess = await J.openSession({ outDir, log, headless: process.env.HEADED !== "1" });
    await J.login(sess);
    const jobs = await J.readJobsList(sess.page); // captures GetCostCenterSummary, read-only
    const rows = jobs.map((j) => ({
      NodeID: j.NodeID,
      Code: j.Code,
      Name: j.Name,
      IsGroup: !!j.IsGroup,
      ccAlpha49: j.ccAlpha49, // production date string, e.g. "02/12/2026"
      ParentNodeID: j.ParentNodeID,
      CreatedDate: j.CreatedDate, // Excel serial
    }));
    process.stdout.write(
      JSON.stringify({ ok: true, source: "pact", rows, blocked: sess.guard.blocked.length, login: sess.guard.login }),
    );
    await J.closeSession(sess, { failed: false });
    process.exit(0);
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e).split("\n")[0] }));
    if (sess) await J.closeSession(sess, { failed: true }).catch(() => {});
    process.exit(1);
  }
})();
