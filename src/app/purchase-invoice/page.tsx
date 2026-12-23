"use client";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SignIn } from "./SignIn";
import { People } from "./People";

// Sukhna Purchase Invoice (owner 2026-12-23): a tool of its own, on its own address and with its own sign-in, so it can be
// shared outside the office without the dashboard. Every bill that reaches the dashboard, with OK / Review / Pending.
// View only: bills are corrected and posted on the dashboard's Stock Inward page.
type Status = "ok" | "review" | "pending" | "pact" | "void";
type Line = { name: string; hsn: string; qty: number; uom: string; price: number | null; net: number; taxRate: string };
type Inv = { id: number; received: string; vendor: string; gstin: string; invoice: string; date: string; taxable: number; gst: number; total: number; scan: string; status: Status; reasons: string[]; pactDocs: string[]; needsStamp: boolean; items: Line[] };

const NAME: Record<Status, string> = { ok: "OK", review: "Review", pending: "Pending", pact: "In PACT", void: "Voided" };
const HINT: Record<Status, string> = { ok: "ready to post", review: "needs correction", pending: "check not finished", pact: "already posted", void: "not used" };
const COLOR: Record<Status, [string, string]> = { ok: ["#dcfce7", "#166534"], review: ["#ffe4e6", "#9f1239"], pending: ["#fef3c7", "#92400e"], pact: ["#dbeafe", "#1e40af"], void: ["#e2e8f0", "#475569"] };
const ORDER: Status[] = ["ok", "review", "pending", "pact", "void"];
const C = { ink: "#0e2233", sub: "#64748b", line: "#e2e8f0", head: "#f1f5f9" };
const inr = (n: number) => "₹" + (n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (s: string, time = false) => { const d = new Date(s); return s && !isNaN(+d) ? d.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}) }) : "—"; };
const istDay = (s: string) => { const t = Date.parse(s); return isNaN(t) ? "" : new Date(t + 5.5 * 3600 * 1000).toISOString().slice(0, 10); };

