"use client";

import { useEffect, useState } from "react";
import { safeNext } from "@/lib/production-gate";

/**
 * The access box of Sukhna Production Tracking (owner 2026-12-26, "Restricted Access"). The only new screen of this
 * change; it is drawn as a popup over a dimmed background. The Production Tracking page itself is not changed.
 *   - Any laptop / phone: name + which device -> a 6-digit code goes to the MIS mailbox -> the code MIS gives ->
 *     open. "Remember this device" keeps the device allowed, so the code is not asked every time.
 *   - An admin: "Admin sign-in" -> own email (must be on the list) -> 6-digit code by email.
 *   - A registered factory screen needs nothing here: it gets its pass by itself. (A one-time screen code from an
 *     admin still works, as a spare way.)
 */

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, overflowY: "auto",
  background: "linear-gradient(rgba(17,17,19,0.58), rgba(17,17,19,0.58)), #e9ecea", fontFamily: "Inter, system-ui, sans-serif",
};
const card: React.CSSProperties = {
  width: "100%", maxWidth: 420, background: "#fff", borderRadius: 16, padding: "26px 26px 22px",
  boxShadow: "0 24px 60px rgba(0,0,0,0.35)", border: "1px solid #e3e7e4", margin: "auto",
};
const label: React.CSSProperties = { display: "block", fontSize: 13, fontWeight: 600, color: "#333", margin: "14px 0 6px" };
const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", padding: "12px", fontSize: 16, border: "1px solid #cfd6d1", borderRadius: 9, outline: "none",
};
const codeBox: React.CSSProperties = { ...input, letterSpacing: 8, fontFamily: "monospace", fontSize: 24, textAlign: "center" };
const btn: React.CSSProperties = {
  width: "100%", marginTop: 18, padding: "13px", fontSize: 16, fontWeight: 700, color: "#fff",
  background: "#0b7a3b", border: "none", borderRadius: 9, cursor: "pointer",
};
const link: React.CSSProperties = { background: "none", border: "none", color: "#55605a", fontSize: 13.5, marginTop: 12, cursor: "pointer", width: "100%", textDecoration: "underline" };
const note: React.CSSProperties = { fontSize: 14, color: "#333", margin: "14px 0 0", lineHeight: 1.45 };

type Step = "ask" | "mis" | "email" | "code" | "screen";
const SUB: Record<Step, string> = {
  ask: "This device needs a code from MIS to open this page.",
  mis: "Type the code MIS gives you.",
  email: "Admins sign in with their own email.",
  code: "Type the code from your email.",
  screen: "Type the screen code an admin made for this screen.",
};

