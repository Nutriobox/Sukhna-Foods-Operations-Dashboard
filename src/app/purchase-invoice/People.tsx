"use client";
import { useEffect, useState } from "react";

type P = { email: string; name: string | null; is_admin: boolean; last_login_at: string | null };
const field: React.CSSProperties = { padding: "9px 12px", border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 14, flex: "1 1 200px" };

/** Admins: who can open this tool. */
export function People({ me }: { me: string }) {
  const [people, setPeople] = useState<P[] | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  async function call(init?: RequestInit, q = "") {
    setBusy(true); setMsg("");
    try {
      const j = await (await fetch("/api/purchase-invoices/people" + q, { cache: "no-store", ...init })).json();
      if (j.ok) setPeople(j.people); else setMsg(j.error || "Something went wrong.");
      return !!j.ok;
    } catch { setMsg("No connection. Try again."); return false; } finally { setBusy(false); }
  }
  useEffect(() => { call(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const who = email.trim();
    if (await call({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: who, name }) })) { setEmail(""); setName(""); setMsg(`${who} can now sign in. Send them this page's address: ${location.origin}`); }
  }
  return (
    <section style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 18, marginBottom: 14 }}>
      <h2 style={{ fontSize: 17, margin: 0 }}>Who can open this tool</h2>
      <p style={{ margin: "4px 0 14px", fontSize: 14, color: "#475569" }}>They see all bills here, with prices, and nothing else from the dashboard. They cannot change a bill.</p>
      <form onSubmit={add} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <input aria-label="Email" style={field} type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input aria-label="Name" style={field} placeholder="Name or company" value={name} onChange={(e) => setName(e.target.value)} />
        <button disabled={busy} style={{ padding: "9px 16px", background: "#1d4ed8", color: "#fff", border: 0, borderRadius: 8, fontWeight: 700, cursor: "pointer" }}>Give access</button>
      </form>
      {msg && <p role="status" style={{ fontSize: 14, margin: "12px 0 0" }}>{msg}</p>}
      <ul style={{ listStyle: "none", margin: "14px 0 0", padding: 0 }}>
        {(people || []).map((p) => (
          <li key={p.email} style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "space-between", borderTop: "1px solid #e2e8f0", padding: "9px 0", fontSize: 14 }}>
            <span><b>{p.name || p.email}</b>{p.name ? ` · ${p.email}` : ""}{p.is_admin ? " · admin" : ""}<span style={{ color: "#64748b" }}> · {p.last_login_at ? "last opened " + new Date(p.last_login_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "not opened yet"}</span></span>
            {p.email !== me && <button disabled={busy} onClick={() => { if (confirm(`Remove ${p.email}? They will not be able to open this tool.`)) call({ method: "DELETE" }, "?email=" + encodeURIComponent(p.email)); }} style={{ background: "none", border: 0, color: "#9f1239", cursor: "pointer", fontSize: 14 }}>Remove</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
