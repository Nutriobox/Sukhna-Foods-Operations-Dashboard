"use client";
import { useEffect, useMemo, useState } from "react";
import { book, RUPEE } from "@/lib/pactTally/pdf";
import { STATES } from "@/lib/pactTally/validate";
import { layout, PAGE, plain, tallyDate, taxDoc, type Font, type Measure, type Plain, type Sheet } from "@/lib/pactTally/taxInvoice";

const PX = 1 / 28.3465, FONT: Record<Font, object> = { R: {}, B: { fontWeight: 700 }, I: { fontStyle: "italic" }, BI: { fontWeight: 700, fontStyle: "italic" } };
/** The approved Tax Invoice (or a plain list without prices) on screen and on paper; the PDF is made from the same layout. */
export function usePaper(d: any) {
  const src = useMemo(() => {
    if (d?.invoice && d.row) { const x = taxDoc(d, STATES); return { no: x.number, title: "Tax Invoice", make: (m: Measure) => layout(x, m) }; }
    if (d?.view) { const i = d.view.invoice, x: Plain = { title: d.view.type, note: "Stock movement. Not a tax invoice.", facts: [["Voucher No.", i.documentId], ["Dated", tallyDate(i.date)], ["To", i.party.name], ["Against", d.view.ref || ""]], head: ["Product", "Quantity", "Unit"], rows: i.lines.map((l: any) => [l.name, l.qty.toLocaleString("en-IN"), l.unit]) }; return { no: i.documentId, title: d.view.type, make: (m: Measure) => plain(x, m) }; }
    if (d?.past) { const i = d.past, x: Plain = { title: "Sales invoice (older record)", note: "PACT sent no price or GST for this invoice. Not a tax invoice.", facts: [["Invoice No.", i.id], ["Dated", tallyDate(i.date)], ["Party", i.party]], head: ["Product", "Lines", "Quantity (g/ml/pcs)"], rows: i.items.map((l: any) => [l.name, l.lines.toLocaleString("en-IN"), Number(l.qty).toLocaleString("en-IN")]) }; return { no: i.id, title: "Sales record", make: (m: Measure) => plain(x, m) }; }
    return null;
  }, [d]), [sheets, setSheets] = useState<Sheet[]>([]);
  useEffect(() => { let on = true; if (src) book().then((b) => { if (on) setSheets(src.make(b.measure)); }); return () => { on = false; }; }, [src]);
  const download = async () => { if (!src) return; const b = await book(), bytes = await b.save(src.make(b.measure), `${src.title} ${src.no}`), u = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" })), a = document.createElement("a"); a.href = u; a.download = `${src.title} ${src.no.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10000); };
  return { sheets, download };
}
export default function TaxInvoice({ sheets }: { sheets: Sheet[] }) {
  return <div className="p2t-paper">{sheets.map((s, n) => <svg key={n} viewBox={`0 0 ${PAGE.w} ${PAGE.h}`} role="img" aria-label={`Document, page ${n + 1} of ${sheets.length}`}>
    {s.map((m, k) => m.k === "l" ? <line key={k} x1={m.x1} y1={m.y1} x2={m.x2} y2={m.y2} stroke="#000" strokeWidth={0.02} /> : m.k === "t" ? <text key={k} x={m.x} y={m.y} fontSize={m.z * PX} textAnchor={m.a === "r" ? "end" : m.a === "c" ? "middle" : "start"} fontFamily="Arial, 'Liberation Sans', Helvetica, sans-serif" xmlSpace="preserve" {...FONT[m.f]}>{m.s}</text> : <path key={k} d={RUPEE} fill="none" stroke="#000" strokeWidth={11} transform={`translate(${m.x} ${m.y - m.z * 0.72 * PX}) scale(${(m.z / 100) * PX})`} />)}</svg>)}</div>;
}
