"use client";
/** "Online Bill Library" in the Add a bill window (owner 2026-12-28): the bills in Google Drive and in the dashboard, to look at, download or fill the form from. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Bill } from "@/lib/types";
import { buildLibrary, filterLibrary, fyOf, dayIST, NO_FILTER, STATUSES, type LibEntry, type LibFile, type LibFilter, type Rec } from "@/lib/billLibrary";
import { cleared } from "@/lib/validate";
import { rowToBill } from "@/lib/data";
import { supabase } from "@/lib/supabaseClient";
import { matchSupplier } from "@/lib/suppliers";
import { inr } from "@/lib/format";
import { Icon } from "./icons";
import DateRange from "./DateRange";

const PER_PAGE = 24;
const CHECK_MS = 10000;   // how often the dashboard's records are asked again, so that other computers show the same
export const vendorOf = (v: string, gst?: string) => matchSupplier(gst || "", v).supplier?.name || v;
const MONTHS = ["April", "May", "June", "July", "August", "September", "October", "November", "December", "January", "February", "March"];
const monthNo = (i: number) => String(((i + 3) % 12) + 1).padStart(2, "0");
const day = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "");
const MIME = { PDF: "application/pdf", JPG: "image/jpeg", PNG: "image/png", WEBP: "image/webp" } as const;

// Kept while the page is open, so the library is there at once the next time and originals are not fetched again.
let FILES: LibFile[] = [];
let VIEW: "grid" | "list" = "grid";
const THUMBS = new Map<string, string>();

/** Every bill record of the dashboard, a few columns only. Throws when it cannot be read: then nobody can say what is there. */
export async function readRecords(): Promise<Rec[]> {
  if (!supabase) return [];
  const out: Rec[] = [];
  for (let at = 0; ; at += 1000) {
    const { data, error } = await supabase.from("bills").select("id,vendor,vendor_gst,invoice,date_full,scan_url").order("id").range(at, at + 999);
    if (error || !data) throw new Error("The dashboard's records could not be checked.");
    data.forEach((x) => out.push({ id: x.id, vendor: x.vendor || "", vendorGst: x.vendor_gst || "", invoice: x.invoice || "", dateFull: x.date_full || "", scanUrl: x.scan_url || "" }));
    if (data.length < 1000) return out;
  }
}

/** A small picture of a photo kept in the dashboard's own store; the original is not loaded for it. */
const smallScan = (e: LibEntry) => { const u = (e.scanUrl || "").split("#")[0]; return !u || /\.pdf$/i.test(u) || !u.includes("/storage/v1/object/public/") ? "" : u.replace("/storage/v1/object/public/", "/storage/v1/render/image/public/") + "?width=360&quality=50&resize=contain"; };

class Outside extends Error {}
async function ask(q: string, init?: RequestInit) {
  const r = await fetch("/api/bill-library" + q, init);
  if (r.status === 403) throw new Outside("This file opens only on the factory internet.");
  return r;
}
/** The original: from Google Drive when it is there, else the dashboard's own scan. */
async function original(e: LibEntry): Promise<File> {
  let r: Response;
  try {
    if (e.fileId) r = await ask("?file=" + e.fileId);
    else r = await fetch((e.scanUrl || "").split("#")[0]);
  } catch (x) { if (x instanceof Outside) throw x; throw new Error("No answer. Check the internet and try again."); }
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || "The file could not be opened (" + r.status + ").");
  const b = await r.blob();
  return new File([b], e.name, { type: b.type && b.type !== "application/octet-stream" ? b.type : MIME[e.ext] });
}

