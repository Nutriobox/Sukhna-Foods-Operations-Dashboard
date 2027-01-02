// In-memory SlipIO for the FG job slip (tests + the local mock server). Isolated test data only: no network.
// Create-only slip files behave like Storage with x-upsert:false (a second create of the same path is "taken").
import { SLIP_DIR, jobKey } from "../../src/lib/fg-job-slip.ts";
import { slipEscPos, slipLines } from "../../src/lib/fg-print.ts";
import { qrBody, qrText } from "../../src/lib/slip-id.ts";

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
  // Unique Slip ID (owner 1 Jan 2027): only when the test asks for it (seed.slipIds), so older tests run without IDs.
  // Behaves like sql/slip_ids.sql slip_id_for: one ID per print reference for ever, a running number per India day.
  if (seed.slipIds) {
    db.slipIds = new Map(); db.slipQr = new Map(); db.slipSeq = new Map(); db.slipAsked = [];
    io.slipIds = async (items) => {
      const out = new Map();
      for (const it of items) {
        const k = up(it.ref);
        db.slipAsked.push({ ...it });
        if (!db.slipIds.has(k)) {
          const d = new Date(Date.parse(it.at) + 330 * 60000), day = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
          const n = (db.slipSeq.get("all") || 0) + 1; db.slipSeq.set("all", n);   // owner 2 Jan 2027: one shared number
          const code = String(it.details.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
          const id = `${day.slice(6)}${day.slice(4, 6)}${day.slice(0, 4)}-${String(n).padStart(5, "0")}`, body = code ? qrBody(it.details) : "";
          db.slipIds.set(k, id); db.slipQr.set(k, qrText(id, body));          // kept for ever, as the database does
        }
        out.set(k, { id: db.slipIds.get(k), qr: seed.slipIds(db.slipQr.get(k)) });
      }
      return out;
    };
  }
  return { io, db };
}
