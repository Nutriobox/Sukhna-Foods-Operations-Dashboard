"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import LedgerMapping from "./LedgerMapping";
import { ApprovalHistory, KIND_WORD, PactApprove } from "./PactApprove";
import { back, Box, Conn, day, Facts, History, live, MAP_ST, MapInfo, money, Pop, signInFor, today, quick, when, type Any, type Tone } from "./pactTallyUi";

/**
 * PACT to Tally (owner, 30 Dec 2026): two registers, nine columns; Ledger Match and Tally Push are icons that open their details (owner, 31 Dec: no Review column, posting note or settings button; checks, posting and the report go on unseen). Checking and posting run by themselves on the server and the
 * Windows connector (src/lib/pactTally/auto.ts), also when no browser is open; this page only shows the result.
 */
const PAGE = 100, REFRESH_MS = 15000, /** What the list was made from: PACT's newest message, the last automatic round and the last voucher that moved. */ face = (last: string | null, x: Any) => `${Date.parse(last || "") || 0}|${x.auto?.lastResult}|${x.mark}`, REGS: [string, string][] = [["sales", "Sales Invoice"], ["outward", "Stock Outward"]];
export const RED = "Pending for Tally", GREEN = "Tally Updated";
const Points = ({ l }: { l: string[] }) => <ul className="p2t-pl">{l.map((x) => <li key={x}>{x}</li>)}</ul>;