export default function BillLibrary({ bills, disabled, onPick, onOpenBill }: { bills: Bill[]; disabled?: boolean; onPick: (file: File, e: LibEntry) => void; onOpenBill: (id: number) => void }) {
  const [files, setFiles] = useState<LibFile[]>(FILES);
  const [drive, setDrive] = useState<"checking" | "ok" | "outside" | "off" | "error">("checking");
  const [note, setNote] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [f, setF] = useState<LibFilter>(NO_FILTER);
  const [page, setPage] = useState(0);
  const [view, setView] = useState(VIEW);
  const [, drawn] = useState(0);
  const [getting, setGetting] = useState("");
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<{ e: LibEntry; file?: File; problem?: string } | null>(null);
  const on = useRef(true), running = useRef(false);

  const sync = useCallback(async (full: boolean) => {
    if (running.current) return;
    running.current = true; setSyncing(true);
    try {
      const load = async () => {
        const d = await (await ask("")).json();
        if (!on.current) return false;
        if (!d.ok) { if (d.reason === "not_configured") { setDrive("off"); return false; } throw new Error(d.error); }
        FILES = d.files; setFiles(d.files); setDrive("ok"); setNote(d.syncedAt ? "Google Drive checked " + new Date(d.syncedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "");
        return true;
      };
      if (!(await load())) return;
      for (let i = 0; i < 30 && on.current; i++) {
        const d = await (await ask("", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ full: full && i === 0 }) })).json();
        if (!d.ok) throw new Error(d.error || "Google Drive did not answer.");
        if (!(await load()) || !d.walking) break;
        if (d.busy) await new Promise((z) => setTimeout(z, 6000));
      }
    } catch (e) {
      if (!on.current) return;
      if (e instanceof Outside) setDrive("outside"); else { setDrive("error"); setNote(String((e as Error).message || e)); }
    } finally { running.current = false; if (on.current) setSyncing(false); }
  }, []);
  // On opening, every 2 minutes while it is in view, and when coming back to the page.
  useEffect(() => {
    on.current = true; sync(false);
    const t = setInterval(() => { if (!document.hidden) sync(false); }, 120000), back = () => sync(false);
    window.addEventListener("focus", back);
    return () => { on.current = false; clearInterval(t); window.removeEventListener("focus", back); };
  }, [sync]);

  // What is in the dashboard: asked from the database itself on opening, every few seconds and before each adding, so a bill
  // added on another computer shows here without a refresh. Bills this page has not loaded are fetched.
  const [checked, setChecked] = useState<"no" | "yes" | "failed">("no");
  const [extra, setExtra] = useState<Bill[]>([]);
  const known = useRef(bills); known.current = bills;
  const check = useCallback(async (): Promise<Bill[] | null> => {
    try {
      const recs = await readRecords(), have = new Set(known.current.map((b) => b.id)), miss = recs.filter((x) => !have.has(x.id)).map((x) => x.id);
      const more: Bill[] = [];
      for (let i = 0; supabase && i < miss.length; i += 200) {
        const { data, error } = await supabase.from("bills").select("*").in("id", miss.slice(i, i + 200));
        if (error || !data) throw new Error("not read");
        more.push(...data.map(rowToBill));
      }
      if (on.current) { setExtra(more); setChecked("yes"); }
      return [...known.current, ...more];
    } catch { if (on.current) setChecked("failed"); return null; }
  }, []);
  useEffect(() => {
    check();
    const t = setInterval(() => { if (!document.hidden) check(); }, CHECK_MS), back = () => { check(); };
    window.addEventListener("focus", back);
    return () => { clearInterval(t); window.removeEventListener("focus", back); };
  }, [check]);
  const records = useMemo(() => { const have = new Set(bills.map((b) => b.id)); return [...bills, ...extra.filter((b) => !have.has(b.id))]; }, [bills, extra]);

  const all = useMemo(() => buildLibrary(files, records, cleared, vendorOf), [files, records]);
  const shown = useMemo(() => filterLibrary(all, f), [all, f]);
  const years = useMemo(() => Array.from(new Set(all.map((e) => fyOf(e.date || dayIST(e.added))).filter(Boolean))).sort().reverse(), [all]);
  const types = useMemo(() => Array.from(new Set(all.map((e) => e.ext))).sort(), [all]);
  const pages = Math.max(1, Math.ceil(shown.length / PER_PAGE)), at = Math.min(page, pages - 1);
  const now = useMemo(() => shown.slice(at * PER_PAGE, (at + 1) * PER_PAGE), [shown, at]);
  const set = (p: Partial<LibFilter>) => { setF((x) => ({ ...x, ...p })); setPage(0); };
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTER);

  // Small pictures of the files on this page only.
  const want = now.filter((e) => e.fileId && !smallScan(e) && !THUMBS.has(e.fileId)).map((e) => e.fileId).join(",");
  useEffect(() => {
    if (!want || drive !== "ok") return;
    let live = true;
    ask("?thumbs=" + want).then((r) => r.json()).then((d) => { if (!d.ok) return; Object.entries(d.thumbs as Record<string, string>).forEach(([k, v]) => THUMBS.set(k, v)); if (live) drawn((n) => n + 1); }).catch(() => {});
    return () => { live = false; };
  }, [want, drive]);

  const fail = (x: unknown) => { if (x instanceof Outside) setDrive("outside"); return String((x as Error).message || x); };
  async function preview(e: LibEntry) {
    setErr(""); setOpen({ e });
    try { const file = await original(e); setOpen((o) => (o?.e.key === e.key ? { e, file } : o)); }
    catch (x) { const problem = fail(x); setOpen((o) => (o?.e.key === e.key ? { e, problem } : o)); }
  }
  async function download(e: LibEntry, have?: File) {
    setErr(""); setGetting("d" + e.key);
    try {
      const u = URL.createObjectURL(have || (await original(e))), a = document.createElement("a");
      a.href = u; a.download = e.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 30000);
    } catch (x) { setErr(fail(x)); }
    setGetting("");
  }
  async function pick(e: LibEntry, have?: File, looked = false) {
    setErr(""); setGetting("p" + e.key);
    try {
      const fresh = await check();   // added on another computer a moment ago?
      if (!fresh) throw new Error("The dashboard's records could not be checked, so nothing was added. Check the internet and press Refresh.");
      const now = buildLibrary(files, fresh, cleared, vendorOf).find((x) => x.key === e.key);
      if (now?.saved) throw new Error(`${now.vendor} · ${now.invoice} is in the dashboard already. It was not added again.`);
      if (now?.maybe && !looked) { setGetting(""); preview(now); return; }
      const file = have || (await original(e)); setOpen(null); onPick(file, e);
    } catch (x) { setErr(fail(x)); setOpen(null); }
    setGetting("");
  }

  const busy = !!getting || !!disabled;
  // One button per bill (owner 2026-12-28): green to add a Drive file that has no record, "Added" and locked for every bill
  // the dashboard has, whatever its status, and amber when it may be there already: a person compares first.
  const main = (e: LibEntry, file?: File, inPreview = false) => e.saved
    ? <button type="button" className="btn bl-added" disabled title="This bill is in the dashboard"><Icon n="check" size={13} />Added to Dashboard</button>
    : checked !== "yes" ? <button type="button" className="btn btn-ghost" disabled title={checked === "no" ? "" : "The dashboard's records could not be read, so it is not known whether this bill is there. Press Refresh"}><Icon n={checked === "no" ? "refresh" : "alert"} size={13} />{checked === "no" ? "Checking…" : "Not checked"}</button>
    : e.maybe && !inPreview ? <button type="button" className="btn bl-maybe" disabled={busy} title={e.maybe.text} onClick={() => preview(e)}><Icon n="alert" size={13} />Review match</button>
    : <>{e.maybe && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setOpen(null); onOpenBill(e.maybe!.billId); }}><Icon n="arrowRight" size={13} />Open the saved bill</button>}
        <button type="button" className="btn btn-primary" disabled={busy} title="Reads this bill into the form. Check it, then it is added" onClick={() => pick(e, file, inPreview)}><Icon n="plus" size={13} />{getting === "p" + e.key ? "Adding…" : e.maybe ? "Not the same: Add to Dashboard" : "Add to Dashboard"}</button></>;
  const acts = (e: LibEntry) => <div className="bl-acts">{main(e)}
    <button type="button" className="btn btn-ghost" disabled={busy} title="Preview" aria-label={"Preview " + e.name} onClick={() => preview(e)}><Icon n="eye" size={14} /></button>
    <button type="button" className="btn btn-ghost" disabled={busy} title="Download" aria-label={"Download " + e.name} onClick={() => download(e)}><Icon n={getting === "d" + e.key ? "refresh" : "download"} size={14} /></button></div>;
  const chip = (e: LibEntry) => e.status !== "Posted to PACT" && <span className={"bl-st s" + STATUSES.indexOf(e.status)} title={e.why}>{e.status}</span>;
  const thumb = (e: LibEntry) => { const s = smallScan(e) || (e.fileId ? THUMBS.get(e.fileId) : ""); return <button type="button" className="bl-th" disabled={busy} aria-label={"Preview " + e.name} onClick={() => preview(e)}>
    <Icon n={e.ext === "PDF" ? "file" : "image"} size={26} />
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {s && <img src={s} alt="" loading="lazy" onError={(x) => { x.currentTarget.style.display = "none"; }} />}<span className="bl-ext">{e.ext}</span></button>; };
  const money = (e: LibEntry) => (e.amount == null ? "–" : "₹" + inr(e.amount));
  const place = (e: LibEntry) => (e.fileId ? (e.test ? "Google Drive, test folder" : "Google Drive") : "Dashboard, not in Google Drive yet");

  return (
    <div className="bl">
      <div className="bl-bar">
        <span className="bl-q"><Icon n="search" size={14} /><input value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search vendor, invoice number or file name" aria-label="Search bills" /></span>
        <span className="bl-tg">{(["grid", "list"] as const).map((v) => <button type="button" key={v} className={view === v ? "on" : ""} aria-pressed={view === v} onClick={() => { VIEW = v; setView(v); }}><Icon n={v} size={14} />{v === "grid" ? "Grid" : "List"}</button>)}</span>
        <button type="button" className="btn btn-ghost" disabled={syncing} onClick={() => { check(); sync(true); }}><Icon n="refresh" size={13} />{syncing ? "Checking…" : "Refresh"}</button>
      </div>
      <div className="bl-fil">
        <select value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Posting status"><option value="">All statuses</option>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
        <select value={f.type} onChange={(e) => set({ type: e.target.value })} aria-label="File type"><option value="">All file types</option>{types.map((s) => <option key={s}>{s}</option>)}</select>
        <select value={f.fy} onChange={(e) => set({ fy: e.target.value })} aria-label="Financial year"><option value="">All years</option>{years.map((s) => <option key={s} value={s}>FY {s}</option>)}</select>
        <select value={f.month} onChange={(e) => set({ month: e.target.value })} aria-label="Month"><option value="">All months</option>{MONTHS.map((m, i) => <option key={m} value={monthNo(i)}>{m}</option>)}</select>
        <DateRange value={{ from: f.from, to: f.to }} onChange={(r) => set(r)} />
        {filtered && <button type="button" className="mini" onClick={() => set(NO_FILTER)}>Clear</button>}
      </div>
      {drive === "error" && <div className="behist review" style={{ margin: "0 0 10px" }}><Icon n="alert" size={14} /><span className="behist-t">Google Drive could not be checked: {note} The bills known so far are shown.</span></div>}
      {err && <div className="behist review" style={{ margin: "0 0 10px" }}><Icon n="alert" size={14} /><span className="behist-t">{err}</span></div>}
      {now.length === 0 ? <div className="mailbox-e" style={{ justifyContent: "center", padding: 40 }}>{syncing && !all.length ? <><span className="bespin" />Reading the library…</> : filtered ? "No bill fits this search." : "No bills yet."}</div>
        : view === "grid" ? <div className="bl-grid">{now.map((e) => <div className="bl-card" key={e.key}>{thumb(e)}
            <div className="bl-b"><div className="bl-r"><b title={e.vendor}>{e.vendor || "Vendor not read yet"}</b>{chip(e)}</div>
              <div className="bl-r"><span title={e.name}>{e.invoice || e.name}</span><b className="tnum">{money(e)}</b></div>
              <div className="bl-r bl-m" title={place(e)}><span>{day(e.date) || "No bill date"}</span><span>Added {day(dayIST(e.added)) || "–"}</span></div>{acts(e)}</div></div>)}</div>
        : <div className="bl-tb"><table><thead><tr><th></th><th>Vendor</th><th>Invoice</th><th>Bill date</th><th className="r">Amount</th><th>Type</th><th>Added</th><th>Status</th><th></th></tr></thead>
            <tbody>{now.map((e) => <tr key={e.key}><td>{thumb(e)}</td><td><b>{e.vendor || "Not read yet"}</b><small title={place(e)}>{e.name}</small></td><td>{e.invoice || "–"}</td><td>{day(e.date) || "–"}</td><td className="r tnum">{money(e)}</td><td>{e.ext}</td><td>{day(dayIST(e.added)) || "–"}</td><td>{chip(e)}</td><td>{acts(e)}</td></tr>)}</tbody></table></div>}
      <div className="bl-foot"><span>{shown.length ? `${at * PER_PAGE + 1}–${Math.min(shown.length, (at + 1) * PER_PAGE)} of ${shown.length} bills` : "0 bills"}{checked === "failed" ? " · Dashboard records could not be checked" : drive === "ok" && note ? " · " + note : drive === "outside" ? " · Bills only in Google Drive show on the factory internet" : drive === "off" ? " · Google Drive is not connected yet" : ""}</span>
        <span className="bl-pg"><button type="button" className="mini" disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</button>Page {at + 1} of {pages}<button type="button" className="mini" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</button></span></div>
      {open && createPortal(<Preview o={open} onClose={() => setOpen(null)}>{main(open.e, open.file, true)}<button type="button" className="btn btn-ghost" disabled={busy || !open.file} onClick={() => download(open.e, open.file)}><Icon n="download" size={14} />Download</button></Preview>, document.body)}
    </div>
  );
}

