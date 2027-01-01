"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { makeLive, syncWords, type LiveState } from "@/lib/pactLive";

const live = makeLive({
  ask: (after) => fetch("/api/si-live" + (after == null ? "" : "?after=" + after), { cache: "no-store", signal: AbortSignal.timeout(10000) }).then((r) => r.json()),
  hidden: () => document.hidden, later: (f, ms) => setTimeout(f, ms), cancel: (t) => clearTimeout(t), now: () => Date.now(),
});
const none: LiveState = live.get();

/** Runs while the dashboard is open; asks at once when the tab is looked at again or the internet is back. */
export function useWatchPact() {
  useEffect(() => {
    const stop = live.start(), now = () => { if (!document.hidden) void live.check(); };
    document.addEventListener("visibilitychange", now); window.addEventListener("online", now);
    return () => { stop(); document.removeEventListener("visibilitychange", now); window.removeEventListener("online", now); };
  }, []);
}
export const checkPactNow = () => live.check();
// Each of these redraws its component only when its own value changes, not at every check.
export const usePactPosts = () => useSyncExternalStore(live.subscribe, () => live.get().posts, () => none.posts);
export const usePactReportAt = () => useSyncExternalStore(live.subscribe, () => live.get().reportAt, () => "");

export function PactSynced({ plain }: { plain?: boolean }) {
  const s = useSyncExternalStore(live.subscribe, live.get, () => none);
  const [now, setNow] = useState(0);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(t); }, []);
  const w = syncWords(s, Math.max(now, s.okAt));
  if (plain) return <span style={w.old ? { color: "#b45309" } : undefined}>{w.text}</span>;
  return <div className="sync" style={w.old ? { color: "#b45309" } : undefined} title="When new Stock Inward entries were last read from PACT, and when PACT last sent any entry"><span className="pulse" style={w.old ? { background: "#f59e0b", animation: "none" } : undefined} /> {w.text}</div>;
}
