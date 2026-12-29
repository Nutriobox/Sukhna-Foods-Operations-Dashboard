"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KINDS } from "@/lib/pactTally/imports";
import { REGISTERS } from "@/lib/pactTally/registers";
import PactCompare from "./PactCompare";
import "./pact-to-tally.css";

/** PACT to Tally: Sales invoices. Everything shown comes from /api/pact-tally/*; the checks and the permissions are on the server. */
type Any = any;
const money = (n: number) => "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: string) => (d ? new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "-");
const when = (d?: string | null) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "never");
const compareApi = (m: "GET" | "POST", p: string, b?: Any) => live(m, p, b);
const PAGE = 100, REFRESH_MS = 5 * 60000;
const today = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
/** `n` whole months back from today, in India. */
const back = (n: number) => { const d = new Date(today() + "T00:00:00Z"), k = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - n); d.setUTCDate(Math.min(k, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); return d.toISOString().slice(0, 10); };
const CONN: Record<string, string> = { connected: "Connected", offline: "Offline", not_configured: "Not configured" };
const LABEL: Record<string, string> = { ready: "Ready", review: "Needs review", in_tally: "Posted / in Tally", approved: "Approved", failed: "Failed", sending: "Sending", unclear: "Check in Tally", past: "View only", view: "View only", gone: "Not in PACT now" };
const GROUPS: [string, string[]][] = [["Invoices", ["all", "sales", "purchase", "sales_return", "purchase_return", "credit_note", "debit_note"]], ["Stock registers (not invoices)", ["inward", "outward"]]];
/** Vouchers already in Tally, read through the connector. Tally vouchers can be dated later than today, so the period runs to the end of the month. */
const TDL = "tdl", lastDay = (r: string) => { if (r !== TDL) return today(); const d = new Date(today() + "T00:00:00Z"); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); };
/** Types PACT has no source for at all. */
const NONE = ["purchase", "sales_return", "credit_note", "debit_note"], SELL = ["all", "sales"], WATCH_MS = 60000;

async function live(method: "GET" | "POST", path: string, body?: Any) {
  // Every request ends: without a limit one lost answer would leave the page on "Testing..." for ever.
  const r = await fetch("/api/pact-tally/" + path, { method, cache: "no-store", signal: AbortSignal.timeout(/^(invoices|compare|invoice\?)/.test(path) ? 60000 : 30000), headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined })
    .catch((e) => { throw new Error(e?.name === "TimeoutError" ? "The dashboard server did not answer in time. Try again." : "The dashboard server could not be reached. Check the internet connection."); });
  if (r.status === 401) { window.location.href = "/tools-login?next=/pact-to-tally"; throw new Error("Sign in to use this tool."); }
  const j = await r.json().catch(() => ({})); if (!r.ok || j.ok === false) throw new Error(j.error || "The server did not answer correctly."); return j;
}

async function readImports(f: string, t: string): Promise<Any> {
  const { id } = await live("POST", "imports", { from: f, to: t }), a = Date.now();
  while (Date.now() - a < 90000) { await new Promise((x) => setTimeout(x, 2000)); const d = await live("GET", "imports?id=" + id); if (d.done) return d; }
  throw new Error("Tally did not answer within 90 seconds. See that TallyPrime is open and no question is waiting on its screen, then try again.");
}
/** Allsure PACT Import = PACT's sales invoices (the Sales section's own rows, checks and approval) next to the vouchers that are in Tally. `light` leaves the vouchers as they were read. */
async function read(f: string, t: string, r: string, light = false): Promise<Any> {
  if (r !== TDL) return live("GET", `invoices?from=${f}&to=${t}&register=${r}`);
  const [d, v] = await Promise.all([live("GET", `invoices?from=${f}&to=${t}&register=sales`), light ? null : readImports(f, t).catch((e) => ({ error: (e as Error).message }) as Any)]);
  const first = (x: Any) => ["failed", "unclear", "approved", "sending", "ready", "review", "in_tally"].indexOf(x.status), old = d.rows.filter((x: Any) => x.status === "past").length;
  return { ...d, register: TDL, older: old, rows: d.rows.filter((x: Any) => x.status !== "past").sort((x: Any, y: Any) => first(x) - first(y)), ...(v ? { imports: v.rows || null, importsAt: v.at || null, importsError: v.error || "", company: v.company } : {}) };
}

