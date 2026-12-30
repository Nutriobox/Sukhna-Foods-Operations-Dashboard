"use client";
import { useEffect, useState } from "react";
import PactCompare from "./PactCompare";
import { back, live, today, type Any } from "./pactTallyUi";

const none = () => undefined;
export default function PactCompareAll() {
  const [st, setSt] = useState<Any>(null), [err, setErr] = useState(""); useEffect(() => { live("GET", "status").then(setSt).catch((e) => setErr(e.message)); }, []);
  const company = st?.tally?.company?.name || "";
  return <main className="p2t"><a className="p2t-btn" href="/pact-to-tally">&larr; Back to PACT to Tally</a>
    <header className="p2t-head"><div><h1>PACT and Tally compared</h1><p>PACT sales next to the vouchers the accountants made in Tally. Nothing is posted from here.</p></div></header>
    {err && <p className="p2t-err" role="alert">{err}</p>}{!st && !err && <p>Loading…</p>}
    {st && (/\btest\b/i.test(company) ? <p className="p2t-empty">The comparison needs the Allsure PACT Import company. The connector is on {company} now.</p> : <section className="p2t-card"><PactCompare api={live} st={st} from={back(6)} to={today()} onChange={none} /></section>)}</main>;
}
