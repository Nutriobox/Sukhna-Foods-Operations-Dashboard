"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { live, when, type Any } from "./pactTallyUi";

/** Ledger Mapping (owner, 30 Dec 2026): which Tally ledger each PACT party belongs to. The rules are in src/lib/pactTally/ledgerMap.ts. */
const PAGE = 50, ST: Record<string, [string, string]> = { matched: ["🟢", "Matched"], review: ["🟡", "Review Required"], unmatched: ["🔴", "Unmatched"] };
const at = (d: string) => new Date(d).toLocaleString("en-IN", { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) + " IST";
export default function LedgerMapping() {
  const [d, setD] = useState<Any>(null), [err, setErr] = useState(""), [msg, setMsg] = useState(""), [tab, setTab] = useState("all"), [find, setFind] = useState(""), [show, setShow] = useState(PAGE), [edit, setEdit] = useState(""), [val, setVal] = useState(""), [busy, setBusy] = useState(false);
  const load = useCallback(async () => { const x = await live("GET", "ledgers"); setD(x); return x; }, []);
  useEffect(() => { load().catch((e) => setErr(e.message)); }, [load]);
  const running = !!d?.open; useEffect(() => { const k = setInterval(() => { if (document.visibilityState === "visible") load().catch(() => undefined); }, running && !d?.down ? 3000 : 60000); return () => clearInterval(k); }, [load, running, d?.down]);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setErr(""); setMsg(""); try { await fn(); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  const sync = () => act(async () => {
    const before = d?.last?.at || "", r = await live("POST", "ledgers", {}); let x = await load(); const end = Date.now() + 90000;
    while (x.open && !x.down && !x.open.error && Date.now() < end) { await new Promise((k) => setTimeout(k, 2500)); x = await load(); }
    if (x.last?.at && x.last.at !== before && !x.open) setMsg(`Synchronised with ${x.company}. ${changes(x.last) || "No ledger was added, renamed or removed in Tally."}`); else if (!x.open?.error && x.open) setMsg(r.already ? "A synchronisation was already running. It goes on." : "The synchronisation is still running. This page shows it when it is ready.");
  });
  const save = (key: string, value: Any) => act(async () => { await live("POST", "setting", { key, value }); setEdit(""); await load(); setMsg(value.clear ? "The confirmed link was removed. The automatic rules decide again." : "Saved and confirmed."); });
  const list = useMemo(() => { const w = find.trim().toLowerCase(); return (d?.rows || []).filter((r: Any) => (tab === "all" || r.status === tab) && (!w || `${r.name} ${r.code} ${r.gstin} ${r.ledger} ${r.ledgerGstin}`.toLowerCase().includes(w))); }, [d, tab, find]);
  const c = d?.counts, can = !!d?.me?.canApprove;
  return <section className="p2t-card p2t-map" id="ledger-mapping"><div className="p2t-bar"><h2>Ledger Mapping</h2><span className="p2t-gap" /><button className="p2t-btn pri" disabled={busy || !d || (running && !d.down && !d.open.error)} onClick={sync}>{(busy && !edit) || (running && !d.down && !d.open?.error) ? "Syncing…" : "Sync from Tally"}</button></div>
    <p className="p2t-small">Which Tally ledger each PACT customer, vendor and outlet belongs to. Tally and PACT are only read. {d && <>Company: {d.company}.</>}</p>
    {d && <div className="p2t-facts"><div><span>Last successful sync</span><b>{d.last ? at(d.last.at) : "Never"}</b>{d.last && <small>{d.last.kind === "manual" ? "Manual" : "Automatic"}</small>}</div><div><span>Next scheduled sync</span><b>{at(d.next)}</b><small>Every day, also when this page is closed</small></div></div>}
    {d?.last && changes(d.last) && <p className="p2t-small">Last sync: {changes(d.last)}</p>}
    {d && (d.down || d.open?.error) && <p className="p2t-err" role="alert"><b>{d.down ? "Tally is not connected." : "The last try did not work."}</b> {d.down || d.open.error} The mappings below are kept.{d.open ? " The sync starts again by itself." : " The next sync waits until it is connected."}</p>}
    {err && <p className="p2t-err" role="alert">{err}</p>}{msg && <p className="p2t-ok" role="status">{msg}</p>}{!d && !err && <p className="p2t-empty">Loading…</p>}
    {d && <><div className="p2t-tiles five">{([["", "Total Ledgers", c.ledgers], ["all", "PACT Parties", c.parties], ["matched", "Matched", c.matched], ["review", "Review Required", c.review], ["unmatched", "Unmatched", c.unmatched]] as [string, string, number][]).map(([k, t, n]) => k ? <button key={t} className={`${k === "matched" ? "green" : k === "review" ? "amber" : k === "unmatched" ? "red" : ""}${tab === k ? " on" : ""}`} aria-pressed={tab === k} onClick={() => { setTab(k); setShow(PAGE); }}><b>{n}</b>{t}</button> : <div key={t} className="p2t-box1" title={`Customers, vendors and branches. Tally has ${c.all} ledgers in all.`}><b>{n}</b>{t}</div>)}</div>
      <div className="p2t-bar p2t-find"><label>Search<input type="search" value={find} placeholder="Party, code, ledger or GSTIN" onChange={(e) => { setFind(e.target.value); setShow(PAGE); }} /></label><span className="p2t-small">{list.length} shown</span></div>
      {!can && <p className="p2t-small">To edit a mapping, <a href="/tools-login?next=/pact-to-tally">sign in</a> as an approver.</p>}
      <datalist id="p2t-ledgers">{d.options.map((o: Any) => <option key={o.name} value={o.name}>{o.gstin}</option>)}</datalist>
      {!list.length ? <p className="p2t-empty">{d.rows.length ? "Nothing matches." : "No mapping yet. Press Sync from Tally."}</p> : <div className="p2t-scroll"><table><thead><tr><th>PACT Party Name</th><th>PACT GSTIN</th><th>Tally Ledger Name</th><th>Tally GSTIN</th><th>Mapping Status</th><th>Last Synced</th><th>Edit Mapping</th></tr></thead><tbody>{list.slice(0, show).map((r: Any) => <tr key={r.key}>
        <td><b>{r.name}</b><div className="p2t-small">{[r.code && "Code " + r.code, r.kinds.join(", ")].filter(Boolean).join(" · ")}</div></td><td className="nw">{r.gstin || "-"}</td>
        <td>{edit === r.key ? <input list="p2t-ledgers" autoFocus aria-label={"Tally ledger for " + r.name} value={val} placeholder="Type to search" onChange={(e) => setVal(e.target.value)} /> : r.ledger || "-"}</td><td className="nw">{r.ledgerGstin || "-"}</td>
        <td><span className={"p2t-st " + (r.status === "matched" ? "green" : r.status === "review" ? "amber" : "red")}>{ST[r.status][0]} {ST[r.status][1]}</span><div className="p2t-small">{r.reason || r.how}{r.reason && r.hint ? ` Maybe: ${r.hint}` : ""}</div></td><td className="nw">{when(r.at)}</td>
        <td className="nw">{edit === r.key ? <><button className="p2t-btn pri" disabled={busy || !d.options.some((o: Any) => o.name === val)} onClick={() => save(r.key, { tally: val })}>Save</button> {r.confirmed && <button className="p2t-btn" disabled={busy} onClick={() => save(r.key, { clear: true })}>Remove link</button>} <button className="p2t-btn" onClick={() => setEdit("")}>Cancel</button></> : <button className="p2t-btn" disabled={!can || busy} aria-label={"Edit mapping of " + r.name} onClick={() => { setEdit(r.key); setVal(r.ledger || r.hint || ""); setErr(""); setMsg(""); }}>Edit</button>}</td></tr>)}</tbody></table></div>}
      {list.length > show && <p><button className="p2t-btn" onClick={() => setShow(show + PAGE)}>Show more ({list.length - show} left)</button></p>}</>}
  </section>;
}
function changes(l: Any) { const s = (n: string[]) => n.slice(0, 3).join(", ") + (n.length > 3 ? ` and ${n.length - 3} more` : ""); return [l.added.length && `New in Tally: ${s(l.added)}.`, l.renamed.length && `Renamed: ${s(l.renamed.map((x: string[]) => `${x[0]} to ${x[1]}`))}.`, l.gone.length && `Not in Tally any more: ${s(l.gone)}.`, ...l.notes].filter(Boolean).join(" "); }
