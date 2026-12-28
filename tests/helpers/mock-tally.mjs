// A stand-in for TallyPrime's XML port, for tests only. It keeps vouchers in memory. It is NOT Tally: it proves our logic, not Tally's behaviour.
import http from "node:http";
const x = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const un = (s) => String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const tag = (b, t) => un((new RegExp(`<${t}(?: [^>]*)?>([^<]*)</${t}>`).exec(b) || [])[1] || "");
// As seen on the real TallyPrime in Educational mode: only the 1st, 2nd and 31st exist. Any other date is empty, and nothing is "before" an empty date.
const day = (t) => { const [d, m, y] = t.split("-"), D = +d; return [1, 2, 31].includes(D) ? y + String("JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(m) / 3 + 1).padStart(2, "0") + String(D).padStart(2, "0") : ""; };
const inDates = (f) => { const c = [...f.matchAll(/\$Date (>=|<=|<) \$\$Date:"([^"]+)"/g)].map((m) => [m[1], day(m[2])]); return (v) => c.every(([o, d]) => (o === ">=" ? v.date >= d : o === "<" ? v.date < d : v.date <= d)); };
export function mockTally(o = {}) {
  const T = { companies: [{ name: "PACT Test Company", guid: "guid-test-1" }], vouchers: [], imports: 0, mode: "normal", ledgers: [], items: [], ...o };
  const env = (b) => `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION>${b}</COLLECTION></DATA></BODY></ENVELOPE>`;
  const vx = (v) => `<VOUCHER REMOTEID="${v.guid}" VCHTYPE="${x(v.type)}"><DATE TYPE="Date">${v.date}</DATE><GUID>${v.guid}</GUID><MASTERID> ${v.id}</MASTERID><VOUCHERTYPENAME>${x(v.type)}</VOUCHERTYPENAME><VOUCHERNUMBER>${x(v.number)}</VOUCHERNUMBER><PARTYLEDGERNAME>${x(v.party)}</PARTYLEDGERNAME><AMOUNT TYPE="Amount">-${v.amount}</AMOUNT><NARRATION>${x(v.narration || "")}</NARRATION><ISOPTIONAL>${v.optional ? "Yes" : "No"}</ISOPTIONAL><ISCANCELLED>${v.cancelled ? "Yes" : "No"}</ISCANCELLED>${v.doc ? `<UDF:PACTDOCNO.LIST DESC="\`PACTDocNo\`"><UDF:PACTDOCNO DESC="\`PACTDocNo\`">${x(v.doc)}</UDF:PACTDOCNO></UDF:PACTDOCNO.LIST>` : ""}${v.stock !== false ? '<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Test Kebab</STOCKITEMNAME></ALLINVENTORYENTRIES.LIST>' : ""}</VOUCHER>`;
  T.answer = (xml) => {
    if (/<TALLYREQUEST>Import Data/.test(xml)) {
      T.imports++;
      if (T.mode === "refuse") return "<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS><LINEERROR>Ledger &apos;Test&apos; does not exist!</LINEERROR></RESPONSE>";
      if (T.mode !== "vanish") { const n = T.vouchers.length + 1; T.vouchers.push({ guid: "g-" + n, id: n, date: tag(xml, "DATE"), type: tag(xml, "VOUCHERTYPENAME"), number: tag(xml, "VOUCHERNUMBER") || String(n), party: tag(xml, "PARTYLEDGERNAME"), amount: tag(xml, "AMOUNT").replace("-", ""), narration: tag(xml, "NARRATION"), doc: tag(xml, "UDF:PACTDOCNO"), optional: /<ISOPTIONAL>Yes/.test(xml) }); }
      return T.mode === "lost" || T.mode === "vanish" ? null : "<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></RESPONSE>";
    }
    const id = tag(xml, "ID"), f = un((/<SYSTEM [^>]*>([^<]*)</.exec(xml) || [])[1] || ""), arg = (/"([^"]*)"/.exec(f) || [])[1];
    if (id === "PTCmp") return env(T.companies.map((c) => `<COMPANY NAME="${x(c.name)}"><NAME>${x(c.name)}</NAME><GUID>${c.guid}</GUID><STARTINGFROM>20260401</STARTINGFROM><BOOKSFROM>20260401</BOOKSFROM><STATENAME>Uttar Pradesh</STATENAME></COMPANY>`).join(""));
    if (id === "PTLed") return env(T.ledgers.map((l) => `<LEDGER NAME="${x(l.name)}"><PARENT>${x(l.parent)}</PARENT><PARTYGSTIN>${l.gstin || ""}</PARTYGSTIN><LEDSTATENAME>${l.state || ""}</LEDSTATENAME></LEDGER>`).join(""));
    if (id === "PTItm") return env(T.items.map((i) => `<STOCKITEM NAME="${x(i.name)}"><BASEUNITS>${i.unit}</BASEUNITS><GSTDETAILS.LIST><RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATE> ${i.gst}</GSTRATE></RATEDETAILS.LIST></GSTDETAILS.LIST></STOCKITEM>`).join(""));
    if (id === "PTVt") return env('<VOUCHERTYPE NAME="Sales"><PARENT>Sales</PARENT><NUMBERINGMETHOD>Manual</NUMBERINGMETHOD></VOUCHERTYPE>');
    if (id === "PTUn") return env('<UNIT NAME="Kg"></UNIT>');
    if (id === "PTRef") return env(T.vouchers.map(vx).join(""));
    const hit = /Narration CONTAINS/.test(f) ? (v) => (v.narration || "").includes(arg) : /PACTDocNo/.test(f) ? (v) => v.doc === arg : /VoucherNumber/.test(f) ? (v) => v.number === arg : /\$Date/.test(f) ? inDates(f) : () => true;
    return env(T.vouchers.filter(hit).map(vx).join(""));
  };
  T.send = async (xml) => { if (T.mode === "closed") throw new Error("ECONNREFUSED"); const r = T.answer(xml); if (r === null) throw new Error("no answer within 60 s"); return r; };
  T.listen = (port) => new Promise((ok) => { T.server = http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { const r = T.answer(b); if (r === null) return q.socket.destroy(); s.end(r); }); }).listen(port, "127.0.0.1", ok); });
  return T;
}
