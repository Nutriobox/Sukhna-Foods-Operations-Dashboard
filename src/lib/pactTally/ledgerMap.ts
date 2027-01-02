/**
 * Which Tally ledger belongs to which PACT party. Pure, tested in tests/pact-tally-ledgers.test.mjs.
 * Order: a person's confirmed link; the only ledger with the same GSTIN; the only ledger with the same name; the only ledger with the same PAN and a
 * similar name. Two valid GSTINs that differ are never linked. One ledger goes to one party; the only exception is one outlet that PACT keeps under
 * two names ("Nutriobox (Janakpuri)" and "Allsure Services Pvt Ltd-Janakpuri"). Outlets are told apart by place, never by company name or GSTIN, because
 * they share both. Everything doubtful is "review" with the reason.
 */
export type Ledger = { name: string; guid?: string; gstin?: string; pan?: string; parent?: string; party?: boolean; state?: string; /** Tally's own number of the ledger, its main group and what else Tally holds; only shown */ id?: string; main?: string; reg?: string; addr?: string[]; pin?: string; terms?: string };
export type Party = { key: string; name: string; gstin: string; pan: string; kinds: string[]; aliases: string[] };
export type MapRow = Party & { status: "matched" | "review" | "unmatched"; confirmed: boolean; ledger: string; ledger_guid: string; ledger_gstin: string; how: string; reason: string; hint: string; outlet: string; evidence: string[] };
export type Link = { tally: string; guid?: string; was?: string[]; /** who both were when a person confirmed the link */ seen?: Seen };
export type Seen = { name: string; gstin: string; ledgerGstin: string };