export default function ProductionLoginPage() {
  const [next, setNext] = useState("/wip/index.html");
  const [step, setStep] = useState<Step>("ask");
  const [who, setWho] = useState("");
  const [device, setDevice] = useState("");
  const [request, setRequest] = useState("");
  const [remember, setRemember] = useState(true);
  const [keep, setKeep] = useState({ days: 30, hours: 12 });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [here, setHere] = useState("");

  useEffect(() => {
    // the page that was asked for; the part after # (which tab) travels with the browser, not with the server
    const to = safeNext(new URLSearchParams(window.location.search).get("next")) + (window.location.hash || "");
    setNext(to);
    if (new URLSearchParams(window.location.search).get("admin")) setStep("email");
    fetch("/api/production-auth/me", { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (!j || !j.signed_in) return;
      setHere(j.kind === "screen" ? `This screen has its pass (${j.who}).` : j.kind === "device" ? `This device is allowed (${j.who}).` : `Signed in as ${j.who} (${j.role}).`);
    }).catch(() => undefined);
    fetch("/api/production-auth/access", { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (j && j.ok && j.remember_days && j.visit_hours) setKeep({ days: j.remember_days, hours: j.visit_hours });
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
  const go = (s: Step) => { setStep(s); setCode(""); setError(""); };

  async function askMis(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    const j = await post("/api/production-auth/access", { action: "ask", who, label: device });
    setBusy(false);
    if (!j.ok) return fail(j, "The code could not be sent to MIS.");
    setRequest(j.request); setCode(""); setStep("mis");
  }
  async function sendEmail(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    const j = await post("/api/production-auth/login", { email });
    setBusy(false);
    if (!j.ok) return fail(j, "The code could not be sent.");
    setCode(""); setStep("code");
  }
  async function sendCode(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    const j = step === "mis" ? await post("/api/production-auth/access", { action: "verify", request, code, remember })
      : step === "screen" ? await post("/api/production-auth/screen", { code })
      : await post("/api/production-auth/verify", { email, code });
    setBusy(false);
    if (!j.ok) return fail(j, "That code was not accepted.");
    window.location.replace(next);
  }

  return (
    <main style={backdrop}>
      <div style={card} role="dialog" aria-modal="true" aria-labelledby="pt-title">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div aria-hidden="true" style={{ width: 42, height: 42, borderRadius: 12, background: "#eaf6ee", display: "flex", alignItems: "center", justifyContent: "center", flex: "0 0 auto" }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#0b7a3b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 1, color: "#0b7a3b", textTransform: "uppercase" }}>Restricted access</div>
            <h1 id="pt-title" style={{ fontSize: 20, margin: "2px 0 0", color: "#111113" }}>Sukhna Production Tracking</h1>
          </div>
        </div>
        <p style={{ fontSize: 14, color: "#55605a", margin: "12px 0 0" }}>{SUB[step]}</p>

        {here ? (
          <p style={{ fontSize: 14, background: "#eaf6ee", color: "#0b5c2d", padding: "10px 12px", borderRadius: 9, margin: "14px 0 0" }}>
            {here} <a href={next} style={{ color: "#0b5c2d", fontWeight: 700 }}>Open the page</a>
          </p>
        ) : null}

        {step === "ask" ? (
          <form onSubmit={askMis}>
            <label style={label} htmlFor="w">Your name</label>
            <input id="w" style={input} autoComplete="name" maxLength={60} value={who} onChange={(e) => setWho(e.target.value)} required minLength={2} autoFocus />
            <label style={label} htmlFor="d">This device</label>
            <input id="d" style={input} placeholder="for example: stores laptop" maxLength={60} value={device} onChange={(e) => setDevice(e.target.value)} required minLength={2} />
            <button style={{ ...btn, opacity: busy ? 0.7 : 1 }} disabled={busy} type="submit">{busy ? "Sending…" : "Send code to MIS"}</button>
            <p style={{ fontSize: 12.5, color: "#55605a", margin: "10px 0 0" }}>MIS gets an email with a 6-digit code and your name. Ask MIS for the code.</p>
            <button type="button" style={link} onClick={() => go("email")}>Admin sign-in</button>
          </form>
        ) : step === "email" ? (
          <form onSubmit={sendEmail}>
            <label style={label} htmlFor="e">Admin email</label>
            <input id="e" style={input} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            <button style={{ ...btn, opacity: busy ? 0.7 : 1 }} disabled={busy} type="submit">{busy ? "Sending…" : "Send code"}</button>
            <button type="button" style={link} onClick={() => go("ask")}>Back: ask MIS for a code</button>
            <button type="button" style={{ ...link, marginTop: 6 }} onClick={() => go("screen")}>This is a factory screen</button>
          </form>
        ) : (
          <form onSubmit={sendCode}>
            {step === "mis" ? (
              <p style={note}>A 6-digit code was emailed to <b>MIS</b> for <b>{who}</b> ({device}). It works once and for 10 minutes.</p>
            ) : step === "code" ? (
              <p style={note}>We emailed a 6-digit code to <b>{email}</b>. It works for 10 minutes.</p>
            ) : (
              <p style={note}>The code works once and for 15 minutes. After it, this screen opens the page directly every time.</p>
            )}
            <label style={label} htmlFor="c">{step === "screen" ? "Screen code" : step === "mis" ? "Code from MIS" : "Code"}</label>
            <input id="c" style={codeBox} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete={step === "code" ? "one-time-code" : "off"}
              value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
            {step === "mis" ? (
              <label style={{ display: "flex", gap: 10, alignItems: "flex-start", margin: "14px 0 0", fontSize: 14, color: "#111113", cursor: "pointer" }}>
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} style={{ width: 18, height: 18, marginTop: 1, accentColor: "#0b7a3b" }} />
                <span><b>Remember this device</b><br /><span style={{ fontSize: 12.5, color: "#55605a" }}>
                  {remember ? `No code is asked on this device for ${keep.days} days. MIS can revoke it at any time.` : `Access ends after ${keep.hours} hours; then a new code is needed.`}
                </span></span>
              </label>
            ) : null}
            <button style={{ ...btn, opacity: busy ? 0.7 : 1 }} disabled={busy || code.length !== 6} type="submit">{busy ? "Checking…" : "Open"}</button>
            <button type="button" style={link} onClick={() => go(step === "mis" ? "ask" : "email")}>
              {step === "mis" ? "Send a new code" : step === "screen" ? "Back" : "Use another email or send again"}
            </button>
          </form>
        )}

        {error ? <p role="alert" style={{ color: "#b42318", fontSize: 14, marginTop: 14, marginBottom: 0 }}>{error}</p> : null}
        <p style={{ margin: "16px 0 0", paddingTop: 12, borderTop: "1px solid #eef1ef", textAlign: "center" }}>
          <a href="/" style={{ color: "#55605a", fontSize: 13.5, textDecoration: "none" }}>&larr; Back to Dashboard</a>
        </p>
      </div>
    </main>
  );
}