export default function PurchaseInvoicePage() {
  const [list, setList] = useState<Inv[] | null>(null);
  const [at, setAt] = useState("");
  const [err, setErr] = useState("");
  const [me, setMe] = useState<{ email: string; admin: boolean } | null | undefined>(undefined); // null = not signed in
  const [share, setShare] = useState(false);
  const [tab, setTab] = useState<Status | "all">("all");
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [checking, setChecking] = useState<number | null>(null);
  const signed = useRef(false);
  signed.current = !!me;
  const tried = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/purchase-invoices", { cache: "no-store" });
      if (r.status === 401) { setMe(null); setList(null); return; }
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "The bills could not be loaded.");
      setMe(j.me); setList(j.invoices); setAt(j.at); setErr("");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden && signed.current) load(); }, 30000);
    return () => clearInterval(t);
  }, [load]);

  // Finish the stamp check of pending bills, one at a time, each scan once per visit.
  useEffect(() => {
    if (checking != null || !list) return;
    const next = list.find((x) => x.needsStamp && !tried.current.has(x.scan));
    if (!next) return;
    tried.current.add(next.scan);
    setChecking(next.id);
    fetch("/api/purchase-invoices", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: next.id }) })
      .catch(() => undefined).then(load).finally(() => setChecking(null));
  }, [list, checking, load]);

  const found = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (list || []).filter((x) => {
      const d = istDay(x.received);
      return (!s || `${x.vendor} ${x.invoice} ${x.gstin} ${x.pactDocs.join(" ")} #${x.id}`.toLowerCase().includes(s)) && (!from || d >= from) && (!to || d <= to);
    });
  }, [list, q, from, to]);
  const rows = tab === "all" ? found : found.filter((x) => x.status === tab);

  function exportCsv() {
    const esc = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@]/.test(s) && isNaN(Number(s))) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const out = [["Bill", "Received", "Vendor", "GSTIN", "Invoice no", "Invoice date", "Taxable", "GST", "Total", "Status", "Reason", "PACT voucher"],
      ...rows.map((x) => [x.id, day(x.received, true), x.vendor, x.gstin, x.invoice, x.date, x.taxable, x.gst, x.total, NAME[x.status], x.reasons.join("; "), x.pactDocs.join(", ")])];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + out.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }));
    a.download = `sukhna-purchase-invoice-${istDay(new Date().toISOString())}.csv`;
    a.click(); URL.revokeObjectURL(a.href);
  }

  const pill = (s: Status) => <span style={{ background: COLOR[s][0], color: COLOR[s][1], fontWeight: 700, fontSize: 12.5, padding: "4px 11px", borderRadius: 999, whiteSpace: "nowrap" }}>{NAME[s]}</span>;
  const box: React.CSSProperties = { padding: "9px 12px", border: `1px solid ${C.line}`, borderRadius: 8, fontSize: 14, background: "#fff", color: C.ink };
  const th: React.CSSProperties = { textAlign: "left", padding: "11px 12px", fontSize: 12, color: C.sub, fontWeight: 600, whiteSpace: "nowrap" };
  const td: React.CSSProperties = { padding: "12px", verticalAlign: "top", fontSize: 14 };

  if (me === null) return <SignIn onDone={load} />;
  return (
    <div style={{ minHeight: "100vh", background: "#f8fafc", color: C.ink, padding: "24px 20px 60px" }}>
      <div style={{ maxWidth: 1320, margin: "0 auto" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "end", justifyContent: "space-between", margin: "10px 0 18px" }}>
          <div>
            <h1 style={{ fontSize: 26, margin: 0 }}>Sukhna Purchase Invoice</h1>
            <p style={{ margin: "4px 0 0", color: C.sub, fontSize: 14 }}>Every purchase bill received. New bills appear here by themselves.{at ? ` Updated ${day(at, true)}.` : ""}</p>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button style={{ ...box, cursor: "pointer", fontWeight: 600 }} onClick={load}>Refresh</button>
            <button style={{ ...box, cursor: "pointer", fontWeight: 600 }} onClick={exportCsv} disabled={!rows.length}>Download CSV</button>
            {me?.admin && <button style={{ ...box, cursor: "pointer", fontWeight: 600 }} aria-expanded={share} onClick={() => setShare(!share)}>Share</button>}
            {me && <button style={{ ...box, cursor: "pointer" }} title={me.email} onClick={async () => { await fetch("/api/purchase-invoices/logout", { method: "POST" }).catch(() => undefined); setList(null); setMe(null); }}>Sign out</button>}
          </div>
        </div>

        {share && me?.admin && <People me={me.email} />}
        <div role="tablist" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 10, marginBottom: 14 }}>
          {(["all", ...ORDER] as const).map((s) => {
            const x = s === "all" ? found : found.filter((i) => i.status === s);
            return (
              <button key={s} role="tab" aria-selected={tab === s} onClick={() => setTab(s)} style={{ textAlign: "left", background: "#fff", border: `2px solid ${tab === s ? (s === "all" ? C.ink : COLOR[s][1]) : C.line}`, borderRadius: 12, padding: "12px 14px", cursor: "pointer", color: C.ink, font: "inherit" }}>
                <span style={{ fontSize: 13.5, fontWeight: 700, color: s === "all" ? C.ink : COLOR[s][1] }}>{s === "all" ? "All bills" : NAME[s]}</span>
                <span style={{ display: "block", fontSize: 26, fontWeight: 700, lineHeight: 1.25 }}>{list ? x.length : "–"}</span>
                <span style={{ fontSize: 12.5, color: C.sub }}>{s === "all" ? "in the library" : HINT[s]}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 12 }}>
          <input aria-label="Search" placeholder="Search vendor, invoice, GSTIN or voucher" value={q} onChange={(e) => setQ(e.target.value)} style={{ ...box, flex: "1 1 280px" }} />
          <label style={{ fontSize: 13, color: C.sub }}>Received from <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={box} /></label>
          <label style={{ fontSize: 13, color: C.sub }}>to <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={box} /></label>
          {(q || from || to) && <button style={{ ...box, cursor: "pointer" }} onClick={() => { setQ(""); setFrom(""); setTo(""); }}>Clear</button>}
        </div>

        {err && <div role="alert" style={{ background: "#ffe4e6", color: "#9f1239", padding: "10px 14px", borderRadius: 8, marginBottom: 12, fontSize: 14 }}>{err}</div>}
        <div style={{ background: "#fff", border: `1px solid ${C.line}`, borderRadius: 12, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 980 }}>
            <thead style={{ background: C.head }}><tr>
              <th style={th}>Received</th><th style={th}>Vendor</th><th style={th}>Invoice no.</th><th style={th}>Invoice date</th><th style={{ ...th, textAlign: "right" }}>Total</th><th style={th}>Status</th><th style={th}>Reason</th><th style={th}>Bill</th>
            </tr></thead>
            <tbody>
              {rows.map((x) => (
                <Fragment key={x.id}>
                  <tr style={{ borderTop: `1px solid ${C.line}` }}>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{day(x.received, true)}</td>
                    <td style={td}><b>{x.vendor}</b><div style={{ color: C.sub, fontSize: 12.5 }}>Bill #{x.id}</div></td>
                    <td style={td}>{x.invoice || "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{day(x.date)}</td>
                    <td style={{ ...td, textAlign: "right", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{inr(x.total)}</td>
                    <td style={td}>{pill(x.status)}</td>
                    <td style={{ ...td, fontSize: 13, color: C.sub, maxWidth: 380 }}>{checking === x.id ? "Checking the stamps…" : x.reasons.map((r, i) => <div key={i}>{r}</div>)}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      <button aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)} style={{ background: "none", border: 0, padding: 0, color: "#0369a1", cursor: "pointer", font: "inherit" }}>{open === x.id ? "Hide" : `Items (${x.items.length})`}</button>
                      {x.scan && <> · <a href={x.scan} target="_blank" rel="noreferrer" style={{ color: "#0369a1" }}>Scan</a></>}
                    </td>
                  </tr>
                  {open === x.id && (
                    <tr><td colSpan={8} style={{ padding: "0 12px 16px", background: "#f8fafc" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13.5 }}>
                        <thead><tr><th style={th}>Item</th><th style={th}>HSN</th><th style={{ ...th, textAlign: "right" }}>Qty</th><th style={{ ...th, textAlign: "right" }}>Price</th><th style={{ ...th, textAlign: "right" }}>Net</th><th style={{ ...th, textAlign: "right" }}>GST</th></tr></thead>
                        <tbody>{x.items.map((i, k) => (
                          <tr key={k} style={{ borderTop: `1px solid ${C.line}` }}><td style={{ padding: "7px 12px" }}>{i.name}</td><td style={{ padding: "7px 12px" }}>{i.hsn}</td><td style={{ padding: "7px 12px", textAlign: "right" }}>{i.qty} {i.uom}</td><td style={{ padding: "7px 12px", textAlign: "right" }}>{i.price == null ? "—" : inr(i.price)}</td><td style={{ padding: "7px 12px", textAlign: "right" }}>{inr(i.net)}</td><td style={{ padding: "7px 12px", textAlign: "right" }}>{i.taxRate}</td></tr>
                        ))}</tbody>
                      </table>
                      <p style={{ margin: "8px 12px 0", fontSize: 13, color: C.sub }}>GSTIN {x.gstin || "not read"} · Taxable {inr(x.taxable)} · GST {inr(x.gst)}.</p>
                    </td></tr>
                  )}
                </Fragment>
              ))}
              {!rows.length && <tr><td colSpan={8} style={{ padding: 36, textAlign: "center", color: C.sub }}>{!list ? (err ? "" : "Loading bills…") : "No bills match."}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
