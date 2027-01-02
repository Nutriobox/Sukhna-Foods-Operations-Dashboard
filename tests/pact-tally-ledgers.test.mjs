// node --test tests/pact-tally-ledgers.test.mjs    Ledger Mapping: which Tally ledger belongs to which PACT party.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { decide, joinParties, ledgerChanges, linkStop, nextRun, outletOf, plain } from "../src/lib/pactTally/ledgerMap.ts";
const C = createRequire(import.meta.url)("../connector/pact-tally/core.js");
const G1 = "06AAACO5022H1ZU", G1b = "07AAACO5022H1ZS", G2 = "09AAICK4821A1ZT";
const P = (code, name, gstin = "", o = {}) => ({ key: "party:" + code, name, gstin, pan: "", kinds: ["customer"], aliases: [], ...o }), L = (guid, name, gstin = "", o = {}) => ({ guid, name, gstin, party: true, parent: "Sundry Debtors", ...o });
const one = (p, l, S = {}, prev) => decide([p], l, S, prev)[0];

test("sure matches: GSTIN, then the same name, then PAN with a similar name", () => {
  let r = one(P(1, "OM SWEETS"), [L("a", "Om Sweets")]); assert.deepEqual([r.status, r.ledger], ["matched", "Om Sweets"]);
  r = one(P(1, "Anything", G1), [L("a", "Om Sweets HR", G1), L("b", "Anything", G2)]); assert.equal(r.ledger, "Om Sweets HR");
  r = one(P(1, "Rettenmaier India Pvt Ltd"), [L("a", "RETTENMAIER INDIA PVT .LTD")]); assert.equal(r.status, "matched"); assert.equal(plain("A & B Private Limited"), plain("a b pvt. ltd."));
  r = one(P(1, "Om Sweets HR", G1), [L("a", "Om Sweets", "", { pan: "AAACO5022H" })]); assert.equal(r.status, "matched"); assert.match(r.how, /PAN/);
});
test("never linked: another GSTIN, also with the same name or PAN", () => {
  let r = one(P(1, "Om Sweets", G1), [L("a", "Om Sweets", G2)]); assert.equal(r.status, "review"); assert.equal(r.ledger, ""); assert.match(r.reason, /GSTIN/);
  r = one(P(1, "Om Sweets HR", G1), [L("a", "Om Sweets Delhi", G1b)]); assert.equal(r.status, "review"); assert.equal(r.ledger, ""); assert.match(r.reason, /other state/);
});
test("doubt goes to a person", () => {
  assert.match(one(P(1, "Om Sweets", G1), [L("a", "Om Sweets", G1), L("b", "Om Sweets 2", G1)]).reason, /2 Tally ledgers have this GSTIN/);
  let r = one(P(1, "Zomato Hyperpure"), [L("a", "Zomato Hyperpure Pvt Ltd-GGN3")]); assert.equal(r.status, "review"); assert.equal(r.ledger, ""); assert.match(r.hint, /GGN3/);
  assert.equal(one(P(1, "Nobody"), [L("a", "Om")]).status, "unmatched");
  assert.equal(one(P(1, "Sales"), [L("a", "Sales", "", { party: false, parent: "Sales Accounts" })]).status, "unmatched", "only party ledgers");
});
test("a wrong GSTIN in PACT, or our own, is not enough even with the same name; a person can still confirm", () => {
  let r = one(P(1, "Novasol", "09AANCA9064A1ZL"), [L("a", "Novasol")]); assert.deepEqual([r.status, r.hint, r.gstin], ["review", "Novasol", "09AANCA9064A1ZL"]); assert.match(r.reason, /our own GSTIN/);
  r = one(P(1, "GG", "07AAPMPHM4192Q1Z9"), [L("a", "GG")]); assert.equal(r.status, "review"); assert.match(r.reason, /not a valid GSTIN/);
  assert.equal(one(P(1, "Novasol", "09AANCA9064A1ZL"), [L("a", "Novasol")], { "party:1": { tally: "Novasol" } }).status, "matched");
});
test("one ledger is never given to two parties; a confirmed link keeps it", () => {
  let r = decide([P(1, "Om", G1), P(2, "Om two", G1)], [L("a", "Om", G1)], {}); assert.deepEqual(r.map((x) => x.status), ["review", "review"]); assert.ok(r.every((x) => !x.ledger_guid));
  r = decide([P(1, "Om", G1), P(2, "Om two", G1)], [L("a", "Om", G1)], { "party:2": { tally: "Om" } }); assert.deepEqual(r.map((x) => x.status), ["review", "matched"]); assert.equal(r[1].confirmed, true);
});
test("a confirmed link stays, follows a rename by the ledger's id, and warns when the ledger is gone or its GSTIN is another one", () => {
  const S = { "party:1": { tally: "Old name", guid: "a" } };
  let r = one(P(1, "Om", G1), [L("a", "New name", G1), L("b", "Om")], S); assert.deepEqual([r.status, r.ledger, r.confirmed], ["matched", "New name", true]);
  r = one(P(1, "Om", G1), [L("b", "Om")], S); assert.deepEqual([r.status, r.ledger], ["review", "Old name"]); assert.match(r.reason, /not in Tally any more/);
  assert.match(one(P(1, "Om", G1), [L("a", "Old name", G2)], S).reason, /GSTIN/); assert.match(one(P(1, "Om"), [L("z", "Old name")], S).reason, /made again/);
  assert.equal(one(P(1, "Om", "", { aliases: ["party:om"] }), [L("a", "X")], { "party:om": { tally: "X" } }).confirmed, true, "a link saved under the name is found");
});
test("an automatic match by name survives a rename in Tally", () => { const r = one(P(1, "Om"), [L("a", "Totally different")], {}, new Map([["party:1", { status: "matched", ledger_guid: "a", ledger: "Om" }]])); assert.equal(r.status, "matched"); assert.match(r.how, /renamed/);
  assert.equal(one(P(1, "Om"), [L("a", "Totally different")], {}, new Map([["party:1", { status: "matched", confirmed: true, ledger_guid: "a", ledger: "X" }]])).status, "unmatched", "a link that a person took away does not stay"); });
