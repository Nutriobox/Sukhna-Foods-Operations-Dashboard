"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, day, Facts, live, money, when, type Any } from "./pactTallyUi";

/** "Edit & Approve" (owner, 2 Jan 2027): PACT's own data of one pending document, editable, and sent to Tally as an Optional voucher. Every rule is on the server (src/lib/pactTally/manual.ts). */
const KINDS: [string, string][] = [["intra", "Sale, same state"], ["inter", "Sale, other state"], ["transfer", "Branch transfer"]], RATES = [0, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
const n = (v: unknown) => { const x = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : 0; }, r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100, r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const rateOf = (l: Any) => (n(l.qty) && n(l.amount) ? String(r4(n(l.amount) / n(l.qty))) : "");
export const KIND_WORD: Record<string, string> = { optional: "Optional voucher", regular: "Regular voucher", gone: "Not in Tally now", earlier: "Earlier voucher" };
const toForm = (f: Any) => ({ ...f, lines: f.lines.map((l: Any) => ({ ...l, rate: rateOf(l) })) });
const same = (a: unknown, b: unknown) => String(a ?? "") === String(b ?? "") || (a !== "" && b !== "" && a !== null && b !== null && Number(a) === Number(b));

export function PactApprove({ id, onClose }: { id: string; onClose: (changed: boolean) => void }) {
  const [d, setD] = useState<Any>(null), [f, setF] = useState<Any>(null), [reason, setReason] = useState(""), [err, setErr] = useState(""), [chk, setChk] = useState<Any>(null), [busy, setBusy] = useState(""), [sure, setSure] = useState(false), [done, setDone] = useState<Any>(null), moved = useRef(false), turn = useRef(0);
  const open = useCallback(async () => { const x = await live("GET", "manual?id=" + encodeURIComponent(id)); setD(x); setF(toForm(x.start)); setChk({ ...x.checked, changes: [] }); return x; }, [id]);
  useEffect(() => { let on = true; open().catch((e) => { if (on) setErr(e.message); }); return () => { on = false; turn.current++; }; }, [open]);
  const shut = useCallback(() => { if (busy !== "push") onClose(moved.current); }, [busy, onClose]);
  const body = useCallback((x: Any) => ({ id, form: { ...x, lines: x.lines.map(({ rate: _r, ...l }: Any) => l) } }), [id]);
  // the server tests every change, a moment after the last key
  useEffect(() => { if (!d || !f || d.block || done) return; const me = ++turn.current, k = setTimeout(async () => { try { const c = await live("POST", "manual-check", body(f)); if (turn.current === me) { setChk(c); setErr(""); } } catch (e) { if (turn.current === me) setErr((e as Error).message); } }, 600); return () => clearTimeout(k); }, [d, f, done, body]);
  const set = (k: string, v: unknown) => { setChk(null); setSure(false); setF((x: Any) => ({ ...x, [k]: v })); };
  const line = (no: number, p: Any) => { setChk(null); setSure(false); setF((x: Any) => ({ ...x, lines: x.lines.map((l: Any) => { if (l.n !== no) return l; const m = { ...l, ...p }; if ("rate" in p || "qty" in p) { if (m.rate !== "") m.amount = r2(n(m.rate) * n(m.qty)); } else if ("amount" in p) m.rate = rateOf(m); return m; }) })); };
  const orig = useMemo(() => new Map<number, Any>((d?.original.lines || []).map((l: Any) => [l.n, l])), [d]), items = useMemo(() => new Map<string, Any>((d?.items || []).map((i: Any) => [i.name, i])), [d]);
  const taxable = f ? r2(f.lines.reduce((s: number, l: Any) => s + n(l.amount), 0)) : 0, total = f ? r2(taxable + n(f.cgst) + n(f.sgst) + n(f.igst) + n(f.roundOff)) : 0;
  const reckon = () => { const t = r2(f.lines.reduce((s: number, l: Any) => s + (n(l.amount) * n(l.gst)) / 100, 0)), h = r2(t / 2); setChk(null); setSure(false); setF({ ...f, ...(f.kind === "transfer" ? { cgst: 0, sgst: 0, igst: 0 } : f.kind === "intra" ? { cgst: h, sgst: h, igst: 0 } : { cgst: 0, sgst: 0, igst: t }) }); };
  const push = async () => {
    setBusy("push"); setErr("");
    try {
      const r = await live("POST", "manual-push", { ...body(f), hash: d.hash, reason, company: d.company }); if (!r.sent) { setChk(r); setSure(false); return; } moved.current = true;
      const a = Date.now(); let h: Any = null; do { await new Promise((k) => setTimeout(k, 3000)); h = (await live("GET", "manual-history?id=" + encodeURIComponent(id)).catch(() => null))?.rows?.[0] || h; } while (Date.now() - a < 120000 && (!h || ["queued", "posting"].includes(h.status)));
      setDone(h || { status: "queued" }); if (h) setD((x: Any) => ({ ...x, history: [h, ...x.history.filter((y: Any) => y.at !== h.at)] }));
    } catch (e) { setErr((e as Error).message); setSure(false); } finally { setBusy(""); }
  };
  const was = (a: unknown, b: unknown, t?: (v: unknown) => string) => (same(a, b) ? null : <small className="p2t-was">PACT: {a === "" || a === null || a === undefined ? "nothing" : t ? t(a) : String(a)}</small>);
  const cls = (a: unknown, b: unknown) => (same(a, b) ? undefined : "p2t-chg"), O = d?.original, ready = !!chk && !chk.errors.length && reason.trim().length >= 5 && !d?.stop;
  const zero = f?.lines.some((l: Any) => !n(l.amount)), blank = f?.lines.some((l: Any) => l.gst === null);
  return <Box wide="x" title={`Edit & Approve: ${id}`} onClose={shut}>
    {!d && !err && <p className="p2t-empty">Reading the document from PACT…</p>}{err && <p className="p2t-err" role="alert">{err}</p>}
    {done && <div role="status" className={done.status === "verified" ? "p2t-ok" : "p2t-err"}>{done.status === "verified" ? <><b>{done.kind === "regular" ? "Regular" : "Optional"} voucher {done.voucher || ""} is in {d.company}.</b> It was read back from Tally and is the same.{done.kind !== "regular" && " It is not in the accounts until someone makes it Regular in Tally."}</> : ["queued", "posting"].includes(done.status) ? <b>Tally has not answered yet. The list shows the result by itself.</b> : <><b>It is not confirmed in Tally.</b> {done.error}</>}</div>}
    {d && !done && d.block && <p className="p2t-err" role="alert"><b>Nothing can be sent.</b> {d.block}</p>}
    {d && f && !done && !d.block && <div className="p2t-appr">
      {d.note && <p className="p2t-err">{d.note}</p>}{d.stop && <p className="p2t-err">{d.stop}</p>}
      {!!d.why.length && <details open={d.why.length < 6}><summary>Why the automatic posting stopped ({d.why.length})</summary><ul className="p2t-pl">{d.why.map((x: string) => <li key={x}>{x}</li>)}</ul></details>}
      <div className="p2t-fg">
        <label>Invoice number<input value={id} readOnly /></label>
        <label>Invoice date<input type="date" value={f.date} className={cls(O.date, f.date)} onChange={(e) => set("date", e.target.value)} />{was(O.date, f.date, (v) => day(String(v)))}</label>
        <label>Party in PACT<input value={d.party.name + (d.party.code ? ` (${d.party.code})` : "")} readOnly /></label>
        <label>Tally ledger<input list="p2t-led" value={f.party} placeholder="Choose the ledger" className={cls(O.party, f.party)} onChange={(e) => set("party", e.target.value)} /></label>
        <label>Party GSTIN<input value={f.gstin} className={cls(O.gstin, f.gstin)} onChange={(e) => set("gstin", e.target.value.toUpperCase())} />{was(O.gstin, f.gstin)}</label>
        <label>Posted as<select value={f.kind} onChange={(e) => set("kind", e.target.value)}><option value="">Choose one</option>{KINDS.filter(([k]) => k !== "transfer" || d.register === "outward").map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
      </div>
      <datalist id="p2t-led">{d.ledgers.map((x: Any) => <option key={x.name} value={x.name}>{x.gstin}</option>)}</datalist><datalist id="p2t-itm">{d.items.map((x: Any) => <option key={x.name} value={x.name}>{x.unit}{x.gst === null ? "" : `, GST ${x.gst}%`}</option>)}</datalist>
      <div className="p2t-scroll p2t-al"><table><thead><tr><th>#</th><th>Product name</th><th>Code</th><th>HSN</th><th>Quantity</th><th>UOM</th><th>Rate</th><th>Amount</th><th>GST %</th><th>Tally item</th><th><span className="p2t-sr">Remove</span></th></tr></thead><tbody>{f.lines.map((l: Any) => { const o = orig.get(l.n) || {}, t = `Line ${l.n}`, it = items.get(l.tally); return <tr key={l.n}>
        <td>{l.n}</td><td><input aria-label={`${t} product name`} className={"w3 " + (cls(o.name, l.name) || "")} value={l.name} title={l.name} onChange={(e) => line(l.n, { name: e.target.value })} />{was(o.name, l.name)}</td>
        <td><input aria-label={`${t} product code`} className={"w1 " + (cls(o.code, l.code) || "")} value={l.code} onChange={(e) => line(l.n, { code: e.target.value })} />{was(o.code, l.code)}</td>
        <td><input aria-label={`${t} HSN`} className={"w1 " + (cls(o.hsn, l.hsn) || "")} value={l.hsn} onChange={(e) => line(l.n, { hsn: e.target.value })} />{was(o.hsn, l.hsn)}</td>
        <td><input aria-label={`${t} quantity`} inputMode="decimal" className={"w1 r " + (cls(o.qty, l.qty) || "")} value={l.qty} onChange={(e) => line(l.n, { qty: e.target.value })} />{was(o.qty, l.qty)}</td>
        <td><input aria-label={`${t} UOM`} className={"w1 " + (cls(o.unit, l.unit) || "")} value={l.unit} onChange={(e) => line(l.n, { unit: e.target.value })} />{was(o.unit, l.unit)}</td>
        <td><input aria-label={`${t} rate`} inputMode="decimal" className={"w1 r " + (cls(rateOf(o), l.rate) || "")} value={l.rate} onChange={(e) => line(l.n, { rate: e.target.value, ...(e.target.value === "" ? { amount: 0 } : {}) })} />{was(rateOf(o) || "₹0", l.rate || "₹0")}</td>
        <td><input aria-label={`${t} amount`} inputMode="decimal" className={"w2 r " + (cls(o.amount, l.amount) || "")} value={l.amount} onChange={(e) => line(l.n, { amount: e.target.value })} />{was(o.amount, l.amount, (v) => money(n(v)))}</td>
        <td><select aria-label={`${t} GST rate`} className={cls(o.gst, l.gst)} value={l.gst === null ? "" : String(l.gst)} onChange={(e) => line(l.n, { gst: e.target.value === "" ? null : Number(e.target.value) })}><option value="">Not sent</option>{RATES.map((x) => <option key={x} value={String(x)}>{x === 0 ? "0 (Nil Rated)" : x}</option>)}</select></td>
        <td><input aria-label={`${t} Tally item`} list="p2t-itm" className="w3" value={l.tally} placeholder="New item from PACT" title={l.tally || "A new item in All PACT New Data"} onChange={(e) => line(l.n, { tally: e.target.value })} /><small>{it ? `${it.unit}${it.gst === null ? "" : `, GST ${it.gst}%`}` : l.tally ? "Not in Tally" : "All PACT New Data"}</small></td>
        <td><button className="p2t-btn sm" aria-label={`Remove line ${l.n}`} onClick={() => { setChk(null); setSure(false); setF({ ...f, lines: f.lines.filter((x: Any) => x.n !== l.n) }); }}>Remove</button></td></tr>; })}</tbody></table></div>
      <div className="p2t-fg"><label>Taxable amount<input value={taxable.toFixed(2)} readOnly className="r" /></label>{(["cgst", "sgst", "igst"] as const).map((k) => <label key={k}>{k.toUpperCase()}<input inputMode="decimal" className={"r " + (cls(O[k], f[k]) || "")} value={f[k]} onChange={(e) => set(k, e.target.value)} />{was(O[k], f[k], (v) => money(n(v)))}</label>)}<label>Round-off<input inputMode="decimal" className={"r " + (cls(O.roundOff, f.roundOff) || "")} value={f.roundOff} onChange={(e) => set("roundOff", e.target.value)} /></label><label>Total amount<input value={total.toFixed(2)} readOnly className="r p2t-tot" /></label></div>
      <div className="p2t-bar p2t-ctl">{blank && <label>GST % for all lines without one<select value="" onChange={(e) => { const g = Number(e.target.value); setChk(null); setSure(false); setF({ ...f, lines: f.lines.map((l: Any) => (l.gst === null ? { ...l, gst: g } : l)) }); }}><option value="">Choose</option>{RATES.map((x) => <option key={x} value={String(x)}>{x}</option>)}</select></label>}<button className="p2t-btn" onClick={reckon} disabled={!f.kind || (blank && f.kind !== "transfer")}>Calculate GST from the lines</button><button className="p2t-btn" onClick={() => { setChk(null); setSure(false); setF(toForm(d.start)); }}>Undo all edits</button>{zero && <label className="p2t-chk"><input type="checkbox" checked={f.zero} onChange={(e) => set("zero", e.target.checked)} />Allow lines without a price (they go in with their quantity at ₹0)</label>}</div>
      {chk?.errors.length > 0 && <div className="p2t-err"><b>Tally still needs this ({chk.errors.length})</b><ul className="p2t-pl">{chk.errors.slice(0, 30).map((x: string) => <li key={x}>{x}</li>)}{chk.errors.length > 30 && <li>and {chk.errors.length - 30} more</li>}</ul></div>}
      {chk?.warnings.length > 0 && <details open={chk.warnings.length < 6}><summary>Please check, this does not stop it ({chk.warnings.length})</summary><ul className="p2t-pl">{chk.warnings.map((x: string) => <li key={x}>{x}</li>)}</ul></details>}
      {chk?.changes?.length > 0 && <p className="p2t-small">{chk.changes.length} value{chk.changes.length > 1 ? "s" : ""} changed from PACT. They are kept in the approval history.</p>}{chk?.newItems?.length > 0 && <p className="p2t-small">{chk.newItems.length} new stock item{chk.newItems.length > 1 ? "s are" : " is"} made under &quot;All PACT New Data&quot;.</p>}
      <label className="p2t-rs">Reason for the manual approval<textarea rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: price confirmed by Accounts on the phone" /></label>
      <div className="p2t-bar">{sure ? <><b>Send {money(total)} to {d.company} as an Optional voucher?</b><button className="p2t-btn pri" onClick={push} disabled={busy === "push" || !ready}>{busy === "push" ? "Sending and reading back…" : "Yes, push to Tally"}</button><button className="p2t-btn" onClick={() => setSure(false)} disabled={busy === "push"}>Cancel</button></> : <button className="p2t-btn pri" disabled={!ready || !!busy} onClick={() => setSure(true)}>Approve &amp; Push to Tally</button>}<span className="p2t-small">{d.company} only, as an Optional voucher. PACT is not changed.{!chk && " Checking your edits…"}</span></div>
    </div>}
    {d && <><h3>Approval history</h3><Approvals rows={d.history} /></>}
  </Box>;
}
/** Every manual approval of one document: who, when, why, what was changed and the voucher. */
export function Approvals({ rows }: { rows: Any[] }) {
  if (!rows.length) return <p className="p2t-small">Nobody has approved it by hand yet.</p>;
  return <>{rows.map((h) => <details key={h.at} className="p2t-hi" open={rows.length === 1}><summary>{when(h.at)}, {h.by}: {h.status === "verified" ? KIND_WORD[h.kind] || "In Tally" : ["queued", "posting"].includes(h.status) ? "On its way" : "Not in Tally"}{h.voucher ? ` ${h.voucher}` : ""}</summary>
    <Facts rows={[["Approved by", h.by], ["Approval date and time", new Date(h.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "medium" })], ["Reason", h.reason], ["Tally voucher", h.voucher], ["Voucher kind", h.status === "verified" ? KIND_WORD[h.kind] : ""], ["Total", typeof h.total === "number" ? money(h.total) : ""]]} />{h.status !== "verified" && h.error && <p className="p2t-err">{h.error}</p>}
    {!!h.overridden?.length && <><b className="p2t-small">What the automatic checks had said</b><ul className="p2t-pl">{h.overridden.map((x: string) => <li key={x}>{x}</li>)}</ul></>}
    {h.changes?.length ? <div className="p2t-scroll"><table><thead><tr><th>Where</th><th>Value</th><th>Original (PACT)</th><th>Edited</th></tr></thead><tbody>{h.changes.map((c: Any, k: number) => <tr key={k}><td>{c.where}</td><td>{c.field}</td><td>{c.from}</td><td>{c.to}</td></tr>)}</tbody></table></div> : <p className="p2t-small">No value was changed.</p>}</details>)}</>;
}
export function ApprovalHistory({ id, onClose }: { id: string; onClose: () => void }) {
  const [r, setR] = useState<Any[] | null>(null), [err, setErr] = useState(""); useEffect(() => { live("GET", "manual-history?id=" + encodeURIComponent(id)).then((x) => setR(x.rows)).catch((e) => setErr(e.message)); }, [id]);
  return <Box wide title={`Approval history: ${id}`} onClose={onClose}>{err && <p className="p2t-err">{err}</p>}{r ? <Approvals rows={r} /> : !err && <p className="p2t-empty">Reading…</p>}</Box>;
}
