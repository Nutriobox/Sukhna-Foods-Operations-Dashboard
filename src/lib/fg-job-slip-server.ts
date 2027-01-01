/** Live I/O of the FG job slip (rules in fg-job-slip.ts). Reads: pact_fg_receipts, fg_pact_queue, print_requests,
 *  print_devices, the robot's report.json, and PACT's own FG_RECEIPT posts (AI Food Inspector project, pact_events,
 *  read only). Writes: one create-only slip file per slip (Storage fg-robot/_print/job-slips/), the slip's print file
 *  and its print_requests row, exactly as the existing slip reprint does. Never PACT, a queue, a challan or a sticker. */
import { slipEscPos, slipLines } from "@/lib/fg-print";
import { FG_QUEUE, SERVICE_KEY, SUPABASE_URL, sb } from "@/lib/wip-entries";
import { qrRowsFor, slipIdsFor } from "@/lib/slip-id-server";
import { SLIP_DIR, jobKey, type Challan, type OldReq, type PactPost, type Receipt, type SlipIO, type SlipRec } from "@/lib/fg-job-slip";

const BUCKET = "fg-robot";
const sh = (extra: Record<string, string> = {}) => ({ apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}`, ...extra });
const up = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim().toUpperCase();
const inList = (xs: string[]) => `(${xs.map((x) => `"${x.replace(/["\\]/g, "")}"`).join(",")})`;
// ilike with the job name as the pattern: * and % would be wildcards, so a name with them is cut there; the exact
// name is checked again below, so a wider match is only filtered out.
const likeName = (job: string) => encodeURIComponent(job.replace(/[*%].*$/, "") + "*");

async function rows<T>(path: string): Promise<T[] | null> {
  try { const r = await sb(path); return r.ok ? ((await r.json()) as T[]) : null; } catch { return null; }
}

export const liveSlipIO: SlipIO = {
  async receipts(job) {
    type Row = { job_name: string; batch_no: number; product_name: string | null; product_code?: string | null; entries: { doc: string; qty: number; date: string; seen?: string; units?: string }[] | null };
    const rs = await rows<Row>(`pact_fg_receipts?select=job_name,batch_no,product_name,product_code,entries&job_name=ilike.${likeName(job)}&limit=200`);
    if (!rs) return null;
    const out: Receipt[] = [];
    for (const r of rs) if (up(r.job_name) === up(job)) for (const e of r.entries || []) if (e && e.doc)
      out.push({ doc: String(e.doc), batch: Number(r.batch_no) || 1, qty: Number(e.qty) || 0, date: String(e.date || ""), seen: e.seen || null, units: e.units || null, product: r.product_name, code: r.product_code || null });
    return out;
  },
  async challans(job) {
    type Row = Challan & { job_name: string | null };
    const rs = await rows<Row>(`${FG_QUEUE}?select=ref,entry_id,job_name,batch,qty,pact_doc,finished_at&status=eq.done&job_name=ilike.${likeName(job)}&limit=500`);
    return rs ? rs.filter((r) => up(r.job_name) === up(job)) : null;
  },
  async pactPosts(docs) {
    const url = (process.env.AIFI_SUPABASE_URL || "").replace(/\/$/, ""), key = process.env.AIFI_SUPABASE_SERVICE_KEY || "";
    if (!url || !key || !docs.length) return null;
    try {
      const r = await fetch(`${url}/rest/v1/pact_events?select=voucher_no,received_at,raw&event=eq.FG_RECEIPT&token_ok=is.true&voucher_no=in.${encodeURIComponent(inList(docs))}&order=id.asc&limit=500`,
        { cache: "no-store", signal: AbortSignal.timeout(10000), headers: { apikey: key, authorization: `Bearer ${key}` } });
      if (!r.ok) return null;
      type Raw = { voucher_no: string; received_at: string; raw: { production_order?: string; items?: { batch?: string; quantity?: unknown; unit?: string; name?: string }[] } };
      const all = (await r.json()) as Raw[];
      return docs.map((d) => all.filter((p) => up(p.voucher_no) === up(/^FGRN-/i.test(d) ? d : "FGRN-" + d)).map((p): PactPost => ({
        voucher_no: p.voucher_no, received_at: p.received_at, production_order: String(p.raw?.production_order || ""),
        items: (p.raw?.items || []).map((i) => ({ batch: String(i?.batch || ""), quantity: Number(i?.quantity) || 0, unit: i?.unit, name: i?.name })),
      })));
    } catch { return null; }
  },
  async oldRequests(refs) {
    const out: OldReq[] = [];
    for (let i = 0; i < refs.length; i += 40) {
      const part = await rows<OldReq>(`print_requests?select=ref,status,created_at,device_id,note&ref=in.${encodeURIComponent(inList(refs.slice(i, i + 40)))}&order=id.asc&limit=1000`);
      if (!part) return null;
      out.push(...part);
    }
    return out;
  },
  async robotProduct(ref) {
    if (!/^DASH-FG-\d+$/.test(ref)) return "";
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${ref}/report.json`, { headers: sh(), cache: "no-store", signal: AbortSignal.timeout(6000) });
      if (!r.ok) return "";
      const j = (await r.json()) as { slip?: { product?: string } };
      return String(j?.slip?.product || "").trim();
    } catch { return ""; }
  },
  async listSlips(job) {
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, { method: "POST", cache: "no-store", headers: sh({ "content-type": "application/json" }),
        body: JSON.stringify({ prefix: `${SLIP_DIR}/${jobKey(job)}/`, limit: 1000, sortBy: { column: "name", order: "asc" } }), signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const names = ((await r.json()) as { name: string }[]).map((x) => x.name).filter((n) => /^\d{5}\.json$/.test(n));
      const recs = await Promise.all(names.map(async (n) => {
        const g = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${SLIP_DIR}/${jobKey(job)}/${n}?t=${Date.now()}`, { headers: sh(), cache: "no-store", signal: AbortSignal.timeout(8000) });
        return g.ok ? ((await g.json()) as SlipRec) : null;
      }));
      // a slip file that cannot be read now would hide its quantity: refuse rather than count it as nothing
      return recs.some((x) => !x) ? null : (recs as SlipRec[]).filter((x) => up(x.job) === up(job));
    } catch { return null; }
  },
  async createSlip(path, rec) {
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST", cache: "no-store",
        headers: sh({ "content-type": "application/json", "x-upsert": "false" }), body: JSON.stringify(rec), signal: AbortSignal.timeout(8000) });
      if (r.ok) return "ok";
      const t = await r.text();
      return r.status === 409 || /duplicate|already exists/i.test(t) ? "taken" : "error";
    } catch { return "error"; }
  },
  async rewriteSlip(path, rec) {
    try {
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST", cache: "no-store",
        headers: sh({ "content-type": "application/json", "x-upsert": "true" }), body: JSON.stringify(rec), signal: AbortSignal.timeout(8000) });
      return r.ok;
    } catch { return false; }
  },
  async device(id) {
    const [d] = (await rows<{ id: string; name: string; active?: boolean }>(`print_devices?select=id,name,active&id=eq.${encodeURIComponent(id)}`)) || [];
    return d && d.active !== false ? { id: d.id, name: d.name } : null;
  },
  async queuePrint(device, ref, values, note, now) {
    const bytes = slipEscPos(slipLines(values));
    // the same print file + queue row as the existing slip reprint (size "slip": the screen sends it to its slip printer)
    const path = `_print/jobs/${device}/${ref.replace(/[^A-Za-z0-9_-]/g, "")}-${now.replace(/[^0-9]/g, "").slice(0, 14)}.prn`;
    try {
      const upl = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, { method: "POST", headers: sh({ "content-type": "application/octet-stream", "x-upsert": "true" }), body: Buffer.from(bytes) });
      if (!upl.ok) return false;
      const r = await sb("print_requests", { method: "POST", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ device_id: device, kind: "fg", ref, entry_id: null, size: "slip", file_path: path, bytes: bytes.length, copies: 1, status: "queued", note }) });
      return r.ok;
    } catch { return false; }
  },
  async printStatus(refs) {
    const out = new Map<string, { status: string; device_id: string; at: string }>();
    for (let i = 0; i < refs.length; i += 40) {
      const part = await rows<{ ref: string; status: string; device_id: string; printed_at: string | null; updated_at: string }>(
        `print_requests?select=ref,status,device_id,printed_at,updated_at&ref=in.${encodeURIComponent(inList(refs.slice(i, i + 40)))}&order=id.asc`);
      if (!part) return null;
      for (const p of part) out.set(up(p.ref), { status: p.status, device_id: p.device_id, at: p.printed_at || p.updated_at });
    }
    return out;
  },
  async slipIds(items) {
    const got = await slipIdsFor("FG", items.map((x) => ({ ref: x.ref, at: x.at, details: x.details })));
    const out = new Map<string, { id: string; qr: string[] }>();
    for (const [ref, x] of got) out.set(ref, { id: x.id, qr: qrRowsFor(x.qr) });
    return out;
  },
};
