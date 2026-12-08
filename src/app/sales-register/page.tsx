"use client";
import { Fragment, useEffect, useMemo, useState } from "react";

type Item = { product?: string; ordered?: number; delivered?: number; pending?: number };
type Order = { soNumber: string; customer: string; ordered: number; delivered: number; pending: number; status: string; items: Item[]; syncedAt?: string | null };
type Resp = { ok: boolean; synced?: string | null; counts?: Record<string, number>; orders?: Order[]; error?: string };

const PAGE = 100;
const STATUSES = ["All", "pending", "partial", "dispatched"];
const statusLabel: Record<string, string> = { pending: "Pending", partial: "Partial", dispatched: "Dispatched" };
const statusColor: Record<string, string> = { pending: "#b45309", partial: "#2563eb", dispatched: "#15803d" };

const C = { ink: "#0e2233", sub: "#64748b", line: "#e2e8f0", head: "#f1f5f9" };

function fmtSync(s: string | null | undefined) {
  if (!s) return "—";
  try { return new Date(s).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); }
  catch { return String(s).slice(0, 16); }
}
function qty(n: number) { return (Math.round((n || 0) * 1000) / 1000).toLocaleString("en-IN", { maximumFractionDigits: 3 }); }

export default function SalesRegisterPage() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [synced, setSynced] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const [status, setStatus] = useState("All");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch("/api/all-sales-orders", { cache: "no-store" });
        const j: Resp = await r.json();
        if (!j.ok) throw new Error(j.error || "Failed to load");
        setOrders(j.orders || []);
        setSynced(j.synced ?? null);
      } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
      finally { setLoading(false); }
    })();
  }, []);

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return orders.filter((o) => {
      if (status !== "All" && o.status !== status) return false;
      if (ql && !(`${o.soNumber} ${o.customer}`.toLowerCase().includes(ql))) return false;
      return true;
    });
  }, [orders, status, q]);

  useEffect(() => { setPage(1); }, [status, q]);

  const byStatus = useMemo(() => {
    const m: Record<string, number> = {};
    filtered.forEach((o) => { m[o.status] = (m[o.status] || 0) + 1; });
    return m;
  }, [filtered]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const view = filtered.slice((page - 1) * PAGE, page * PAGE);

  function exportCsv() {
    const head = ["SO Number", "Customer", "Ordered", "Delivered", "Pending", "Status"];
    const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const body = filtered.map((o) => [o.soNumber, o.customer, o.ordered, o.delivered, o.pending, statusLabel[o.status] || o.status].map(esc).join(","));
    const csv = [head.join(","), ...body].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `sales-register-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click(); URL.revokeObjectURL(a.href);
  }
  async function exportXlsx() {
    const XLSX = await import("xlsx");
    const data = filtered.map((o) => ({
      "SO Number": o.soNumber, Customer: o.customer, Ordered: o.ordered, Delivered: o.delivered, Pending: o.pending, Status: statusLabel[o.status] || o.status,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [{ wch: 20 }, { wch: 34 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 12 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Sales Orders");
    XLSX.writeFile(wb, `sales-register-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }
  function reset() { setStatus("All"); setQ(""); }

  const cell: React.CSSProperties = { border: `1px solid ${C.line}`, padding: "7px 10px", fontSize: 13, textAlign: "left", whiteSpace: "nowrap" };
  const th: React.CSSProperties = { ...cell, background: C.head, fontWeight: 600, position: "sticky", top: 0 };
  const num: React.CSSProperties = { ...cell, textAlign: "right", fontVariantNumeric: "tabular-nums" };
  const ctrl: React.CSSProperties = { font: "inherit", padding: "7px 10px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff" };
  const btn: React.CSSProperties = { ...ctrl, cursor: "pointer", fontWeight: 600 };
  const pill = (s: string): React.CSSProperties => ({ display: "inline-block", padding: "2px 9px", borderRadius: 999, fontSize: 11.5, fontWeight: 600, color: "#fff", background: statusColor[s] || C.sub });

  return (
    <div style={{ padding: 24, fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif", color: C.ink, maxWidth: 1200, margin: "0 auto" }}>
      <a href="/" style={{ color: C.sub, fontSize: 13, textDecoration: "none" }}>&larr; Back to dashboard</a>

      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 10, margin: "10px 0 4px" }}>
        <h1 style={{ fontSize: 24, margin: 0 }}>Sales Order Register</h1>
        <div style={{ color: C.sub, fontSize: 12.5 }}>Full register as of {fmtSync(synced)} (last PACT sync)</div>
      </div>
      <p style={{ color: C.sub, margin: "0 0 14px", fontSize: 14 }}>
        Every B2B Factory Sales Order — posted and non-posted — with ordered, delivered and pending quantities. Source: PACT &ldquo;Pending Sales Order Quantity&rdquo;.
      </p>

      {/* summary chips */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
        {[
          ["Orders", filtered.length, C.ink],
          ["Pending", byStatus["pending"] || 0, statusColor.pending],
          ["Partial", byStatus["partial"] || 0, statusColor.partial],
          ["Dispatched", byStatus["dispatched"] || 0, statusColor.dispatched],
        ].map(([label, val, color]) => (
          <div key={label as string} style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: "8px 14px", minWidth: 96, background: "#fff" }}>
            <div style={{ fontSize: 11, color: C.sub, textTransform: "uppercase", letterSpacing: 0.4 }}>{label}</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: color as string }}>{(val as number).toLocaleString("en-IN")}</div>
          </div>
        ))}
      </div>

      {/* filters */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 12 }}>
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={ctrl}>
          {STATUSES.map((s) => <option key={s} value={s}>{s === "All" ? "All statuses" : statusLabel[s]}</option>)}
        </select>
        <input placeholder="Search SO number or customer…" value={q} onChange={(e) => setQ(e.target.value)} style={{ ...ctrl, minWidth: 240, flex: 1 }} />
        <button onClick={reset} style={btn}>Reset</button>
        <button onClick={exportCsv} style={{ ...btn, background: "#0e2233", color: "#fff", borderColor: "#0e2233" }}>Export CSV</button>
        <button onClick={exportXlsx} style={{ ...btn, background: "#15803d", color: "#fff", borderColor: "#15803d" }}>Export Excel</button>
      </div>

      {loading ? <p>Loading sales orders…</p>
        : err ? <p style={{ color: "#b91c1c" }}>Couldn&rsquo;t load: {err}</p>
        : filtered.length === 0 ? <p style={{ color: C.sub }}>No sales orders match these filters.</p>
        : (
          <>
            <div style={{ overflowX: "auto", border: `1px solid ${C.line}`, borderRadius: 10 }}>
              <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 820 }}>
                <thead>
                  <tr>
                    <th style={th}>SO Number</th>
                    <th style={th}>Customer</th>
                    <th style={{ ...th, textAlign: "right" }}>Ordered</th>
                    <th style={{ ...th, textAlign: "right" }}>Delivered</th>
                    <th style={{ ...th, textAlign: "right" }}>Pending</th>
                    <th style={th}>Status</th>
                    <th style={{ ...th, textAlign: "center" }}>Items</th>
                  </tr>
                </thead>
                <tbody>
                  {view.map((o, i) => {
                    const isOpen = !!open[o.soNumber];
                    return (
                      <Fragment key={o.soNumber}>
                        <tr style={{ background: i % 2 ? "#fafbfc" : "#fff" }}>
                          <td style={{ ...cell, fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{o.soNumber}</td>
                          <td style={{ ...cell, whiteSpace: "normal" }}>{o.customer || "—"}</td>
                          <td style={num}>{qty(o.ordered)}</td>
                          <td style={num}>{qty(o.delivered)}</td>
                          <td style={{ ...num, color: o.pending > 0 ? "#b45309" : C.sub }}>{qty(o.pending)}</td>
                          <td style={cell}><span style={pill(o.status)}>{statusLabel[o.status] || o.status}</span></td>
                          <td style={{ ...cell, textAlign: "center" }}>
                            {o.items && o.items.length
                              ? <button onClick={() => setOpen((m) => ({ ...m, [o.soNumber]: !m[o.soNumber] }))} style={{ ...btn, padding: "3px 10px", fontSize: 12 }}>{isOpen ? "Hide" : `${o.items.length}`}</button>
                              : <span style={{ color: C.sub }}>0</span>}
                          </td>
                        </tr>
                        {isOpen && o.items && o.items.length > 0 && (
                          <tr>
                            <td style={{ ...cell, background: "#f8fafc" }} colSpan={7}>
                              <table style={{ borderCollapse: "collapse", width: "100%" }}>
                                <thead>
                                  <tr>
                                    <th style={{ ...cell, background: "#eef2f7", fontWeight: 600 }}>Product</th>
                                    <th style={{ ...cell, background: "#eef2f7", fontWeight: 600, textAlign: "right" }}>Ordered</th>
                                    <th style={{ ...cell, background: "#eef2f7", fontWeight: 600, textAlign: "right" }}>Delivered</th>
                                    <th style={{ ...cell, background: "#eef2f7", fontWeight: 600, textAlign: "right" }}>Pending</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {o.items.map((it, k) => (
                                    <tr key={k}>
                                      <td style={{ ...cell, whiteSpace: "normal" }}>{it.product || "—"}</td>
                                      <td style={num}>{qty(it.ordered || 0)}</td>
                                      <td style={num}>{qty(it.delivered || 0)}</td>
                                      <td style={num}>{qty(it.pending || 0)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* pagination */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginTop: 12, color: C.sub, fontSize: 13 }}>
              <div>Showing {((page - 1) * PAGE + 1).toLocaleString("en-IN")}–{Math.min(page * PAGE, filtered.length).toLocaleString("en-IN")} of {filtered.length.toLocaleString("en-IN")}</div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} style={{ ...btn, opacity: page <= 1 ? 0.5 : 1 }}>Prev</button>
                <span>Page {page} / {pages}</span>
                <button onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages} style={{ ...btn, opacity: page >= pages ? 0.5 : 1 }}>Next</button>
              </div>
            </div>
          </>
        )}
    </div>
  );
}