export default function PactToTally() {
  const api = useRef<typeof live>(live);
  const [st, setSt] = useState<Any>(null), [from, setFrom] = useState(""), [to, setTo] = useState(""), [data, setData] = useState<Any>(null);
  const [sel, setSel] = useState<Set<string>>(new Set()), [tab, setTab] = useState("all"), [busy, setBusy] = useState(""), [err, setErr] = useState(""), [msg, setMsg] = useState("");
  const [open, setOpen] = useState<string[] | null>(null), [setup, setSetup] = useState(false), [hist, setHist] = useState<string | null>(null), [ask, setAsk] = useState<{ list: Any[]; retry: boolean } | null>(null);

  const [reg, setReg] = useState("all"), [find, setFind] = useState(""), [who, setWho] = useState(""), [show, setShow] = useState(PAGE), [at, setAt] = useState("");
  const status = useCallback(async () => { const s = await api.current("GET", "status"); setSt(s); return s; }, []);
  const load = useCallback(async (f: string, t: string, r: string = reg, keep = false, light = false) => { const d = await read(f, t, r, light); setData((o: Any) => ({ ...(light && o?.register === r ? o : {}), ...d, from: f, to: t })); setAt(new Date().toISOString()); if (!keep) setSel(new Set()); }, [reg]);
  const run = useRef(0);
  /** One action at a time on screen. A newer action takes over: `mine()` tells an older one that it may not touch the page any more. */
  const go = useCallback(async (name: string, fn: (mine: () => boolean) => Promise<void>) => { const id = ++run.current, mine = () => run.current === id; setBusy(name); setErr(""); setMsg(""); try { await fn(mine); } catch (e) { if (mine()) setErr((e as Error).message); } finally { if (mine()) setBusy(""); } }, []);
  /** Show a period at once (reads PACT's data only; Tally is read by the Fetch button). */
  const period = useCallback((f: string, t: string, r: string) => { setFrom(f); setTo(t); setShow(PAGE); go("fetch", async (mine) => { const d = await read(f, t, r); if (!mine()) return; setData({ ...d, from: f, to: t }); setAt(new Date().toISOString()); setSel(new Set()); }); }, [go]);
  const [pulling, setPulling] = useState(false);
  /** PACT's register opens with the last six months. */
  const pickReg = useCallback((r: string) => { setReg(r); setData(null); setFind(""); setWho(""); setTab("all"); period(back(6), lastDay(r), r); }, [period]);
  useEffect(() => {
    setFrom(back(6)); setTo(today()); const tdl = new URLSearchParams(window.location.search).get("type") === "import"; if (tdl) { setReg(TDL); setTo(lastDay(TDL)); }
    go("status", async () => { await status(); if (tdl) startTdl.current = true; else pickReg("all"); });
  }, [go, status, pickReg]);

  /** Ask the connector to read Tally again and wait for it (reads only). */
  const readTally = async (f: string, t: string, masters: boolean) => {
    const a = Date.now(); await api.current("POST", "refresh", { from: f, to: t, masters });
    let s: Any; while (Date.now() - a < 75000) { await new Promise((r) => setTimeout(r, 3000)); s = await status(); if (!s.reading && Date.parse(s.now) - Date.parse(s.vouchersAt || 0) < 120000) return s; if (s.connector.status !== "connected") throw new Error(`${s.connector.message} ${s.connector.next || ""}`.trim()); if (!s.reading && Date.now() - a > 10000) break; }
    throw new Error(s?.readError || "Tally did not answer within 75 seconds. See that TallyPrime is open and no question is waiting on its screen, then try again.");
  };
  const test = () => go("test", async (mine) => {
    const s = await status(), bad = [["PACT", s.pact], ["Windows connector", s.connector], ["TallyPrime", s.tally]].filter(([, x]: Any) => x.status !== "connected").map(([t, x]: Any) => `${t}: ${x.message}${x.next ? " " + x.next : ""}`);
    if (bad.length) throw new Error("Connection test finished with a problem. " + bad.join(" | "));
    await readTally(from, to, true); if (!mine()) return;
    if (data) await load(data.from, data.to);
    if (mine()) setMsg(`Connection test passed: PACT, connector and Tally (${s.tally.company?.name}) all answered.` + (data ? "" : " This does not load invoices. Press Fetch from PACT for that."));
  });
  /** PACT has no live API for sales and stock outward, so its reader is asked for a fresh list. Ends by itself; '' = fresh. */
  const pullList = async (r: string, mine: () => boolean): Promise<string> => {
    if (![...SELL, TDL, "outward"].includes(r)) return "";
    const late = "PACT's own list could not be read again just now, so the time shown below is from the last good reading. Press Fetch again in a minute.";
    setPulling(true);
    try {
      let j = (await api.current("POST", "pull", { register: r === TDL ? "sales" : r })).job; const a = Date.now(), id = j?.id;
      while (j && !j.done && Date.now() - a < 150000 && mine()) { await new Promise((x) => setTimeout(x, 4000)); const k = (await api.current("GET", "pull?register=" + (r === TDL ? "sales" : r))).job; if (k?.id === id || k?.done) j = k; }
      return j?.status === "done" ? "" : late;
    } catch { return late; } finally { setPulling(false); }
  };
  const fetchPact = (f = from, t = to, r = reg) => go("fetch", async (mine) => {
    const list = pullList(r, mine), light = r === TDL;   // asked first, so that it runs while the page is read
    await load(f, t, r); const s = await status(); if (!mine()) return;
    let tally = "";
    if (SELL.includes(r) || r === TDL) {
      if (s.connector.status !== "connected" || s.tally.status !== "connected") tally = "The invoices are from PACT, but Tally could not be checked: " + (s.connector.status !== "connected" ? `${s.connector.message} ${s.connector.next || ""}` : s.tally.message).trim();
      else { setBusy("check"); await readTally(f, t, !s.masters && !s.locked).catch((e) => { tally = (e as Error).message; }); if (mine()) await load(f, t, r, light, light); }
    }
    if (!mine()) return; setBusy("list"); const old = await list; if (!mine()) return;
    if ([...SELL, TDL, "outward"].includes(r)) { await load(f, t, r, true, light); await status(); }
    if (mine() && (tally || old)) throw new Error([tally, old].filter(Boolean).join(" "));
  });
  /** This section always opens with everything read fresh: PACT, its posted list, and Tally. */
  const pickTdl = () => { setReg(TDL); setData(null); setFind(""); setWho(""); setTab("all"); setShow(10); setFrom(back(6)); setTo(lastDay(TDL)); fetchPact(back(6), lastDay(TDL), TDL); };
  const startTdl = useRef(false);
  useEffect(() => { if (startTdl.current && !busy) { startTdl.current = false; pickTdl(); } });   // back from the sign-in page
  // Six months stay current by themselves: a quiet reading every five minutes while nobody is working on the page.
  const idle = !NONE.includes(reg) && !!data && !busy && !sel.size && !open && !setup && hist === null && !ask;
  useEffect(() => {
    if (!idle) return;
    const k = setInterval(() => { if (document.visibilityState === "visible") { load(data.from, data.to, reg, true, reg === TDL).catch(() => undefined); status().catch(() => undefined); } }, REFRESH_MS);
    return () => clearInterval(k);
  }, [idle, data, reg, load, status]);
  // Between those readings: when PACT sends another sales invoice, it is loaded within a minute.
  const seen = useRef<string | null>(null);
  useEffect(() => { seen.current = data ? (data.sources || []).find((x: Any) => x.how === "feed")?.at || null : null; }, [data]);
  useEffect(() => {
    if (!idle || ![...SELL, TDL].includes(reg)) return;
    const k = setInterval(() => { if (document.visibilityState === "visible") status().then((s) => { if (s.pact.last && s.pact.last !== seen.current) return load(data.from, data.to, reg, true, reg === TDL); }).catch(() => undefined); }, WATCH_MS);
    return () => clearInterval(k);
  }, [idle, data, reg, load, status]);
  const again = async () => { await status(); if (data) await load(data.from, data.to, reg, false, reg === TDL); };

  const stock = ["inward", "outward"].includes(reg), noun = stock ? "vouchers" : "invoices", sell = SELL.includes(reg) || reg === TDL;
  const rows: Any[] = data?.rows || [], n = (s: string) => rows.filter((r) => r.status === s).length;
  const others = rows.length - n("ready") - n("in_tally") - n("past") - n("view") - n("gone") - n("approved"), parties = useMemo(() => [...new Set((data?.rows || []).map((r: Any) => r.party.name || "-"))].sort() as string[], [data]);
  const list = useMemo(() => { const w = find.trim().toLowerCase(); return rows.filter((r) => (tab === "all" || (tab === "check" ? r.status === "view" && !!r.mapping && (!r.mapping.party || r.mapping.items < r.mapping.of) : tab === "review" ? !["ready", "approved", "in_tally", "past", "view", "gone"].includes(r.status) : r.status === tab)) && (!who || (r.party.name || "-") === who) && (!w || (r.id + " " + r.party.name + " " + (r.party.code || "") + " " + (r.party.gstin || "") + " " + (r.billNo || "") + " " + r.items.map((x: Any) => x.name).join(" ") + " " + (r.more || "")).toLowerCase().includes(w))); }, [rows, tab, find, who]);
  const unsure = (r: Any) => r.status === "view" && !!r.mapping && (!r.mapping.party || r.mapping.items < r.mapping.of);
  const shownRows = list.slice(0, show);
  const picked = rows.filter((r) => sel.has(r.id)), pickable = (r: Any) => ["ready", "approved"].includes(r.status), ready = shownRows.filter(pickable), toApprove = picked.filter((r) => r.status === "ready"), toPost = picked.filter((r) => r.status === "approved"), failed = rows.filter((r) => r.status === "failed");
  const company = st?.tally?.company?.name, can = !!st?.me.canApprove;
  /** One after the other. Each one is checked again on the server, and a repeat can never make a second voucher. */
  const postAll = (list0: Any[], retry: boolean) => { setAsk(null); return go("post", async () => {
    const bad: string[] = []; let sent = 0, last: Any[] = [];
    for (const r of list0) { try { let job = r.job?.id; if (retry) { const a = await api.current("POST", "approve", { items: [{ id: r.id, fingerprint: r.fingerprint }] }); if (!a.results[0].ok) throw new Error(a.results[0].message); job = a.results[0].job || job; } await api.current("POST", "submit", { job, company }); sent++; } catch (e) { bad.push(`${r.id}: ${(e as Error).message}`); } }
    for (let i = 0; i < 40 && sent; i++) { const d = await read(data.from, data.to, reg, true); last = d.rows; setData((o: Any) => ({ ...(reg === TDL ? o : {}), ...d, from: data.from, to: data.to })); if (!d.rows.some((x: Any) => x.status === "sending")) break; await new Promise((r) => setTimeout(r, 3000)); }
    const done = last.filter((x) => x.status === "in_tally" && list0.some((r) => r.id === x.id)); setSel(new Set());
    if (sent && reg === TDL) await load(data.from, data.to, reg).catch(() => undefined);   // the vouchers are read from Tally again
    if (sent) setMsg(done.length === sent ? `Posted in ${company} and read back from Tally: ${done.map((x) => `${x.id} = voucher ${x.tally?.number || x.job?.voucherNo || "-"}`).join(", ")}.` : `${sent} sent to ${company}, ${done.length} read back from Tally so far. Only those show as Posted.`); if (bad.length) throw new Error("Not sent: " + bad.join(" | "));
  }); };
  const toggle = (id: string) => setSel((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });

  const actions = <>
          {sell && <div className="p2t-foot">{reg === TDL && <label className="p2t-chk"><input type="checkbox" disabled={!ready.length} checked={!!ready.length && ready.every((r) => sel.has(r.id))} onChange={(e) => setSel(e.target.checked ? new Set(ready.map((r) => r.id)) : new Set())} />Select all eligible ({ready.length})</label>}<span><b>{picked.length}</b> selected · <b>{money(picked.reduce((s, r) => s + r.total, 0))}</b></span><span className="p2t-gap" />{!!failed.length && <button className="p2t-btn" disabled={!can || !!busy || !!st?.writeStop} onClick={() => setAsk({ list: failed, retry: true })}>Retry failed entries ({failed.length})</button>}<button className="p2t-btn" disabled={!toApprove.length || !can || (!!busy && busy !== "list")} title={can ? "" : "Approving needs an admin"} onClick={() => setOpen(toApprove.map((r) => r.id))}>Verify &amp; approve{toApprove.length ? ` (${toApprove.length})` : ""}</button><button className="p2t-btn pri" disabled={!toPost.length || !can || (!!busy && busy !== "list") || !!st?.writeStop} title={st?.writeStop || ""} onClick={() => setAsk({ list: toPost, retry: false })}>{busy === "post" ? "Posting…" : `Post to Tally${toPost.length ? ` (${toPost.length})` : ""}`}</button></div>}
          {st && !st.me.canApprove && <p className="p2t-small">{st.me.signedIn ? `Signed in as ${st.me.email}. You can view; approving needs an admin.` : <>Anyone can view. To link, approve or post, an approver must <a href={"/tools-login?next=" + encodeURIComponent("/pact-to-tally" + (reg === TDL ? "?type=import" : ""))}>sign in</a>.</>}</p>}
  </>;

  return (
    <main className="p2t">
      <a className="p2t-btn" href="/">&larr; Back to Dashboard</a>
      <header className="p2t-head"><div><h1>PACT to Tally</h1><p>Invoices from PACT: check them, approve them, then transfer them to TallyPrime.</p></div></header>
      {st && <div className="p2t-note"><b>{st.writeStop ? "Checking only." : st.writeMode === "live" ? "Posting is on." : "Posting is on for the TEST company."}</b> {st.writeStop || `Only approved invoices, only into ${st.tally.company?.name}.`}</div>}

      <section className="p2t-card"><div className="p2t-bar"><h2>Connection</h2><span className="p2t-gap" />
        <button className="p2t-btn" onClick={() => setSetup(true)} disabled={!st}>Ledgers and choices</button><button className="p2t-btn" onClick={() => setHist("")}>Import history</button>
        <button className="p2t-btn pri" onClick={test} disabled={!!busy}>{busy === "test" ? "Testing…" : "Test connection"}</button></div>
        <div className="p2t-conn">
          <Conn t="PACT sales invoices" s={st?.pact.status} m={st && (st.pact.status === "connected" ? `Last invoice received ${when(st.pact.last)}` : st.pact.message)} />
          <Conn t="Windows connector" s={st?.connector.status} m={st && (st.connector.status === "connected" ? "On the Tally PC" : st.connector.message)} next={st?.connector.next} at={st?.connector.seenAt} />
          <Conn t="TallyPrime" s={st?.tally.status} m={st && (st.tally.company ? `Company: ${st.tally.company.name}` : st.tally.message)} at={st?.tally.checkedAt} />
        </div></section>

      <section className="p2t-card"><div className="p2t-bar">
        <label>From date<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>To date<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label>Invoice type<select value={reg} disabled={!!busy && busy !== "list"} onChange={(e) => (e.target.value === TDL ? pickTdl() : pickReg(e.target.value))}>{GROUPS.map(([g, l]) => <optgroup key={g} label={g}>{l.map((k) => <option key={k} value={k}>{(REGISTERS as Any)[k].label}{NONE.includes(k) ? " (not sent by PACT)" : ""}</option>)}</optgroup>)}<optgroup label="Testing"><option value={TDL}>Allsure PACT Import</option></optgroup></select></label>
        <button className="p2t-btn pri" onClick={() => fetchPact()} disabled={["fetch", "check", "list", "post"].includes(busy) || !from || !to}>{busy === "fetch" ? "Fetching…" : busy === "check" ? "Checking Tally…" : busy === "list" ? "Reading PACT's list…" : "Fetch from PACT"}</button></div>
        <div className="p2t-quick">{([["Today", today()], ["Last month", back(1)], ["Last 3 months", back(3)], ["Last 6 months", back(6)]] as [string, string][]).map(([t, f]) => <button key={t} className="p2t-btn" disabled={["fetch", "check", "list", "post"].includes(busy)} aria-pressed={data?.from === f && data?.to === lastDay(reg)} onClick={() => { if (reg === TDL) { setFrom(f); setTo(lastDay(reg)); setShow(10); fetchPact(f, lastDay(reg), reg); } else period(f, lastDay(reg), reg); }}>{t}</button>)}{at && <span className="p2t-small">Page updated {when(at)}. {reg === TDL ? "The invoices refresh every 5 minutes; the vouchers in Tally with the Fetch button." : "Refreshes itself every 5 minutes."}</span>}</div>
        {reg === TDL && <p className="p2t-small"><b>Allsure PACT Import.</b> 1. Check and approve real PACT invoices. 2. Post the approved ones to {company || "Tally"}. 3. See the vouchers that are in Tally. The checks, the approval and the duplicate protection are the same as in Sales Invoices.</p>}
        {!!data?.sources?.length && <ul className="p2t-src">{data.sources.map((x: Any, k: number) => <li key={k} className={x.warn ? "warn" : ""}>{x.how === "live" && <b>Live. </b>}{x.text}{x.at && <b> {x.how === "list" ? "Last read" : x.how === "live" ? "Read" : "Received"} {when(x.at)}.</b>}{x.how === "list" && pulling && <i> Reading it again now…</i>}</li>)}</ul>}
        {stock && <p className="p2t-small"><b>Stock movements, not invoices.</b> They are shown for checking only and can never be approved or posted to Tally from here.</p>}
        {err && <p className="p2t-err" role="alert">{err}</p>}{msg && <p className="p2t-ok" role="status">{msg}</p>}
        {!data && !err && <p className="p2t-empty">{busy === "fetch" ? reg === TDL ? "Reading the invoices from PACT and the vouchers from TallyPrime. This takes about 15 seconds." : "Reading from PACT. Six months can take up to half a minute." : "Nothing is loaded yet. " + ("Choose the dates and press Fetch from PACT. The dates are invoice dates, not the day PACT sent them.")}</p>}
        {data && <>
          {reg === TDL && <h3>PACT invoices to check, approve and post</h3>}
          <div className="p2t-tiles">{([["all", reg === TDL ? "Real PACT invoices" : `Total ${noun}`, rows.length], ...(sell ? [["ready", "Ready", n("ready")], ["review", "Needs review", others], ...(n("approved") ? [["approved", "Approved, not posted", n("approved")]] : []), ["in_tally", "Already in Tally", n("in_tally")]] : []), ...(n("view") ? [["view", reg === "all" ? "Other types, view only" : "View only", n("view")]] : []), ...(!sell && rows.some(unsure) ? [["check", "Match to check", rows.filter(unsure).length]] : []), ...(n("gone") ? [["gone", "Not in PACT now", n("gone")]] : []), ...(n("past") ? [["past", "Older, view only", n("past")]] : [])] as [string, string, number][]).map(([k, t, v]) => <button key={k} className={tab === k ? "on" : ""} aria-pressed={tab === k} onClick={() => { setTab(k); setShow(PAGE); }}><b>{v.toLocaleString("en-IN")}</b>{t}</button>)}</div>
          {data.reconcile && <Reconcile r={data.reconcile} />}
          {!!n("past") && <p className="p2t-small"><b>Older, view only:</b> PACT started sending prices and GST on 27 Oct 2026. Older invoices show the party, products and quantity from PACT&apos;s posted list. They cannot be approved or posted.</p>}
          {!!data.older && <p className="p2t-small">{data.older.toLocaleString("en-IN")} older invoices (before 27 Oct 2026) are not listed here: PACT sent no price or GST for them, so they can never be posted. They are under Sales Invoices.</p>}
          {rows.length > 10 && <div className="p2t-bar p2t-find"><label>Search<input type="search" value={find} placeholder="Number, party, GSTIN or item" onChange={(e) => { setFind(e.target.value); setShow(PAGE); }} /></label><label>Party<select value={who} onChange={(e) => { setWho(e.target.value); setShow(PAGE); }}><option value="">All parties</option>{parties.map((x) => <option key={x}>{x}</option>)}</select></label><span className="p2t-small">{list.length.toLocaleString("en-IN")} {noun}</span></div>}
          {reg === TDL && actions}
          {!rows.length ? <p className="p2t-empty">{reg === "all" || reg === TDL ? "PACT has sent no invoice" : NONE.includes(reg) ? `There are no ${(REGISTERS as Any)[reg].label.toLowerCase()} to show, because PACT has not sent any` : `PACT has no ${(REGISTERS as Any)[reg].label.toLowerCase()}`} dated {day(data.from)}{data.to !== data.from ? ` to ${day(data.to)}` : ""}. Try a longer period.</p> :
          <div className="p2t-scroll"><table><thead><tr><th><input type="checkbox" aria-label="Select all ready invoices" disabled={!ready.length} checked={!!ready.length && ready.every((r) => sel.has(r.id))} onChange={(e) => setSel(e.target.checked ? new Set(ready.map((r) => r.id)) : new Set())} /></th><th>{stock ? "Voucher" : "Invoice"}</th><th>Type</th><th>Date</th><th>Party</th><th>Items and quantity</th><th className="r">Total</th><th>Mapping</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>{shownRows.map((r) => ["view", "gone"].includes(r.status) ? <tr key={r.id}><td /><td className="nw"><b>{r.id}</b>{r.billNo && <div className="p2t-small">Bill {r.billNo}</div>}</td><td className="nw">{r.type}</td><td className="nw">{day(r.date)}</td><td>{r.party.name || "-"}{(r.party.code || r.party.gstin) && <div className="p2t-small">{[r.party.code, r.party.gstin].filter(Boolean).join(" · ")}</div>}</td><td className="p2t-items">{r.items.map((x: Any, k: number) => <div key={k}>{x.name}: <b>{x.qty.toLocaleString("en-IN")} {x.unit}</b></div>)}{(r.cut || r.lines > r.items.length) && <button className="lnk" onClick={() => setOpen([r.id])}>{r.cut ? "and more" : `and ${r.lines - r.items.length} more`}</button>}</td><td className="r nw">{r.total === null ? (r.bare ? "not sent" : "in View") : money(r.total)}</td><td className="nw">{r.mapping ? <><span className={r.mapping.party ? "p2t-ok" : "p2t-err"}>Party {r.mapping.party ? "matched" : "to check"}</span><br /><span className={r.mapping.items === r.mapping.of ? "p2t-ok" : "p2t-err"}>Items {r.mapping.items} of {r.mapping.of}</span></> : "-"}</td><td><span className={"p2t-st " + (r.status === "gone" ? "failed" : "past")}>{LABEL[r.status]}</span>{r.note && <div className="p2t-why">{r.note}</div>}</td><td>{!r.bare && <button className="lnk" onClick={() => setOpen([r.id])}>View</button>}</td></tr> : r.status === "past" ? <tr key={r.id}><td /><td className="nw"><b>{r.id}</b>{r.billNo && <div className="p2t-small">Bill {r.billNo}</div>}</td><td className="nw">{r.type}</td><td className="nw">{day(r.date)}</td><td>{r.party.name || "-"}{(r.party.code || r.party.gstin) && <div className="p2t-small">{[r.party.code, r.party.gstin].filter(Boolean).join(" · ")}</div>}</td><td className="p2t-items">{r.items.map((x: Any, k: number) => <div key={k}>{x.name}: <b>{x.lines.toLocaleString("en-IN")} line{x.lines === 1 ? "" : "s"}</b></div>)}{r.lines > r.items.length && <button className="lnk" onClick={() => setOpen([r.id])}>and {r.lines - r.items.length} more</button>}</td><td className="r">not sent</td><td>-</td><td><span className="p2t-st past">{LABEL.past}</span></td><td><button className="lnk" onClick={() => setOpen([r.id])}>View</button></td></tr> : <tr key={r.id}><td><input type="checkbox" aria-label={"Select " + r.id} disabled={!pickable(r)} checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>
              <td className="nw"><b>{r.id}</b>{r.billNo && <div className="p2t-small">Bill {r.billNo}</div>}</td><td className="nw">{r.type}</td><td className="nw">{day(r.date)}</td><td>{r.party.name || "-"}{(r.party.code || r.party.gstin) && <div className="p2t-small">{[r.party.code, r.party.gstin].filter(Boolean).join(" · ")}</div>}</td><td className="p2t-items">{r.items.map((x: Any, k: number) => <div key={k}>{x.name}: <b>{x.qty.toLocaleString("en-IN")} {x.unit}</b></div>)}{r.lines > r.items.length && <button className="lnk" onClick={() => setOpen([r.id])}>and {r.lines - r.items.length} more</button>}</td><td className="r nw">{money(r.total)}</td><td className="nw"><span className={r.mapping.party ? "p2t-ok" : "p2t-err"}>Party {r.mapping.party ? "linked" : "not linked"}</span><br /><span className={r.mapping.items === r.mapping.of ? "p2t-ok" : "p2t-err"}>Items {r.mapping.items} of {r.mapping.of}</span></td>
              <td><span className={"p2t-st " + r.status}>{LABEL[r.status]}</span>{r.note && <div className="p2t-why">{r.note}</div>}{r.status === "in_tally" && (r.tally || r.job) && <div className="p2t-why ok">Voucher {r.tally?.number || r.job?.voucherNo || "-"}{r.tally?.optional ? " (optional)" : ""}</div>}
                {r.status === "review" && <div className="p2t-why">{r.issues[0]?.message}{r.issues.length > 1 && <button className="lnk" onClick={() => setOpen([r.id])}>and {r.issues.length - 1} more</button>}</div>}</td>
              <td className="nw"><button className="lnk" onClick={() => setOpen([r.id])}>View</button>{r.issues.some((i: Any) => ["party", "item"].includes(i.action)) && <button className="lnk" onClick={() => setOpen([r.id])}>Map ledger</button>}<button className="lnk" onClick={() => setHist(r.id)}>Import history</button></td></tr>)}</tbody></table></div>}
          {list.length > show && <p><button className="p2t-btn" onClick={() => setShow(show + PAGE)}>Show {Math.min(PAGE, list.length - show)} more of {(list.length - show).toLocaleString("en-IN")}</button></p>}
          {!!rows.length && !list.length && <p className="p2t-empty">Nothing matches this search.</p>}
          {reg !== TDL && actions}
          {reg === TDL && st && company && !/\btest\b/i.test(company) && <PactCompare key={data.from + data.to + company} api={compareApi} st={st} from={data.from} to={data.to > today() ? today() : data.to} onChange={() => { load(data.from, data.to, reg, true, true).catch(() => undefined); }} />}
          {reg === TDL && <TallySide d={data} onHistory={() => setHist("")} />}
        </>}
      </section>
      {ask && <Box title={ask.retry ? "Retry failed entries" : "Post to Tally"} onClose={() => setAsk(null)}><p>{ask.list.length} approved invoice(s), total <b>{money(ask.list.reduce((s, r) => s + r.total, 0))}</b>, will be posted to <b>{company}</b>.</p><ul>{ask.list.map((r) => <li key={r.id}>{r.id} · {r.party.name} · {money(r.total)}</li>)}</ul>{ask.retry && <p className="p2t-small">Tally confirmed that these are not in it. Each one is checked again before it is sent.</p>}<div className="p2t-foot"><button className="p2t-btn" onClick={() => setAsk(null)}>Cancel</button><button className="p2t-btn pri" onClick={() => postAll(ask.list, ask.retry)}>Post {ask.list.length} to {company}</button></div></Box>}
      {open && <Review ids={open} api={api.current} st={st} onClose={(ch) => { setOpen(null); if (ch) go("again", again); }} />}
      {setup && st && <Setup api={api.current} st={st} reload={status} onClose={() => { setSetup(false); go("again", again); }} />}
      {hist !== null && <History id={hist} api={api.current} onClose={() => setHist(null)} />}
    </main>
  );
}
function Conn({ t, s, m, next, at }: { t: string; s?: string; m?: Any; next?: string | null; at?: string | null }) {
  return <div><div className="p2t-small">{t}</div><div className={"p2t-dot " + (s || "")}>{s ? CONN[s] : "Checking…"}</div>{m && <div className="p2t-small">{m}</div>}{next && <div className="p2t-next">Next step: {next}</div>}{at && <div className="p2t-small">Last checked {when(at)}</div>}</div>;
}
/** Vouchers that are in Tally: real PACT invoices and test vouchers are never mixed. */
function TallySide({ d, onHistory }: { d: Any; onHistory: () => void }) {
  const all: Any[] = d.imports || [], real = all.filter((r) => !r.test), test = all.filter((r) => r.test), [side, setSide] = useState<"real" | "test">("real");
  return <><h3>Vouchers in Tally{d.company ? ` (${d.company})` : ""}</h3>
    <p className="p2t-small">Read from TallyPrime itself{d.importsAt ? <b> {when(d.importsAt)}</b> : ""}. Posted vouchers can only be looked at here.</p>
    {d.importsError && <p className="p2t-err" role="alert">The vouchers could not be read from Tally: {d.importsError}</p>}
    {d.imports && <><div className="p2t-quick" role="group" aria-label="Which vouchers"><button className="p2t-btn" aria-pressed={side === "real"} onClick={() => setSide("real")}>Real PACT invoices ({real.length})</button><button className="p2t-btn" aria-pressed={side === "test"} onClick={() => setSide("test")}>Test vouchers ({test.length})</button></div>
      {side === "real" && !real.length ? <p className="p2t-empty">No real PACT invoice is in Tally for these dates yet. Approve and post one above.</p> : <Imports key={side} rows={side === "real" ? real : test} from={d.from} to={d.to} onHistory={onHistory} />}</>}</>;
}
/** What AllsurePACTImport.tdl shows inside Tally: its registers, Regular / Optional, party and total. */
function Imports({ rows, from, to, onHistory }: { rows: Any[]; from: string; to: string; onHistory: () => void }) {
  const [kind, setKind] = useState("All"), [stat, setStat] = useState("All"), [find, setFind] = useState(""), [who, setWho] = useState(""), [show, setShow] = useState(PAGE), [open, setOpen] = useState<Any>(null);
  const parties = useMemo(() => [...new Set(rows.map((r) => r.party || "-"))].sort(), [rows]), kinds = useMemo(() => [...KINDS, ...new Set(rows.map((r) => r.kind as string).filter((k) => !KINDS.includes(k)))], [rows]);
  const inKind = rows.filter((r) => kind === "All" || r.kind === kind), w = find.trim().toLowerCase();
  const list = inKind.filter((r) => (stat === "All" || (stat === "Optional") === r.optional) && (!who || (r.party || "-") === who) && (!w || [r.doc, r.number, r.reference, r.party, r.approvedBy, ...r.items.map((i: Any) => i.item)].join(" ").toLowerCase().includes(w)));
  const opt = inKind.filter((r) => r.optional).length, test = rows.filter((r) => r.test).length, sum = (f: (r: Any) => number) => money(list.reduce((s, r) => s + f(r), 0));
  return <>
    <div className="p2t-tiles">{([["All", "PACT Import Register", inKind.length], ["Regular", "Regular vouchers", inKind.length - opt], ["Optional", "Optional vouchers", opt]] as [string, string, number][]).map(([k, t, v]) => <button key={k} className={stat === k ? "on" : ""} aria-pressed={stat === k} onClick={() => { setStat(k); setShow(PAGE); }}><b>{v.toLocaleString("en-IN")}</b>{t}</button>)}<button onClick={onHistory}><b>Open</b>Import History</button></div>
    {!!test && <p className="p2t-small"><b>{test === rows.length ? "All of these are" : `${test} of these are`} test vouchers</b> (TEST or MOCK in the PACT document number). They are really in Tally, but they do not come from a real PACT invoice.</p>}
    <div className="p2t-bar p2t-find"><label>PACT register<select value={kind} onChange={(e) => { setKind(e.target.value); setShow(PAGE); }}><option value="All">All ({rows.length})</option>{kinds.map((k) => <option key={k} value={k}>{k} ({rows.filter((r) => r.kind === k).length})</option>)}</select></label><label>Search<input type="search" value={find} placeholder="PACT or voucher number, party, item" onChange={(e) => { setFind(e.target.value); setShow(PAGE); }} /></label><label>Party<select value={who} onChange={(e) => { setWho(e.target.value); setShow(PAGE); }}><option value="">All parties</option>{parties.map((x) => <option key={x}>{x}</option>)}</select></label><span className="p2t-small">{list.length.toLocaleString("en-IN")} voucher(s) · Taxable {sum((r) => r.taxable)} · GST {sum((r) => r.gst)} · <b>Total {sum((r) => r.amount)}</b></span></div>
    {!list.length ? <p className="p2t-empty">{rows.length ? `No ${kind === "All" ? "" : kind + " "}voucher matches. ${inKind.length ? "" : "Nothing has been imported into Tally for this register."}` : `Tally has no voucher imported from PACT dated ${day(from)} to ${day(to)}.`}</p> :
    <div className="p2t-scroll"><table><thead><tr><th>PACT document and register</th><th>Date</th><th>Tally voucher</th><th>Party</th><th>Items and quantity</th><th className="r">Taxable</th><th className="r">GST</th><th className="r">Amount</th><th>Status and approval</th><th>Action</th></tr></thead><tbody>{list.slice(0, show).map((r) => <tr key={r.id}><td className="nw"><b>{r.doc}</b>{r.reference && r.reference !== r.doc && <div className="p2t-small">Ref {r.reference}</div>}<div className="p2t-small">{r.kind}</div></td><td className="nw">{day(r.date)}</td><td className="nw">{r.type} {r.number}</td><td>{r.party || "-"}</td><td className="p2t-items">{r.items.slice(0, 3).map((x: Any, k: number) => <div key={k}>{x.item}: <b>{x.qty.toLocaleString("en-IN")} {x.unit}</b></div>)}{r.items.length > 3 && <button className="lnk" onClick={() => setOpen(r)}>and {r.items.length - 3} more</button>}</td><td className="r nw">{money(r.taxable)}</td><td className="r nw">{money(r.gst)}</td><td className="r nw">{money(r.amount)}</td><td><span className={"p2t-st " + (r.optional ? "" : "in_tally")}>{r.optional ? "Optional" : r.onDashboard ? "Posted" : "Regular"}</span><div className="p2t-small">{r.approvedBy ? "Approved by " + r.approvedBy : "Approver not written"}</div>{!r.balanced && <div className="p2t-why">Items, GST and other ledgers do not add up to the amount. Open it in Tally.</div>}</td><td><button className="lnk" onClick={() => setOpen(r)}>View</button></td></tr>)}</tbody></table></div>}
    {list.length > show && <p><button className="p2t-btn" onClick={() => setShow(show + PAGE)}>Show {Math.min(PAGE, list.length - show)} more of {(list.length - show).toLocaleString("en-IN")}</button></p>}
    {open && <Box wide title={`${open.type} ${open.number} in Tally`} onClose={() => setOpen(null)}>
      <div className="p2t-facts"><div><span>PACT document</span><b>{open.doc}</b></div><div><span>PACT register</span><b>{open.kind}</b></div><div><span>Tally voucher</span><b>{open.type} {open.number}</b></div><div><span>Date</span><b>{day(open.date)}</b></div><div><span>Party</span><b>{open.party}</b></div><div><span>Bill / reference</span><b>{open.reference || "-"}</b></div><div><span>Status in Tally</span><b>{open.optional ? "Optional (not in the accounts yet)" : "Regular"}</b></div><div><span>Approved by</span><b>{open.approvedBy || "Not written"}</b>{open.approvedAt && <small>{when(open.approvedAt)}</small>}</div><div><span>Posted by</span><b>{open.onDashboard ? "This dashboard, read back" : "Another import or test"}</b></div></div>
      <div className="p2t-scroll"><table><thead><tr><th>Item</th><th className="r">Qty</th><th>UOM</th><th className="r">Rate</th><th className="r">Amount</th></tr></thead><tbody>{open.items.map((x: Any, k: number) => <tr key={k}><td>{x.item}</td><td className="r">{x.qty.toLocaleString("en-IN")}</td><td>{x.unit}</td><td className="r nw">{x.rate || "-"}</td><td className="r nw">{money(x.amount)}</td></tr>)}{!open.items.length && <tr><td colSpan={5}>This voucher has no items (accounts only).</td></tr>}</tbody></table></div>
      <div className="p2t-two"><div><h3>Totals</h3><dl><dt>Taxable value</dt><dd>{money(open.taxable)}</dd><dt>CGST</dt><dd>{money(open.cgst)}</dd><dt>SGST</dt><dd>{money(open.sgst)}</dd><dt>IGST</dt><dd>{money(open.igst)}</dd>{open.other.map((l: Any) => <span key={l.ledger} style={{ display: "contents" }}><dt>{l.ledger}</dt><dd>{money(l.amount)}</dd></span>)}<dt><b>Voucher amount</b></dt><dd><b>{money(open.amount)}</b></dd></dl></div><div><h3>Narration</h3><p className="p2t-small">{open.narration || "-"}</p></div></div></Box>}
  </>;
}
function Reconcile({ r }: { r: Any }) {
  if (!r.invoices && !r.pactInvoices) return <p className="p2t-small">{`PACT's own posted list has been read only up to ${day(r.upTo)}, or has no invoice in these dates, so there is nothing to compare yet.`}</p>;
  const ok = !r.missing.length && !r.extra.length && !r.differs.length, few = (l: string[]) => l.slice(0, 5).join(", ") + (l.length > 5 ? " ..." : ""), N = (x: number) => Number(x).toLocaleString("en-IN");
  return <><p className={ok ? "p2t-ok" : "p2t-err"}>{ok ? "Sales match PACT's posted list" : "Sales do not match PACT's posted list"} up to {day(r.upTo)}: {N(r.invoices)} of {N(r.pactInvoices)} invoices, {N(r.lines)} of {N(r.pactLines)} item lines.{r.missing.length ? ` Not received: ${few(r.missing)}.` : ""}{r.extra.length ? ` Not in PACT's list (cancelled or deleted): ${few(r.extra)}.` : ""}{r.differs.length ? ` Different line count: ${few(r.differs.map((x: Any) => `${x.id} (${N(x.lines)} here, ${N(x.listed)} in the list)`))}.` : ""} PACT sends no invoice total, so the total cannot be compared.</p>
    {!!r.newer.length && <p className="p2t-small"><b>Changed in PACT after that list was read:</b> {few(r.newer.map((x: Any) => `${x.id} (${N(x.lines)} lines now, ${x.listed === null ? "not in the list yet" : N(x.listed) + " in the list"})`))}. The newest copy is shown here. It is compared again when the list is read next.</p>}</>;
}
function Box({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  return <div className="p2t-over" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}><div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={"p2t-box" + (wide ? " wide" : "")}><div className="p2t-bar"><h2>{title}</h2><span className="p2t-gap" /><button className="p2t-btn" onClick={onClose}>Close</button></div>{children}</div></div>;
}
function Pick({ label, value, options, onSave, disabled }: { label: string; value?: string; options: string[]; onSave: (v: string) => void; disabled?: boolean }) {
  const [v, setV] = useState(value || ""), id = "dl" + label.replace(/\W/g, ""); useEffect(() => setV(value || ""), [value]);
  return <div className="p2t-pick"><label>{label}<input list={id} value={v} disabled={disabled} placeholder="Type to search" onChange={(e) => setV(e.target.value)} /></label><datalist id={id}>{options.map((o) => <option key={o} value={o} />)}</datalist><button className="p2t-btn" disabled={disabled || v === (value || "") || !options.includes(v)} onClick={() => onSave(v)}>Save</button></div>;
}
function Review({ ids, api, st, onClose }: { ids: string[]; api: typeof live; st: Any; onClose: (changed: boolean) => void }) {
  const [at, setAt] = useState(0), [d, setD] = useState<Any>(null), [err, setErr] = useState(""), [busy, setBusy] = useState(false), [seen, setSeen] = useState<Record<string, string>>({}), [res, setRes] = useState<Any[]>([]), [yes, setYes] = useState(false), changed = useRef(false);
  const id = ids[at], close = useCallback(() => onClose(changed.current), [onClose]);
  const load = useCallback(async () => { const r = await api("GET", "invoice?id=" + encodeURIComponent(id)); setD(r); if (r.past || r.view) return r; if (["ready", "failed"].includes(r.row.status)) setSeen((s) => ({ ...s, [id]: r.row.fingerprint })); return r; }, [api, id]);
  useEffect(() => { setD(null); setErr(""); setYes(false); load().catch((e) => setErr(e.message)); }, [load]);
  const act = async (fn: () => Promise<void>) => { if (busy) return; setBusy(true); setErr(""); try { await fn(); changed.current = true; } catch (e) { setErr((e as Error).message); } setBusy(false); };
  const save = (key: string, value: Any) => act(async () => { await api("POST", "setting", { key, value }); await load(); });
  const approve = () => act(async () => { const r = await api("POST", "approve", { items: ids.filter((x) => seen[x]).map((x) => ({ id: x, fingerprint: seen[x] })) }); setRes(r.results); await load(); });
  const wait = async () => { for (let i = 0; i < 30; i++) { const r = await load(); if (r.row.status !== "sending") return; await new Promise((x) => setTimeout(x, 3000)); } };
  const send = () => act(async () => { await api("POST", "submit", { job: d.row.job.id, company: d.dest.name }); await wait(); });
  const look = () => act(async () => { await api("POST", "reconcile", { job: d.row.job.id }); await new Promise((x) => setTimeout(x, 8000)); await load(); });
  const can = st?.me.canApprove, M = st?.masters, i = d?.invoice, v = d?.voucher, allSeen = ids.every((x) => seen[x]);
  if (d?.past) return <PastInvoice p={d.past} onClose={close} />;
  if (d?.view) return <ViewDoc v={d.view} onClose={close} />;
  return <Box wide title={ids.length > 1 ? `Review ${at + 1} of ${ids.length}` : "Invoice"} onClose={close}>
    {err && <p className="p2t-err" role="alert">{err}</p>}{res.map((r) => <p key={r.id} className={r.ok ? "p2t-ok" : "p2t-err"}>{r.id}: {r.message}</p>)}
    {!d ? !err && <p>Loading…</p> : <>
      <div className="p2t-facts"><div><span>Invoice</span><b>{i.documentId}</b></div><div><span>Date</span><b>{day(i.date)}</b></div><div><span>Party in PACT</span><b>{i.party.name}</b>{(i.party.code || i.party.gstin) && <small>{[i.party.code && "Code " + i.party.code, i.party.gstin && "GSTIN " + i.party.gstin].filter(Boolean).join(" · ")}</small>}</div><div><span>Status</span><b className={"p2t-st " + d.row.status}>{LABEL[d.row.status]}</b></div><div><span>Destination company</span><b>{d.dest?.name || "Not connected"}</b></div><div><span>Tally voucher type</span><b>{v?.voucherType || "Not chosen"}</b></div></div>
      {!!d.row.issues.length && <div className="p2t-issues"><b>To correct before it can be approved</b><ul>{d.row.issues.map((x: Any, k: number) => <li key={k}>{x.message}</li>)}</ul></div>}
      {d.row.note && <p className="p2t-err">{d.row.note}</p>}
      {d.notes.some((x: string) => x.startsWith("TEST ONLY")) && <div className="p2t-issues"><b>Test only: not the same as a real entry</b><ul>{d.notes.filter((x: string) => x.startsWith("TEST ONLY")).map((x: string) => <li key={x}>{x.slice(11)}</li>)}</ul></div>}
      {d.row.issues.some((x: Any) => x.action === "party") && <Pick label={`Tally ledger for ${i.party.name}`} value={st?.settings?.[i.partyKey]?.tally} options={(M?.ledgers || []).map((l: Any) => l.name)} disabled={!can || !M || busy} onSave={(t) => save(i.partyKey, { tally: t })} />}
      {d.partyLink?.auto && <p className="p2t-small">Party matched by itself to <b>{d.partyLink.tally}</b> ({d.partyLink.auto}).</p>}{d.partyHint && <p className="p2t-why">Party not sure. Maybe: {d.partyHint.tally} ({d.partyHint.how}). Choose and save it if it is right.</p>}
      <h3>Items ({i.sourceLines} PACT lines, grouped)</h3>
      <div className="p2t-scroll"><table><thead><tr><th>Item in PACT</th><th>Batch</th><th className="r">Qty</th><th>UOM</th><th className="r">Rate</th><th className="r">Discount</th><th className="r">Taxable value</th><th className="r">CGST</th><th className="r">SGST</th><th className="r">IGST</th><th>Tally item and quantity</th></tr></thead><tbody>{i.lines.map((l: Any, k: number) => <tr key={k}><td>{l.name}<div className="p2t-small">{l.code}{l.hsn ? ` · HSN ${l.hsn}` : ""}</div></td><td className="p2t-small">{(l.batchNos || []).slice(0, 3).join(", ") || "-"}{l.batchNos?.length > 3 ? ` and ${l.batchNos.length - 3} more` : ""}</td><td className="r">{l.qty.toLocaleString("en-IN")}</td><td>{l.unit}</td><td className="r nw">{money(l.qty ? l.amount / l.qty : 0)}</td><td className="r">not sent</td><td className="r nw">{money(l.amount)}</td><td className="r nw">{money(l.cgst)}</td><td className="r nw">{money(l.sgst)}</td><td className="r nw">{money(l.igst)}</td><td>{l.link ? <>{l.link.tally}: {v?.lines[k]?.qty ?? "-"} {v?.lines[k]?.unit ?? ""}{l.link.auto && <div className="p2t-small">Matched by itself: {l.link.auto}</div>}</> : <>{l.hint && <div className="p2t-why">Please check. Maybe: {l.hint.tally} ({l.hint.how})</div>}<ItemPick l={l} M={M} disabled={!can || !M || busy} onSave={(x) => save(l.key, x)} /></>}</td></tr>)}</tbody></table></div>
      <div className="p2t-two"><div><h3>Totals</h3><dl><dt>Taxable value</dt><dd>{money(i.taxable)}</dd><dt>CGST</dt><dd>{money(i.cgst)}</dd><dt>SGST</dt><dd>{money(i.sgst)}</dd><dt>IGST</dt><dd>{money(i.igst)}</dd><dt>Round-off</dt><dd>{money(d.roundOff)}</dd><dt><b>Invoice total</b></dt><dd><b>{money(d.row.total)}</b></dd></dl></div>
        <div><h3>Proposed Tally entry</h3>{v ? <table><thead><tr><th>Ledger</th><th className="r">Debit</th><th className="r">Credit</th></tr></thead><tbody><tr><td>{v.party || "Party not linked"}</td><td className="r nw">{money(v.total)}</td><td /></tr>{Object.entries(v.lines.reduce((o: Any, l: Any) => { const n = l.ledger || "Sales ledger not chosen"; o[n] = (o[n] || 0) + l.amount; return o; }, {})).map(([n, a]) => <tr key={n}><td>{n}</td><td /><td className="r nw">{money(a as number)}</td></tr>)}{v.ledgers.map((l: Any, k: number) => <tr key={"g" + k}><td>{l.ledger || l.role + " ledger not chosen"}</td><td /><td className="r nw">{money(l.amount)}</td></tr>)}</tbody></table> : <p className="p2t-small">Already in Tally, so there is nothing to post.</p>}</div></div>
      <ul className="p2t-small">{d.notes.filter((x: string) => !x.startsWith("TEST ONLY")).map((x: string) => <li key={x}>{x}</li>)}</ul>
      {d.xml && <details><summary>Tally XML (preview only, not sent)</summary><pre>{d.xml.replace(/></g, ">\n<")}</pre></details>}
      <div className="p2t-foot">
        {ids.length > 1 && <><button className="p2t-btn" disabled={!at} onClick={() => setAt(at - 1)}>Previous</button><button className="p2t-btn" disabled={at === ids.length - 1} onClick={() => setAt(at + 1)}>Next</button></>}<span className="p2t-gap" />
        {["ready", "failed"].includes(d.row.status) && <button className="p2t-btn pri" disabled={!can || busy || !allSeen} title={allSeen ? "" : "Open every selected invoice first"} onClick={approve}>{allSeen ? (ids.length > 1 ? `Approve ${ids.length} invoices` : "Approve") : "Open every selected invoice first"}</button>}
        {d.row.status === "approved" && (d.writeStop ? <span className="p2t-small">Approved by {d.row.job.by}. {d.writeStop}</span> : <><label className="p2t-chk"><input type="checkbox" checked={yes} onChange={(e) => setYes(e.target.checked)} />Post this invoice to <b>{d.dest.name}</b></label><button className="p2t-btn pri" disabled={!yes || !can || busy} onClick={send}>{busy ? "Posting…" : "Post to Tally"}</button></>)}
        {d.row.status === "unclear" && <button className="p2t-btn pri" disabled={!can || busy} onClick={look}>{busy ? "Checking…" : "Check in Tally"}</button>}
      </div></>}
  </Box>;
}
function PastInvoice({ p, onClose }: { p: Any; onClose: () => void }) {
  return <Box wide title="Older invoice (view only)" onClose={onClose}>
    <div className="p2t-facts"><div><span>Invoice</span><b>{p.id}</b></div><div><span>Date</span><b>{day(p.date)}</b></div><div><span>Party in PACT</span><b>{p.party}</b></div></div>
    <p className="p2t-small">From PACT&apos;s posted list. PACT&apos;s feed with prices and GST started on 27 Oct 2026, so this invoice has none here and cannot be posted. One line is one pack or carton scanned in PACT. The quantity is in PACT&apos;s base unit: grams, ml or pieces, depending on the product.</p>
    {p.got !== p.sourceLines && <p className="p2t-err">PACT lists {p.sourceLines} lines, but {p.got} were received.</p>}
    <div className="p2t-scroll"><table><thead><tr><th>Product</th><th className="r">Lines</th><th className="r">Quantity (g / ml / pcs)</th></tr></thead><tbody>{p.items.map((x: Any) => <tr key={x.name}><td>{x.name}</td><td className="r">{x.lines.toLocaleString("en-IN")}</td><td className="r">{Number(x.qty).toLocaleString("en-IN")}</td></tr>)}<tr><td><b>{p.items.length} product(s)</b></td><td className="r"><b>{Number(p.got).toLocaleString("en-IN")}</b></td><td /></tr></tbody></table></div></Box>;
}
function ViewDoc({ v, onClose }: { v: Any; onClose: () => void }) {
  const i = v.invoice, no = v.noPrice, m = (x: number) => (no ? "not sent" : money(x));
  return <Box wide title={`${v.type} (view only)`} onClose={onClose}>
    <div className="p2t-facts"><div><span>{v.stock ? "Voucher" : "Number"}</span><b>{i.documentId}</b></div><div><span>Date</span><b>{day(i.date)}</b></div><div><span>Type</span><b>{v.type}</b></div><div><span>Party in PACT</span><b>{i.party.name || "-"}</b>{(i.party.code || i.party.gstin) && <small>{[i.party.code && "Code " + i.party.code, i.party.gstin && "GSTIN " + i.party.gstin].filter(Boolean).join(" · ")}</small>}</div>{v.billNo && <div><span>Vendor bill</span><b>{v.billNo}</b>{v.billDate && <small>{day(v.billDate)}</small>}</div>}{v.ref && <div><span>Against voucher</span><b>{v.ref}</b></div>}</div>
    <p className="p2t-small">{v.stock ? "A stock movement, not an invoice. " : ""}It cannot be approved or posted to Tally.{i.receivedAt ? ` PACT sent this copy ${when(i.receivedAt)}.` : no ? " From PACT's outward report, which has no prices." : " From the purchase history taken from PACT."} PACT sends no discount and no invoice total: the total here is the lines plus tax.</p>
    <div className="p2t-scroll"><table><thead><tr><th>Product</th><th>Batch</th><th className="r">Qty</th><th>UOM</th><th className="r">Rate</th><th className="r">Discount</th><th className="r">Taxable value</th><th className="r">CGST</th><th className="r">SGST</th><th className="r">IGST</th></tr></thead><tbody>{i.lines.map((l: Any, k: number) => <tr key={k}><td>{l.name}<div className="p2t-small">{l.code}{l.hsn ? ` · HSN ${l.hsn}` : ""}</div></td><td className="p2t-small">{(l.batchNos || []).slice(0, 3).join(", ") || "-"}{l.batchNos?.length > 3 ? ` and ${l.batchNos.length - 3} more` : ""}</td><td className="r">{l.qty.toLocaleString("en-IN")}</td><td>{l.unit}</td><td className="r nw">{m(l.qty ? l.amount / l.qty : 0)}</td><td className="r">not sent</td><td className="r nw">{m(l.amount)}</td><td className="r nw">{m(l.cgst)}</td><td className="r nw">{m(l.sgst)}</td><td className="r nw">{m(l.igst)}</td></tr>)}</tbody></table></div>
    {!no && <div className="p2t-two"><div><h3>Totals</h3><dl><dt>Taxable value</dt><dd>{money(i.taxable)}</dd><dt>CGST</dt><dd>{money(i.cgst)}</dd><dt>SGST</dt><dd>{money(i.sgst)}</dd><dt>IGST</dt><dd>{money(i.igst)}</dd><dt><b>Final amount</b></dt><dd><b>{money(i.total)}</b></dd></dl></div></div>}</Box>;
}
function ItemPick({ l, M, disabled, onSave }: { l: Any; M: Any; disabled: boolean; onSave: (v: Any) => void }) {
  const [t, setT] = useState(""), [f, setF] = useState(""), [v, setV] = useState(false), it = M?.items.find((x: Any) => x.name === t), same = !!it && it.unit.trim().toLowerCase() === l.unit.trim().toLowerCase();
  return <div className="p2t-item"><input list="p2t-items" aria-label={"Tally item for " + l.name} placeholder="Tally item" disabled={disabled} value={t} onChange={(e) => setT(e.target.value)} /><datalist id="p2t-items">{(M?.items || []).map((x: Any) => <option key={x.name} value={x.name} />)}</datalist>
    {it && (same ? <span className="p2t-ok">Same unit: {l.qty} {l.unit} stays {l.qty} {it.unit}</span> : <><label>1 {l.unit} =<input type="number" min="0" step="any" value={f} onChange={(e) => setF(e.target.value)} />{it.unit}</label><label className="p2t-chk"><input type="checkbox" checked={v} onChange={(e) => setV(e.target.checked)} />I have checked this conversion</label></>)}{it && <button className="p2t-btn" disabled={disabled || (!same && (!(Number(f) > 0) || !v))} onClick={() => onSave({ tally: t, factor: same ? 1 : Number(f), basis: "pack", pactUnit: l.unit, verified: v })}>Save</button>}</div>;
}
function Setup({ api, st, reload, onClose }: { api: typeof live; st: Any; reload: () => Promise<Any>; onClose: () => void }) {
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false), S = st.settings, M = st.masters, off = !M || !st.me.canApprove || busy;
  const save = async (key: string, value: Any) => { setBusy(true); setErr(""); try { await api("POST", "setting", { key, value }); await reload(); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  const leds = (M?.ledgers || []).map((l: Any) => l.name);
  return <Box title="Ledgers and choices" onClose={onClose}>{err && <p className="p2t-err">{err}</p>}{!M && <p className="p2t-err">Tally has not been read yet. Connect the Tally PC, then press Test connection.</p>}{!st.me.canApprove && <p className="p2t-small">{st.me.signedIn ? "Only an admin can change these." : <>To change these, <a href="/tools-login?next=/pact-to-tally">sign in</a> as an approver.</>}</p>}
    <p className="p2t-small">Saved for the Tally company that is open. Nothing is chosen for you, and nothing is created in Tally.</p>
    {Object.entries(st.roles as Record<string, string>).map(([k, t]) => <Pick key={k} label={t} value={S["role:" + k]?.tally} options={leds} disabled={off} onSave={(v) => save("role:" + k, { tally: v })} />)}
    <Pick label="Tally voucher type" value={S["choice:voucher_type"]?.value} options={(M?.voucherTypes || []).map((v: Any) => v.name)} disabled={off} onSave={(v) => save("choice:voucher_type", { value: v })} />
    {([["numbering", "Voucher number", [["pact", "Use the PACT invoice number"], ["tally", "Let Tally number it"]]], ["round_off", "Round-off", [["exact", "Exact paise"], ["rupee", "To the nearest rupee"]]]] as [string, string, [string, string][]][]).map(([k, t, o]) => <div key={k} className="p2t-pick"><label>{t}<select value={S["choice:" + k]?.value || ""} disabled={off} onChange={(e) => save("choice:" + k, { value: e.target.value })}><option value="" disabled>Choose</option>{o.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</select></label></div>)}
    <h3>A correct Sales voucher as the pattern</h3>{S.reference && <p className="p2t-ok">Confirmed: {S.reference.type} {S.reference.number} ({S.reference.entry === "inventory" ? "item invoice" : "accounts only"}).</p>}
    {(st.reference || []).map((r: Any) => <div key={r.guid} className="p2t-ref"><div><b>{r.type} {r.number}</b> · {day(r.date)} · {r.party} · {money(r.amount)}<div className="p2t-small">{r.entry === "inventory" ? `Item invoice, ${r.items} item line(s)` : "Accounts only, no items"} · {r.ledgers.join(", ")}</div></div><button className="p2t-btn" disabled={off || S.reference?.guid === r.guid} onClick={() => save("reference", { guid: r.guid })}>This one is correct</button></div>)}
    {!st.reference?.length && !S.reference && <p className="p2t-small">No Sales voucher has been read from Tally yet.</p>}</Box>;
}
function History({ id, api, onClose }: { id: string; api: typeof live; onClose: () => void }) {
  const [r, setR] = useState<Any[] | null>(null), [err, setErr] = useState("");
  useEffect(() => { api("GET", "history" + (id ? "?id=" + encodeURIComponent(id) : "")).then((x) => setR(x.rows)).catch((e) => setErr(e.message)); }, [api, id]);
  return <Box wide title={"Import history" + (id ? ": " + id : "")} onClose={onClose}>{err && <p className="p2t-err">{err}</p>}{r && !r.length && <p className="p2t-empty">Nothing yet.</p>}
    {!!r?.length && <div className="p2t-scroll"><table><thead><tr><th>Time</th><th>Who</th><th>What</th><th>Invoice</th><th>Company</th><th>Result</th><th>Voucher</th><th>Problem</th></tr></thead><tbody>{r.map((x, k) => <tr key={k}><td className="nw">{when(x.at)}</td><td>{x.actor}</td><td>{x.event}</td><td className="nw">{x.document_id || "-"}</td><td>{x.dest_company || "-"}</td><td>{x.status || "-"}</td><td>{x.voucher_ref || "-"}</td><td>{x.error || "-"}</td></tr>)}</tbody></table></div>}</Box>;
}
