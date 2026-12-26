import type { Metadata } from "next";

/**
 * PACT to Tally: module page. Heading only for now (owner 2026-12-26); fetching from PACT, review and posting to
 * TallyPrime come in the next phase. It reads nothing and saves nothing.
 */
export const metadata: Metadata = { title: "PACT to Tally · Sukhna Foods Operations" };

export default function PactToTallyPage() {
  return (
    <main style={{ padding: 24, maxWidth: 1200, margin: "0 auto" }}>
      <a
        href="/"
        style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 12px", borderRadius: 8, border: "1px solid #cbd5e1", background: "#fff", color: "#0f172a", fontSize: 13, fontWeight: 600, textDecoration: "none" }}
      >
        &larr; Back to Dashboard
      </a>
      <h1 style={{ fontFamily: "'Plus Jakarta Sans','Inter',sans-serif", fontSize: 24, letterSpacing: "-.015em", color: "#1e3a8a", margin: "18px 0 6px" }}>
        PACT to Tally
      </h1>
      <p style={{ margin: 0, fontSize: 14, color: "#475569" }}>This module is being set up. It is not connected to PACT or Tally yet.</p>
    </main>
  );
}
