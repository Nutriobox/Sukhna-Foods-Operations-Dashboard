"use client";
/** One field for a start and an end date, picked in one calendar (Online Bill Library, owner 2026-12-28). */
import React, { useEffect, useRef, useState } from "react";
import { clickDay, isoOf, monthGrid, QUICK, type Range } from "@/lib/billLibrary";
import { Icon } from "./icons";

const text = (d: string) => (d ? new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "");

export default function DateRange({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const [open, setOpen] = useState(false);
  const [r, setR] = useState<Range>(value);           // what is being picked; given out when both days are there
  const [over, setOver] = useState("");
  const [at, setAt] = useState(() => new Date());
  const box = useRef<HTMLDivElement>(null);
  const today = isoOf(new Date());
  const show = () => { setR(value); setOver(""); const d = value.to ? new Date(value.to + "T00:00:00") : new Date(); setAt(new Date(d.getFullYear(), d.getMonth(), 1)); setOpen(true); };
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", out); window.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", out); window.removeEventListener("keydown", esc, true); };
  }, [open]);
  const give = (x: Range) => { setR(x); onChange(x); setOpen(false); };
  const click = (d: string) => { const x = clickDay(r, d); if (x.to) give(x); else setR(x); };
  const quick = QUICK.find(([, f]) => { const q = f(today); return q.from === value.from && q.to === value.to; })?.[0];
  const [a, b] = r.to || !r.from || !over ? [r.from, r.to || r.from] : over < r.from ? [over, r.from] : [r.from, over];
  const move = (n: number) => setAt((d) => new Date(d.getFullYear(), d.getMonth() + n, 1));
  return (
    <div className="dr" ref={box}>
      <button type="button" className={"dr-f" + (value.from ? " on" : "")} aria-haspopup="dialog" aria-expanded={open} aria-label="Date range" onClick={() => (open ? setOpen(false) : show())}>
        <Icon n="calendar" size={14} />{value.from ? `${text(value.from)} – ${text(value.to)}` : "Date range"}</button>
      {open && <div className="dr-p" role="dialog" aria-label="Pick a date range">
        <div className="dr-q">
          {QUICK.map(([n, f]) => <button type="button" key={n} className={quick === n ? "on" : ""} onClick={() => give(f(today))}>{n}</button>)}
          <button type="button" className={value.from && !quick ? "on" : ""} onClick={() => { setR({ from: "", to: "" }); setOver(""); }}>Custom Date Range</button>
          <button type="button" className="dr-x" onClick={() => give({ from: "", to: "" })}>Clear Filter</button>
        </div>
        <div className="dr-c">
          <div className="dr-h"><button type="button" aria-label="Previous month" onClick={() => move(-1)}>‹</button><b>{at.toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</b><button type="button" aria-label="Next month" onClick={() => move(1)}>›</button></div>
          <div className="dr-g">{["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d}>{d}</span>)}
            {monthGrid(at.getFullYear(), at.getMonth()).map((d, i) => d
              ? <button type="button" key={d} aria-label={text(d)} aria-pressed={!!a && d >= a && d <= b} className={(a && d >= a && d <= b ? "in" : "") + (d === a || d === b ? " end" : "") + (d === today ? " now" : "")} onMouseEnter={() => setOver(d)} onClick={() => click(d)}>{Number(d.slice(8))}</button>
              : <span key={"x" + i} />)}</div>
          <div className="dr-t">{r.from && !r.to ? `From ${text(r.from)}. Now pick the end date` : r.from ? `${text(r.from)} – ${text(r.to)}` : "Pick the start date, then the end date"}</div>
        </div>
      </div>}
    </div>
  );
}
