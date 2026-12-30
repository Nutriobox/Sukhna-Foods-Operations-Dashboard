/**
 * Which Tally ledger belongs to which PACT party. Pure, tested in tests/pact-tally-ledgers.test.mjs.
 * Order: a person's confirmed link; the only ledger with the same GSTIN; the only ledger with the same name; the only ledger with the same PAN and a
 * similar name. Two valid GSTINs that differ are never linked. One ledger goes to one party. Everything doubtful is "review" with the reason.
 */
export type Ledger = { name: string; guid?: string; gstin?: string; pan?: string; parent?: string; party?: boolean; state?: string };
export type Party = { key: string; name: string; gstin: string; pan: string; kinds: string[]; aliases: string[] };
export type MapRow = Party & { status: "matched" | "review" | "unmatched"; confirmed: boolean; ledger: string; ledger_guid: string; ledger_gstin: string; how: string; reason: string; hint: string };
export type Link = { tally: string; guid?: string; was?: string[] };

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

export function decide(parties: Party[], all: Ledger[], S: Record<string, any>, prev: Map<string, Pick<MapRow, "status" | "ledger_guid" | "ledger"> & { confirmed?: boolean }> = new Map()): MapRow[] {
  const L = all.filter(isParty), group = (k: (l: Ledger) => string) => { const m = new Map<string, Ledger[]>(); for (const l of L) { const x = k(l); if (x) m.set(x, [...(m.get(x) || []), l]); } return m; };
  const gst = group((l) => validGst(l.gstin)), name = group((l) => plain(l.name)), pan = group((l) => panOf(l.pan, l.gstin)), guid = new Map(L.map((l) => [idOf(l), l])), names = new Map(L.map((l) => [l.name, l]));
  const list = (l: Ledger[]) => l.slice(0, 4).map((x) => `"${x.name}"`).join(", ");
  const rows = parties.map((q): MapRow => {
    const own = validGst(q.gstin) === OWN_GSTIN, p = own ? { ...q, gstin: "" } : q, odd = own ? "PACT has our own GSTIN for this party." : q.gstin && !validGst(q.gstin) ? `GSTIN in PACT ${q.gstin} is not a valid GSTIN.` : "";
    const row = (status: MapRow["status"], l: Ledger | null, how: string, reason = "", hint = "", confirmed = false): MapRow => ({ ...q, status, confirmed, ledger: l?.name || "", ledger_guid: l ? idOf(l) : "", ledger_gstin: up(l?.gstin), how, reason, hint });
    const g = validGst(p.gstin), pp = panOf(p.pan, p.gstin);
    const against = (l: Ledger) => { const lg = validGst(l.gstin), lp = panOf(l.pan, l.gstin); return g && lg && g !== lg ? `GSTIN in PACT ${g} is not the one on the Tally ledger "${l.name}" (${lg}).` : pp && lp && pp !== lp ? `PAN in PACT is not the one on the Tally ledger "${l.name}".` : ""; };
    // 1. a person's choice stays, also when the ledger was renamed in Tally
    const key = [p.key, ...p.aliases].find((k) => S[k]?.tally), c = key ? (S[key] as Link) : null;
    if (c) {
      const l = c.guid ? guid.get(c.guid) : names.get(c.tally);
      if (!l) return { ...row("review", null, "confirmed by a person", names.has(c.tally) ? `The ledger "${c.tally}" was made again in Tally. Confirm it again.` : `The confirmed ledger "${c.tally}" is not in Tally any more, or is not a party ledger.`, names.has(c.tally) ? c.tally : "", true), ledger: c.tally };
      const bad = against(l); return row(bad ? "review" : "matched", l, "confirmed by a person", bad, "", true);
    }
    // 2. GSTIN
    const G = (g && gst.get(g)) || [];
    if (G.length === 1) return row("matched", G[0], "same GSTIN");
    if (G.length > 1) return row("review", null, "", `${G.length} Tally ledgers have this GSTIN: ${list(G)}.`, G.find((l) => plain(l.name) === plain(p.name))?.name || "");
    // 3. the same name
    const N = name.get(plain(p.name)) || [], free = N.filter((l) => !against(l));
    if (N.length > 1) return row("review", null, "", `${N.length} Tally ledgers have this name: ${list(N)}.`, free.length === 1 ? free[0].name : "");
    if (N.length === 1 && odd) return row("review", null, "", `Same name, but ${odd}`, N[0].name);
    if (N.length === 1) return free.length ? row("matched", N[0], validGst(N[0].gstin) || g ? "same name, GSTIN only on one side" : "same name") : row("review", null, "", "Same name, but " + against(N[0]));
    // 4. a ledger this party already had, renamed in Tally
    const was = prev.get(p.key), old = was?.status === "matched" && !was.confirmed ? guid.get(was.ledger_guid) : undefined;
    if (old && !against(old)) return row("matched", old, `renamed in Tally, before "${was!.ledger}"`);
    // 5. PAN, never against a different GSTIN
    const P = (pp && pan.get(pp)) || [], ok = P.filter((l) => !against(l));
    if (P.length === 1 && ok.length === 1 && alike(p.name, P[0].name) >= 0.6 && !odd) return row("matched", P[0], "same PAN and similar name");
    if (P.length) return row("review", null, "", `Same PAN as ${list(P)}${ok.length ? "" : ", but another GSTIN (other state)"}.`, ok.length === 1 ? ok[0].name : "");
    // 6. only alike
    const near = L.map((l) => ({ l, s: alike(p.name, l.name) })).filter((x) => x.s >= 0.6 && !against(x.l)).sort((a, b) => b.s - a.s);
    if (near.length) return row("review", null, "", `Similar name: ${list(near.map((x) => x.l))}.`, near.length === 1 || near[0].s > near[1].s ? near[0].l.name : "");
    return row("unmatched", null, "", "No Tally ledger with this GSTIN, PAN or name.");
  });
  // one ledger, one party: a confirmed link keeps it, an automatic one gives way
  const own = new Map<string, MapRow[]>(); for (const r of rows) if (r.ledger_guid) own.set(r.ledger_guid, [...(own.get(r.ledger_guid) || []), r]);
  for (const l of own.values()) if (l.length > 1) for (const r of l) if (!r.confirmed) { const o = l.find((x) => x !== r && x.confirmed) || l.find((x) => x !== r)!; r.status = "review"; r.reason = `Tally ledger "${r.ledger}" also fits the PACT party "${o.name}" (${o.key.slice(6)}).`; r.hint = r.ledger; r.ledger = r.ledger_guid = r.ledger_gstin = r.how = ""; }
  return rows;
}