function Preview({ o, onClose, children }: { o: { e: LibEntry; file?: File; problem?: string }; onClose: () => void; children: React.ReactNode }) {
  const [url, setUrl] = useState("");
  useEffect(() => { if (!o.file) return; const u = URL.createObjectURL(o.file); setUrl(u); return () => URL.revokeObjectURL(u); }, [o.file]);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close.current(); } }; window.addEventListener("keydown", esc, true); return () => window.removeEventListener("keydown", esc, true); }, []);
  const page = /#page=(\d+)/.exec(o.e.fileId ? "" : o.e.scanUrl || "")?.[1] || 1;
  return (
    <div className="bl-pv" role="dialog" aria-label={"Preview of " + o.e.name}>
      <div className="bl-pvh"><Icon n={o.e.ext === "PDF" ? "file" : "image"} size={15} /><b>{[o.e.vendor, o.e.invoice].filter(Boolean).join(" · ") || o.e.name}</b>{o.e.maybe && !o.e.saved && <small className="bl-may">{o.e.maybe.text}</small>}{!o.e.maybe && o.e.status !== "Posted to PACT" && <><span className={"bl-st s" + STATUSES.indexOf(o.e.status)}>{o.e.status}</span><small>{o.e.why}</small></>}<span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>{children}<button type="button" className="btn btn-ghost" aria-label="Close preview" onClick={onClose}><Icon n="x" size={15} /></button></span></div>
      {o.problem ? <div className="mailbox-e" style={{ justifyContent: "center", padding: 60 }}>{o.problem}</div>
        : !url ? <div className="mailbox-e" style={{ justifyContent: "center", padding: 60 }}><span className="bespin" />Opening the original…</div>
        : o.file?.type === "application/pdf" ? <iframe src={url + "#page=" + page + "&view=FitH&navpanes=0"} title={"Preview of " + o.e.name} />
        /* eslint-disable-next-line @next/next/no-img-element */
        : <div className="bl-pvi"><img src={url} alt={"Preview of " + o.e.name} /></div>}
    </div>
  );
}
