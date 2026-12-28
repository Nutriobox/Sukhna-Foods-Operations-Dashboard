"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Sukhna Production Tracking: admin page (owner 2026-12-26). People who may sign in and their role; a one-time
 * screen code for a registered screen; passes; what was refused (or, in watch mode, would have been).
 * Only a signed-in admin gets any data from /api/production-auth/admin.
 */

type Person = { email: string; name: string | null; role: string; is_active: boolean; last_login_at: string | null };
type Pass = { id: string; made_by: string; created_at: string; last_seen: string | null };
type Screen = { id: string; name: string; kind: string; online: boolean; last_seen: string | null; passes: Pass[] };
type LogRow = { at: string; mode: string | null; event: string; reason: string | null; path: string | null; method: string | null; action: string | null; who: string | null; ip: string | null; agent: string | null; device: string | null };
type Allowed = { id: string; who: string; label: string; agent: string | null; ip: string | null; role: string; remember: boolean; authorized_at: string; last_seen: string | null; expires_at: string };
type Data = { ok: boolean; me: string; mode: string; people: Person[]; screens: Screen[]; log: LogRow[]; devices: Allowed[] | null; message?: string; error?: string };
/** "Chrome on Windows" from a browser's long name. */
const browserOf = (ua: string | null) => {
  const u = ua || "";
  const b = /Edg\//.test(u) ? "Edge" : /Chrome\//.test(u) ? "Chrome" : /Firefox\//.test(u) ? "Firefox" : /Safari\//.test(u) ? "Safari" : "Browser";
  const o = /Android/.test(u) ? "Android" : /iPhone|iPad/.test(u) ? "iPhone / iPad" : /Windows/.test(u) ? "Windows" : /Mac OS X/.test(u) ? "Mac" : /Linux/.test(u) ? "Linux" : "";
  return o ? `${b} on ${o}` : b;
};

const ROLES = ["viewer", "operator", "supervisor", "admin"];
const MODE_TEXT: Record<string, string> = {
  off: "OFF: nobody is asked to sign in. Nothing is checked.",
  watch: "WATCH: nobody is stopped. Requests that would be stopped are written in the list below.",
  admin: "ADMIN ONLY: robot controls, Devices and settings need an admin. Everything else is only watched.",
  on: "ON: the page and its APIs need a screen pass or a sign-in.",
};
const when = (iso: string | null) => { const d = iso ? new Date(iso) : null; return d && !isNaN(+d) ? d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "never"; };

const wrap: React.CSSProperties = { maxWidth: 980, margin: "0 auto", padding: "22px 16px 60px", fontFamily: "Inter, system-ui, sans-serif", color: "#111113" };
const h2: React.CSSProperties = { fontSize: 16, margin: "28px 0 8px" };
const table: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 13.5 };
const td: React.CSSProperties = { padding: "7px 8px", borderBottom: "1px solid #e3e7e4", textAlign: "left", verticalAlign: "top" };
const inp: React.CSSProperties = { padding: "8px 9px", fontSize: 14, border: "1px solid #cfd6d1", borderRadius: 7 };
const btn: React.CSSProperties = { padding: "8px 12px", fontSize: 13.5, fontWeight: 700, color: "#fff", background: "#0b7a3b", border: "none", borderRadius: 7, cursor: "pointer" };
const quiet: React.CSSProperties = { ...btn, background: "#fff", color: "#333", border: "1px solid #cfd6d1" };

