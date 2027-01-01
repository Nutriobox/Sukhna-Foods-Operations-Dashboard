/**
 * PACT's Stock Inward entries on the page within 15 seconds (owner 2027-01-01). Before, "All bills" was read once from an
 * hourly report and the top bar always said "Synced just now".
 * One watcher per page asks /api/si-live for what came after the last post it has. Test: tests/pact-live.test.mjs
 */
export type LiveLine = { code: string; name: string; uom?: string; qty?: number; baseQty: number; rate: number; value: number; batch?: string; labels?: number | null; mfg?: string; exp?: string; pack?: string };
export type LiveVoucher = { docNo: string; date: string; supplier: string; billNo: string; value: number; lines: LiveLine[] };
export type LivePost = LiveVoucher & { id: number; at: string };
export type LiveState = { posts: LivePost[]; okAt: number; down: boolean; lastPostAt: string; reportAt: string };
type Answer = { ok?: boolean; last?: number; lastPostAt?: string; reportAt?: string; posts?: LivePost[] };

export const EVERY = 8000;        // with PACT's own 1 to 3 s this stays well inside 15 s
const SLOWEST = 30000;
/** After a failure soon again, then slower, never more than 30 s apart. */
export const waitAfter = (fails: number) => (fails ? Math.min(SLOWEST, 3000 * 2 ** (fails - 1)) : EVERY);

export function newestPosts(have: LivePost[], more: LivePost[]): LivePost[] {
  if (!more.length) return have;
  const by = new Map(have.map((p) => [p.docNo, p]));
  for (const p of more) { const old = by.get(p.docNo); if (!old || p.id > old.id) by.set(p.docNo, p); }
  return [...by.values()].sort((a, b) => a.id - b.id);
}

type Deps = { ask: (after: number | null) => Promise<Answer>; hidden: () => boolean; later: (f: () => void, ms: number) => unknown; cancel: (t: any) => void; now: () => number };
export function makeLive(d: Deps) {
  let state: LiveState = { posts: [], okAt: 0, down: false, lastPostAt: "", reportAt: "" };
  let last: number | null = null, fails = 0, busy = false, timer: unknown = null, users = 0;
  const subs = new Set<() => void>();
  const set = (s: Partial<LiveState>) => { state = { ...state, ...s }; subs.forEach((f) => f()); };
  async function check() {
    d.cancel(timer); timer = null;
    if (busy || !users || d.hidden()) return;   // never two at once; a tab nobody sees asks nothing
    busy = true;
    try {
      const a = await d.ask(last);
      if (!a?.ok) throw new Error("not ok");
      fails = 0;
      last = Math.max(last || 0, Number(a.last) || 0);
      set({ posts: newestPosts(state.posts, a.posts || []), okAt: d.now(), down: false, lastPostAt: a.lastPostAt || state.lastPostAt, reportAt: a.reportAt || state.reportAt });
    } catch { fails++; set({ down: true }); }
    busy = false;
    if (users) { d.cancel(timer); timer = d.later(check, waitAfter(fails)); }
  }
  return {
    check, get: () => state,
    subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
    start() { users++; void check(); return () => { users--; if (!users) { d.cancel(timer); timer = null; } }; },
  };
}

const MIN = 60e3, n = (d: string) => Number(d.replace(/^.*\//, "")) || 0;
type List = { from: string; synced_at: string; vouchers: LiveVoucher[] };
/**
 * The report's list brought up to date with what PACT posted itself. A post made after the report was read wins; an older one only
 * fills what the report left empty (bill no, unit, quantity, batch, dates). A post the later report does not have was cancelled in PACT.
 */
export function withPosts(list: List, posts: LivePost[]): LiveVoucher[] {
  const read = Date.parse(list.synced_at) || 0, out = new Map(list.vouchers.map((v) => [v.docNo, v]));
  for (const p of posts) {
    if (!p.date || p.date < list.from) continue;
    const at = Date.parse(p.at) || 0, old = out.get(p.docNo);
    if (!old) { if (at > read - 30 * MIN) out.set(p.docNo, { ...p, lines: p.lines.map(priced) }); continue; }
    const left = [...old.lines], pick = (l: LiveLine) => { const i = left.findIndex((x) => x.code === l.code && Math.abs(x.baseQty - l.baseQty) < 0.01); return i < 0 ? undefined : left.splice(i, 1)[0]; };
    if (at > read - 5 * MIN) { out.set(p.docNo, { ...old, ...p, billNo: p.billNo || old.billNo, lines: p.lines.map((l) => { const was = pick(l); return { ...priced(l), labels: was && (!was.batch || was.batch === l.batch) ? was.labels ?? null : null }; }) }); continue; }
    const mine = [...p.lines];
    out.set(p.docNo, { ...old, billNo: old.billNo || p.billNo, lines: old.lines.map((l) => {
      const i = mine.findIndex((x) => x.code === l.code && Math.abs(x.baseQty - l.baseQty) < 0.01 && (!l.batch || x.batch === l.batch)), f = i < 0 ? undefined : mine.splice(i, 1)[0];
      return f ? { ...l, ...(l.uom ? {} : { uom: f.uom, qty: f.qty }), batch: l.batch || f.batch, mfg: l.mfg || f.mfg, exp: l.exp || f.exp } : l;
    }) });
  }
  return [...out.values()].sort((a, b) => (a.date === b.date ? n(b.docNo) - n(a.docNo) : a.date < b.date ? 1 : -1));
}
const priced = (l: LiveLine): LiveLine => ({ ...l, rate: l.rate || (l.baseQty ? Math.round((l.value / l.baseQty) * 1e4) / 1e4 : 0), labels: l.labels ?? null });

/** Packing size and number of labels, which PACT's posts do not carry: from the packing saved on the bill, else the product's own.
 *  When the report has the label count, a packing size that does not give that count is not shown. */
export function packed(l: LiveLine, row: { pkgSize: string; pkgUom: string; l1?: string; labels: number | null } | null): LiveLine {
  if (!row?.pkgSize || !row.labels) return l;
  if (l.labels != null && l.labels !== row.labels) return l;
  return { ...l, pack: `${row.pkgSize}${row.l1 ? " " + row.l1 : ""}${row.pkgUom && row.pkgUom !== row.l1 ? " / " + row.pkgUom : ""}`, labels: row.labels };
}

/** What the top bar says. The time is that of the last answer, never "just now" by itself. */
export function syncWords(s: Pick<LiveState, "okAt" | "down" | "lastPostAt">, now: number): { text: string; old: boolean } {
  const t = (ms: number, sec = false) => new Date(ms).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", ...(sec ? { second: "2-digit" } : {}) });
  if (!s.okAt) return s.down ? { text: "PACT sync not reached, trying again", old: true } : { text: "Connecting to PACT…", old: false };
  const old = now - s.okAt > 45e3;
  const post = Date.parse(s.lastPostAt) || 0;
  return old ? { text: `PACT not reached since ${t(s.okAt)}, trying again`, old } : { text: `PACT synced ${t(s.okAt, true)}${post ? ` · last data ${t(post)}` : ""}`, old };
}
