"use client";
import { useEffect, useState } from "react";
import PactPaper, { usePaper } from "./PactPaper";
import { live, type Any } from "./pactTallyUi";

/** One PACT record: only its document in the approved format (owner, 31 Dec 2026). Reasons are in the Tally Push icon of the list; checks and history go on on the server. */
export default function PactInvoice() {
  const [backTo, setBack] = useState(""), [d, setD] = useState<Any>(null), [err, setErr] = useState("");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search), id = q.get("id") || "", b = q.get("back") || ""; setBack(b.startsWith("?") ? b : ""); if (!id) { setErr("No invoice number was given."); return; }
    let on = true; const load = async () => { const a = await live("GET", "invoice?id=" + encodeURIComponent(id)); if (on) { setD(a); setErr(""); } };
    load().catch((e) => on && setErr(e.message)); const k = setInterval(() => { if (document.visibilityState === "visible") load().catch(() => undefined); }, 60000); return () => { on = false; clearInterval(k); };
  }, []);
  const { sheets, download, title } = usePaper(d);
  return <main className="p2t p2t-view">
    <div className="p2t-bar p2t-np"><a className="p2t-btn" href={"/pact-to-tally" + backTo}>&larr; Back to List</a><span className="p2t-gap" /><button className="p2t-btn" disabled={!sheets.length} onClick={() => download().catch(() => setErr("The PDF could not be made. Use Print instead."))}>Download PDF</button><button className="p2t-btn pri" disabled={!sheets.length} onClick={() => window.print()}>Print</button></div>
    {err && <p className="p2t-err p2t-np" role="alert">{err}</p>}{!d && !err && <p className="p2t-np">Loading…</p>}
    {!!sheets.length && <PactPaper sheets={sheets} title={title} />}
  </main>;
}
