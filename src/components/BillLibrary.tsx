"use client";
/** "Online Bill Library" in the Add a bill window (owner 2026-12-28): the bills in Google Drive and in the dashboard, to look at, download or fill the form from. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Bill } from "@/lib/types";
import { buildLibrary, filterLibrary, fyOf, dayIST, NO_FILTER, STATUSES, type LibEntry, type LibFile, type LibFilter } from "@/lib/billLibrary";
import { cleared } from "@/lib/validate";
import { inr } from "@/lib/format";
import { Icon } from "./icons";

const PER_PAGE = 24;
const MONTHS = ["April", "May", "June", "July", "August", "September", "October", "November", "December", "January", "February", "March"];
const monthNo = (i: number) => String(((i + 3) % 12) + 1).padStart(2, "0");
const day = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "");
const MIME = { PDF: "application/pdf", JPG: "image/jpeg", PNG: "image/png", WEBP: "image/webp" } as const;

// Kept while the page is open, so the library is there at once the next time and originals are not fetched again.
let FILES: LibFile[] = [];
let VIEW: "grid" | "list" = "grid";
const THUMBS = new Map<string, string>();

/** A small picture of a photo kept in the dashboard's own store; the original is not loaded for it. */
const smallScan = (e: LibEntry) => { const u = (e.scanUrl || "").split("#")[0]; return !u || /\.pdf$/i.test(u) || !u.includes("/storage/v1/object/public/") ? "" : u.replace("/storage/v1/object/public/", "/storage/v1/render/image/public/") + "?width=360&quality=50&resize=contain"; };

class SignIn extends Error {}
type Dev = { id: string; name: string; code: string; agent: string | null; approved: string | null; seen: string | null };
type Access = { state: "approved" | "pending" | "none"; name?: string; code?: string; admin: string; devices?: Dev[] };
const machine = (a: string | null) => (/iPhone|iPad/.test(a || "") ? "iPhone / iPad" : /Android/.test(a || "") ? "Android" : /Windows/.test(a || "") ? "Windows PC" : /Mac OS/.test(a || "") ? "Mac" : "Device");
async function ask(q: string, init?: RequestInit) {
  const r = await fetch("/api/bill-library" + q, init);
  if (r.status === 401) throw new SignIn("This device is not approved yet to open files from Google Drive.");
  return r;
}
/** The original: from Google Drive when it is there, else the dashboard's own scan. */
async function original(e: LibEntry): Promise<File> {
  let r: Response;
  try {
    if (e.fileId) r = await ask("?file=" + e.fileId);
    else r = await fetch((e.scanUrl || "").split("#")[0]);
  } catch (x) { if (x instanceof SignIn) throw x; throw new Error("No answer. Check the internet and try again."); }
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || "The file could not be opened (" + r.status + ").");
  const b = await r.blob();
  return new File([b], e.name, { type: b.type && b.type !== "application/octet-stream" ? b.type : MIME[e.ext] });
}

