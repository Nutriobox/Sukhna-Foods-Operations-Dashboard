"use client";
import { useState } from "react";

const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", padding: "12px 13px", fontSize: 16, border: "1px solid #cbd5e1", borderRadius: 9, margin: "6px 0 16px" };

/** Email, then the 6-digit code sent to it. */
export function SignIn({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      const j = await (await fetch(`/api/purchase-invoices/${sent ? "verify" : "login"}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, code }) })).json();
      if (!j.ok) setErr(j.error || "Something went wrong. Try again."); else if (sent) onDone(); else setSent(true);
    } catch { setErr("No connection. Check the internet and try again."); }
    setBusy(false);
  }
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f8fafc", padding: 20, color: "#0e2233" }}>
      <form onSubmit={submit} style={{ width: "100%", maxWidth: 390, boxSizing: "border-box", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 14, padding: 28 }}>
        <h1 style={{ fontSize: 22, margin: "0 0 6px" }}>Sukhna Purchase Invoice</h1>
        <p style={{ margin: "0 0 20px", color: "#475569", fontSize: 14, lineHeight: 1.5 }}>{sent ? `If ${email} has access, a 6-digit code is on its way. It expires in 10 minutes.` : "Sign in with your email. We send you a code."}</p>
        {!sent ? <label style={{ fontSize: 14, fontWeight: 600 }}>Email<input style={input} type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          : <label style={{ fontSize: 14, fontWeight: 600 }}>Code<input key="code" style={{ ...input, letterSpacing: 6, fontSize: 20 }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>}
        {err && <p role="alert" style={{ color: "#9f1239", fontSize: 14, margin: "0 0 14px" }}>{err}</p>}
        <button disabled={busy || (sent && code.length !== 6)} style={{ width: "100%", padding: 12, fontSize: 15, fontWeight: 700, color: "#fff", background: "#1d4ed8", border: 0, borderRadius: 9, cursor: "pointer", opacity: busy || (sent && code.length !== 6) ? 0.6 : 1 }}>{busy ? "Please wait…" : sent ? "Open" : "Send code"}</button>
        {sent && <button type="button" onClick={() => { setSent(false); setCode(""); setErr(""); }} style={{ width: "100%", marginTop: 12, background: "none", border: 0, color: "#1d4ed8", fontSize: 14, cursor: "pointer" }}>Use another email or send again</button>}
      </form>
    </main>
  );
}
