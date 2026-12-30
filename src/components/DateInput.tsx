"use client";
/**
 * A date box that always shows and takes DD/MM/YYYY. Chrome's own box follows the language of the PC: in US English 4 June is shown as
 * 06/04/2026, and typing 04/06 saves 6 April (owner 2026-12-30). Value and onChange are as for <input type="date"> (yyyy-mm-dd).
 */
import React, { useEffect, useRef, useState } from "react";
import { fromDmy, toDmy, typing } from "@/lib/dmy";

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "type"> & { value: string; onChange: (e: { target: { value: string } }) => void };

export default function DateInput({ value, onChange, style, min, max, disabled, ...rest }: Props) {
  const [text, setText] = useState(toDmy(value)), pick = useRef<HTMLInputElement>(null), last = useRef(value);
  useEffect(() => { if (value !== last.current) { last.current = value; setText(toDmy(value)); } }, [value]);
  const give = (iso: string) => { if (iso !== last.current) { last.current = iso; onChange({ target: { value: iso } }); } };
  return (
    <span style={{ position: "relative", display: "block", minWidth: 0 }}>
      <input {...rest} type="text" inputMode="numeric" placeholder="dd/mm/yyyy" maxLength={10} disabled={disabled} value={text}
        style={{ ...style, width: "100%", boxSizing: "border-box", paddingRight: 30, cursor: disabled ? undefined : "text" }}
        onChange={(e) => { const t = typing(e.target.value, text); setText(t); const iso = t.length === 10 ? fromDmy(t) : ""; if (iso || !t) give(iso); }}
        onBlur={(e) => { const iso = fromDmy(e.target.value); if (iso) give(iso); setText(toDmy(iso || last.current)); }} />
      {!disabled && <button type="button" tabIndex={-1} aria-label="Open the calendar" onClick={() => { try { pick.current?.showPicker(); } catch { pick.current?.focus(); } }}
        style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", border: 0, background: "none", padding: 2, cursor: "pointer", lineHeight: 0, color: "inherit" }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg></button>}
      <input ref={pick} type="date" tabIndex={-1} aria-hidden="true" value={value} min={min} max={max} disabled={disabled} onChange={(e) => { setText(toDmy(e.target.value)); give(e.target.value); }}
        style={{ position: "absolute", right: 0, bottom: 0, width: 1, height: 1, padding: 0, border: 0, opacity: 0, pointerEvents: "none" }} />
    </span>
  );
}