export default function BillLibrary({ bills, disabled, onPick, onOpenBill }: { bills: Bill[]; disabled?: boolean; onPick: (file: File, e: LibEntry) => void; onOpenBill: (id: number) => void }) {
  const [files, setFiles] = useState<LibFile[]>(FILES);
  const [drive, setDrive] = useState<"checking" | "ok" | "signin" | "off" | "error">("checking");
  const [note, setNote] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [f, setF] = useState<LibFilter>(NO_FILTER);
  const [page, setPage] = useState(0);
  const [view, setView] = useState(VIEW);
  const [, drawn] = useState(0);
  const [getting, setGetting] = useState("");
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<{ e: LibEntry; file?: File; problem?: string } | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [me, setMe] = useState("");
  const [showDev, setShowDev] = useState(false);
  const on = useRef(true), running = useRef(false);

  const look = useCallback(async () => {
    try { const d = await (await fetch("/api/bill-library/access", { cache: "no-store" })).json(); if (d.ok && on.current) setAccess(d); return d.ok ? (d as Access) : null; } catch { return null; }
  }, []);
  async function change(body: Record<string, string>) {
    setErr("");
    try { const d = await (await fetch("/api/bill-library/access", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json(); if (!d.ok) setErr(d.error || "Not done. Try again."); } catch { setErr("No answer. Check the internet and try again."); }
    await look();
  }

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
      if (e instanceof SignIn) setDrive("signin"); else { setDrive("error"); setNote(String((e as Error).message || e)); }
    } finally { running.current = false; if (on.current) setSyncing(false); }
  }, []);
  // On opening, every 2 minutes while it is in view, and when coming back from the sign-in.
  useEffect(() => {
    on.current = true; look(); sync(false);
    const t = setInterval(() => { if (!document.hidden) sync(false); }, 120000), back = () => { look(); sync(false); };
    window.addEventListener("focus", back);
    return () => { on.current = false; clearInterval(t); window.removeEventListener("focus", back); };
  }, [sync, look]);
  // Waiting for the admin: the bills appear by themselves a few seconds after the approval.
  useEffect(() => {
    if (access?.state !== "pending" || drive !== "signin") return;
    const t = setInterval(async () => { if (!document.hidden && (await look())?.state === "approved") sync(false); }, 6000);
    return () => clearInterval(t);
  }, [access?.state, drive, look, sync]);

  const all = useMemo(() => buildLibrary(files, bills, cleared), [files, bills]);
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

  const fail = (x: unknown) => { if (x instanceof SignIn) setDrive("signin"); return String((x as Error).message || x); };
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
  async function pick(e: LibEntry, have?: File) {
    setErr(""); setGetting("p" + e.key);
    try { const file = have || (await original(e)); setOpen(null); onPick(file, e); } catch (x) { setErr(fail(x)); setOpen(null); }
    setGetting("");
  }

  const waiting = (access?.devices || []).filter((d) => !d.approved).length;
  const busy = !!getting || !!disabled;
  const canPick = (e: LibEntry) => e.status !== "Posted to PACT" && !(e.billId && !e.open && e.status === "Unknown");
  const main = (e: LibEntry, file?: File) => e.open && e.billId
    ? <button type="button" className="btn btn-primary" disabled={busy} title="This bill is in the dashboard already: open it there, so that it is not entered twice" onClick={() => { setOpen(null); onOpenBill(e.billId!); }}><Icon n="arrowRight" size={13} />Open bill</button>
    : canPick(e)
      ? <button type="button" className="btn btn-primary" disabled={busy} title="Reads this bill and fills the form from it" onClick={() => pick(e, file)}><Icon n="check" size={13} />{getting === "p" + e.key ? "Opening…" : "Select Bill"}</button>
      : <button type="button" className="btn btn-ghost" disabled title={e.why}><Icon n="lock" size={13} />{e.status === "Posted to PACT" ? "Already posted" : "Not available"}</button>;
  const acts = (e: LibEntry) => <div className="bl-acts">{main(e)}
    <button type="button" className="btn btn-ghost" disabled={busy} title="Preview" aria-label={"Preview " + e.name} onClick={() => preview(e)}><Icon n="eye" size={14} /></button>
    <button type="button" className="btn btn-ghost" disabled={busy} title="Download" aria-label={"Download " + e.name} onClick={() => download(e)}><Icon n={getting === "d" + e.key ? "refresh" : "download"} size={14} /></button></div>;
  const chip = (e: LibEntry) => <span className={"bl-st s" + STATUSES.indexOf(e.status)} title={e.why}>{e.status}</span>;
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
        <button type="button" className="btn btn-ghost" disabled={syncing} onClick={() => sync(true)}><Icon n="refresh" size={13} />{syncing ? "Checking…" : "Refresh"}</button>
        {access?.admin && <button type="button" className="btn btn-ghost" aria-expanded={showDev} onClick={() => { look(); setShowDev(!showDev); }}><Icon n="lock" size={13} />Devices{waiting ? ` (${waiting} waiting)` : ""}</button>}
      </div>
      <div className="bl-fil">
        <select value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Posting status"><option value="">All statuses</option>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
        <select value={f.type} onChange={(e) => set({ type: e.target.value })} aria-label="File type"><option value="">All file types</option>{types.map((s) => <option key={s}>{s}</option>)}</select>
        <select value={f.fy} onChange={(e) => set({ fy: e.target.value })} aria-label="Financial year"><option value="">All years</option>{years.map((s) => <option key={s} value={s}>FY {s}</option>)}</select>
        <select value={f.month} onChange={(e) => set({ month: e.target.value })} aria-label="Month"><option value="">All months</option>{MONTHS.map((m, i) => <option key={m} value={monthNo(i)}>{m}</option>)}</select>
        <label>From <input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} /></label>
        <label>To <input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></label>
        {filtered && <button type="button" className="mini" onClick={() => set(NO_FILTER)}>Clear</button>}
      </div>
      {drive === "signin" && access && (access.state === "pending"
        ? <div className="behist review" style={{ margin: "0 0 10px" }}><Icon n="lock" size={14} /><span className="behist-t">Waiting for approval: <b>{access.name}</b>, device number <b>{access.code}</b>. The Google Drive bills open here by themselves once the admin approves. This is needed only once on this device.</span></div>
        : <form className="behist review" style={{ margin: "0 0 10px" }} onSubmit={(e) => { e.preventDefault(); change({ action: "request", name: me }); }}><Icon n="lock" size={14} /><span className="behist-t">Google Drive bills open only on approved devices. Enter your name once; the admin approves this device.</span>
            <input className="bl-me" value={me} maxLength={60} onChange={(e) => setMe(e.target.value)} placeholder="Your name" aria-label="Your name" /><button type="submit" className="btn btn-primary" disabled={me.trim().length < 2}>Ask for approval</button><a className="bl-adm" href="/tools-login?next=/" target="_blank" rel="noreferrer">Admin</a></form>)}
      {showDev && access?.admin && <div className="bl-dev"><b>Devices that may open the Google Drive bills</b>{!access.devices?.length && <span className="bl-m">No device has asked yet.</span>}
        {access.devices?.map((d) => <div key={d.id}><span><b>{d.name}</b> · {machine(d.agent)} · number {d.code}</span><span className="bl-m">{d.approved ? "Approved " + day(dayIST(d.approved)) + (d.seen ? " · last used " + day(dayIST(d.seen)) : "") : "Waiting. Approve only if the person shows you this number"}</span>
          {!d.approved && <button type="button" className="btn btn-primary" onClick={() => change({ action: "approve", id: d.id })}>Approve</button>}<button type="button" className="btn btn-ghost" onClick={() => change({ action: "remove", id: d.id })}>Remove</button></div>)}</div>}
      {drive === "off" && <div className="behist review" style={{ margin: "0 0 10px" }}><Icon n="alert" size={14} /><span className="behist-t">Google Drive is not connected on this website yet (INGEST_SECRET is missing in Vercel). The dashboard&rsquo;s own bills are shown.</span></div>}
      {drive === "error" && <div className="behist review" style={{ margin: "0 0 10px" }}><Icon n="alert" size={14} /><span className="behist-t">Google Drive could not be checked: {note} The bills known so far are shown.</span></div>}
      {err && <div className="behist review" style={{ margin: "0 0 10px" }}><Icon n="alert" size={14} /><span className="behist-t">{err}</span></div>}
      {now.length === 0 ? <div className="mailbox-e" style={{ justifyContent: "center", padding: 40 }}>{syncing && !all.length ? <><span className="bespin" />Reading the library…</> : filtered ? "No bill fits this search." : "No bills yet."}</div>
        : view === "grid" ? <div className="bl-grid">{now.map((e) => <div className="bl-card" key={e.key}>{thumb(e)}
            <div className="bl-b"><div className="bl-r"><b title={e.vendor}>{e.vendor || "Vendor not read yet"}</b>{chip(e)}</div>
              <div className="bl-r"><span title={e.name}>{e.invoice || e.name}</span><b className="tnum">{money(e)}</b></div>
              <div className="bl-r bl-m" title={place(e)}><span>{day(e.date) || "No bill date"}</span><span>Added {day(dayIST(e.added)) || "–"}</span></div>{acts(e)}</div></div>)}</div>
        : <div className="bl-tb"><table><thead><tr><th></th><th>Vendor</th><th>Invoice</th><th>Bill date</th><th className="r">Amount</th><th>Type</th><th>Added</th><th>Status</th><th></th></tr></thead>
            <tbody>{now.map((e) => <tr key={e.key}><td>{thumb(e)}</td><td><b>{e.vendor || "Not read yet"}</b><small title={place(e)}>{e.name}</small></td><td>{e.invoice || "–"}</td><td>{day(e.date) || "–"}</td><td className="r tnum">{money(e)}</td><td>{e.ext}</td><td>{day(dayIST(e.added)) || "–"}</td><td>{chip(e)}</td><td>{acts(e)}</td></tr>)}</tbody></table></div>}
      <div className="bl-foot"><span>{shown.length ? `${at * PER_PAGE + 1}–${Math.min(shown.length, (at + 1) * PER_PAGE)} of ${shown.length} bills` : "0 bills"}{drive === "ok" && note ? " · " + note : ""}</span>
        <span className="bl-pg"><button type="button" className="mini" disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</button>Page {at + 1} of {pages}<button type="button" className="mini" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</button></span></div>
      {open && createPortal(<Preview o={open} onClose={() => setOpen(null)}>{main(open.e, open.file)}<button type="button" className="btn btn-ghost" disabled={busy || !open.file} onClick={() => download(open.e, open.file)}><Icon n="download" size={14} />Download</button></Preview>, document.body)}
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
      <div className="bl-pvh"><Icon n={o.e.ext === "PDF" ? "file" : "image"} size={15} /><b>{[o.e.vendor, o.e.invoice].filter(Boolean).join(" · ") || o.e.name}</b><span className={"bl-st s" + STATUSES.indexOf(o.e.status)}>{o.e.status}</span><small>{o.e.why}</small><span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>{children}<button type="button" className="btn btn-ghost" aria-label="Close preview" onClick={onClose}><Icon n="x" size={15} /></button></span></div>
      {o.problem ? <div className="mailbox-e" style={{ justifyContent: "center", padding: 60 }}>{o.problem}</div>
        : !url ? <div className="mailbox-e" style={{ justifyContent: "center", padding: 60 }}><span className="bespin" />Opening the original…</div>
        : o.file?.type === "application/pdf" ? <iframe src={url + "#page=" + page + "&view=FitH&navpanes=0"} title={"Preview of " + o.e.name} />
        /* eslint-disable-next-line @next/next/no-img-element */
        : <div className="bl-pvi"><img src={url} alt={"Preview of " + o.e.name} /></div>}
    </div>
  );
}
