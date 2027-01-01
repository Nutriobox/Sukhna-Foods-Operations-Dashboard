/**
 * New and changed Stock Inward vouchers, seconds after Save in PACT (owner 2027-01-01). Read only.
 *   GET /api/si-live             -> the newest post of every voucher of the last 16 days
 *   GET /api/si-live?after=33299 -> only what PACT posted after that post: usually nothing
 *     -> { ok, checkedAt, last, lastPostAt, reportAt, posts: [{ id, at, docNo, date, supplier, billNo, value, lines }] }
 * The source is PACT's own webhook. /api/si-list is its full report, read once an hour. Open pages that ask at the
 * same moment share one read.
 */
import { json } from "@/lib/wip-entries";
import { feedHealth, feedSince, type LivePost } from "@/lib/pactVouchers";

export const dynamic = "force-dynamic";

const shared = new Map<string, { at: number; p: Promise<unknown> }>();
function once<T>(key: string, ms: number, read: () => Promise<T>): Promise<T> {
  const have = shared.get(key);
  if (have && Date.now() - have.at < ms) return have.p as Promise<T>;
  for (const [k, v] of shared) if (Date.now() - v.at > 60e3) shared.delete(k);
  const p = read();
  shared.set(key, { at: Date.now(), p });
  p.catch(() => { if (shared.get(key)?.p === p) shared.delete(key); });   // a failure is not kept
  return p;
}

export async function GET(req: Request) {
  const a = new URL(req.url).searchParams.get("after"), after = a && /^\d{1,15}$/.test(a) ? Number(a) : null;
  const checkedAt = new Date().toISOString();
  try {
    const [posts, health] = await Promise.all([once<LivePost[]>("p" + after, after == null ? 20e3 : 2e3, () => feedSince(after)), once("health", 15e3, feedHealth)]);
    return json({ ok: true, checkedAt, last: posts.length ? posts[posts.length - 1].id : after || 0, ...health, posts });
  } catch (e) {
    console.error("si-live:", String(e).slice(0, 200));
    return json({ ok: false, error: "PACT's records could not be read", posts: [] }, 503);
  }
}
