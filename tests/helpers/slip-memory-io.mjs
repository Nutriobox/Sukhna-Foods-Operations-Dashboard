// In-memory SlipIO for the FG job slip (tests + the local mock server). Isolated test data only: no network.
// Create-only slip files behave like Storage with x-upsert:false (a second create of the same path is "taken").
import { SLIP_DIR, jobKey } from "../../src/lib/fg-job-slip.ts";
import { slipEscPos, slipLines } from "../../src/lib/fg-print.ts";

export function memoryIO(seed = {}) {
  const db = {
    receipts: seed.receipts || [],          // [{ job, doc, batch, qty, date, seen, units, product }]
    challans: seed.challans || [],          // [{ job, ref, entry_id, batch, qty, pact_doc, finished_at }]
    posts: seed.posts || [],                // [{ voucher_no, received_at, production_order, items: [{ batch, quantity, unit }] }]
    requests: seed.requests || [],          // print_requests: [{ ref, status, created_at, device_id, note, size, bytes }]
    devices: seed.devices || [{ id: "11111111-2222-3333-4444-555555555555", name: "MIS Screen" }],
    files: new Map(),                       // Storage: path -> JSON text
    robotProducts: seed.robotProducts || {},
    feedDown: false, queueDown: false,
    beforeCreate: null,                     // test hook: runs once just before a create (simulates another screen)
    printed: [],                            // [{ device, ref, bytes, note }]
  };
  const up = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toUpperCase();
  const io = {
    async receipts(job) { return db.receipts.filter((r) => up(r.job) === up(job)).map(({ job: _j, ...r }) => r); },
    async challans(job) { return db.challans.filter((c) => up(c.job) === up(job)).map(({ job: _j, ...c }) => c); },
    async pactPosts(docs) {
      if (db.feedDown) return null;
      return docs.map((d) => db.posts.filter((p) => up(p.voucher_no) === up(/^FGRN-/i.test(d) ? d : "FGRN-" + d)));
    },
    async oldRequests(refs) { const S = new Set(refs.map(up)); return db.requests.filter((q) => S.has(up(q.ref))); },
    async robotProduct(ref) { return db.robotProducts[ref] || ""; },
    async listSlips(job) {
      const pre = `${SLIP_DIR}/${jobKey(job)}/`;
      return [...db.files].filter(([p]) => p.startsWith(pre)).map(([, t]) => JSON.parse(t));
    },
    async createSlip(path, rec) {
      if (db.beforeCreate) { const f = db.beforeCreate; db.beforeCreate = null; await f(); }
      if (db.files.has(path)) return "taken";
      db.files.set(path, JSON.stringify(rec)); return "ok";
    },
    async rewriteSlip(path, rec) { db.files.set(path, JSON.stringify(rec)); return true; },
    async device(id) { return db.devices.find((d) => d.id === id) || null; },
    async queuePrint(device, ref, values, note, now) {
      if (db.queueDown) return false;
      const bytes = slipEscPos(slipLines(values));
      db.printed.push({ device, ref, bytes, values, note });
      db.requests.push({ ref, status: "queued", created_at: now, device_id: device, note, size: "slip", bytes: bytes.length });
      return true;
    },
    async printStatus(refs) {
      const m = new Map();
      for (const q of db.requests) if (refs.map(up).includes(up(q.ref))) m.set(up(q.ref), { status: q.status, device_id: q.device_id, at: q.created_at });
      return m;
    },
  };
  return { io, db };
}