test("PACT posts with and without a code are one party", () => {
  const p = joinParties([{ name: "nutriobox (dwarka)", kind: "outlet" }, { code: "NB1", name: "Nutriobox (Dwarka)", kind: "outlet" }, { code: "7", name: "A", gstin: "-", kind: "vendor" }, { code: "7", name: "A new", gstin: G1, kind: "vendor" }, { name: "B", kind: "vendor" }]);
  assert.equal(p.length, 3); assert.deepEqual(p.find((x) => x.key === "party:NB1").aliases, ["party:nutriobox (dwarka)"]); const a = p.find((x) => x.key === "party:7"); assert.deepEqual([a.name, a.gstin], ["A new", G1]);
});
test("what a person may save", () => {
  const l = [L("a", "Om", G2), L("b", "Free"), L("c", "Sales", "", { party: false })], rows = decide([P(1, "X", G1), P(2, "Free")], l, {}), x = rows[0];
  assert.match(linkStop(x, l[0], rows), /GSTIN/); assert.match(linkStop(x, l[1], rows), /already linked/); assert.match(linkStop(x, l[2], rows), /not a party ledger/); assert.match(linkStop(x, undefined, rows), /exists/); assert.equal(linkStop(rows[1], l[1], rows), "");
});
test("new, renamed and removed ledgers; the next 4:00 AM in India", () => {
  assert.deepEqual(ledgerChanges([L("a", "A"), L("b", "B")], [L("a", "A2"), L("c", "C")]), { added: ["C"], renamed: [["A", "A2"]], gone: ["B"] }); assert.deepEqual(ledgerChanges(null, [L("a", "A")]).added, []);
  assert.equal(nextRun("04:00", Date.parse("2026-12-30T09:00:00Z")), "2026-12-30T22:30:00.000Z"); assert.equal(nextRun("04:00:00", Date.parse("2026-12-30T22:29:00Z")), "2026-12-30T22:30:00.000Z"); assert.equal(nextRun("04:00", Date.parse("2026-12-30T22:30:00Z")), "2026-12-31T22:30:00.000Z");
});
test("the connector reads ledgers with id, PAN and party group, and only asks Tally for exports", async () => {
  const asked = [], send = async (x) => { asked.push(x); return /<TYPE>Group</.test(x) ? '<GROUP NAME="Sundry Debtors" R=""><PARENT TYPE="String">Current Assets</PARENT></GROUP><GROUP NAME="Delhi Parties" R=""><PARENT>Sundry Debtors</PARENT></GROUP><GROUP NAME="Sales Accounts" R=""><PARENT>&#4; Primary</PARENT></GROUP>' : `<LEDGER NAME="Om &amp; Co" R=""><GUID TYPE="String">g-1</GUID><PARENT>Delhi Parties</PARENT><PARTYGSTIN>${G1}</PARTYGSTIN><INCOMETAXNUMBER>AAACO5022H</INCOMETAXNUMBER></LEDGER><LEDGER NAME="Sales" R=""><GUID>g-2</GUID><PARENT>Sales Accounts</PARENT></LEDGER>`; };
  const l = await C.ledgers(send, "PACT Test Company"); assert.deepEqual([l[0].name, l[0].guid, l[0].party, l[0].pan, l[0].gstin], ["Om & Co", "g-1", true, "AAACO5022H", G1]); assert.equal(l[1].party, false); assert.ok(asked.every((x) => /<TALLYREQUEST>Export</.test(x) && !/Import/.test(x)));
});