/** May a person link this party to this ledger? '' = yes. */
export function linkStop(p: Party, l: Ledger | undefined, rows: MapRow[]): string {
  if (!l) return "Choose a ledger that exists in Tally."; if (!isParty(l)) return `"${l.name}" is not a party ledger (it is under ${l.parent || "another group"}).`;
  const g = validGst(p.gstin), lg = validGst(l.gstin); if (g && lg && g !== lg) return `Not linked: GSTIN in PACT is ${g}, on the Tally ledger it is ${lg}. Correct the wrong one first, then sync.`;
  const o = rows.find((r) => r.key !== p.key && r.ledger_guid === idOf(l) && r.status !== "unmatched" && !(g && validGst(r.gstin) === g));
  return o && (o.confirmed || o.status === "matched") ? `"${l.name}" is already linked to the PACT party "${o.name}". One ledger can belong to one party only.` : "";
}
/** What changed in Tally since the last synchronisation. Without ids (older connector) nothing is claimed. */
export function ledgerChanges(before: Ledger[] | null, now: Ledger[]) {
  if (!before?.length || before.some((l) => !l.guid)) return { added: [] as string[], renamed: [] as [string, string][], gone: [] as string[] };
  const old = new Map(before.map((l) => [l.guid!, l.name])), cur = new Map(now.map((l) => [l.guid!, l.name]));
  return { added: now.filter((l) => !old.has(l.guid!)).map((l) => l.name), renamed: now.filter((l) => old.has(l.guid!) && old.get(l.guid!) !== l.name).map((l) => [old.get(l.guid!)!, l.name] as [string, string]), gone: before.filter((l) => !cur.has(l.guid!)).map((l) => l.name) };
}
/** The next time the clock in India shows hh:mm. */
export function nextRun(at: string, now = Date.now()): string { const [h, m] = at.split(":").map(Number), ist = 5.5 * 3600000, d = Math.floor((now + ist) / 86400000) * 86400000 + (h * 60 + m) * 60000 - ist; return new Date(d > now ? d : d + 86400000).toISOString(); }
