"use client";

import { useEffect, useState } from "react";
import { safeNext } from "@/lib/production-gate";

/**
 * Sign-in for Sukhna Production Tracking (owner 2026-12-26). The only new screen of this change.
 *   - A person: email (must be on the list) -> 6-digit code by email -> back to the page that was asked for.
 *   - A registered factory screen: "This is a factory screen" -> the one-time 6-digit screen code from an admin.
 * The Production Tracking page itself is not changed.
 */

const box: React.CSSProperties = {
  minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center",
  background: "#f5f6f5", fontFamily: "Inter, system-ui, sans-serif", padding: 20,
};
const card: React.CSSProperties = {
  width: "100%", maxWidth: 400, background: "#fff", borderRadius: 14, padding: "28px 26px",
  boxShadow: "0 10px 30px rgba(17,17,19,0.10)", border: "1px solid #e3e7e4",
};
const label: React.CSSProperties = { display: "block", fontSize: 13, fontWeight: 600, color: "#333", margin: "14px 0 6px" };
const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", padding: "12px", fontSize: 16, border: "1px solid #cfd6d1", borderRadius: 9, outline: "none",
};
const codeBox: React.CSSProperties = { ...input, letterSpacing: 8, fontFamily: "monospace", fontSize: 24, textAlign: "center" };
const btn: React.CSSProperties = {
  width: "100%", marginTop: 20, padding: "13px", fontSize: 16, fontWeight: 700, color: "#fff",
  background: "#0b7a3b", border: "none", borderRadius: 9, cursor: "pointer",
};
const link: React.CSSProperties = { background: "none", border: "none", color: "#55605a", fontSize: 14, marginTop: 16, cursor: "pointer", width: "100%", textDecoration: "underline" };

type Step = "email" | "code" | "screen";

export default function ProductionLoginPage() {
  const [next, setNext] = useState("/wip/index.html");
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [here, setHere] = useState("");

  useEffect(() => {
    // the page that was asked for; the part after # (which tab) travels with the browser, not with the server
    const to = safeNext(new URLSearchParams(window.location.search).get("next")) + (window.location.hash || "");
    setNext(to);
    fetch("/api/production-auth/me", { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (j && j.signed_in) setHere(j.kind === "screen" ? `This screen has its pass (${j.who}).` : `Signed in as ${j.who} (${j.role}).`);
    }).catch(() => undefined);
  }, []);

  async function post(url: string, body: unknown) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return await r.json();
    } catch {
      return { ok: false, message: "No answer from the server. Check the internet and try again." };
    }
  }
  const fail = (j: { message?: string; error?: string }, d: string) => setError(j.message || j.error || d);

  async function sendEmail(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    const j = await post("/api/production-auth/login", { email });
    setBusy(false);
    if (!j.ok) return fail(j, "The code could not be sent.");
    setCode(""); setStep("code");
  }
  async function sendCode(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    const j = await post(step === "screen" ? "/api/production-auth/screen" : "/api/production-auth/verify", step === "screen" ? { code } : { email, code });
    setBusy(false);
    if (!j.ok) return fail(j, "That code was not accepted.");
    window.location.replace(next);
  }
  const go = (s: Step) => { setStep(s); setCode(""); setError(""); };

  return (
    <main style={box}>
      <div style={card}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 1, color: "#0b7a3b", textTransform: "uppercase" }}>Sukhna Foods</div>
        <h1 style={{ fontSize: 21, margin: "6px 0 4px", color: "#111113" }}>Sukhna Production Tracking</h1>
        <p style={{ fontSize: 14, color: "#55605a", margin: 0 }}>
          {step === "screen" ? "Type the screen code an admin made for this screen." : "Sign in with your email to open this page."}
        </p>

        {here ? (
          <p style={{ fontSize: 14, background: "#eaf6ee", color: "#0b5c2d", padding: "10px 12px", borderRadius: 9, margin: "16px 0 0" }}>
            {here} <a href={next} style={{ color: "#0b5c2d", fontWeight: 700 }}>Open the page</a>
          </p>
        ) : null}

        {step === "email" ? (
          <form onSubmit={sendEmail}>
            <label style={label} htmlFor="e">Email</label>
            <input id="e" style={input} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            <button style={{ ...btn, opacity: busy ? 0.7 : 1 }} disabled={busy} type="submit">{busy ? "Sending…" : "Send code"}</button>
            <button type="button" style={link} onClick={() => go("screen")}>This is a factory screen</button>
          </form>
        ) : (
          <form onSubmit={sendCode}>
            {step === "code" ? (
              <p style={{ fontSize: 14, color: "#333", margin: "16px 0 0" }}>We emailed a 6-digit code to <b>{email}</b>. It works for 10 minutes.</p>
            ) : (
              <p style={{ fontSize: 14, color: "#333", margin: "16px 0 0" }}>The code works once and for 15 minutes. After it, this screen opens the page directly every time.</p>
            )}
            <label style={label} htmlFor="c">{step === "screen" ? "Screen code" : "Code"}</label>
            <input id="c" style={codeBox} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete={step === "code" ? "one-time-code" : "off"}
              value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
            <button style={{ ...btn, opacity: busy ? 0.7 : 1 }} disabled={busy || code.length !== 6} type="submit">{busy ? "Checking…" : "Open"}</button>
            <button type="button" style={link} onClick={() => go("email")}>{step === "screen" ? "Sign in with email instead" : "Use another email or send again"}</button>
          </form>
        )}

        {error ? <p role="alert" style={{ color: "#b42318", fontSize: 14, marginTop: 14, marginBottom: 0 }}>{error}</p> : null}
      </div>
    </main>
  );
}
