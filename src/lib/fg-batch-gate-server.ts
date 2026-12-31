/** FG batch-by-batch unlock, server side (owner 31 Dec 2026). Rule: src/lib/fg-batch-gate.ts. */
import { type BatchFacts } from "@/lib/fg-batch-gate";
import { readDoc } from "@/lib/fg-one-sample-server";
import { ENTRIES, FG_QUEUE, sb } from "@/lib/wip-entries";

async function rows<T>(path: string): Promise<T[] | null> {
  try { const r = await sb(path); return r.ok ? ((await r.json()) as T[]) : null; } catch { return null; }
}

/** Facts of every batch below `batch` of one job. undefined = not readable now (the caller stops: never guessed). */
export async function lowerFacts(jobKey: string, jobName: string | null, batch: number): Promise<BatchFacts[] | undefined> {
  if (batch <= 1) return [];
  const ents = await rows<{ id: number; batch: number }>(`${ENTRIES}?select=id,batch&kind=eq.fg&job_key=eq.${encodeURIComponent(jobKey)}&batch=lt.${batch}&limit=1000`);
  if (!ents) return undefined;
  const ids = ents.map((e) => e.id);
  const qs = ids.length ? await rows<{ entry_id: number; status: string; qty: number; note: string | null }>(`${FG_QUEUE}?select=entry_id,status,qty,note&entry_id=in.(${ids.join(",")})`) : [];
  if (!qs) return undefined;
  const name = (jobName || "").trim();
  const pact = name ? await rows<{ batch_no: number; qty: number }>(`pact_fg_receipts?select=batch_no,qty&job_name=eq.${encodeURIComponent(name)}&batch_no=lt.${batch}&limit=1000`) : [];
  if (!pact) return undefined;
  const test = await readDoc(jobKey, 1);
  if (test === undefined) return undefined;
  const qBy = new Map(qs.map((q) => [q.entry_id, q]));
  const testId = test ? test.entry_id : null;
  const out = new Map<number, BatchFacts>();
  const get = (b: number) => out.get(b) || (out.set(b, { batch: b, pactQty: 0, doneQty: 0, anyChallan: false, testPosted: false }), out.get(b)!);
  for (const e of ents) {
    const f = get(e.batch), q = qBy.get(e.id);
    f.anyChallan = true;
    const done = !!q && q.status === "done" && !/skipped/i.test(String(q.note || ""));
    if (e.id === testId) { if (done) f.testPosted = true; continue; }
    if (done) f.doneQty += Number(q!.qty) || 0;
  }
  for (const p of pact) get(Number(p.batch_no)).pactQty += Number(p.qty) || 0;
  return [...out.values()];
}
