"use client";
import { useEffect, useMemo, useState } from "react";
import { book } from "@/lib/pactTally/pdf";
import { ART, dmy, LOGO_FILE, outDoc, PAGE, pastDoc, plain, salesDoc, salesPaper, stockPaper, type Font, type Measure, type Plain, type Sheet, type StockFormat } from "@/lib/pactTally/paper";
import { SHAPES } from "@/lib/pactTally/paperArt";

const PX = 1 / 28.3465, FONT: Record<Font, object> = { R: {}, B: { fontWeight: 700 } };
/** The document of one PACT record, in the approved format of its type. Screen, print and PDF use the same sheets. A Stock Outward has two formats, so nothing is drawn before one is chosen. */
export function usePaper(d: any, format: StockFormat | "") {
  const src = useMemo(() => {
    if (d?.invoice && d.row) { const x = salesDoc(d); return { no: x.number, title: "Sales Invoice", make: (m: Measure) => salesPaper(x, m) }; }
    if (d?.past) { const x = pastDoc(d.past, d.paper?.foot); return { no: x.number, title: "Sales Invoice", make: (m: Measure) => salesPaper(x, m) }; }
    if (d?.view?.reg === "outward") { if (!format) return null; const doc = outDoc(d.view.invoice, d.paper || null, format); return { no: doc.number, title: `Stock Outward to Outlet ${format === "price" ? "With" : "Without"} Price`, make: (m: Measure) => stockPaper(doc, m, format) }; }
    if (d?.view) { const i = d.view.invoice, x: Plain = { title: d.view.type, note: "Not a tax invoice.", facts: [["Voucher No.", i.documentId], ["Dated", dmy(i.date)], ["Party", i.party.name], ["Against", d.view.ref || ""]], head: ["Product", "Quantity", "Unit"], rows: i.lines.map((l: any) => [l.name, l.qty.toLocaleString("en-IN"), l.unit]) }; return { no: i.documentId, title: d.view.type, make: (m: Measure) => plain(x, m) }; }
    return null;
  }, [d, format]), [sheets, setSheets] = useState<Sheet[]>([]);
  useEffect(() => { let on = true; if (!src) setSheets([]); if (src) book().then((b) => { if (on) setSheets(src.make(b.measure)); }); return () => { on = false; }; }, [src]);
  const download = async () => { if (!src) return; const b = await book(), bytes = await b.save(src.make(b.measure), `${src.title} ${src.no}`), u = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" })), a = document.createElement("a"); a.href = u; a.download = `${src.title} ${src.no.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10000); };
  return { sheets, download, title: src?.title || "" };
}
export default function PactPaper({ sheets, title }: { sheets: Sheet[]; title: string }) {
  return <div className="p2t-paper">{sheets.map((s, n) => <svg key={n} viewBox={`0 0 ${PAGE.w} ${PAGE.h}`} role="img" aria-label={`${title}, page ${n + 1} of ${sheets.length}`}>
    {s.map((m, k) => m.k === "l" ? <line key={k} x1={m.x1} y1={m.y1} x2={m.x2} y2={m.y2} stroke={m.c || "#000"} strokeWidth={0.025} strokeLinecap="square" /> : m.k === "i" ? <image key={k} href={LOGO_FILE} x={m.x} y={m.y} width={m.w} height={m.h} preserveAspectRatio="none" /> : m.k === "b" ? <rect key={k} x={m.x} y={m.y} width={m.w} height={m.h} fill={m.c} /> : m.k === "p" ? <g key={k} fill={m.c} transform={`translate(${m.x} ${m.y}) scale(${ART})`}>{SHAPES[m.art].map((d, j) => <path key={j} d={d} />)}</g> : <text key={k} x={m.x} y={m.y} fontSize={m.z * PX} textAnchor={m.a === "r" ? "end" : m.a === "c" ? "middle" : "start"} fontFamily="Arial, 'Liberation Sans', Helvetica, sans-serif" xmlSpace="preserve" fill={m.c || "#000"} {...FONT[m.f]}>{m.s}</text>)}</svg>)}</div>;
}
