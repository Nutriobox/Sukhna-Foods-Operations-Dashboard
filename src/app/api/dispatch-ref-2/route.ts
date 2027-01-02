import { NextResponse } from "next/server";

/**
 * Independent copy of /api/dispatch-ref with its own table (owner 2 Jan 2027): nothing here reads or writes dispatch_ref.
 *
 * Shared storage for Outlet Order Creation 2's reference data (Product Master
 * export, Ideal / Schedule / etc.) and the PLINK product-to-master routing
 * overrides. Backed by one singleton row in Supabase so the Product Master is
 * no longer lost when the browser cache is cleared or a different device is
 * used, and so the whole team sees the same latest file.
 *
 *   GET  /api/dispatch-ref-2         -> { ok, payload, updated_at }
 *   GET  /api/dispatch-ref-2?history=ideal|schedule|master -> { ok, versions:[{id,kind,ts,archived,from,name,src,note}] }
 *   GET  /api/dispatch-ref-2?version=<id>                  -> { ok, version:{...meta, b64} }
 *   POST /api/dispatch-ref-2  body=payload JSON  -> { ok, updated_at, archived:[kinds] }
 *   OPTIONS                        -> 204 (CORS pre-flight)
 *
 * History (owner 2026-12-22: "when changes are made the schedule is updated and the old version is saved"):
 * every POST that changes or drops the Ideal Inventory, the Dispatch Schedule or the Product Master first keeps the
 * copy it replaces as its own row, id "hist:<kind>:<ms>", payload { meta:{...}, b64 }. The newest 40 / 40 / 6 are kept.
 * payload.notes.<kind> (what the app says replaced it) is used for the history line and is not stored in the main row.
 *
 * Payload shape (owned by the HTML, not interpreted here):
 *   { ref: { master?: {name,b64,when}, ideal?: {...}, schedule?: {...}, ... },
 *     plink: { "<product key>": "<master row key>", ... } }
 *
 * One-time Supabase setup (SQL editor):
 *   create table if not exists dispatch_ref_2 (
 *     id          text primary key,
 *     payload     jsonb not null,
 *     updated_at  timestamptz not null default now()
 *   );
 *   -- optional: let anon read/write via RLS; service-role from this server
 *   -- bypasses RLS anyway.
 *
 * The route is tolerant: if the table does not exist, GET returns an empty
 * payload so the UI falls back to localStorage silently.
 *
 * Server env: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL)
 *           + SUPABASE_SERVICE_KEY
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};
const ROW_ID = "master"; // singleton key — one row per deployment is enough

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function sbCreds() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return { url, key };
}

type Row = { payload?: unknown; updated_at?: string };

const KINDS = ["ideal", "schedule", "master"] as const;
const KEEP: Record<string, number> = { ideal: 40, schedule: 40, master: 6 };
type RefFile = { name?: string; b64?: string; when?: string; managed?: boolean; src?: string };
type Meta = { id: string; kind: string; ts: number; archived: string; from: string; name: string; src: string; note: string };

function sbHeaders(key: string, extra: Record<string, string> = {}) {
  return { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json", ...extra };
}
/** "22-Dec-2026 18:45" in India time, the form the app itself writes. */
function stampIST(ms: number) {
  const d = new Date(ms + 5.5 * 3600 * 1000);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}-${mon}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export async function GET(req: Request) {
  const { url, key } = sbCreds();
  if (!url || !key) {
    return NextResponse.json(
      { ok: false, error: "Supabase not configured on the server." },
      { status: 500, headers: CORS },
    );
  }
  const base = url.replace(/\/$/, "");
  const sp = new URL(req.url).searchParams;
  const hist = sp.get("history");
  const ver = sp.get("version");
  if (hist || ver) {
    try {
      if (hist) {
        if (!(KINDS as readonly string[]).includes(hist)) return NextResponse.json({ ok: false, error: "unknown kind" }, { status: 400, headers: CORS });
        const r = await fetch(`${base}/rest/v1/dispatch_ref_2?id=like.hist:${hist}:*&select=id,meta:payload->meta&order=id.desc&limit=60`, { headers: sbHeaders(key), cache: "no-store" });
        if (!r.ok) return NextResponse.json({ ok: true, versions: [] }, { headers: CORS });
        const rows = (await r.json()) as { id: string; meta?: Meta }[];
        return NextResponse.json({ ok: true, versions: rows.filter((x) => x.meta).map((x) => ({ ...x.meta, id: x.id })) }, { headers: CORS });
      }
      if (!/^hist:(ideal|schedule|master):\d+$/.test(ver || "")) return NextResponse.json({ ok: false, error: "unknown version" }, { status: 400, headers: CORS });
      const r = await fetch(`${base}/rest/v1/dispatch_ref_2?id=eq.${encodeURIComponent(ver as string)}&select=id,payload&limit=1`, { headers: sbHeaders(key), cache: "no-store" });
      const rows = r.ok ? ((await r.json()) as { id: string; payload?: { meta?: Meta; b64?: string } }[]) : [];
      const row = rows[0];
      if (!row || !row.payload || !row.payload.b64) return NextResponse.json({ ok: false, error: "version not found" }, { status: 404, headers: CORS });
      return NextResponse.json({ ok: true, version: { ...(row.payload.meta || {}), id: row.id, b64: row.payload.b64 } }, { headers: CORS });
    } catch (e) {
      return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500, headers: CORS });
    }
  }
  try {
    const q =
      `${url.replace(/\/$/, "")}/rest/v1/dispatch_ref_2` +
      `?id=eq.${encodeURIComponent(ROW_ID)}` +
      `&select=payload,updated_at&limit=1`;
    const r = await fetch(q, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" },
      cache: "no-store",
    });
    if (!r.ok) {
      // Treat "table missing" as "no payload yet" so the UI still works until
      // the DDL is run — error text is included for the first-time setup.
      const t = await r.text().catch(() => "");
      if (/relation .* does not exist|dispatch_ref_2/i.test(t) && r.status >= 400) {
        return NextResponse.json(
          { ok: true, payload: {}, updated_at: null, note: "dispatch_ref_2 table not yet created" },
          { headers: CORS },
        );
      }
      return NextResponse.json(
        { ok: false, error: `Supabase ${r.status} ${t}`.slice(0, 400) },
        { status: 502, headers: CORS },
      );
    }
    const rows = (await r.json()) as Row[];
    const row = rows && rows[0];
    return NextResponse.json(
      { ok: true, payload: row?.payload ?? {}, updated_at: row?.updated_at ?? null },
      { headers: CORS },
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status: 500, headers: CORS });
  }
}

