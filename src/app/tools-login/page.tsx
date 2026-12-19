"use client";

import { useEffect, useState } from "react";

/**
 * Sign-in for Factory Costing and Salary Structure.
 * Step 1: username + password. Step 2: 6-digit code emailed to the user.
 * After a good code the cookie is set and the user goes back to the page they asked for.
 */

const box: React.CSSProperties = {
  minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center",
  background: "#f4f5f8", fontFamily: "Inter, system-ui, sans-serif", padding: 20,
};
const card: React.CSSProperties = {
  width: "100%", maxWidth: 380, background: "#fff", borderRadius: 14, padding: "28px 26px",
  boxShadow: "0 10px 30px rgba(17,17,19,0.10)", border: "1px solid #e6e8ee",
};
const label: React.CSSProperties = { display: "block", fontSize: 13, fontWeight: 600, color: "#333", margin: "14px 0 6px" };
const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", padding: "11px 12px", fontSize: 15,
  border: "1px solid #cfd3dc", borderRadius: 9, outline: "none",
};
const btn: React.CSSProperties = {
  width: "100%", marginTop: 20, padding: "12px", fontSize: 15, fontWeight: 700, color: "#fff",
  background: "#e8731f", border: "none", borderRadius: 9, cursor: "pointer",
};
const link: React.CSSProperties = { background: "none", border: "none", color: "#666", fontSize: 13, marginTop: 14, cursor: "pointer", width: "100%" };

function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  return raw;
}

export default function ToolsLoginPage() {
  const [next, setNext] = useState("/");
  const [step, setStep] = useState<"password" | "code">("password");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [emailHint, setEmailHint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setNext(safeNext(new URLSearchParams(window.location.search).get("next")));
  }, []);

  async function postJson(url: string, body: unknown) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({ ok: false, error: "Unexpected response from the server." }));
    return { status: r.status, j };
  }

  async function sendPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    const { j } = await postJson("/api/tools-auth/login", { username, password });
    setBusy(false);
    if (!j.ok) { setError(j.error || "Sign-in failed."); return; }
    setEmailHint(j.email_hint || "your email");
    setPassword("");
    setStep("code");
  }

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    const { j } = await postJson("/api/tools-auth/verify", { username, code });
    setBusy(false);
    if (!j.ok) { setError(j.error || "Could not verify the code."); return; }
    window.location.replace(next);
  }

  function startOver() {
    setStep("password"); setCode(""); setError("");
  }

  return (
    <main style={box}>
      <div style={card}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 1, color: "#e8731f", textTransform: "uppercase" }}>Sukhna Foods</div>
        <h1 style={{ fontSize: 20, margin: "6px 0 4px", color: "#111113" }}>Sign in to continue</h1>
        <p style={{ fontSize: 13, color: "#666", margin: 0 }}>Factory Costing and Salary Structure need a sign-in.</p>

        {step === "password" ? (
          <form onSubmit={sendPassword}>
            <label style={label} htmlFor="u">Username</label>
            <input id="u" style={input} autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
            <label style={label} htmlFor="p">Password</label>
            <input id="p" style={input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            <button style={{ ...btn, opacity: busy ? 0.7 : 1 }} disabled={busy} type="submit">{busy ? "Checking…" : "Continue"}</button>
          </form>
        ) : (
          <form onSubmit={sendCode}>
            <p style={{ fontSize: 14, color: "#333", margin: "16px 0 0" }}>
              We emailed a 6-digit code to <b>{emailHint}</b>. It expires in 10 minutes.
            </p>
            <label style={label} htmlFor="c">Code</label>
            <input
              id="c" style={{ ...input, letterSpacing: 6, fontFamily: "monospace", fontSize: 18, textAlign: "center" }}
              inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code"
              value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus
            />
            <button style={{ ...btn, opacity: busy ? 0.7 : 1 }} disabled={busy || code.length !== 6} type="submit">{busy ? "Verifying…" : "Sign in"}</button>
            <button type="button" style={link} onClick={startOver}>Start again</button>
          </form>
        )}

        {error ? <p role="alert" style={{ color: "#b42318", fontSize: 13, marginTop: 14, marginBottom: 0 }}>{error}</p> : null}
      </div>
    </main>
  );
}
