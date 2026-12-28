// A small in-memory stand-in for the Supabase REST API (PostgREST), only as much as the Production Tracking
// submit / retry / status routes use. For tests: no real database, no real keys, no real mail.
//   const store = makeStore();  const res = await store.handle("GET", "/rest/v1/table?col=eq.1", headers, bodyText)
// Tables are plain arrays in store.t; store.fail(n) makes the next n requests answer 503 (server interruption).

const UNIQUE = { production_transactions: ["client_key", "entry_id"], wip_pact_queue: ["entry_id"], fg_pact_queue: ["entry_id"], sp_pact_queue: ["entry_id"], fg_print_jobs: ["entry_id"] };
const UUID_ID = new Set(["production_tx_codes", "sticker_reprint_otps", "print_devices"]);

const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v));
const isNum = (v) => v !== null && v !== "" && !Array.isArray(v) && Number.isFinite(Number(v));
function cmp(a, b) {
  if (isDate(a) && isDate(b)) return Date.parse(a) - Date.parse(b);
  if (isNum(a) && isNum(b)) return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}
function test(row, col, expr) {
  if (expr.startsWith("not.")) return !test(row, col, expr.slice(4));
  const dot = expr.indexOf("."), op = expr.slice(0, dot), raw = expr.slice(dot + 1), v = row[col];
  if (op === "is") return raw === "null" ? v === null || v === undefined : String(v) === raw;
  if (op === "in") return raw.replace(/^\(|\)$/g, "").split(",").some((x) => v !== null && v !== undefined && cmp(v, x.replace(/^"|"$/g, "")) === 0);
  if (v === null || v === undefined) return op === "neq";
  const c = cmp(v, raw);
  return op === "eq" ? c === 0 : op === "neq" ? c !== 0 : op === "gt" ? c > 0 : op === "gte" ? c >= 0 : op === "lt" ? c < 0 : op === "lte" ? c <= 0 : false;
}
// or=(a.lt.X,and(b.is.null,c.lt.X))
function splitTop(s) { const out = []; let depth = 0, cur = ""; for (const ch of s) { if (ch === "(") depth++; if (ch === ")") depth--; if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch; } if (cur) out.push(cur); return out; }
function logic(row, expr, any) {
  const parts = splitTop(expr.replace(/^\(|\)$/g, ""));
  const one = (p) => (p.startsWith("and(") ? logic(row, p.slice(3), false) : p.startsWith("or(") ? logic(row, p.slice(2), true) : test(row, p.slice(0, p.indexOf(".")), p.slice(p.indexOf(".") + 1)));
  return any ? parts.some(one) : parts.every(one);
}

export function makeStore() {
  const t = {}, seq = {}, log = [];
  let failing = 0, down = false;
  const table = (name) => (t[name] = t[name] || []);
  const json = (status, body) => ({ status, body: body === undefined ? "" : JSON.stringify(body) });

  function handle(method, url, headers = {}, bodyText = "") {
    const u = new URL(url, "http://fake");
    log.push(`${method} ${u.pathname}${u.search}`);
    if (down || failing > 0) { if (failing > 0) failing--; return json(503, { message: "fake store: unavailable" }); }
    if (!u.pathname.startsWith("/rest/v1/")) return json(404, { message: "not found" });        // storage and the rest: nothing there
    const name = u.pathname.slice("/rest/v1/".length), rows = table(name);
    const prefer = String(headers.Prefer || headers.prefer || "");
    const filters = [...u.searchParams.entries()].filter(([k]) => !["select", "order", "limit", "offset", "on_conflict"].includes(k));
    const match = (r) => filters.every(([k, v]) => (k === "or" ? logic(r, v, true) : k === "and" ? logic(r, v, false) : test(r, k, v)));
    const pick = (list) => {
      const sel = u.searchParams.get("select");
      if (!sel || sel === "*") return list.map((r) => ({ ...r }));
      const cols = sel.split(",").map((c) => c.trim());
      return list.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] === undefined ? null : r[c]])));
    };

    if (method === "GET") {
      let out = rows.filter(match);
      for (const o of (u.searchParams.get("order") || "").split(",").filter(Boolean).reverse()) {
        const [col, dir] = o.split(".");
        out = [...out].sort((a, b) => cmp(a[col] ?? "", b[col] ?? "") * (dir === "desc" ? -1 : 1));
      }
      const off = Number(u.searchParams.get("offset") || 0), lim = u.searchParams.get("limit");
      out = out.slice(off, lim ? off + Number(lim) : undefined);
      return json(200, pick(out));
    }
    if (method === "POST") {
      const incoming = [].concat(JSON.parse(bodyText || "[]")), now = new Date().toISOString(), made = [];
      const uniq = UNIQUE[name] || [], conflictCol = u.searchParams.get("on_conflict");
      for (const r of incoming) {
        const clash = uniq.find((c) => r[c] !== null && r[c] !== undefined && [...rows, ...made].some((x) => x[c] !== null && x[c] !== undefined && cmp(x[c], r[c]) === 0));
        if (clash) {
          if (conflictCol === clash && /ignore-duplicates/.test(prefer)) continue;
          return json(409, { code: "23505", message: `duplicate key value violates unique constraint (${name}.${clash})` });
        }
        const id = r.id ?? (UUID_ID.has(name) ? crypto.randomUUID() : (seq[name] = Math.max(seq[name] || 0, ...[...rows, ...made].map((x) => (Number.isInteger(x.id) ? x.id : 0))) + 1));
        made.push({ created_at: now, updated_at: now, ...(name.endsWith("_pact_queue") ? { attempts: 0, note: null, pact_doc: null, started_at: null, finished_at: null, server: null } : {}), ...r, id });
      }
      rows.push(...made);
      return /return=representation/.test(prefer) ? json(201, made.map((r) => ({ ...r }))) : json(201);
    }
    if (method === "PATCH") {
      const doc = JSON.parse(bodyText || "{}"), hit = rows.filter(match);
      // unique columns hold on a change too, as in Postgres (23505)
      const clash = (UNIQUE[name] || []).find((c) => doc[c] !== null && doc[c] !== undefined && (hit.length > 1 || rows.some((x) => !hit.includes(x) && x[c] !== null && x[c] !== undefined && cmp(x[c], doc[c]) === 0)));
      if (clash && hit.length) return json(409, { code: "23505", message: `duplicate key value violates unique constraint (${name}.${clash})` });
      for (const r of hit) Object.assign(r, doc);
      return /return=representation/.test(prefer) ? json(200, hit.map((r) => ({ ...r }))) : json(204);
    }
    if (method === "DELETE") {
      const keep = rows.filter((r) => !match(r)), gone = rows.length - keep.length;
      rows.length = 0; rows.push(...keep);
      return /return=representation/.test(prefer) ? json(200, new Array(gone).fill({})) : json(204);
    }
    return json(405, { message: "method not allowed" });
  }

  return {
    t, log, table, handle,
    fail: (n) => { failing = n; },
    down: (v) => { down = !!v; },
    /** What a robot does to its queue row (the fake "robot"). */
    robot(queue, entryId, status, extra = {}) {
      const r = table(queue).find((x) => Number(x.entry_id) === Number(entryId));
      if (!r) return false;
      const now = new Date().toISOString();
      Object.assign(r, { status, updated_at: now, ...(status === "processing" ? { started_at: now, attempts: (r.attempts || 0) + 1 } : {}), ...(status === "done" || status === "failed" ? { finished_at: now } : {}), ...extra });
      return true;
    },
  };
}