export async function POST(req: Request) {
  const { url, key } = sbCreds();
  if (!url || !key) {
    return NextResponse.json(
      { ok: false, error: "Supabase not configured on the server." },
      { status: 500, headers: CORS },
    );
  }
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400, headers: CORS });
  }
  // Light size guard: a Product Master .xlsx base64 is usually well under 1 MB,
  // but refuse anything implausible to protect the row.
  try {
    const bytes = JSON.stringify(payload).length;
    if (bytes > 8 * 1024 * 1024) {
      return NextResponse.json(
        { ok: false, error: `payload too large (${bytes} bytes, max 8 MB)` },
        { status: 413, headers: CORS },
      );
    }
  } catch {
    return NextResponse.json({ ok: false, error: "payload not serializable" }, { status: 400, headers: CORS });
  }

  const now = new Date().toISOString();
  const base = url.replace(/\/$/, "");
  // Keep the copies this save replaces. A failure here never blocks the save itself.
  const archived: string[] = [];
  const p = (payload && typeof payload === "object" ? payload : {}) as { ref?: Record<string, RefFile>; notes?: Record<string, string> };
  const notes = p.notes && typeof p.notes === "object" ? p.notes : {};
  delete p.notes;
  try {
    const cur = await fetch(`${base}/rest/v1/dispatch_ref_2?id=eq.${ROW_ID}&select=payload&limit=1`, { headers: sbHeaders(key), cache: "no-store" });
    const old = cur.ok ? ((((await cur.json()) as { payload?: { ref?: Record<string, RefFile> } }[])[0] || {}).payload || {}).ref || {} : {};
    const neu = p.ref && typeof p.ref === "object" ? p.ref : {};
    let ts = Date.now();
    for (const k of KINDS) {
      const o = old[k];
      if (!o || !o.b64 || (neu[k] && neu[k].b64 === o.b64)) continue;
      let saved = false;
      for (let tries = 0; tries < 4 && !saved; tries++) {   // two saves in the same millisecond would share an id
        const id = `hist:${k}:${ts}`;
        const meta: Meta = {
          id, kind: k, ts, archived: stampIST(ts), from: String(o.when || ""), name: String(o.name || ""),
          src: o.managed === false ? "loaded file" : "saved in app",
          note: String(notes[k] || (neu[k] ? "replaced by " + (neu[k].src || "a newer save") : "replaced by the copy built into the app")).slice(0, 300),
        };
        const ins = await fetch(`${base}/rest/v1/dispatch_ref_2`, {
          method: "POST", headers: sbHeaders(key, { "Content-Type": "application/json", Prefer: "return=minimal" }),
          body: JSON.stringify([{ id, payload: { meta, b64: o.b64 }, updated_at: now }]),
        });
        saved = ins.ok; ts++;
      }
      if (!saved) continue;
      archived.push(k);
      const ids = await fetch(`${base}/rest/v1/dispatch_ref_2?id=like.hist:${k}:*&select=id&order=id.desc&offset=${KEEP[k]}&limit=200`, { headers: sbHeaders(key), cache: "no-store" });
      const extra = ids.ok ? ((await ids.json()) as { id: string }[]).map((x) => x.id) : [];
      if (extra.length) await fetch(`${base}/rest/v1/dispatch_ref_2?id=in.(${extra.map((x) => `"${x}"`).join(",")})`, { method: "DELETE", headers: sbHeaders(key) });
    }
  } catch { /* history is best effort */ }
  const body = JSON.stringify([{ id: ROW_ID, payload: p, updated_at: now }]);
  try {
    const q = `${base}/rest/v1/dispatch_ref_2?on_conflict=id`;
    const r = await fetch(q, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body,
    });
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      return NextResponse.json(
        { ok: false, error: `Supabase ${r.status} ${t}`.slice(0, 400) },
        { status: 502, headers: CORS },
      );
    }
    return NextResponse.json({ ok: true, updated_at: now, archived }, { headers: CORS });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status: 500, headers: CORS });
  }
}