const A = "07AANCA9064A1ZP", OUT = [L("jp", "Allsure Services Pvt Ltd-Janakpuri", A), L("kkd", "Allsure Services Pvt Ltd-KKD", A), L("roh", "Allsure Services Pvt. Ltd (Rohini)", A), L("142", "Allsure Services Pvt Ltd- Sector 142", "09AANCA9064A1ZL"), L("63", "Allsure Services Pvt Ltd-Sector63"), L("dlf", "EVUANNA ENTERPRISE LLP-DLF", "06AALFE1487C1ZK"), L("s15", "EVUANNA ENTERPRISE LLP-Sector15", "06AALFE1487C1ZK")];
const N = (name, o) => ({ ...P("x", name, "", o), key: "party:" + name.toLowerCase() });
test("outlets: the place decides, both PACT names of one outlet share its ledger, different outlets never do", () => {
  const S = { "party:NB03": { tally: "Allsure Services Pvt Ltd-Janakpuri", guid: "jp" } }, r = decide([P("NB03", "Nutriobox (Janakpuri)"), N("Allsure Services Pvt Ltd-Janakpuri"), N("Allsure Services Private Limited - KKD"), P("NB02", "Nutriobox (Karkardooma)"), N("Allsure Services Pvt Ltd-Rohini"), N("Allsure Services Pvt Ltd-Noida"), N("Nutriobox (Sector 63 Noida)"), N("Evuanna Enterprise LLP- DLF PH 2"), N("Evuanna Enterprise LLP-Sector 15")], OUT, S);
  assert.deepEqual(r.map((x) => [x.status, x.ledger_guid]), ["jp", "jp", "kkd", "kkd", "roh", "142", "63", "dlf", "s15"].map((g) => ["matched", g])); assert.match(r[1].how, /same outlet: Janakpuri/); assert.ok(r[1].evidence.some((x) => /Janakpuri on both sides/.test(x)));
});
test("outlets: no ledger, an unknown place, a second ledger or another company is never matched", () => {
  let r = one(P("NB04", "NutrioBox (Dwarka)"), OUT); assert.equal(r.status, "unmatched"); assert.match(r.reason, /no ledger for the outlet Dwarka/); r = one(N("Allsure Services Pvt Ltd-Advant"), OUT); assert.deepEqual([r.status, r.ledger, r.hint], ["review", "", "Allsure Services Pvt Ltd- Sector 142"]);
  r = one(N("Allsure Services Pvt Ltd-Saket"), OUT); assert.equal(r.status, "review"); assert.match(r.reason, /not a known outlet/); assert.match(one(N("Allsure Services Pvt Ltd-KKD"), [...OUT, L("k2", "Allsure Services Pvt Ltd (Karkardooma)")]).reason, /2 Tally ledgers/);
  assert.equal(outletOf("Sharma Janakpuri Stores"), null); assert.equal(outletOf("Evuanna Enterprise LLP-Janakpuri").outlet, undefined, "Janakpuri is not an Evuanna outlet"); assert.equal(one(N("Allsure Services Pvt Ltd-Janakpuri", { gstin: "06AALFE1487C1ZK" }), OUT).status, "review", "another GSTIN");
});
test("a person may give a second name of our outlet the same ledger, and it stays", () => {
  const adv = N("Allsure Services Pvt Ltd-Advant"), nb = P("NB06", "Nutriobox (Noida)"), S = { "party:NB06": { tally: "Allsure Services Pvt Ltd- Sector 142", guid: "142" } }; assert.equal(linkStop(adv, OUT[3], decide([adv, nb], OUT, S)), ""); assert.match(linkStop(N("Someone else"), OUT[3], decide([nb], OUT, S)), /already linked/); assert.match(linkStop(N("Allsure Services Pvt Ltd-KKD"), OUT[3], decide([nb], OUT, S)), /already linked/, "KKD is not Sector 142");
  const r = decide([adv, nb, N("Allsure Services Pvt Ltd-Noida")], OUT, { ...S, [adv.key]: { tally: "Allsure Services Pvt Ltd- Sector 142", guid: "142" } }); assert.deepEqual(r.map((x) => x.status), ["matched", "matched", "matched"]);
});
test("memory: a confirmed link is flagged only when somebody else stands behind the code or the ledger", () => {
  const seen = { name: "Om Sweets", gstin: G1, ledgerGstin: "" }, S = { "party:1": { tally: "Om", guid: "a", seen } }; assert.equal(one(P(1, "Om Sweets Pvt Ltd", G1), [L("a", "Om renamed")], S).status, "matched");
  let r = one(P(1, "Om Sweets", G2), [L("a", "Om")], S); assert.equal(r.status, "review"); assert.match(r.reason, /changed the GSTIN of this party/); assert.equal(r.ledger, "Om"); r = one(P(1, "Zenith Plastics", G1), [L("a", "Om")], S); assert.match(r.reason, /changed the name/);
  assert.match(one(P(1, "Om Sweets"), [L("a", "Om", G2)], { "party:1": { tally: "Om", guid: "a", seen: { ...seen, gstin: "", ledgerGstin: G1 } } }).reason, /Tally changed the GSTIN/);
});
test("a spelling mistake gives a suggestion, never a match", () => { const r = one(P(1, "Subhash Sales Privates Lemited"), [L("a", "Subhas Sales Private Limited")]); assert.deepEqual([r.status, r.hint], ["review", "Subhas Sales Private Limited"]); });
test("every ledger once; only real changes count", async () => {
  const M = await import("../src/lib/pactTally/ledgerMap.ts"), a = { guid: "a", name: "Om", parent: "Sundry Debtors", state: "Delhi", party: true }, b = { guid: "b", name: "Cash", parent: "Cash-in-Hand" };
  assert.deepEqual(M.oneEach([a, b, { ...a, name: "Om 2" }]).map((x) => x.name), ["Om 2", "Cash"]);
  assert.ok(M.ledgersSame([a, b], [{ ...b }, { party: true, state: "Delhi", parent: "Sundry Debtors", name: "Om", guid: "a", gstin: "" }])); assert.ok(!M.ledgersSame([a, b], [{ ...a, parent: "Sundry Creditors" }, b])); assert.ok(!M.ledgersSame([a], [a, b]));
  assert.deepEqual(M.ledgerUpdates([a, b], [{ ...a, parent: "Sundry Creditors" }, b]), ["Om"]); assert.deepEqual(M.ledgerUpdates([a, b], [{ ...a, name: "New" }, b]), [], "a rename is told as a rename");
  assert.deepEqual(M.ledgerUpdates([a, b], [{ ...a, id: "503", main: "Current Assets" }, { ...b, id: "1" }]), [], "details read for the first time are no change"); assert.deepEqual(M.ledgerUpdates(null, [a]), []);
});
test("the connector also reads ledger id, main group and registration type, still only by export", async () => {
  const asked = [], send = async (x) => { asked.push(x); return /<TYPE>Group</.test(x) ? '<GROUP NAME="Current Assets" R=""><PARENT>&#4; Primary</PARENT></GROUP><GROUP NAME="Sundry Debtors" R=""><PARENT TYPE="String">Current Assets</PARENT></GROUP><GROUP NAME="Delhi Parties" R=""><PARENT>Sundry Debtors</PARENT></GROUP>' : '<LEDGER NAME="Om" R=""><GUID>g-1</GUID><MASTERID TYPE="Number"> 503</MASTERID><PARENT>Delhi Parties</PARENT><GSTREGISTRATIONTYPE></GSTREGISTRATIONTYPE><LEDGSTREGDETAILS.LIST><GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE></LEDGSTREGDETAILS.LIST></LEDGER>'; };
  const [l] = await C.ledgers(send, "PACT Test Company"); assert.deepEqual([l.id, l.main, l.reg, l.party], ["503", "Current Assets", "Regular", true]); assert.ok(asked.every((x) => /<TALLYREQUEST>Export</.test(x) && !/Import/.test(x)));
});

test("a deleted ledger is flagged and stays flagged until the party has one again", () => {
  const prev = (o) => new Map([["party:1", { status: "matched", ledger_guid: "a", ledger: "Om", ...o }]]), r = one(P(1, "Zeta Foods"), [L("b", "Quite Other")], {}, prev({})); assert.equal(r.status, "review"); assert.match(r.reason, /^Its ledger "Om" was deleted in Tally\./);
  const again = one(P(1, "Zeta Foods"), [L("b", "Quite Other")], {}, prev({ status: "review", ledger: "", ledger_guid: "", reason: r.reason })); assert.deepEqual([again.status, again.reason], ["review", r.reason]);
  assert.equal(one(P(1, "Zeta Foods"), [L("c", "Zeta Foods")], {}, prev({ status: "review", ledger: "", ledger_guid: "", reason: r.reason })).status, "matched"); assert.match(one(P(1, "Zeta Foods"), [L("b", "X")], { "party:1": { tally: "Om", guid: "a" } }).reason, /not in Tally any more/);
});