export default function ProductionAdminPage() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [np, setNp] = useState({ email: "", name: "", role: "operator" });
  const [code, setCode] = useState<{ code: string; name: string; expires_at: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/production-auth/admin", { cache: "no-store" });
      const j = (await r.json()) as Data;
      if (!j.ok) { setD(null); setErr(j.message || j.error || "Not available."); return; }
      setErr(""); setD(j);
    } catch { setErr("No answer from the server."); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setMsg("");
    const r = await fetch("/api/production-auth/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({ ok: false }));
    if (!j.ok) { setMsg(j.message || j.error || "Not saved."); return null; }
    setMsg(done); await load(); return j;
  }

  if (!d) {
    return (
      <main style={wrap}>
        <h1 style={{ fontSize: 21 }}>Sukhna Production Tracking: access</h1>
        <p>{err || "Loading…"}</p>
        {err ? <p><a href="/production-login?admin=1&next=%2Fwip%2Findex.html">Sign in</a> with an admin email, then open this page again.</p> : null}
      </main>
    );
  }
  const blocked = d.log.filter((r) => r.event === "would_block" || r.event === "blocked");
  return (
    <main style={wrap}>
      <h1 style={{ fontSize: 21, margin: 0 }}>Sukhna Production Tracking: access</h1>
      <p style={{ color: "#55605a", fontSize: 14, margin: "4px 0 0" }}>Signed in as {d.me}. <a href="/wip/index.html">Open the page</a></p>
      <p style={{ background: d.mode === "on" ? "#eaf6ee" : "#fff7e6", padding: "10px 12px", borderRadius: 9, fontSize: 14 }}><b>Switch:</b> {MODE_TEXT[d.mode] || d.mode}</p>
      {msg ? <p role="status" style={{ color: "#0b5c2d", fontWeight: 600 }}>{msg}</p> : null}

      <h2 style={h2}>Allowed devices (laptops and phones MIS gave a code to)</h2>
      {d.devices === null ? (
        <p style={{ fontSize: 13.5, color: "#b42318" }}>This list is not ready: its table has not been made in the database yet (sql/production_auth.sql).</p>
      ) : d.devices.length === 0 ? (
        <p style={{ fontSize: 13.5, color: "#55605a" }}>No device is allowed right now.</p>
      ) : (
        <table style={table}><tbody>
          <tr><th style={td}>Who / device</th><th style={td}>Browser</th><th style={td}>Allowed</th><th style={td}>Last used</th><th style={td}>Until</th><th style={td}>May do</th><th style={td}></th></tr>
          {d.devices.map((x) => (
            <tr key={x.id}>
              <td style={td}><b>{x.who}</b><br /><span style={{ color: "#55605a", fontSize: 12 }}>{x.label}</span></td>
              <td style={td}>{browserOf(x.agent)}<br /><span style={{ color: "#55605a", fontSize: 11.5 }}>{x.ip}</span></td>
              <td style={td}>{when(x.authorized_at)}</td>
              <td style={td}>{when(x.last_seen)}</td>
              <td style={td}>{when(x.expires_at)}<br /><span style={{ color: "#55605a", fontSize: 11.5 }}>{x.remember ? "remembered" : "this visit only"}</span></td>
              <td style={td}>
                <select style={inp} value={x.role} onChange={(e) => act({ action: "device_role", id: x.id, role: e.target.value }, "Saved. It reaches the device within 10 minutes.")}>
                  {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </td>
              <td style={td}>
                <button style={{ ...quiet, color: "#b42318" }} onClick={() => { if (window.confirm(`Revoke ${x.who} (${x.label})? That device must ask MIS for a new code.`)) act({ action: "revoke_device", id: x.id }, "Revoked. The device is out within 10 minutes."); }}>Revoke</button>
              </td>
            </tr>
          ))}
        </tbody></table>
      )}
      <p style={{ fontSize: 12.5, color: "#55605a" }}>A device gets on this list when someone asks for access on it and types the 6-digit code that was emailed to the MIS mailbox. A new device starts as operator.</p>

      <h2 style={h2}>People (email sign-in)</h2>
      <table style={table}><tbody>
        <tr><th style={td}>Email</th><th style={td}>Name</th><th style={td}>Role</th><th style={td}>Last sign-in</th><th style={td}></th></tr>
        {d.people.map((p) => (
          <tr key={p.email} style={{ opacity: p.is_active ? 1 : 0.5 }}>
            <td style={td}>{p.email}{p.is_active ? "" : " (off)"}</td>
            <td style={td}>{p.name || ""}</td>
            <td style={td}>
              <select style={inp} value={p.role} onChange={(e) => act({ action: "person", email: p.email, name: p.name, role: e.target.value, is_active: p.is_active }, "Role saved.")}>
                {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </td>
            <td style={td}>{when(p.last_login_at)}</td>
            <td style={td}>
              <button style={quiet} onClick={() => { if (p.is_active && !window.confirm(`Stop ${p.email} from signing in?`)) return; act({ action: "person", email: p.email, name: p.name, role: p.role, is_active: !p.is_active }, p.is_active ? "Switched off." : "Switched on."); }}>
                {p.is_active ? "Switch off" : "Switch on"}
              </button>
            </td>
          </tr>
        ))}
      </tbody></table>
      <form style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }} onSubmit={async (e) => { e.preventDefault(); if (await act({ action: "person", ...np, is_active: true }, "Person added.")) setNp({ email: "", name: "", role: "operator" }); }}>
        <input style={{ ...inp, flex: "2 1 200px" }} type="email" placeholder="email" required value={np.email} onChange={(e) => setNp({ ...np, email: e.target.value })} />
        <input style={{ ...inp, flex: "1 1 140px" }} placeholder="name" value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} />
        <select style={inp} value={np.role} onChange={(e) => setNp({ ...np, role: e.target.value })}>{ROLES.map((r) => <option key={r} value={r}>{r}</option>)}</select>
        <button style={btn} type="submit">Add person</button>
      </form>
      <p style={{ fontSize: 12.5, color: "#55605a" }}>viewer = read only · operator = entry, Submit &amp; Print, Reprint · supervisor = also sticker check, calibrate, clear queue · admin = also robot controls, Devices, settings, this page. A change reaches a signed-in person within 10 minutes.</p>

      <h2 style={h2}>Registered screens (Devices list)</h2>
      {code ? (
        <p style={{ background: "#eaf6ee", padding: "12px 14px", borderRadius: 9, fontSize: 15 }}>
          Screen code for <b>{code.name}</b>: <b style={{ fontFamily: "monospace", fontSize: 26, letterSpacing: 5 }}>{code.code}</b><br />
          On that screen: sign-in page &rarr; &ldquo;This is a factory screen&rdquo; &rarr; type the 6 digits. Works once, until {when(code.expires_at)}.
        </p>
      ) : null}
      <table style={table}><tbody>
        <tr><th style={td}>Screen</th><th style={td}>App</th><th style={td}>Pass</th><th style={td}></th></tr>
        {d.screens.map((s) => (
          <tr key={s.id}>
            <td style={td}><b>{s.name}</b><br /><span style={{ color: "#55605a", fontSize: 12 }}>{s.kind} · {s.online ? "online" : "last seen " + when(s.last_seen)}</span></td>
            <td style={td}><span style={{ fontFamily: "monospace", fontSize: 11.5 }}>{s.id}</span></td>
            <td style={td}>
              {s.passes.length ? s.passes.map((p) => (
                <div key={p.id} style={{ marginBottom: 4 }}>
                  Has a pass since {when(p.created_at)} ({p.made_by === "auto" ? "given by itself: its app proved itself" : `by ${p.made_by}`}); last used {when(p.last_seen)}{" "}
                  <button style={{ ...quiet, padding: "3px 8px", color: "#b42318" }} onClick={() => { if (window.confirm(`Cancel this pass of ${s.name}? The screen will show the sign-in page within 10 minutes.`)) act({ action: "cancel_pass", pass_id: p.id }, "Pass cancelled."); }}>Cancel pass</button>
                </div>
              )) : <span style={{ color: "#b42318" }}>No pass yet</span>}
            </td>
            <td style={td}><button style={btn} onClick={async () => { const j = await act({ action: "screen_code", device_id: s.id }, "Screen code made."); if (j) setCode(j); }}>Make screen code</button></td>
          </tr>
        ))}
      </tbody></table>
      <p style={{ fontSize: 12.5, color: "#55605a" }}>A screen that is paired again in the Sukhna Print app gets a new line here and needs a new screen code.</p>

      <h2 style={h2}>Stopped, or would be stopped ({blocked.length} of the last {d.log.length} lines)</h2>
      <table style={table}><tbody>
        <tr><th style={td}>When</th><th style={td}>What</th><th style={td}>Request</th><th style={td}>Who / where</th></tr>
        {d.log.map((r, i) => (
          <tr key={i}>
            <td style={td}>{when(r.at)}</td>
            <td style={td}>{r.event}{r.reason ? ` (${r.reason})` : ""}</td>
            <td style={td}>{r.method} {r.path}{r.action ? ` · ${r.action}` : ""}</td>
            <td style={td}>{r.who || "not signed in"}{r.device ? ` · page of screen ${d.screens.find((s) => s.id === r.device)?.name || r.device}` : ""}<br /><span style={{ color: "#55605a", fontSize: 11.5 }}>{r.ip} · {r.agent}</span></td>
          </tr>
        ))}
      </tbody></table>
      <p style={{ marginTop: 14 }}><button style={quiet} onClick={load}>Refresh</button></p>
    </main>
  );
}
