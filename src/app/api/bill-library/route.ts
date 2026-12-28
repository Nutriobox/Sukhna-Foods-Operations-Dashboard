import { json, SERVICE_KEY, SUPABASE_URL } from "@/lib/wip-entries";
import { folderId } from "@/lib/billDriveFolder";
import { devices, whoIs } from "@/lib/billLibraryAccess";

/**
 * The files of the Google Drive bills folder, for the Online Bill Library (owner 2026-12-28). Reading only. Every
 * request must come from an approved device or a signed-in admin (src/lib/billLibraryAccess.ts). Drive is read by gmail/bill-folder.gs, which only gives files inside that folder.
 *   GET                 -> { ok, files, syncedAt, walking }   from the index (table bill_library_files), no call to Drive
 *   GET ?file=<id>[&download=1]  -> the original file, straight from Drive
 *   GET ?thumbs=<id>,.. -> { ok, thumbs: { id: dataUrl | "" } }  small pictures, kept in the index
 *   POST { full? }      -> brings the index up to date in one step: new files by search, and the whole folder now and then
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const FILES = "bill_library_files", STATE = "bill_library_state";
const FULL_EVERY_MIN = 30;   // files put in by hand can carry an old date, so search alone misses them
const ID = /^[\w-]{10,100}$/, KIND = /^(application\/pdf|image\/(jpeg|png|webp))$/;
type Meta = { id: string; name: string; path: string; mime: string; size: number; created: string; modified: string };
type State = { walk: number; todo: [string, string][] | null; walked_at: string | null; recent_at: string | null };

const setup = () => ({ folder: folderId(process.env.BILL_INVOICE_ROOT_LOCATION_GOOGLE_DRIVE || ""), url: (process.env.GOOGLE_DRIVE_SCRIPT_URL || "").trim(), secret: process.env.INGEST_SECRET || "" });
const ready = () => { const s = setup(); return !!s.folder && /^https?:\/\//.test(s.url) && !!s.secret && !!SERVICE_KEY; };

async function db(path: string, init: RequestInit & { prefer?: string } = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, cache: "no-store", headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, "content-type": "application/json", ...(init.prefer ? { prefer: init.prefer } : {}) } });
  if (!r.ok) throw new Error("The library index could not be read (" + r.status + ").");
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

async function script(body: Record<string, unknown>) {
  const s = setup();
  const r = await fetch(s.url, { method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(50000), body: JSON.stringify({ ...body, folder: s.folder, secret: s.secret }) });
  const t = await r.text();
  let d: { ok: boolean; error?: string; [k: string]: unknown };
  try { d = JSON.parse(t); } catch { throw new Error("The Google Drive script did not answer."); }
  // The older script knows only how to save: it answers "bad request" to anything else.
  if (!d.ok) throw new Error(d.error === "bad request" ? "The Google Drive script is an older version without the library. Paste the new gmail/bill-folder.gs and deploy a new version." : d.error || "Google Drive did not answer.");
  return d;
}

const row = (f: Meta, walk: number) => ({ file_id: f.id, name: f.name, path: f.path, mime: f.mime, size: f.size, created_at: f.created, modified_at: f.modified, walk });
const save = async (files: Meta[], walk: number) => { if (files.length) await db(`${FILES}?on_conflict=file_id`, { method: "POST", prefer: "resolution=merge-duplicates,return=minimal", body: JSON.stringify(files.map((f) => row(f, walk))) }); };
const setState = (patch: Record<string, unknown>) => db(`${STATE}?id=eq.1`, { method: "PATCH", prefer: "return=minimal", body: JSON.stringify(patch) });

const refused = () => json({ ok: false, error: "This device is not approved for the bill library." }, 401);

export async function POST(req: Request) {
  const who = await whoIs(req);
  if (!who) return refused();
  if (who.role === "staff") await devices(`id=eq.${who.id}`, { method: "PATCH", body: JSON.stringify({ last_seen: new Date().toISOString() }) }).catch(() => {});
  if (!ready()) return json({ ok: false, reason: "not_configured" });
  const full = (await req.json().catch(() => null))?.full === true;
  try {
    // One computer at a time: the others show what is in the index and ask again.
    const now = new Date(), got: State[] = await db(`${STATE}?id=eq.1&locked_until=lt.${now.toISOString()}`, { method: "PATCH", prefer: "return=representation", body: JSON.stringify({ locked_until: new Date(+now + 70000).toISOString() }) });
    if (!got.length) return json({ ok: true, busy: true, walking: true });
    const st = got[0], end = Date.now() + 25000;
    try {
      let { walk, todo } = st;
      const old = !st.walked_at || +now - Date.parse(st.walked_at) > FULL_EVERY_MIN * 60000;
      if (!todo && (full || old)) { walk += 1; todo = [[setup().folder, ""]]; }
      if (st.recent_at) {
        const d = await script({ action: "recent", since: new Date(Date.parse(st.recent_at) - 180000).toISOString().slice(0, 19) });
        await save(d.files as Meta[], walk);
      }
      const patch: Record<string, unknown> = { recent_at: now.toISOString(), walk, todo };
      while (todo && Date.now() < end) {
        const d = await script({ action: "list", todo });
        await save(d.files as Meta[], walk);
        todo = (d.todo as [string, string][]).length ? (d.todo as [string, string][]) : null;
        Object.assign(patch, { todo });
        if (!todo) { // the whole folder was seen: what was not there any more leaves the index (Drive itself is not touched)
          await db(`${FILES}?walk=lt.${walk}`, { method: "DELETE", prefer: "return=minimal" });
          patch.walked_at = new Date().toISOString();
        }
      }
      await setState(patch);
      return json({ ok: true, walking: !!todo });
    } finally { await setState({ locked_until: new Date(0).toISOString() }).catch(() => {}); }
  } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 200) }, 502); }
}

export async function GET(req: Request) {
  if (!(await whoIs(req))) return refused();
  if (!ready()) return json({ ok: false, reason: "not_configured" });
  const q = new URL(req.url).searchParams, file = q.get("file"), thumbs = q.get("thumbs");
  try {
    if (file) {
      if (!ID.test(file)) return json({ ok: false, error: "bad request" }, 400);
      const d = await script({ action: "get", id: file }), type = String(d.type), bytes = Buffer.from(String(d.data), "base64");
      if (!KIND.test(type)) return json({ ok: false, error: "bad request" }, 400);
      const name = encodeURIComponent(String(d.name).replace(/^[\u2705\u274C]\s*/, ""));
      // In pieces: a file sent in one piece may not be larger than 4.5 MB on Vercel.
      let at = 0;
      const body = new ReadableStream({ pull(c) { if (at >= bytes.length) { c.close(); return; } c.enqueue(new Uint8Array(bytes.subarray(at, at + 262144))); at += 262144; } });
      return new Response(body, { headers: { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "private, max-age=600", "content-disposition": `${q.get("download") ? "attachment" : "inline"}; filename*=UTF-8''${name}` } });
    }
    if (thumbs != null) {
      const ids = thumbs.split(",").filter((x) => ID.test(x)).slice(0, 30);
      if (!ids.length) return json({ ok: true, thumbs: {} });
      const have: { file_id: string; thumb: string | null }[] = await db(`${FILES}?select=file_id,thumb&file_id=in.(${ids.map((x) => `"${x}"`).join(",")})`);
      const out: Record<string, string> = {}, miss: string[] = [];
      for (const h of have) if (h.thumb != null) out[h.file_id] = h.thumb; else miss.push(h.file_id);
      if (miss.length) {
        const d = (await script({ action: "thumbs", ids: miss })).thumbs as Record<string, string>;
        for (const [id, t] of Object.entries(d)) {
          if (!miss.includes(id) || t.length > 200000 || (t && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(t))) continue;
          out[id] = t;
          if (t) await db(`${FILES}?file_id=eq.${id}`, { method: "PATCH", prefer: "return=minimal", body: JSON.stringify({ thumb: t }) }); // Drive makes the picture a little after a new file: asked again until it is there
        }
      }
      return json({ ok: true, thumbs: out });
    }
    const files: Meta[] = [];
    for (let from = 0; ; from += 1000) {
      const part = await db(`${FILES}?select=id:file_id,name,path,mime,size,created:created_at,modified:modified_at&order=file_id&limit=1000&offset=${from}`);
      files.push(...part);
      if (part.length < 1000) break;
    }
    const st: State = (await db(`${STATE}?id=eq.1&select=walk,todo,walked_at,recent_at`))[0];
    return json({ ok: true, files, syncedAt: st?.recent_at || null, walking: !!st?.todo || !st?.walked_at });
  } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 200) }, 502); }
}
