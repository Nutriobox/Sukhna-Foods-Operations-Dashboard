"use client";
import { useEffect, useRef, useState } from "react";
import "./pact-to-tally.css";

/** Small parts shared by the PACT to Tally pages. Everything shown comes from /api/pact-tally/*; the checks and the permissions are on the server. */
export type Any = any;
export const money = (n: number) => "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const day = (d: string) => (d ? new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "-");
export const when = (d?: string | null) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "never");
export const today = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
export const back = (n: number) => { const d = new Date(today() + "T00:00:00Z"), k = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - n); d.setUTCDate(Math.min(k, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); return d.toISOString().slice(0, 10); };
const CONN: Record<string, string> = { connected: "Connected", offline: "Offline", not_configured: "Not configured" };

export async function live(method: "GET" | "POST", path: string, body?: Any) {
  // Every request ends: without a limit one lost answer would leave the page on "Testing..." for ever.
  const r = await fetch("/api/pact-tally/" + path, { method, cache: "no-store", signal: AbortSignal.timeout(/^(records|compare|invoice\?)/.test(path) ? 60000 : 30000), headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined })
    .catch((e) => { throw new Error(e?.name === "TimeoutError" ? "The dashboard server did not answer in time. Try again." : "The dashboard server could not be reached. Check the internet connection."); });
  if (r.status === 401) { window.location.href = "/tools-login?next=" + encodeURIComponent(window.location.pathname + window.location.search); throw new Error("Sign in to use this tool."); }
  const j = await r.json().catch(() => ({})); if (!r.ok || j.ok === false) throw new Error(j.error || "The server did not answer correctly."); return j;
}
export function Conn({ t, s, m, next, at }: { t: string; s?: string; m?: Any; next?: string | null; at?: string | null }) {
  return <div><div className="p2t-small">{t}</div><div className={"p2t-dot " + (s || "")}>{s ? CONN[s] : "Checking…"}</div>{m && <div className="p2t-small">{m}</div>}{next && <div className="p2t-next">Next step: {next}</div>}{at && <div className="p2t-small">Last checked {when(at)}</div>}</div>;
}
export function Box({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean | "x" }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);   // once: a refresh behind the window must not take the cursor out of a field
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  return <div className="p2t-over" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}><div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={"p2t-box" + (wide === "x" ? " xwide" : wide ? " wide" : "")}><div className="p2t-bar"><h2>{title}</h2><span className="p2t-gap" /><button className="p2t-btn" onClick={onClose}>Close</button></div>{children}</div></div>;
}
/** Go to the email sign-in and come back to this list, with this party's mapping open. */
export function signInFor(key: string) { const q = new URLSearchParams(window.location.search); if (window.location.pathname !== "/pact-to-tally") for (const k of [...q.keys()]) q.delete(k); q.set("map", key); window.location.href = "/tools-login?next=" + encodeURIComponent("/pact-to-tally?" + q); }
export type Tone = "ok" | "warn" | "bad" | "clock";
export function Icon({ t }: { t: Tone }) {
  const s = { fill: "none", stroke: "#fff", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  return <svg className={"p2t-ic " + t} viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">{t === "warn" ? <><path className="f" d="M10 1.8 19 17.6H1z" /><path {...s} d="M10 7.4v4.4M10 14.6v.1" /></> : <><circle className="f" cx="10" cy="10" r="9" />{t === "ok" ? <path {...s} d="m6 10.3 2.7 2.7L14 7.4" /> : t === "bad" ? <path {...s} d="m7 7 6 6m0-6-6 6" /> : <path {...s} d="M10 5.2V10l3.1 2" />}</>}</svg>;
}
/** An icon with a small arrow. The details open below it, over the table, so the row stays one line high. */
export function Pop({ tone, label, title, children }: { tone: Tone; label: string; title: string; children: React.ReactNode }) {
  const [at, setAt] = useState<React.CSSProperties | null>(null), btn = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  const toggle = () => { if (at) return setAt(null); const r = btn.current!.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight, w = Math.min(360, W - 24), below = H - r.bottom - 16, up = below < 260 && r.top > below; setAt({ width: w, left: Math.max(12, Math.min(r.left - 8, W - w - 12)), maxHeight: Math.max(160, up ? r.top - 16 : below), ...(up ? { bottom: H - r.top + 6 } : { top: r.bottom + 6 }) }); };
  const open = !!at;
  useEffect(() => {
    if (!open) return; box.current?.focus({ preventScroll: true }); const inside = (e: Event) => e.target instanceof Node && (box.current?.contains(e.target) || btn.current?.contains(e.target)), shut = (e: Event) => { if (!inside(e)) setAt(null); }, y = btn.current?.getBoundingClientRect(), moved = () => { const r = btn.current?.getBoundingClientRect(); if (!r || !y || Math.abs(r.top - y.top) + Math.abs(r.left - y.left) > 4) setAt(null); }, resize = () => setAt(null);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setAt(null); btn.current?.focus(); } };
    document.addEventListener("mousedown", shut, true); window.addEventListener("scroll", moved, true); window.addEventListener("resize", resize); window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", shut, true); window.removeEventListener("scroll", moved, true); window.removeEventListener("resize", resize); window.removeEventListener("keydown", key, true); };
  }, [open]);
  return <><button ref={btn} type="button" className="p2t-pb" aria-expanded={open} aria-haspopup="dialog" aria-label={`${title}: ${label}`} title={label} onClick={toggle}><Icon t={tone} /><svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="m2 3.5 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>
    {at && <div ref={box} tabIndex={-1} role="dialog" aria-label={title} className="p2t-pop" style={at}><div className={"p2t-ph " + tone}><Icon t={tone} /><b>{label}</b></div>{children}</div>}</>;
}
export const Facts = ({ rows }: { rows: [string, React.ReactNode][] }) => <dl className="p2t-fl">{rows.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b || "-"}</dd></div>)}</dl>;
export const MAP_ST: Record<string, [Tone, string]> = { matched: ["ok", "Matched"], review: ["warn", "Review Required"], unmatched: ["bad", "Unmatched"] };
/** All about one party's mapping: used in the invoice table and in the Ledger Mapping. */
export function MapInfo({ m, onEdit }: { m: Any; onEdit: (choose?: boolean) => void }) {
  const other = m.ledger ? m.ledgerGstin : m.hintGstin, clash = m.gstin && other && m.gstin !== other;
  return <><p className="p2t-why2">{m.status === "matched" ? `Matched: ${m.how || "confirmed by a person"}.` : m.reason}</p>
    <Facts rows={[["PACT party", <>{m.name}{m.code && <small>Code {m.code}</small>}</>], ["PACT GSTIN", m.gstin], m.ledger ? ["Tally ledger", m.ledger] : ["Suggested Tally ledger", m.hint || "No suggestion"], ["Tally GSTIN", other]]} />
    {clash && <p className="p2t-err">GSTIN mismatch: PACT has {m.gstin}, Tally has {other}.</p>}{!!m.evidence?.length && <><b className="p2t-small">Matching evidence{m.ledger ? "" : " for the suggested ledger"}</b><ul className="p2t-pl">{m.evidence.map((x: string) => <li key={x}>{x}</li>)}</ul></>}
    <div className="p2t-bar"><button className="p2t-btn pri" onClick={() => onEdit()}>Edit Mapping</button><button className="p2t-btn" onClick={() => onEdit(true)}>Choose Ledger</button></div></>;
}
export function Pick({ label, value, options, onSave, disabled }: { label: string; value?: string; options: string[]; onSave: (v: string) => void; disabled?: boolean }) {
  const [v, setV] = useState(value || ""), id = "dl" + label.replace(/\W/g, ""); useEffect(() => setV(value || ""), [value]);
  return <div className="p2t-pick"><label>{label}<input list={id} value={v} disabled={disabled} placeholder="Type to search" onChange={(e) => setV(e.target.value)} /></label><datalist id={id}>{options.map((o) => <option key={o} value={o} />)}</datalist><button className="p2t-btn" disabled={disabled || v === (value || "") || !options.includes(v)} onClick={() => onSave(v)}>Save</button></div>;
}
export function ItemPick({ l, M, disabled, onSave }: { l: Any; M: Any; disabled: boolean; onSave: (v: Any) => void }) {
  const [t, setT] = useState(""), [f, setF] = useState(""), [v, setV] = useState(false), it = M?.items.find((x: Any) => x.name === t), same = !!it && it.unit.trim().toLowerCase() === l.unit.trim().toLowerCase();
  return <div className="p2t-item"><input list="p2t-items" aria-label={"Tally item for " + l.name} placeholder="Tally item" disabled={disabled} value={t} onChange={(e) => setT(e.target.value)} /><datalist id="p2t-items">{(M?.items || []).map((x: Any) => <option key={x.name} value={x.name} />)}</datalist>
    {it && (same ? <span className="p2t-ok">Same unit: {l.qty} {l.unit} stays {l.qty} {it.unit}</span> : <><label>1 {l.unit} =<input type="number" min="0" step="any" value={f} onChange={(e) => setF(e.target.value)} />{it.unit}</label><label className="p2t-chk"><input type="checkbox" checked={v} onChange={(e) => setV(e.target.checked)} />I have checked this conversion</label></>)}{it && <button className="p2t-btn" disabled={disabled || (!same && (!(Number(f) > 0) || !v))} onClick={() => onSave({ tally: t, factor: same ? 1 : Number(f), basis: "pack", pactUnit: l.unit, verified: v })}>Save</button>}</div>;
}
export function Setup({ api, st, reload, onClose }: { api: typeof live; st: Any; reload: () => Promise<Any>; onClose: () => void }) {
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false), S = st.settings, M = st.masters, off = !M || !st.me.canApprove || busy;
  const save = async (key: string, value: Any) => { setBusy(true); setErr(""); try { await api("POST", "setting", { key, value }); await reload(); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  const auto = async (v: Any) => { setBusy(true); setErr(""); try { await api("POST", "auto", v); await reload(); } catch (e) { setErr((e as Error).message); } setBusy(false); };
  const leds = (M?.ledgers || []).map((l: Any) => l.name);
  return <Box title="Ledgers and choices" onClose={onClose}>{err && <p className="p2t-err">{err}</p>}{!M && <p className="p2t-err">Tally has not been read yet. Connect the Tally PC, then press Test connection.</p>}{!st.me.canApprove && <p className="p2t-small">{st.me.signedIn ? "Only an admin can change these." : <>To change these, <a href="/tools-login?next=/pact-to-tally">sign in</a> as an approver.</>}</p>}
    <p className="p2t-small">Saved for the Tally company that is open. Nothing is chosen for you, and nothing is created in Tally.</p>
    {st.auto && <div className="p2t-issues"><b>Automatic posting</b>
      <label className="p2t-chk"><input type="checkbox" checked={st.auto.enabled} disabled={!st.me.canApprove || busy} onChange={(e) => auto({ enabled: e.target.checked })} />Post by itself when all checks pass (invoices dated {day(st.auto.since)} or later, only into the demo company)</label>
      <label className="p2t-chk"><input type="checkbox" checked={st.auto.edu} disabled={!st.me.canApprove || busy} onChange={(e) => auto({ edu: e.target.checked })} />This Tally has no licence (Educational mode): only the 1st, 2nd and 31st can be posted</label></div>}
    {Object.entries(st.roles as Record<string, string>).map(([k, t]) => <Pick key={k} label={t} value={S["role:" + k]?.tally} options={leds} disabled={off} onSave={(v) => save("role:" + k, { tally: v })} />)}
    <Pick label="Tally voucher type" value={S["choice:voucher_type"]?.value} options={(M?.voucherTypes || []).map((v: Any) => v.name)} disabled={off} onSave={(v) => save("choice:voucher_type", { value: v })} />
    {([["numbering", "Voucher number", [["pact", "Use the PACT invoice number"], ["tally", "Let Tally number it"]]], ["round_off", "Round-off", [["exact", "Exact paise"], ["rupee", "To the nearest rupee"]]]] as [string, string, [string, string][]][]).map(([k, t, o]) => <div key={k} className="p2t-pick"><label>{t}<select value={S["choice:" + k]?.value || ""} disabled={off} onChange={(e) => save("choice:" + k, { value: e.target.value })}><option value="" disabled>Choose</option>{o.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</select></label></div>)}
    <h3>A correct Sales voucher as the pattern</h3>{S.reference && <p className="p2t-ok">Confirmed: {S.reference.type} {S.reference.number} ({S.reference.entry === "inventory" ? "item invoice" : "accounts only"}).</p>}
    {(st.reference || []).map((r: Any) => <div key={r.guid} className="p2t-ref"><div><b>{r.type} {r.number}</b> · {day(r.date)} · {r.party} · {money(r.amount)}<div className="p2t-small">{r.entry === "inventory" ? `Item invoice, ${r.items} item line(s)` : "Accounts only, no items"} · {r.ledgers.join(", ")}</div></div><button className="p2t-btn" disabled={off || S.reference?.guid === r.guid} onClick={() => save("reference", { guid: r.guid })}>This one is correct</button></div>)}
    {!st.reference?.length && !S.reference && <p className="p2t-small">No Sales voucher has been read from Tally yet.</p>}</Box>;
}
export function History({ id, api, onClose }: { id: string; api: typeof live; onClose: () => void }) {
  const [r, setR] = useState<Any[] | null>(null), [err, setErr] = useState("");
  useEffect(() => { api("GET", "history" + (id ? "?id=" + encodeURIComponent(id) : "")).then((x) => setR(x.rows)).catch((e) => setErr(e.message)); }, [api, id]);
  return <Box wide title={"Import history" + (id ? ": " + id : "")} onClose={onClose}>{err && <p className="p2t-err">{err}</p>}{r && !r.length && <p className="p2t-empty">Nothing yet.</p>}
    {!!r?.length && <div className="p2t-scroll"><table><thead><tr><th>Time</th><th>Who</th><th>What</th><th>Invoice</th><th>Company</th><th>Result</th><th>Voucher</th><th>Problem</th></tr></thead><tbody>{r.map((x, k) => <tr key={k}><td className="nw">{when(x.at)}</td><td>{x.actor}</td><td>{x.event}</td><td className="nw">{x.document_id || "-"}</td><td>{x.dest_company || "-"}</td><td>{x.status || "-"}</td><td>{x.voucher_ref || "-"}</td><td>{x.error || "-"}</td></tr>)}</tbody></table></div>}</Box>;
}