export default function PactToTally() {
  const [st, setSt] = useState<Any>(null), [reg, setReg] = useState("sales"), [from, setFrom] = useState(""), [to, setTo] = useState(""), [data, setData] = useState<Any>(null);
  const [tab, setTab] = useState<"all" | "red" | "green">("all"), [find, setFind] = useState(""), [show, setShow] = useState(PAGE), [busy, setBusy] = useState(""), [err, setErr] = useState(""), [msg, setMsg] = useState(""), [at, setAt] = useState(""), [hist, setHist] = useState(false), [map, setMap] = useState<{ sync: boolean; focus: string; choose?: boolean } | null>(null), [appr, setAppr] = useState<{ id: string; hist?: boolean } | null>(null);
  const run = useRef(0), seen = useRef({ key: "", at: 0 }), status = useCallback(async () => { const s = await live("GET", "status"); setSt(s); return s; }, []);
  const load = useCallback(async (f: string, t: string, r: string, mine: () => boolean = () => true) => { const d = await live("GET", `records?from=${f}&to=${t}&register=${r}`); if (!mine()) return; setData({ ...d, from: f, to: t, reg: r }); setAt(new Date().toISOString()); seen.current = { key: face(d.sentAt, d), at: Date.now() }; }, []);
  /** One action at a time; a newer one takes over. */
  const go = useCallback(async (name: string, fn: (mine: () => boolean) => Promise<void>) => { const id = ++run.current, mine = () => run.current === id; setBusy(name); setErr(""); setMsg(""); try { await fn(mine); } catch (e) { if (mine()) setErr((e as Error).message); } finally { if (mine()) setBusy(""); } }, []);
  const open = useCallback((f: string, t: string, r: string) => {
    setFrom(f); setTo(t); setReg(r); setShow(PAGE); window.history.replaceState(null, "", `?register=${r}&from=${f}&to=${t}`);
    go("load", async (mine) => { try { await load(f, t, r, mine); } catch (e) { if (mine()) setData(null); throw e; } });   // never the old counts under new dates
  }, [go, load]);
  useEffect(() => {   // coming back from View keeps the same list
    const q = new URLSearchParams(window.location.search), D = /^\d{4}-\d{2}-\d{2}$/, f = q.get("from") || "", t = q.get("to") || "", m = q.get("map"); const ap = q.get("approve"); if (m) setMap({ sync: false, focus: m }); if (ap?.startsWith("SOT-")) setAppr({ id: ap });   // back from the sign-in: the same party again
    status().catch(() => undefined); open(D.test(f) ? f : back(6), D.test(t) ? t : today(), q.get("register") === "outward" ? "outward" : "sales");
  }, [open, status]);
  useEffect(() => {   // the list stays current by itself
    if (!data || busy || hist || map || appr) return;
    let on = false; const k = setInterval(async () => {   // a light look every 15 seconds; the whole list only when something changed, or after five minutes
      if (on || document.visibilityState !== "visible") return; const id = run.current; on = true;
      try { const s = await status(), now = face(data.reg === "outward" ? s.pact?.lastOut : s.pact?.last, s); if (now === seen.current.key && Date.now() - seen.current.at < 5 * 60000) return; await load(data.from, data.to, data.reg, () => run.current === id); } catch { /* the next look tries again */ } finally { on = false; }
    }, REFRESH_MS);
    return () => clearInterval(k);
  }, [data, busy, hist, map, appr, load, status]);

  /** Ask the connector to read Tally again and wait for it (reads only). */
  const readTally = async (f: string, t: string, masters: boolean) => {
    const a = Date.now(); await live("POST", "refresh", { from: f, to: t, masters });
    let s: Any; while (Date.now() - a < 75000) { await new Promise((r) => setTimeout(r, 3000)); s = await status(); if (!s.reading && Date.parse(s.now) - Date.parse(s.vouchersAt || 0) < 120000) return; if (s.connector.status !== "connected") throw new Error(`${s.connector.message} ${s.connector.next || ""}`.trim()); if (!s.reading && Date.now() - a > 10000) break; }
    throw new Error(s?.readError || "Tally did not answer within 75 seconds. See that TallyPrime is open and no question is waiting on its screen, then try again.");
  };
  const test = () => go("test", async (mine) => {
    const s = await status(), bad = [["PACT", s.pact], ["Windows connector", s.connector], ["TallyPrime", s.tally]].filter(([, x]: Any) => x.status !== "connected").map(([t, x]: Any) => `${t}: ${x.message}${x.next ? " " + x.next : ""}`);
    if (bad.length) throw new Error("Connection test finished with a problem. " + bad.join(" | "));
    await readTally(from < back(6) ? back(6) : from, to, true); if (mine()) setMsg(`Connection test passed: PACT, connector and Tally (${s.tally.company?.name}) all answered.`);
  });
  const fetchPact = () => go("fetch", async (mine) => {
    await load(from, to, reg, mine); let j = (await live("POST", "pull", { register: reg })).job; const a = Date.now(), id = j?.id;
    while (j && !j.done && Date.now() - a < 150000 && mine()) { await new Promise((x) => setTimeout(x, 4000)); const k = (await live("GET", "pull?register=" + reg)).job; if (k?.id === id || k?.done) j = k; }
    if (!mine()) return; await load(from, to, reg, mine); await status();
    if (j?.status !== "done") throw new Error("PACT's own list could not be read again just now. What you see is from the last good reading. Press Fetch again in a minute.");
    if (mine()) setMsg("Read fresh from PACT.");
  });

  const editMap = (key: string, choose?: boolean) => { if (st && !st.me.signedIn) signInFor(key); else setMap({ sync: false, focus: key, choose }); };
  const closeMap = useCallback(() => { setMap(null); if (data) go("map", (mine) => load(data.from, data.to, data.reg, mine)); }, [data, go, load]);
  const approve = (id: string) => { if (st && !st.me.signedIn) { const q = new URLSearchParams(window.location.search); q.set("approve", id); window.location.href = "/tools-login?next=" + encodeURIComponent("/pact-to-tally?" + q); } else setAppr({ id }); };
  const closeAppr = useCallback((changed: boolean) => { setAppr(null); if (changed && data) go("map", (mine) => load(data.from, data.to, data.reg, mine)); }, [data, go, load]);
  const rows: Any[] = useMemo(() => data?.rows || [], [data]), green = rows.filter((r) => r.green).length, off = busy === "load" || busy === "fetch";
  const list = useMemo(() => { const w = find.trim().toLowerCase(); return rows.filter((r) => (tab === "all" || (tab === "green") === r.green) && (!w || `${r.id} ${r.party} ${r.gstin}`.toLowerCase().includes(w))); }, [rows, tab, find]);
  return (
    <main className="p2t">
      <a className="p2t-btn" href="/">&larr; Back to Dashboard</a>
      <header className="p2t-head"><div><h1>PACT to Tally</h1><p>PACT records are checked and posted to TallyPrime by themselves. Click an icon in the table to see the details.</p></div></header>

      <section className="p2t-card"><div className="p2t-bar"><h2>Connection</h2><span className="p2t-gap" />
        <button className="p2t-btn" onClick={() => setMap({ sync: true, focus: "" })}>Sync from Tally</button><button className="p2t-btn" onClick={() => setHist(true)}>Import history</button>
        <button className="p2t-btn pri" onClick={test} disabled={!!busy}>{busy === "test" ? "Testing…" : "Test connection"}</button></div>
        <div className="p2t-conn">
          <Conn t="PACT sales invoices" s={st?.pact.status} m={st && (st.pact.status === "connected" ? `Last invoice received ${when(st.pact.last)}` : st.pact.message)} />
          <Conn t="Windows connector" s={st?.connector.status} m={st && (st.connector.status === "connected" ? "On the Tally PC" : st.connector.message)} next={st?.connector.next} at={st?.connector.seenAt} />
          <Conn t="TallyPrime" s={st?.tally.status} m={st && (st.tally.company ? `Company: ${st.tally.company.name}` : st.tally.message)} at={st?.tally.checkedAt} />
        </div></section>

      <section className="p2t-card"><div className="p2t-bar">
        <label>From date<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>To date<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label>Invoice type<select value={reg} onChange={(e) => { setTab("all"); setFind(""); setData(null); open(from || back(6), to || today(), e.target.value); }}>{REGS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
        <button className="p2t-btn pri" onClick={fetchPact} disabled={!!busy || !from || !to}>{busy === "fetch" ? "Fetching…" : "Fetch from PACT"}</button></div>
        <div className="p2t-quick">{quick().map(([t, f]) => <button key={t} className="p2t-btn" disabled={off} aria-pressed={from === f && to === today()} onClick={() => open(f, today(), reg)}>{t}</button>)}{busy === "load" && data ? <span className="p2t-small" role="status">Reading from PACT…</span> : at && <span className="p2t-small">Updated {when(at)}. Refreshes itself.{data?.readAt && ` PACT's own list was read ${when(data.readAt)}.`}</span>}</div>
        {err && <p className="p2t-err" role="alert">{err}</p>}{msg && <p className="p2t-ok" role="status">{msg}</p>}
        {!data && !err && <p className="p2t-empty">Reading from PACT. A long period can take up to half a minute.</p>}
        {data && <>
          <div className="p2t-tiles three">{([["all", "Total Records", rows.length], ["red", RED, rows.length - green], ["green", GREEN, green]] as ["all" | "red" | "green", string, number][]).map(([k, t, v]) => <button key={k} className={`${k}${tab === k ? " on" : ""}`} aria-pressed={tab === k} onClick={() => { setTab(k); setShow(PAGE); }}><b>{v.toLocaleString("en-IN")}</b>{t}</button>)}</div>
          {rows.length > 10 && <div className="p2t-bar p2t-find"><label>Search<input type="search" value={find} placeholder="Number, party or GSTIN" onChange={(e) => { setFind(e.target.value); setShow(PAGE); }} /></label><span className="p2t-small">{list.length.toLocaleString("en-IN")} shown</span></div>}
          {!list.length ? <p className="p2t-empty">{rows.length ? "Nothing matches." : `PACT has nothing dated ${day(data.from)} to ${day(data.to)}. Try a longer period.`}</p> :
          <div className="p2t-scroll"><table className="p2t-main"><thead><tr><th>Invoice Number</th><th>Invoice Type</th><th>Invoice Date</th><th>Party Name</th><th>Party GSTIN</th><th className="r">Total Amount</th><th>Ledger Match</th><th>Tally Push</th><th>View</th></tr></thead>
            <tbody>{list.slice(0, show).map((r) => <tr key={r.id}><td className="nw"><b>{r.id}</b></td><td className="nw">{r.type}</td><td className="nw">{day(r.date)}</td><td className="p2t-pn" title={r.party}>{r.party || "-"}</td><td className="nw">{r.gstin || "-"}</td><td className="r nw">{r.total === null ? "Not sent by PACT" : money(r.total)}</td><td><LedgerCell r={r} m={data.ledgers?.[r.led]} locked={data.ledgers === null} onEdit={editMap} /></td><td><PushCell r={r} company={st?.tally?.company?.name} onApprove={approve} onHistory={(id) => setAppr({ id, hist: true })} /></td><td><a className="p2t-btn sm" href={`/pact-to-tally/view?id=${encodeURIComponent(r.id)}&back=${encodeURIComponent(`?register=${data.reg}&from=${data.from}&to=${data.to}`)}`} aria-label={`View ${r.id}`}>View</a></td></tr>)}</tbody></table></div>}
          {list.length > show && <p><button className="p2t-btn" onClick={() => setShow(show + PAGE)}>Show {Math.min(PAGE, list.length - show)} more of {(list.length - show).toLocaleString("en-IN")}</button></p>}
        </>}
      </section>
      {map && <Box wide="x" title="Ledger Mapping" onClose={closeMap}><LedgerMapping autoSync={map.sync} focus={map.focus} choose={map.choose} /></Box>}
      {appr && (appr.hist ? <ApprovalHistory id={appr.id} onClose={() => setAppr(null)} /> : <PactApprove key={appr.id} id={appr.id} onClose={closeAppr} />)}
      {hist && <History id="" api={live} onClose={() => setHist(false)} />}
    </main>
  );
}

function LedgerCell({ r, m, locked, onEdit }: { r: Any; m?: Any; locked: boolean; onEdit: (key: string, choose?: boolean) => void }) {
  const [tone, label] = locked ? ["warn", "Sign in to see it"] as [Tone, string] : MAP_ST[m?.status || "unmatched"];
  return <Pop tone={tone} label={label} title={`Ledger Match of ${r.id}`}>{m ? <MapInfo m={m} onEdit={(c) => onEdit(m.key, c)} /> : <p className="p2t-why2">{locked ? "The ledgers of this Tally company are shown only after you sign in." : `"${r.party}" is not in the Ledger Mapping yet. Press Sync from Tally.`}</p>}</Pop>;
}
function PushCell({ r, company, onApprove, onHistory }: { r: Any; company?: string; onApprove: (id: string) => void; onHistory: (id: string) => void }) {
  // Every open point: why it is not posted, then what the checks found (each reason once).
  const p = r.push, first = (p.why as string[]).filter((x) => x !== p.error), why = r.green ? [] : [...first, ...((r.review?.issues || []) as string[]).filter((x) => x !== p.error && !first.some((y) => x.includes(y)))];
  const m = r.manual, kind = r.green ? KIND_WORD[m?.kind || p.kind] || "" : "";
  return <><Pop tone={r.green ? "ok" : "clock"} label={r.green ? (kind ? `${GREEN}, ${kind}` : GREEN) : RED} title={`Tally Push of ${r.id}`}>
    <Facts rows={[["Current status", { updated: "In Tally, read back and correct", sending: "On its way to Tally", problem: "The last try needs attention", pending: "Not posted" }[p.state as string]], ["Posted on", p.at ? when(p.at) : r.green ? "Entered in Tally by hand" : "Not posted yet"], ["Tally voucher", p.voucher], ...(r.green ? [["Voucher kind", kind ? ((m?.kind || p.kind) === "optional" ? "Optional: not in the accounts until it is made Regular in Tally" : kind) : "Regular voucher"] as [string, string]] : []), ...(m?.by ? [["Approved by", `${m.by}, ${when(m.at)}`], ["Reason", m.reason]] as [string, string][] : []), ...(r.green ? [["Company", company] as [string, string]] : [])]} />
    {p.error && <p className="p2t-err"><b>Message:</b> {p.error}</p>}{!!why.length && <><b className="p2t-small">Why it is pending</b><Points l={[...new Set(why)]} /></>}{!!p.verify?.length && <><b className="p2t-small">To be verified by Accounts</b><Points l={p.verify} /></>}{m && <button className="p2t-btn sm" onClick={() => onHistory(r.id)}>Approval history</button>}</Pop>
    {kind && <span className="p2t-kind">{(m?.kind || p.kind) === "optional" ? "Optional" : "Regular"}</span>}{!r.green && r.type === "Stock Outward" && p.state !== "sending" && <button className="p2t-ea" aria-label={`Edit & Approve ${r.id}`} onClick={() => onApprove(r.id)}>Edit &amp; Approve</button>}</>;
}