const GST = /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/, PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
/** Our own GSTIN. PACT has it on a few vendors by mistake, so it says nothing about them. */
export const OWN_GSTIN = "09AANCA9064A1ZL";
const up = (s?: string) => String(s || "").replace(/\s+/g, "").toUpperCase();
export const validGst = (s?: string) => (GST.test(up(s)) ? up(s) : "");
/** The PAN itself, or the ten letters a valid GSTIN holds. */
export const panOf = (pan?: string, gstin?: string) => (PAN.test(up(pan)) ? up(pan) : validGst(gstin).slice(2, 12));
export const low = (s: string) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
export const nameKey = (n: string) => "party:" + low(n);
const SAME: Record<string, string> = { private: "pvt", limited: "ltd", company: "co", and: "" };
/** Small ways of writing are the same name: capitals, dots, "Private Limited" and "Pvt Ltd". */
export const plain = (s: string) => low(s).replace(/['’.]/g, "").split(/[^a-z0-9]+/).map((w) => SAME[w] ?? w).filter(Boolean).join(" ");
const words = (s: string) => new Set(plain(s).split(" ").filter((w) => w.length > 1 && !["the", "of", "pvt", "ltd", "llp", "co", "india"].includes(w)));
const alike = (a: string, b: string) => { const x = words(a), y = words(b); if (!x.size || !y.size) return 0; let n = 0; for (const w of x) if (y.has(w)) n++; return (2 * n) / (x.size + y.size); };
/** Letter pairs: finds spelling mistakes that whole words do not. Only for suggestions. */
const spelled = (a: string, b: string) => { const g = (s: string) => { const x = low(s).replace(/[^a-z0-9]/g, ""), o = new Map<string, number>(); for (let i = 0; i < x.length - 1; i++) { const k = x.slice(i, i + 2); o.set(k, (o.get(k) || 0) + 1); } return o; }, x = g(a), y = g(b); let n = 0, t = 0; for (const v of [...x.values(), ...y.values()]) t += v; for (const [k, v] of x) n += Math.min(v, y.get(k) || 0); return t ? (2 * n) / t : 0; };

/** The ten outlets and the names they are written with, as the owner confirmed on 30 Dec 2026. maybe = only a suggestion, a person must confirm it. */
type Outlet = { id: string; co: "allsure" | "evuanna"; label: string; names: string[]; maybe?: string[] };
export const OUTLETS: Outlet[] = [
  { id: "noida", co: "allsure", label: "Noida (Sector 142)", names: ["noida", "sector 142", "sector 142 noida", "noida sector 142"], maybe: ["advant", "advant noida"] },
  { id: "sector-63", co: "allsure", label: "Sector 63 Noida", names: ["sector 63", "sector 63 noida", "noida sector 63"] },
  { id: "janakpuri", co: "allsure", label: "Janakpuri", names: ["janakpuri"] },
  { id: "karkardooma", co: "allsure", label: "Karkardooma (KKD)", names: ["karkardooma", "kkd"] },
  { id: "shivalik", co: "allsure", label: "Shivalik", names: ["shivalik"] },
  { id: "prashant-vihar", co: "allsure", label: "Prashant Vihar (Rohini)", names: ["prashant vihar", "rohini"] },
  { id: "dlf-2", co: "evuanna", label: "DLF Phase 2", names: ["dlf", "dlf phase 2", "dlf ph 2"] },
  { id: "sector-15", co: "evuanna", label: "Sector 15 Gurugram", names: ["sector 15", "sector 15 gurugram"] },
  { id: "dwarka", co: "evuanna", label: "Dwarka", names: ["dwarka"] },
  { id: "rajinder-nagar", co: "evuanna", label: "Rajinder Nagar", names: ["rajinder nagar"] },
];
const COMPANY = { allsure: "Allsure Services", evuanna: "Evuanna Enterprise" };
/** Our own company, or the brand, with a place behind it. Another company with the word Janakpuri in its name is nobody's outlet. */
export function outletOf(name: string): { co: "allsure" | "evuanna" | ""; place: string; outlet?: Outlet; maybe?: Outlet } | null {
  const m = /^(allsure services(?: pvt)?(?: ltd)?|evuanna enterprises?(?: llp)?|nutriobox) (.+)$/.exec(plain(name)); if (!m) return null;
  const co = m[1].startsWith("allsure") ? "allsure" : m[1].startsWith("evuanna") ? "evuanna" : "", place = m[2].replace(/([a-z])(\d)/g, "$1 $2").replace(/(\d)([a-z])/g, "$1 $2"), fits = OUTLETS.filter((o) => !co || o.co === co);
  return { co, place, outlet: fits.find((o) => o.names.includes(place)), maybe: fits.find((o) => o.maybe?.includes(place)) };
}
/** What was compared, in words. PACT sends no address and Tally keeps no PACT code, so both are said and never guessed. */
export function evidenceOf(p: { name: string; gstin: string; pan: string; key: string }, l: Ledger | null | undefined): string[] {
  if (!l) return []; const g = up(p.gstin), lg = up(l.gstin), pp = panOf(p.pan, p.gstin), lp = panOf(l.pan, l.gstin), a = outletOf(p.name)?.outlet, b = outletOf(l.name)?.outlet, s = Math.round(Math.max(alike(p.name, l.name), spelled(p.name, l.name)) * 100);
  return [`Name: ${plain(p.name) === plain(l.name) ? "the same" : `${s}% alike`}`, ...(a && b ? [`Outlet: ${a.id === b.id ? `${a.label} on both sides` : `${a.label} in PACT, ${b.label} in Tally`}`] : []),
    `GSTIN: ${!g && !lg ? "none on either side" : !lg ? `${g} in PACT, none in Tally` : !g ? `none in PACT, ${lg} in Tally` : g === lg ? "the same" : `${g} in PACT, ${lg} in Tally`}`,
    `PAN: ${pp && lp ? (pp === lp ? "the same" : "different") : "not on both sides"}`, "Address: PACT does not send one"];
}
const idOf = (l: Ledger) => l.guid || "name:" + l.name;
export const isParty = (l: Ledger) => l.party ?? /sundry (debtors|creditors)|branch/i.test(l.parent || "");

/** One party can come under several names: posts without a code are joined to the coded party with the same GSTIN or name. */
export function joinParties(raw: { code?: string; name: string; gstin?: string; pan?: string; kind: string }[]): Party[] {
  const by = new Map<string, Party>(), bare: Party[] = [];
  const add = (p: Party, gstin: string, pan: string, kind: string) => { if (gstin) p.gstin = gstin; if (pan) p.pan = pan; if (!p.kinds.includes(kind)) p.kinds.push(kind); };
  for (const r of raw) {                                   // oldest first, so the newest name and GSTIN win
    const code = String(r.code || "").trim(), name = String(r.name || "").replace(/\s+/g, " ").trim(); if (!name) continue;
    const key = code && code !== "-" ? "party:" + code : nameKey(name), g = up(r.gstin) === "-" ? "" : up(r.gstin), p = by.get(key) || { key, name, gstin: "", pan: "", kinds: [], aliases: [] };
    if (!by.has(key)) { by.set(key, p); if (key === nameKey(name) && !(code && code !== "-")) bare.push(p); } p.name = name; add(p, g, up(r.pan), r.kind);
  }
  const coded = [...by.values()].filter((p) => !bare.includes(p));
  for (const b of bare) {
    const g = validGst(b.gstin), hit = coded.filter((p) => (g && validGst(p.gstin) ? validGst(p.gstin) === g : plain(p.name) === plain(b.name)));
    if (hit.length !== 1) continue; const p = hit[0]; by.delete(b.key); p.aliases.push(b.key, ...b.aliases); if (!p.gstin) p.gstin = b.gstin; if (!p.pan) p.pan = b.pan; for (const k of b.kinds) if (!p.kinds.includes(k)) p.kinds.push(k);
  }
  for (const p of by.values()) p.aliases = [...new Set(p.aliases)].filter((a) => a !== p.key);
  return [...by.values()];
}

export function decide(parties: Party[], all: Ledger[], S: Record<string, any>, prev: Map<string, Pick<MapRow, "status" | "ledger_guid" | "ledger"> & { confirmed?: boolean; reason?: string }> = new Map()): MapRow[] {
  const L = all.filter(isParty), group = (k: (l: Ledger) => string) => { const m = new Map<string, Ledger[]>(); for (const l of L) { const x = k(l); if (x) m.set(x, [...(m.get(x) || []), l]); } return m; };
  const gst = group((l) => validGst(l.gstin)), name = group((l) => plain(l.name)), pan = group((l) => panOf(l.pan, l.gstin)), guid = new Map(L.map((l) => [idOf(l), l])), names = new Map(L.map((l) => [l.name, l]));
  const list = (l: Ledger[]) => l.slice(0, 4).map((x) => `"${x.name}"`).join(", ");
  const rows = parties.map((q): MapRow => {
    const own = validGst(q.gstin) === OWN_GSTIN, p = own ? { ...q, gstin: "" } : q, odd = own ? "PACT has our own GSTIN for this party." : q.gstin && !validGst(q.gstin) ? `GSTIN in PACT ${q.gstin} is not a valid GSTIN.` : "";
    const O = outletOf(q.name);
    const row = (status: MapRow["status"], l: Ledger | null, how: string, reason = "", hint = "", confirmed = false): MapRow => ({ ...q, outlet: O?.outlet?.id || "", evidence: evidenceOf(q, l || names.get(hint)), status, confirmed, ledger: l?.name || "", ledger_guid: l ? idOf(l) : "", ledger_gstin: up(l?.gstin), how, reason, hint });
    const g = validGst(p.gstin), pp = panOf(p.pan, p.gstin);
    const against = (l: Ledger) => { const lg = validGst(l.gstin), lp = panOf(l.pan, l.gstin); return g && lg && g !== lg ? `GSTIN in PACT ${g} is not the one on the Tally ledger "${l.name}" (${lg}).` : pp && lp && pp !== lp ? `PAN in PACT is not the one on the Tally ledger "${l.name}".` : ""; };
    // 1. a person's choice stays, also when the ledger was renamed in Tally
    const key = [p.key, ...p.aliases].find((k) => S[k]?.tally), c = key ? (S[key] as Link) : null;
    if (c) {
      const l = c.guid ? guid.get(c.guid) : names.get(c.tally);
      if (!l) return { ...row("review", null, "confirmed by a person", names.has(c.tally) ? `The ledger "${c.tally}" was made again in Tally. Confirm it again.` : `The confirmed ledger "${c.tally}" is not in Tally any more, or is not a party ledger.`, names.has(c.tally) ? c.tally : "", true), ledger: c.tally };
      const s = c.seen, g0 = s && validGst(s.gstin), l0 = s && validGst(s.ledgerGstin), lg = validGst(l.gstin);   // someone else under the same code or ledger?
      const other = !s ? "" : g0 && validGst(q.gstin) && g0 !== validGst(q.gstin) ? `PACT changed the GSTIN of this party from ${g0} to ${validGst(q.gstin)} after the link was confirmed.` : l0 && lg && l0 !== lg ? `Tally changed the GSTIN of "${l.name}" from ${l0} to ${lg} after the link was confirmed.` : Math.max(alike(s.name, q.name), spelled(s.name, q.name)) < 0.4 ? `PACT changed the name of this party from "${s.name}" to "${q.name}" after the link was confirmed.` : "";
      const bad = against(l) || (other && `${other} Save the link again if it is still right.`); return row(bad ? "review" : "matched", l, "confirmed by a person", bad, "", true);
    }
    // 2. an outlet of ours: the place decides
    if (O && (O.outlet || O.maybe || O.co)) {
      const o = O.outlet || O.maybe, own2 = o ? L.filter((l) => { const x = outletOf(l.name); return !!x?.co && x.outlet?.id === o.id; }) : [];
      if (own2.length > 1) return row("review", null, "", `${own2.length} Tally ledgers are for the outlet ${o!.label}: ${list(own2)}.`);
      if (O.outlet && own2.length) { const bad = against(own2[0]); return bad ? row("review", null, "", bad, own2[0].name) : row("matched", own2[0], `same outlet: ${o!.label}`); }
      if (O.maybe && own2.length) return row("review", null, "", `"${O.place}" is not an approved outlet name yet. It may be the outlet ${o!.label}. Confirm it once and it stays.`, own2[0].name);
      if (O.outlet && !name.get(plain(p.name))) return row("unmatched", null, "", `Tally has no ledger for the outlet ${o!.label} (${COMPANY[o!.co]}). Create it in Tally; it is then linked by itself.`);
      if (!o && !name.get(plain(p.name))) return row("review", null, "", `"${O.place}" is not a known outlet name. Choose its ledger once and it stays.`);
    }
    // 3. GSTIN
    const G = (g && gst.get(g)) || [];
    if (G.length === 1) return row("matched", G[0], "same GSTIN");
    if (G.length > 1) return row("review", null, "", `${G.length} Tally ledgers have this GSTIN: ${list(G)}.`, G.find((l) => plain(l.name) === plain(p.name))?.name || "");
    // 4. the same name
    const N = name.get(plain(p.name)) || [], free = N.filter((l) => !against(l));
    if (N.length > 1) return row("review", null, "", `${N.length} Tally ledgers have this name: ${list(N)}.`, free.length === 1 ? free[0].name : "");
    if (N.length === 1 && odd) return row("review", null, "", `Same name, but ${odd}`, N[0].name);
    if (N.length === 1) return free.length ? row("matched", N[0], validGst(N[0].gstin) || g ? "same name, GSTIN only on one side" : "same name") : row("review", null, "", "Same name, but " + against(N[0]));
    // 5. a ledger this party already had, renamed in Tally
    const was = prev.get(p.key), old = was?.status === "matched" && !was.confirmed ? guid.get(was.ledger_guid) : undefined;
    if (old && !against(old)) return row("matched", old, `renamed in Tally, before "${was!.ledger}"`);
    // 6. PAN, never against a different GSTIN
    const P = (pp && pan.get(pp)) || [], ok = P.filter((l) => !against(l));
    if (P.length === 1 && ok.length === 1 && alike(p.name, P[0].name) >= 0.6 && !odd) return row("matched", P[0], "same PAN and similar name");
    if (P.length) return row("review", null, "", `Same PAN as ${list(P)}${ok.length ? "" : ", but another GSTIN (other state)"}.`, ok.length === 1 ? ok[0].name : "");
    // 7. the PACT code written on the ledger
    const code = p.key === nameKey(p.name) ? "" : p.key.slice(6), K = code.length > 3 ? L.filter((l) => l.name.toLowerCase().includes(`(${code.toLowerCase()})`)) : [];
    if (K.length === 1 && !against(K[0])) return row("review", null, "", `The ledger "${K[0].name}" carries the PACT code ${code}, but the names differ.`, K[0].name);
    // 8. only alike
    const near = L.map((l) => ({ l, s: Math.max(alike(p.name, l.name), spelled(p.name, l.name) >= 0.75 ? spelled(p.name, l.name) : 0) })).filter((x) => x.s >= 0.6 && !against(x.l)).sort((a, b) => b.s - a.s);
    if (near.length) return row("review", null, "", `Similar name: ${list(near.map((x) => x.l))}.`, near.length === 1 || near[0].s > near[1].s ? near[0].l.name : "");
    return row("unmatched", null, "", q.kinds.length === 1 && q.kinds[0] === "outlet" && !O ? "PACT uses this name only in stock movements, and Tally has no ledger with it. If it is an internal location, it needs none." : "No Tally ledger with this GSTIN, PAN or name.");
  });
  // the ledger this party had is not in Tally any more: a person should know, until the party has a ledger again
  const there = new Set(all.map(idOf)); for (const r of rows) if (r.status !== "matched" && !r.confirmed) { const was = prev.get(r.key), gone = was?.status === "matched" && was.ledger && !there.has(was.ledger_guid) ? `Its ledger "${was.ledger}" was deleted in Tally.` : /^Its ledger ".*?" was deleted in Tally\./.exec(was?.reason || "")?.[0]; if (gone) { r.status = "review"; r.reason = `${gone} ${r.reason}`.trim(); } }
  // one ledger, one party: a confirmed link keeps it, an automatic one gives way
  const own = new Map<string, MapRow[]>(); for (const r of rows) if (r.ledger_guid) own.set(r.ledger_guid, [...(own.get(r.ledger_guid) || []), r]);
  for (const l of own.values()) if (l.length > 1) for (const r of l) if (!r.confirmed && !(r.outlet && outletOf(r.ledger)?.outlet?.id === r.outlet)) { const o = l.find((x) => x !== r && x.confirmed) || l.find((x) => x !== r)!; r.status = "review"; r.reason = `Tally ledger "${r.ledger}" also fits the PACT party "${o.name}" (${o.key.slice(6)}).`; r.hint = r.ledger; r.ledger = r.ledger_guid = r.ledger_gstin = r.how = ""; }
  return rows;
}

/** Two names of one of our own outlets: a person may give both the outlet's ledger. */
const sameHouse = (p: Party, l: Ledger, r: MapRow) => { const a = outletOf(p.name), b = outletOf(r.name), x = outletOf(l.name); return !!a && !!b && !!x?.outlet && (!a.co || a.co === x.co) && (!a.outlet || a.outlet.id === x.outlet.id); };
/** May a person link this party to this ledger? '' = yes. */
export function linkStop(p: Party, l: Ledger | undefined, rows: MapRow[]): string {
  if (!l) return "Choose a ledger that exists in Tally."; if (!isParty(l)) return `"${l.name}" is not a party ledger (it is under ${l.parent || "another group"}).`;
  const g = validGst(p.gstin), lg = validGst(l.gstin); if (g && lg && g !== lg) return `Not linked: GSTIN in PACT is ${g}, on the Tally ledger it is ${lg}. Correct the wrong one first, then sync.`;
  const o = rows.find((r) => r.key !== p.key && r.ledger_guid === idOf(l) && r.status !== "unmatched" && !(g && validGst(r.gstin) === g) && !sameHouse(p, l, r));
  return o && (o.confirmed || o.status === "matched") ? `"${l.name}" is already linked to the PACT party "${o.name}". One ledger can belong to one party only.` : "";
}
/** What changed in Tally since the last synchronisation. Without ids (older connector) nothing is claimed. */
export function ledgerChanges(before: Ledger[] | null, now: Ledger[]) {
  if (!before?.length || before.some((l) => !l.guid)) return { added: [] as string[], renamed: [] as [string, string][], gone: [] as string[] };
  const old = new Map(before.map((l) => [l.guid!, l.name])), cur = new Map(now.map((l) => [l.guid!, l.name]));
  return { added: now.filter((l) => !old.has(l.guid!)).map((l) => l.name), renamed: now.filter((l) => old.has(l.guid!) && old.get(l.guid!) !== l.name).map((l) => [old.get(l.guid!)!, l.name] as [string, string]), gone: before.filter((l) => !cur.has(l.guid!)).map((l) => l.name) };
}
/** One row per ledger: Tally's id decides, so a ledger that comes twice is kept once. */
export const oneEach = (l: Ledger[]): Ledger[] => [...new Map(l.map((x) => [x.guid || x.name, x])).values()];
const all = (l: Ledger) => JSON.stringify(Object.entries(l).filter(([, v]) => v !== "" && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
/** Names of the ledgers that kept their name but changed anything else: GSTIN, group, state, address ... Details that were never read before are no change. */
export function ledgerUpdates(before: Ledger[] | null, now: Ledger[]): string[] {
  const old = new Map((before || []).filter((l) => l.guid).map((l) => [l.guid!, l])), known = new Set((before || []).flatMap((l) => Object.keys(l)));
  return now.filter((l) => { const o = old.get(l.guid!); return o && o.name === l.name && all(o) !== all(Object.fromEntries(Object.entries(l).filter(([k]) => known.has(k))) as Ledger); }).map((l) => l.name);
}
/** Is anything at all different from what is stored? */
export const ledgersSame = (a: Ledger[], b: Ledger[]): boolean => { const k = (l: Ledger[]) => l.map(all).sort().join("\n"); return k(a) === k(b); };
/** The next time the clock in India shows hh:mm. */
export function nextRun(at: string, now = Date.now()): string { const [h, m] = at.split(":").map(Number), ist = 5.5 * 3600000, d = Math.floor((now + ist) / 86400000) * 86400000 + (h * 60 + m) * 60000 - ist; return new Date(d > now ? d : d + 86400000).toISOString(); }
