"use client";

/**
 * Outlet Stock Receiving & Scanning (owner 2 Jan 2027): an independent copy of Factory + Outlet Scanning (SalesOrderScan in Dashboard.tsx)
 * at /outlet-stock-receiving. Own component, own address (/api/outlet-scan), own table (outlet_scan_lines). Nothing here posts to PACT;
 * PACT's stock is only read. Test: tests/outlet-scan.test.mjs
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { CATALOG, idealWarehouse } from "@/lib/pact";
import { supabase } from "@/lib/supabaseClient";
import { Icon } from "./icons";

// ---- Batchwise report (real-time PACT inventory) types & parser ----
type SoBatch = {
  batchNumber: string; warehouse: string; unit: string;
  available: number; rate: string; exp: string; mfg: string; expTs: number; name: string;
};
type SoIndex = Record<string, SoBatch[]>;

function soParseDmy(s: string): number {
  const m = /(\d{1,2})[\/\-]([A-Za-z]{3,})[\/\-](\d{2,4})/.exec(s || "");
  if (!m) return 8.64e15;
  const mon = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].slice(0, 3).toLowerCase());
  if (mon < 0) return 8.64e15;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return new Date(y, mon, Number(m[1])).getTime();
}

// Parse a PACT "BatchWise Stock Analysis" export (HTML table saved as .xls).
function soParseReport(html: string): { idx: SoIndex; products: number; batches: number } {
  const idx: SoIndex = {};
  let batches = 0;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tables = Array.from(doc.querySelectorAll("table"));
  let best: HTMLTableElement | null = null; let bestRows = 0;
  for (const tb of tables) { const n = tb.querySelectorAll("tr").length; if (n > bestRows) { bestRows = n; best = tb as HTMLTableElement; } }
  if (!best) return { idx, products: 0, batches: 0 };
  const trs = Array.from(best.querySelectorAll("tr"));
  let hi = -1; let cols: string[] = [];
  for (let i = 0; i < trs.length; i++) {
    const cells = Array.from(trs[i].querySelectorAll("th,td")).map((c) => (c.textContent || "").trim());
    if (cells.some((c) => /product\s*code/i.test(c))) { hi = i; cols = cells; break; }
  }
  if (hi < 0) return { idx, products: 0, batches: 0 };
  const col = (re: RegExp) => cols.findIndex((c) => re.test(c));
  const cCode = col(/product\s*code/i), cName = col(/product\s*name/i), cBatch = col(/batch/i),
    cWh = col(/warehouse/i), cUnit = col(/unit/i), cQty = col(/quantity/i), cRate = col(/^\s*rate/i),
    cExp = col(/exp/i), cMfg = col(/mfg/i);
  for (let i = hi + 1; i < trs.length; i++) {
    const cells = Array.from(trs[i].querySelectorAll("td")).map((c) => (c.textContent || "").trim());
    const code = (cells[cCode] || "").trim();
    if (!/^[A-Za-z]{2}\d/.test(code)) continue;
    const qty = parseFloat((cells[cQty] || "0").replace(/,/g, "")) || 0;
    const exp = cells[cExp] || "—";
    const b: SoBatch = {
      batchNumber: cells[cBatch] || "—",
      warehouse: cells[cWh] || "—",
      unit: cells[cUnit] || "—",
      available: qty,
      rate: (cells[cRate] || "").trim(),
      exp,
      mfg: cells[cMfg] || "—",
      expTs: soParseDmy(exp),
      name: cells[cName] || "",
    };
    (idx[code] = idx[code] || []).push(b);
    batches++;
  }
  const now = Date.now();
  for (const k in idx) idx[k].sort((a, z) => {
    // Non-expired first (FEFO), expired batches sink to the bottom.
    const ae = a.expTs < now ? 1 : 0, ze = z.expTs < now ? 1 : 0;
    return ae - ze || a.expTs - z.expTs;
  });
  return { idx, products: Object.keys(idx).length, batches };
}

// Build the same batch index from already-parsed snapshot rows
// ({ code, name, batch, warehouse, unit, qty, rate, exp, mfg }) fetched from
// Supabase (public.inventory_snapshots.data).
function soIndexFromRows(rows: Array<Record<string, unknown>>): { idx: SoIndex; products: number; batches: number } {
  const idx: SoIndex = {};
  let batches = 0;
  for (const r of rows || []) {
    const code = String(r.code || "").trim();
    if (!code) continue;
    const exp = String(r.exp || "—");
    const b: SoBatch = {
      batchNumber: String(r.batch || "—"), warehouse: String(r.warehouse || "—"),
      unit: String(r.unit || "—"), available: Number(r.qty) || 0, rate: String(r.rate || ""),
      exp, mfg: String(r.mfg || "—"), expTs: soParseDmy(exp), name: String(r.name || ""),
    };
    (idx[code] = idx[code] || []).push(b);
    batches++;
  }
  const now = Date.now();
  for (const k in idx) idx[k].sort((a, z) => { const ae = a.expTs < now ? 1 : 0, ze = z.expTs < now ? 1 : 0; return ae - ze || a.expTs - z.expTs; });
  return { idx, products: Object.keys(idx).length, batches };
}

export default function OutletStockScan({ onClose }: { onClose?: () => void }) {
  type OrderLine = {
    id: number; productCode: string; productName: string; hsn: string; warehouse: string;
    salesUnitLevel: string; unit: string; quantity: number; unitPrice: string; salesRate: string;
    gstTaxType: string; batchNumber: string; mfgDate: string; expiryDate: string;
  };

  const DASH = "—";
  const COLS = [
    "Product code", "Product name", "GST HSN", "Warehouse", "Sales unit level",
    "Unit", "Quantity", "Unit price", "Sales rate", "GST tax type",
    "Batch number", "Manufacture date", "Expiry date",
  ];

  // Parse a GS1-128 barcode into fields; fall back to a plain product code / name.
  const parseScan = (raw: string) => {
    const s = (raw || "").trim();
    const out: { code?: string; batch?: string; mfg?: string; exp?: string; qty?: number } = {};
    if (!s) return out;
    const ymd = (d: string) => (d && d.length === 6 ? "20" + d.slice(0, 2) + "-" + d.slice(2, 4) + "-" + d.slice(4, 6) : "");
    const GS = String.fromCharCode(29);
    const looksGs1 = /^(01)\d{14}/.test(s) || s.indexOf(GS) >= 0;
    if (looksGs1) {
      for (let seg of s.split(GS)) {
        while (seg.length) {
          if (seg.startsWith("01") && seg.length >= 16) { out.code = seg.slice(2, 16); seg = seg.slice(16); }
          else if (seg.startsWith("11") && seg.length >= 8) { out.mfg = ymd(seg.slice(2, 8)); seg = seg.slice(8); }
          else if (seg.startsWith("17") && seg.length >= 8) { out.exp = ymd(seg.slice(2, 8)); seg = seg.slice(8); }
          else if (seg.startsWith("10")) { out.batch = seg.slice(2); seg = ""; }
          else if (seg.startsWith("30") || seg.startsWith("37")) { out.qty = parseInt(seg.slice(2), 10) || undefined; seg = ""; }
          else { break; }
        }
      }
    } else {
      out.code = s;
    }
    return out;
  };

  const [order, setOrder] = useState<OrderLine[]>([]);
  const [scan, setScan] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showInv, setShowInv] = useState(false);
  const [invQuery, setInvQuery] = useState("");
  const [note, setNote] = useState("");
  const [inv, setInv] = useState<SoIndex>({});
  const [invMeta, setInvMeta] = useState<{ file: string; products: number; batches: number } | null>(null);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nf = (n: number) => n.toLocaleString("en-IN");

  useEffect(() => { inputRef.current?.focus(); if (!invMeta && supabase) fetchLatest(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- This module's own order (outlet_scan_lines via /api/outlet-scan; polled so two screens stay in step).
  // The Android scanner app and its PACT push work on /api/order and never see these lines. ----
  const orderApi = async (method: string, body?: unknown, qs = "") => {
    const r = await fetch("/api/outlet-scan" + qs, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json().catch(() => ({} as { ok?: boolean; lines?: OrderLine[] }));
  };
  const fetchOrder = async () => {
    try { const j = await orderApi("GET"); if (j.ok && Array.isArray(j.lines)) setOrder(j.lines); } catch { /* offline / not deployed yet */ }
  };
  useEffect(() => {
    fetchOrder();
    const iv = setInterval(fetchOrder, 3000);
    return () => clearInterval(iv);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onImport = (file: File) => {
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const { idx, products, batches } = soParseReport(String(rd.result || ""));
        if (!products) { setNote("Could not read any batches from that file. Export the BatchWise Stock Analysis from PACT (Excel) and import that .xls."); return; }
        setInv(idx);
        setInvMeta({ file: file.name, products, batches });
        setNote("");
      } catch {
        setNote("That file could not be parsed. Please import the BatchWise Stock Analysis .xls exported from PACT.");
      }
    };
    rd.readAsText(file);
  };

  const fmtSynced = (iso: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    const mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins <= 0) return "just now";
    if (mins === 1) return "1 min ago";
    if (mins < 60) return mins + " min ago";
    return d.toLocaleString("en-IN");
  };

  // Load the latest PACT inventory snapshot from Supabase.
  const fetchLatest = async () => {
    if (!supabase) { setNote("Live inventory isn't configured for this dashboard yet — import the exported .xls instead."); return; }
    setNote("Loading latest inventory from PACT…");
    try {
      const { data, error } = await supabase.from("inventory_snapshots")
        .select("synced_at,products,batches,data").eq("status", "ok")
        .order("synced_at", { ascending: false }).limit(1).maybeSingle();
      if (error || !data) { setNote("No inventory snapshot yet. Click Sync now from PACT (or import a file)."); return; }
      const { idx, products, batches } = soIndexFromRows((data.data as Array<Record<string, unknown>>) || []);
      setInv(idx); setInvMeta({ file: "PACT live sync", products, batches }); setSyncedAt(data.synced_at); setNote("");
    } catch { setNote("Could not load inventory from Supabase."); }
  };

  // Trigger a fresh PACT export (GitHub Actions), then poll for the new snapshot.
  const syncNow = async () => {
    setSyncing(true);
    setNote("Sync requested — pulling the batchwise report from PACT (about 1–2 min). It will refresh here automatically.");
    try {
      const r = await fetch("/api/outlet-scan/sync", { method: "POST" });
      const j = await r.json().catch(() => ({} as { ok?: boolean; error?: string }));
      if (!r.ok || !j.ok) { setNote("Couldn't start the sync: " + (j.error || r.status) + ". Check GH_DISPATCH_TOKEN / GH_REPO on the server."); setSyncing(false); return; }
      const from = syncedAt;
      let tries = 0;
      const iv = setInterval(async () => {
        tries++;
        if (!supabase) { setSyncing(false); clearInterval(iv); return; }
        const { data } = await supabase.from("inventory_snapshots")
          .select("synced_at,products,batches,data").eq("status", "ok")
          .order("synced_at", { ascending: false }).limit(1).maybeSingle();
        if (data && data.synced_at !== from) {
          const { idx, products, batches } = soIndexFromRows((data.data as Array<Record<string, unknown>>) || []);
          setInv(idx); setInvMeta({ file: "PACT live sync", products, batches }); setSyncedAt(data.synced_at);
          setNote(""); setSyncing(false); clearInterval(iv);
        } else if (tries > 50) { setSyncing(false); setNote("Sync is taking longer than usual — click Fetch latest inventory in a moment."); clearInterval(iv); }
      }, 3000);
    } catch { setSyncing(false); setNote("Sync trigger failed."); }
  };

  const onScan = async (raw: string) => {
    const p = parseScan(raw);
    const key = (p.code || "").trim();
    if (!key) return;
    if (!invMeta) { setNote("No inventory loaded yet — click Sync inventory from PACT (or Load last synced), then scan again."); return; }
    const prod = CATALOG.find((x) => (x.code || "").toLowerCase() === key.toLowerCase())
      || CATALOG.find((x) => x.name.toLowerCase().includes(key.toLowerCase()));
    const pcode = prod ? (prod.code || key) : key;
    const batches = inv[pcode] || inv[key] || [];
    const found = batches.length > 0;
    const level = (prod && prod.printLevel) || "L1";
    let sel = 0;
    if (p.batch && found) { const j = batches.findIndex((b) => b.batchNumber === p.batch); if (j >= 0) sel = j; }
    const b = batches[sel];
    const name = (prod && prod.name) || (found && batches[0].name) || ("Unknown item (" + key + ")");
    const addQty = p.qty && p.qty > 0 ? p.qty : 1;
    setScan("");
    await orderApi("POST", {
      productCode: pcode, productName: name, hsn: DASH, warehouse: b ? b.warehouse : DASH,
      salesUnitLevel: level, unit: b ? b.unit : DASH, quantity: addQty, unitPrice: b ? b.rate : DASH,
      salesRate: DASH, gstTaxType: "GST", batchNumber: b ? b.batchNumber : "", mfgDate: b ? b.mfg : DASH,
      expiryDate: b ? b.exp : DASH, source: "web",
    });
    fetchOrder();
  };

  const setQty = async (id: number, q: number) => {
    setOrder((prev) => prev.map((l) => l.id === id ? { ...l, quantity: q } : l));
    await orderApi("PATCH", { id, quantity: q });
  };
  const setBatch = async (line: OrderLine, batchNumber: string) => {
    const b = (inv[line.productCode] || []).find((x) => x.batchNumber === batchNumber);
    setOrder((prev) => prev.map((l) => l.id === line.id
      ? { ...l, batchNumber, ...(b ? { warehouse: b.warehouse, unit: b.unit, unitPrice: b.rate, mfgDate: b.mfg, expiryDate: b.exp } : {}) }
      : l));
    await orderApi("PATCH", { id: line.id, batchNumber, ...(b ? { warehouse: b.warehouse, unit: b.unit, unitPrice: b.rate, mfgDate: b.mfg, expiryDate: b.exp } : {}) });
  };
  const removeLine = async (id: number) => {
    setOrder((prev) => prev.filter((l) => l.id !== id));
    await orderApi("DELETE", undefined, "?id=" + id);
  };
  const clearOrder = async () => {
    if (!order.length) return;
    setOrder([]);
    await orderApi("DELETE", undefined, "?all=1");
  };

  const totalQty = order.reduce((a, l) => a + (Number(l.quantity) || 0), 0);

  const invList = useMemo(() => {
    const out: Array<{ code: string } & SoBatch> = [];
    for (const code in inv) for (const b of inv[code]) out.push({ code, ...b });
    return out;
  }, [inv]);
  const invFiltered = useMemo(() => {
    const q = invQuery.trim().toLowerCase();
    if (!q) return invList;
    return invList.filter((r) => r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || r.batchNumber.toLowerCase().includes(q) || r.warehouse.toLowerCase().includes(q));
  }, [invList, invQuery]);

  return (
    <div className="content soscan">
      <div className="soscan-head">
        <div>
          <h2>Outlet Stock Receiving &amp; Scanning</h2>
          <p>Sync live PACT stock, then scan food-item barcodes (Honeywell). This order is <b>shared live</b> on every screen that has this page open.</p>
        </div>
        {onClose && <button className="btn btn-ghost" onClick={onClose}>&larr; Back</button>}
      </div>

      <div className="soscan-bar">
        <input ref={fileRef} type="file" accept=".xls,.xlsx,.html,.htm" style={{ display: "none" }}
          onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) onImport(f); e.currentTarget.value = ""; }} />
        <button className="btn btn-primary" onClick={syncNow} disabled={syncing}><Icon n="refresh" size={15} />{syncing ? "Syncing from PACT…" : "Sync inventory from PACT"}</button>
        <button className="btn btn-ghost" onClick={fetchLatest}>Load last synced</button>
        <button className="btn btn-ghost" onClick={() => setShowInv(true)} disabled={!invMeta} title={invMeta ? "View the full synced inventory" : "Sync inventory first"}><Icon n="eye" size={15} />View inventory</button>
        <button className="btn btn-ghost" onClick={() => fileRef.current?.click()}>Import file</button>
        {invMeta && <span className="so-invchip"><Icon n="check" size={13} />Live inventory: <b>{nf(invMeta.products)}</b> products · <b>{nf(invMeta.batches)}</b> batches{syncedAt ? <span className="so-invfile">synced {fmtSynced(syncedAt)}</span> : <span className="so-invfile">{invMeta.file}</span>}</span>}
      </div>

      <div className="soscan-bar">
        <div className="scanbox">
          <Icon n="search" size={16} />
          <input ref={inputRef} value={scan} placeholder="Scan a barcode, or type a product code / name, then press Enter…"
            onChange={(e) => setScan(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") onScan(scan); }} />
          <button className="btn btn-ghost" style={{ padding: "8px 14px" }} onClick={() => onScan(scan)}>Add</button>
        </div>
        <div className="keybox" title="Only needed for Honeywell's cloud SDK; keyboard-wedge scanning works without it.">
          <Icon n="lock" size={14} />
          <input value={apiKey} placeholder="Honeywell API key (optional — cloud SDK)" onChange={(e) => setApiKey(e.target.value)} />
        </div>
      </div>

      {note && <div className="soscan-note"><Icon n="alert" size={15} /><span>{note}</span></div>}

      <div className="so-gridwrap">
        <table className="so-grid">
          <thead>
            <tr>
              <th className="so-rownum">#</th>
              {COLS.map((c) => <th key={c}>{c}</th>)}
              <th aria-label="Remove"></th>
            </tr>
          </thead>
          <tbody>
            {order.map((l, i) => {
              const batches = inv[l.productCode] || [];
              const selBatch = batches.find((b) => b.batchNumber === l.batchNumber);
              const avail = selBatch ? selBatch.available : null;
              const over = avail != null && l.quantity > avail;
              const unknown = /^Unknown item/.test(l.productName || "");
              return (
                <tr key={l.id} className={unknown ? "so-unknown" : ""}>
                  <td className="so-rownum">{i + 1}</td>
                  <td className="so-mono">{l.productCode}</td>
                  <td className="so-name">{l.productName}</td>
                  <td>{l.hsn || DASH}</td>
                  {(() => { const ideal = idealWarehouse(l.productCode, l.productName);
                    const match = !ideal || (l.warehouse || "").trim().toLowerCase() === ideal.toLowerCase();
                    return <td style={ideal && l.warehouse ? { color: match ? "#15803d" : "#dc2626", fontWeight: 600 } : undefined}
                      title={ideal && !match ? ("Ideal warehouse: " + ideal) : undefined}>{l.warehouse || DASH}</td>; })()}
                  <td>{l.salesUnitLevel || DASH}</td>
                  <td>{l.unit || DASH}</td>
                  <td className="so-num">
                    <input className={"so-qtyin" + (over ? " over" : "")} type="number" min={0} value={l.quantity}
                      onChange={(e) => setQty(l.id, parseFloat(e.target.value) || 0)} />
                    {avail != null && <span className="so-avail">of {nf(avail)}</span>}
                  </td>
                  <td className="so-num">{l.unitPrice || DASH}</td>
                  <td className="so-num">{l.salesRate || DASH}</td>
                  <td>{l.gstTaxType || DASH}</td>
                  <td>
                    {batches.length
                      ? <select className="so-batchsel" value={l.batchNumber} onChange={(e) => setBatch(l, e.target.value)}>
                          {(() => { const ideal = idealWarehouse(l.productCode, l.productName);
                            return batches.map((bt, j) => { const ok = !ideal || (bt.warehouse || "").trim().toLowerCase() === ideal.toLowerCase();
                              return <option key={bt.batchNumber + j} value={bt.batchNumber}>{(ok ? "" : "⚠ ") + bt.batchNumber} · {bt.warehouse} · {nf(bt.available)} · exp {bt.exp}</option>; }); })()}
                        </select>
                      : <span className="so-mono">{l.batchNumber || <span className="so-nostock">No stock in report</span>}</span>}
                  </td>
                  <td>{l.mfgDate || DASH}</td>
                  <td>{l.expiryDate || DASH}</td>
                  <td><button className="so-del" title="Remove line" onClick={() => removeLine(l.id)}>&times;</button></td>
                </tr>
              );
            })}
            {!order.length && (
              <tr><td className="so-empty" colSpan={COLS.length + 2}>{invMeta ? "Scan a barcode to add the first line." : "Sync the inventory, then scan a barcode."}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="soscan-foot">
        <span className="soscan-total">Lines: <b>{order.length}</b></span>
        <span className="soscan-total">Total quantity: <b>{nf(totalQty)}</b></span>
        {order.length > 0 && <button className="btn btn-ghost" style={{ marginLeft: "auto" }} onClick={clearOrder}>Clear order</button>}
      </div>

      {showInv && (
        <div className="inv-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowInv(false); }}>
          <div className="inv-panel">
            <div className="inv-head">
              <div><h3>Live inventory</h3><span className="inv-sub">{nf(invMeta ? invMeta.products : 0)} products · {nf(invMeta ? invMeta.batches : 0)} batches{syncedAt ? " · synced " + fmtSynced(syncedAt) : ""}</span></div>
              <button className="so-close" onClick={() => setShowInv(false)}><Icon n="x" size={18} /></button>
            </div>
            <div className="inv-searchbar">
              <Icon n="search" size={15} />
              <input autoFocus value={invQuery} placeholder="Search product code, name, batch or warehouse…" onChange={(e) => setInvQuery(e.target.value)} />
              <span className="inv-count">{nf(invFiltered.length)} rows</span>
            </div>
            <div className="inv-gridwrap">
              <table className="so-grid">
                <thead><tr><th className="so-rownum">#</th><th>Product code</th><th>Product name</th><th>Batch number</th><th>Warehouse</th><th>Ideal WH</th><th>Unit</th><th>Quantity</th><th>Unit price</th><th>Manufacture date</th><th>Expiry date</th></tr></thead>
                <tbody>
                  {invFiltered.slice(0, 2000).map((r, i) => (
                    <tr key={r.code + r.batchNumber + i}>
                      <td className="so-rownum">{i + 1}</td>
                      <td className="so-mono">{r.code}</td>
                      <td className="so-name">{r.name}</td>
                      <td className="so-mono">{r.batchNumber}</td>
                      {(() => {
                        const ideal = idealWarehouse(r.code, r.name);
                        const match = !ideal || (r.warehouse || "").trim().toLowerCase() === ideal.toLowerCase();
                        return (<>
                          <td style={ideal ? { color: match ? "#15803d" : "#dc2626", fontWeight: 600 } : undefined}>{r.warehouse}</td>
                          <td style={{ color: "#166534" }}>{ideal || "—"}</td>
                        </>);
                      })()}
                      <td>{r.unit}</td>
                      <td className="so-num">{nf(r.available)}</td>
                      <td className="so-num">{r.rate}</td>
                      <td>{r.mfg}</td>
                      <td>{r.exp}</td>
                    </tr>
                  ))}
                  {!invFiltered.length && <tr><td className="so-empty" colSpan={11}>No matching stock.</td></tr>}
                </tbody>
              </table>
              {invFiltered.length > 2000 && <div className="inv-more">Showing first 2,000 of {nf(invFiltered.length)} — refine your search to narrow.</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
