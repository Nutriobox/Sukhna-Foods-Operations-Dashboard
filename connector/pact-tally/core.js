// PACT to Tally: everything that talks to TallyPrime (local XML port). No packages, no file or network code here:
// the caller gives `send(xml)`. Used by connector.js on the Windows PC, by the dashboard for the voucher preview
// (voucherXml only) and by the tests.
//
// Voucher shape, UDF names and the [PACT:<register>:<doc no>] narration tag are the ones of the earlier
// "Allsure PACT -> Tally Import" app and AllsurePACTImport.tdl v1.2, so old and new entries are seen as the same.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PactTallyCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const norm = s => String(s == null ? '' : s).toLowerCase().replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const esc = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  const unesc = s => String(s).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (a, n) => (+n < 32 ? '' : String.fromCharCode(+n))).replace(/&amp;/g, '&');
  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '').replace(/[^\d.\-]/g, '')); return isFinite(n) ? n : 0; };
  const tagOf = (register, docNo) => '[PACT:' + register + ':' + docNo + ']';
  /** The registers this PC may post, and how AllsurePACTImport.tdl names them in PACTKind. */
  const KIND = { sales: 'Sales', outward: 'Outward to Outlets' };
  const DOC_RE = /^[A-Za-z0-9][A-Za-z0-9\/_\-. ]{0,59}$/;         // the only document numbers ever put into a Tally filter

  // ------------------------------------------------------------------ reading Tally
  function collection(id, type, fetch, filter, company) {
    return '<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>' + id + '</ID></HEADER><BODY><DESC>' +
      '<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>' + (company ? '<SVCURRENTCOMPANY>' + esc(company) + '</SVCURRENTCOMPANY>' : '') + '</STATICVARIABLES>' +
      '<TDL><TDLMESSAGE><COLLECTION NAME="' + id + '" ISMODIFY="No"><TYPE>' + type + '</TYPE><FETCH>' + fetch + '</FETCH>' + (filter ? '<FILTER>' + id + 'F</FILTER>' : '') + '</COLLECTION>' +
      (filter ? '<SYSTEM TYPE="Formulae" NAME="' + id + 'F">' + esc(filter) + '</SYSTEM>' : '') + '</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>';
  }
  const blocks = (x, t) => String(x || '').match(new RegExp('<' + t + ' [^>]*>[\\s\\S]*?</' + t + '>', 'g')) || [];
  const tg = (b, t) => { const m = new RegExp('<' + t + '(?: [^>]*)?>([^<]*)</' + t + '>').exec(b); return m ? unesc(m[1]).trim() : ''; };
  const nameOf = b => unesc((/ NAME="([^"]*)"/.exec(b) || [])[1] || '');
  function gstOf(b) {                                              // the item's own GST rate; null = not set on the item
    let rate = null, m; const re = /<GSTRATEDUTYHEAD>([^<]*)<\/GSTRATEDUTYHEAD>[\s\S]*?<\/RATEDETAILS\.LIST>/g;
    while ((m = re.exec(b))) if (/^(igst|integrated tax)$/i.test(m[1].trim()) && /<GSTRATE>/.test(m[0])) rate = num(tg(m[0], 'GSTRATE'));
    if (rate === null && /<TAXABILITY[^>]*>\s*(Exempt|Nil Rated)/i.test(b)) rate = 0;
    return rate;
  }
  const isoDate = d => (/^\d{8}$/.test(d) ? d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6) : '');

  /** Is Tally answering, and is exactly the configured company open? want = {name, guid}. Never throws. */
  async function check(send, want) {
    let x;
    try { x = await send(collection('PTCmp', 'Company', 'Name, GUID, StartingFrom, EndingAt, BooksFrom, StateName')); }
    catch (e) { return { ok: false, code: 'tally_closed', message: 'TallyPrime is not answering. Open TallyPrime and the company (F1 > Settings > Connectivity: port ' + (want.port || 9000) + ').', open: [] }; }
    const open = blocks(x, 'COMPANY').map(b => ({ name: nameOf(b) || tg(b, 'NAME'), guid: tg(b, 'GUID'), from: isoDate(tg(b, 'STARTINGFROM')),
      to: isoDate(tg(b, 'ENDINGAT')), booksFrom: isoDate(tg(b, 'BOOKSFROM')), state: tg(b, 'STATENAME') })).filter(c => c.name);
    const base = { ok: false, open: open.map(c => ({ name: c.name, guid: c.guid })) };
    if (!open.length) return Object.assign(base, { code: 'no_company', message: 'TallyPrime is open but no company is open in it.' });
    if (!want.name) return Object.assign(base, { code: 'not_configured', message: 'Set companyName and companyGuid in config.json. Open now: ' + open.map(c => c.name + ' = ' + c.guid).join(' | ') });
    const same = open.filter(c => c.name === want.name);
    if (!same.length) return Object.assign(base, { code: 'wrong_company', message: 'Wrong company: "' + want.name + '" is not open in Tally. Open now: ' + open.map(c => c.name).join(' | ') });
    if (same.length > 1) return Object.assign(base, { code: 'ambiguous_company', message: 'Two open companies are called "' + want.name + '". Close the one that is not meant.' });
    const c = same[0];
    if (!want.guid) return Object.assign(base, { code: 'not_configured', message: 'Set companyGuid in config.json. "' + c.name + '" is ' + c.guid });
    if (!c.guid || c.guid !== want.guid) return Object.assign(base, { code: 'wrong_company', message: 'The open company "' + c.name + '" is not the configured one (its id is different).' });
    return { ok: true, code: 'connected', message: 'Connected', company: c, open: base.open };
  }

  /** Names only (plus unit / GST / state): what the page needs to check a mapping. */
  /** Address lines, PIN and credit days of a party, for the printed invoice. Left out when Tally has none. */
  const where = b => { const a = [...b.matchAll(/<ADDRESS[^>.]*>([^<]*)<\/ADDRESS>/g)].map(m => unesc(m[1]).trim()).filter(Boolean), o = {}, p = tg(b, 'PINCODE'), t = tg(b, 'BILLCREDITPERIOD'); if (a.length) o.addr = a.slice(0, 8); if (p) o.pin = p; if (t) o.terms = t; return o; };
  /** Every ledger with its own id (a rename keeps it), GSTIN and PAN. party = it is under Sundry Debtors, Sundry Creditors or Branch / Divisions, at any depth. Looks only. */
  async function ledgers(send, company) {
    const G = blocks(await send(collection('PTGrp', 'Group', 'Name, Parent', '', company)), 'GROUP'), up = new Map(G.map(b => [norm(nameOf(b)), norm(tg(b, 'PARENT'))]));
    const isParty = g => { let x = norm(g); for (let i = 0; x && i < 20; i++) { if (/^(sundry debtors|sundry creditors|branch ?\/ ?divisions)$/.test(x)) return true; x = up.get(x) || ''; } return false; };
    const own = new Map(G.map(b => [norm(nameOf(b)), nameOf(b)])), top = g => { let x = norm(g), l = x; for (let i = 0; up.get(x) && own.has(up.get(x)) && i < 20; i++) l = x = up.get(x); return own.get(l) || ''; };   // the main group above the ledger's own group
    const L = blocks(await send(collection('PTLed', 'Ledger', 'Name, Parent, GUID, MasterId, PartyGSTIN, LedGSTRegDetails.GSTIN, GSTRegistrationType, LedGSTRegDetails.GSTRegistrationType, IncomeTaxNumber, LedStateName, Address, PinCode, BillCreditPeriod', '', company)), 'LEDGER');
    return L.map(b => { const pan = tg(b, 'INCOMETAXNUMBER').toUpperCase(), guid = tg(b, 'GUID'), id = tg(b, 'MASTERID'), main = top(tg(b, 'PARENT')), reg = [...b.matchAll(/<GSTREGISTRATIONTYPE[^>]*>([^<]*)<\/GSTREGISTRATIONTYPE>/g)].map(m => unesc(m[1]).trim()).filter(Boolean).pop() || ''; return { name: nameOf(b), parent: tg(b, 'PARENT'), ...(guid ? { guid } : {}), ...(id ? { id } : {}), ...(main && main !== tg(b, 'PARENT') ? { main } : {}), ...(reg ? { reg } : {}), party: isParty(tg(b, 'PARENT')), gstin: (tg(b, 'PARTYGSTIN') || tg(b, 'GSTIN')).toUpperCase(), ...(pan ? { pan } : {}), state: tg(b, 'LEDSTATENAME'), ...where(b) }; });
  }
  async function masters(send, company) {
    const q = async (id, t, f) => blocks(await send(collection(id, t, f, '', company)), t.toUpperCase());
    const I = await q('PTItm', 'StockItem', 'Name, Parent, BaseUnits, GSTDetails');
    const own = new Map((await pactItems(send, company)).map(i => [i.name, i.key]));
    const V = await q('PTVt', 'VoucherType', 'Name, Parent, NumberingMethod, UseZeroEntries');
    const U = await q('PTUn', 'Unit', 'Name');
    return {
      ledgers: await ledgers(send, company),
      items: I.map(b => { const n = nameOf(b), key = own.get(n); return Object.assign({ name: n, unit: tg(b, 'BASEUNITS'), gst: gstOf(b) }, key ? { key } : {}); }),
      voucherTypes: V.map(b => ({ name: nameOf(b), parent: tg(b, 'PARENT'), numbering: tg(b, 'NUMBERINGMETHOD'), ...(tg(b, 'USEZEROENTRIES') ? { zero: /^yes$/i.test(tg(b, 'USEZEROENTRIES')) } : {}) })),
      units: U.map(nameOf)
    };
  }

  // ------------------------------------------------------------------ stock items from PACT, for Sales Invoice
  const GROUP = 'All PACT New Data', KEY_RE = /^PACT\|[^|]{1,40}\|[^|]{1,16}$/, UNIT_RE = /^[A-Za-z][A-Za-z0-9 .\-]{0,15}$/;
  /** The items of the group "All PACT New Data", each with its PACT product and unit (kept in Tally as the item's alias). Looks only. */
  async function pactItems(send, company) {
    return blocks(await send(collection('PTNew', 'StockItem', 'Name, Parent, BaseUnits, GSTDetails, LanguageName', '$Parent = "' + GROUP + '"', company)), 'STOCKITEM')
      .map(b => ({ name: nameOf(b), unit: tg(b, 'BASEUNITS'), gst: gstOf(b), key: [...b.matchAll(/<NAME(?: [^>]*)?>([^<]*)<\/NAME>/g)].map(m => unesc(m[1]).trim()).find(n => KEY_RE.test(n)) || '' })).filter(i => i.key);
  }
  const mastersXml = (inner, company) => '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME>' +
    '<STATICVARIABLES><SVCURRENTCOMPANY>' + esc(company) + '</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">' + inner + '</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>';
  const groupXml = () => '<STOCKGROUP NAME="' + GROUP + '" ACTION="Create"><PARENT/><ISADDABLE>No</ISADDABLE><LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>' + GROUP + '</NAME></NAME.LIST></LANGUAGENAME.LIST></STOCKGROUP>';
  const unitXml = (u, dec) => '<UNIT NAME="' + esc(u) + '" ACTION="Create"><NAME>' + esc(u) + '</NAME><ISSIMPLEUNIT>Yes</ISSIMPLEUNIT><DECIMALPLACES>' + dec + '</DECIMALPLACES></UNIT>';
  function itemXml(i, from) {
    const rate = (h, r) => '<RATEDETAILS.LIST><GSTRATEDUTYHEAD>' + h + '</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ' + r + '</GSTRATE></RATEDETAILS.LIST>';
    return '<STOCKITEM NAME="' + esc(i.name) + '" ACTION="Create"><PARENT>' + GROUP + '</PARENT><GSTAPPLICABLE>&#4; Applicable</GSTAPPLICABLE><GSTTYPEOFSUPPLY>Goods</GSTTYPEOFSUPPLY><BASEUNITS>' + esc(i.unit) + '</BASEUNITS>' +
      (i.gst === null ? '' : '<GSTDETAILS.LIST><APPLICABLEFROM>' + from + '</APPLICABLEFROM><TAXABILITY>' + (i.gst ? 'Taxable' : 'Nil Rated') + '</TAXABILITY><SRCOFGSTDETAILS>Specify Details Here</SRCOFGSTDETAILS><GSTCALCSLABONMRP>No</GSTCALCSLABONMRP><STATEWISEDETAILS.LIST><STATENAME>&#4; Any</STATENAME>' +
      rate('CGST', i.gst / 2) + rate('SGST/UTGST', i.gst / 2) + rate('IGST', i.gst) + '</STATEWISEDETAILS.LIST></GSTDETAILS.LIST>') +
      (i.hsn ? '<HSNDETAILS.LIST><APPLICABLEFROM>' + from + '</APPLICABLEFROM><HSNCODE>' + esc(i.hsn) + '</HSNCODE><SRCOFHSNDETAILS>Specify Details Here</SRCOFHSNDETAILS></HSNDETAILS.LIST>' : '') +
      '<LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>' + esc(i.name) + '</NAME><NAME>' + esc(i.key) + '</NAME></NAME.LIST><LANGUAGEID> 1033</LANGUAGEID></LANGUAGENAME.LIST></STOCKITEM>';
  }
  /**
   * Makes what a Sales Invoice needs and Tally does not have: the group, PACT's units and one item per PACT product and unit. Only in a company with TEST in its name.
   * Everything is looked up first and read back afterwards. Nothing that exists is ever sent again, so nothing can be changed. -> {stop} or {made}
   */
  async function ensureItems(send, company, v, booksFrom) {
    const need = v.newItems || []; if (!need.length) return { made: 0 };
    if (v.register !== 'sales' && !v.manual) return { stop: 'New stock items are made for sales invoices only.' };
    if (!/\btest\b/i.test(company || '')) return { stop: 'New stock items are made only in a company with TEST in its name.' };
    for (const i of need) if (!i || !KEY_RE.test(i.key || '') || !String(i.name || '').trim() || i.name.length > 200 || !UNIT_RE.test(i.unit || '') || !((i.gst > 0 && i.gst <= 40) || (v.manual && i.gst === 0) || (v.optional && i.gst === null)) || (i.hsn && !/^(\d{4}|\d{6}|\d{8})$/.test(i.hsn)) || !v.lines.some(l => l.item === i.name && norm(l.unit) === norm(i.unit))) return { stop: 'A new stock item is not described completely: ' + ((i && i.name) || '-') + '.' };
    const names = async (id, type) => blocks(await send(collection(id, type, 'Name', '', company)), type.toUpperCase()).map(nameOf), from = (/^\d{4}-\d\d-\d\d$/.test(booksFrom || '') ? booksFrom : v.date).replace(/-/g, '');
    const units = async () => new Map(blocks(await send(collection('PTUnd', 'Unit', 'Name, DecimalPlaces', '', company)), 'UNIT').map(b => [norm(nameOf(b)), num(tg(b, 'DECIMALPLACES'))]));
    const problem = r => { const x = importReply(r); return x.lines.join(' | ') || 'no reason given'; };
    // the group
    if (!(await names('PTSgr', 'StockGroup')).some(n => norm(n) === norm(GROUP))) { const r = await send(mastersXml(groupXml(), company)); if (!(await names('PTSgr', 'StockGroup')).some(n => norm(n) === norm(GROUP))) return { stop: 'Tally did not make the stock group "' + GROUP + '": ' + problem(r) }; }
    // the units: a new one keeps as many decimals as PACT's quantities have
    const dec = u => Math.max(0, ...v.lines.filter(l => norm(l.unit) === norm(u)).map(l => (String(Math.round(l.qty * 1e4) / 1e4).split('.')[1] || '').length));
    let U = await units();
    for (const u of [...new Set(need.map(i => i.unit))]) if (!U.has(norm(u))) { const r = await send(mastersXml(unitXml(u, dec(u)), company)); U = await units(); if (!U.has(norm(u))) return { stop: 'Tally did not make the unit "' + u + '": ' + problem(r) }; }
    for (const u of [...new Set(need.map(i => i.unit))]) if (dec(u) > U.get(norm(u))) return { stop: 'PACT has a quantity with ' + dec(u) + ' decimals in ' + u + ', but this unit in Tally keeps ' + U.get(norm(u)) + '.' };
    // the items
    const same = (a, i) => norm(a.unit) === norm(i.unit) && a.gst === i.gst, had = new Map((await pactItems(send, company)).map(i => [i.key, i])), add = need.filter(i => !had.has(i.key));
    for (const i of need) { const h = had.get(i.key); if (h && (h.name !== i.name || !same(h, i))) return { stop: 'Tally has "' + h.name + '" for this PACT product already. It is used after the items are read again.', reread: true }; }
    if (add.length) {
      const all = new Set((await names('PTNam', 'StockItem')).map(norm)), twin = add.find(i => all.has(norm(i.name))); if (twin) return { stop: 'Tally already has an item "' + twin.name + '" that was not made from PACT. It is not changed.' };
      const r = await send(mastersXml(add.map(i => itemXml(i, from)).join(''), company)), now = new Map((await pactItems(send, company)).map(i => [i.key, i])), bad = add.find(i => { const n = now.get(i.key); return !n || n.name !== i.name || !same(n, i); });
      if (bad) return { stop: 'Tally did not make the item "' + bad.name + '" as PACT has it: ' + problem(r), made: add.filter(i => now.has(i.key)).length };
    }
    return { made: add.length };
  }

  const VFETCH = 'Date, GUID, MasterId, VoucherTypeName, VoucherNumber, Reference, PartyLedgerName, Amount, Narration, IsOptional, IsCancelled, PACTDocNo, PACTKind, PACTApprBy';
  function readVoucher(b) {
    const narr = tg(b, 'NARRATION'), m = /\[PACT:([a-z_]+):([^\]]+)\]/.exec(narr);
    return { guid: tg(b, 'GUID'), masterId: tg(b, 'MASTERID'), date: isoDate(tg(b, 'DATE')), type: tg(b, 'VOUCHERTYPENAME'), number: tg(b, 'VOUCHERNUMBER'),
      party: tg(b, 'PARTYLEDGERNAME'), amount: r2(Math.abs(num(tg(b, 'AMOUNT')))), optional: tg(b, 'ISOPTIONAL') === 'Yes', cancelled: tg(b, 'ISCANCELLED') === 'Yes',
      tagRegister: m ? m[1] : '', tagDoc: m ? m[2] : '', udfDoc: tg(b, 'UDF:PACTDOCNO') || tg(b, 'PACTDOCNO'), udfKind: tg(b, 'UDF:PACTKIND') || tg(b, 'PACTKIND') };
  }
  /** Items of a voucher; null when Tally did not send quantities. */
  function readItems(b) {
    const l = (b.match(/<ALLINVENTORYENTRIES\.LIST[^>]*>[\s\S]*?<\/ALLINVENTORYENTRIES\.LIST>/g) || []).map(i => { const q = /^\s*(-?[\d.,]+)\s*(.*)$/.exec(tg(i, 'BILLEDQTY')) || []; return { item: tg(i, 'STOCKITEMNAME'), qty: Math.abs(num(q[1])), unit: (q[2] || '').trim(), amount: r2(Math.abs(num(tg(i, 'AMOUNT')))), has: !!q[1] }; }).filter(x => x.item);
    return l.length && l.every(x => x.has) ? l : null;
  }
  const tdlDate = d => { const [y, m, dd] = d.split('-'); return +dd + '-' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m - 1] + '-' + y; };
  /** Vouchers of a period that could be PACT sales: marked ones, and every sales-side voucher for the same-party / same-amount check. */
  async function vouchers(send, company, from, to) {
    if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to)) throw new Error('Bad period.');
    // Whole months, first day to first day: Tally's Educational mode silently finds nothing for other dates (12-Jan). Exact days are cut here.
    const [y, m] = to.split('-').map(Number), end = m === 12 ? (y + 1) + '-01-01' : y + '-' + String(m + 1).padStart(2, '0') + '-01';
    const x = await send(collection('PTVch', 'Voucher', VFETCH, '$Date >= $$Date:"' + tdlDate(from.slice(0, 8) + '01') + '" AND $Date < $$Date:"' + tdlDate(end) + '"', company));
    return blocks(x, 'VOUCHER').map(readVoucher).filter(v => v.date >= from && v.date <= to);
  }
  /** Items and the other ledger lines of a voucher. */
  function detail(b, v) {
      const led = new Map(); let side = 1;          // debit is negative in Tally: a sales party is, a purchase party is not
      const items = (b.match(/<ALLINVENTORYENTRIES\.LIST[^>]*>[\s\S]*?<\/ALLINVENTORYENTRIES\.LIST>/g) || []).map(i => { const q = /^\s*(-?[\d.,]+)\s*(.*)$/.exec(tg(i, 'BILLEDQTY')) || []; return { item: tg(i, 'STOCKITEMNAME'), qty: Math.abs(num(q[1])), unit: (q[2] || '').trim(), rate: tg(i, 'RATE'), amount: r2(Math.abs(num(tg(i, 'AMOUNT')))) }; }).filter(i => i.item);
      const rest = b.replace(/<ALLINVENTORYENTRIES\.LIST[^>]*>[\s\S]*?<\/ALLINVENTORYENTRIES\.LIST>/g, '');       // the sales ledger inside an item is not a ledger line
      const lists = n => rest.match(new RegExp('<' + n + '\\.LIST[^>]*>[\\s\\S]*?</' + n + '\\.LIST>', 'g')) || [], full = lists('ALLLEDGERENTRIES');   // Tally sends the same lines in both lists: use one
      const sales = new Set([...b.matchAll(/<ACCOUNTINGALLOCATIONS\.LIST[^>]*>[\s\S]*?<LEDGERNAME[^>]*>([^<]*)</g)].map(m => unesc(m[1]).trim()));
      for (const l of full.length ? full : lists('LEDGERENTRIES')) { const n = tg(l, 'LEDGERNAME'), a = num(tg(l, 'AMOUNT')); if (n === v.party) { if (a) side = a < 0 ? 1 : -1; } else if (n && !(items.length && sales.has(n))) led.set(n, (led.get(n) || 0) + a); }
      return { items, ledgers: [...led].map(([ledger, amount]) => ({ ledger, amount: r2(amount * side) })) };
  }
  /** The vouchers the PACT import made, with items, GST and approver, as AllsurePACTImport.tdl lists them. Reads only. */
  async function imports(send, company, from, to) {
    if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to)) throw new Error('Bad period.');
    const [y, m] = to.split('-').map(Number), end = m === 12 ? (y + 1) + '-01-01' : y + '-' + String(m + 1).padStart(2, '0') + '-01';
    const x = await send(collection('PTImp', 'Voucher', VFETCH + ', AllInventoryEntries.StockItemName, AllInventoryEntries.BilledQty, AllInventoryEntries.Rate, AllInventoryEntries.Amount, AllLedgerEntries.LedgerName, AllLedgerEntries.Amount',
      '$Date >= $$Date:"' + tdlDate(from.slice(0, 8) + '01') + '" AND $Date < $$Date:"' + tdlDate(end) + '" AND (NOT $$IsEmpty:$PACTDocNo OR $Narration CONTAINS "[PACT:")', company));
    return blocks(x, 'VOUCHER').map(b => {
      const v = readVoucher(b), e = detail(b, v);
      return Object.assign(v, { reference: tg(b, 'REFERENCE'), narration: tg(b, 'NARRATION').slice(0, 500), approvedBy: tg(b, 'UDF:PACTAPPRBY') || tg(b, 'PACTAPPRBY'), items: e.items, ledgers: e.ledgers });
    }).filter(v => v.date >= from && v.date <= to && (v.udfDoc || v.tagDoc));
  }
  /** Sales, purchase, credit note and debit note vouchers of ONE month ("2026-11"), to compare with PACT. Nothing else is read: no payments, payroll or journals. Reads only. */
  async function books(send, company, month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Bad month.');
    const [y, m] = month.split('-').map(Number), end = m === 12 ? (y + 1) + '-01-01' : y + '-' + String(m + 1).padStart(2, '0') + '-01';
    const x = await send(collection('PTBks', 'Voucher', VFETCH + ', PartyGSTIN, ReferenceDate, AllInventoryEntries.StockItemName, AllInventoryEntries.BilledQty, AllInventoryEntries.ActualQty, AllInventoryEntries.Rate, AllInventoryEntries.Amount, AllLedgerEntries.LedgerName, AllLedgerEntries.Amount',
      '$Date >= $$Date:"' + tdlDate(month + '-01') + '" AND $Date < $$Date:"' + tdlDate(end) + '" AND ($$IsSales:$VoucherTypeName OR $$IsPurchase:$VoucherTypeName OR $$IsCreditNote:$VoucherTypeName OR $$IsDebitNote:$VoucherTypeName)', company), 240000);
    return blocks(x, 'VOUCHER').map(b => {
      const v = readVoucher(b), e = detail(b, v);
      return { g: v.guid, d: v.date, t: v.type, n: v.number, r: tg(b, 'REFERENCE'), rd: isoDate(tg(b, 'REFERENCEDATE')), p: v.party, gst: tg(b, 'PARTYGSTIN').toUpperCase(), a: v.amount, o: v.optional ? 1 : 0, c: v.cancelled ? 1 : 0, doc: v.udfDoc || v.tagDoc, nr: tg(b, 'NARRATION').slice(0, 200),
        i: e.items.map(i => [i.item, i.qty, i.unit, i.rate, i.amount]), l: e.ledgers.map(l => [l.ledger, l.amount]) };
    }).filter(v => v.d.slice(0, 7) === month);
  }
  /** Every voucher (any date, regular or optional) carrying this PACT number: narration tag, UDF, or the same voucher number. */
  async function findDoc(send, company, register, docNo) {
    if (!DOC_RE.test(docNo)) throw new Error('This document number cannot be searched in Tally.');
    const got = new Map();
    for (const f of ['$Narration CONTAINS "' + tagOf(register, docNo) + '"', '$PACTDocNo = "' + docNo + '"', '$VoucherNumber = "' + docNo + '"'])
      for (const b of blocks(await send(collection('PTFnd', 'Voucher', VFETCH + ', AllInventoryEntries.StockItemName, AllInventoryEntries.BilledQty, AllInventoryEntries.Amount, AllLedgerEntries.LedgerName, AllLedgerEntries.Amount, AllInventoryEntries.AccountingAllocations.LedgerName', f, company)), 'VOUCHER')) { const v = readVoucher(b); Object.assign(v, { items: readItems(b), ledgers: detail(b, v).ledgers }); got.set(v.guid || v.masterId, v); }
    const all = [...got.values()];
    const marked = all.filter(v => (v.tagDoc === docNo && v.tagRegister === register) || (v.udfDoc === docNo && (!v.udfKind || norm(v.udfKind) === norm(KIND[register]))));
    return { marked: marked.filter(v => !v.cancelled), cancelled: marked.filter(v => v.cancelled), sameNumber: all.filter(v => !marked.includes(v) && v.number === docNo && !v.cancelled) };
  }
  /** Known Sales vouchers of this company, to compare how they are entered (item invoice or accounts only). */
  async function reference(send, company, voucherType) {
    const ask = more => send(collection('PTRef', 'Voucher', 'Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Amount, Narration, IsInvoice, PersistedView, PACTDocNo, AllLedgerEntries.LedgerName, AllLedgerEntries.Amount, AllInventoryEntries.StockItemName, AllInventoryEntries.BilledQty, AllInventoryEntries.Amount, AllInventoryEntries.AccountingAllocations.LedgerName',
      '$VoucherTypeName = "' + String(voucherType).replace(/["\\]/g, '') + '" AND NOT $IsCancelled' + more, company), 240000);
    // A company in daily use has thousands of these, so only this month and the last are asked for; all of them only when there is none.
    const n = new Date(), m = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
    let x = await ask(' AND $Date >= $$Date:"' + tdlDate(m) + '"'); if (!blocks(x, 'VOUCHER').length) x = await ask('');
    return blocks(x, 'VOUCHER').slice(-5).map(b => {
      const inv = (b.match(/<ALLINVENTORYENTRIES\.LIST[^>]*>[\s\S]*?<STOCKITEMNAME/g) || []).length;
      return Object.assign(readVoucher(b), { entry: inv ? 'inventory' : 'accounting', items: inv,
        ledgers: [...new Set([...b.matchAll(/<LEDGERNAME[^>]*>([^<]+)<\/LEDGERNAME>/g)].map(m => unesc(m[1]).trim()))] });
    });
  }

  // ------------------------------------------------------------------ the voucher
  // Tally sign rule: debit = negative + ISDEEMEDPOSITIVE Yes, credit = positive + No.  Sales: party Dr, everything else Cr.
  const amt = n => r2(n).toFixed(2);
  const udf = (n, v) => (v ? '<UDF:' + n.toUpperCase() + '.LIST DESC="`' + n + '`" ISLIST="YES" TYPE="String"><UDF:' + n.toUpperCase() + ' DESC="`' + n + '`">' + esc(v) + '</UDF:' + n.toUpperCase() + '></UDF:' + n.toUpperCase() + '.LIST>' : '');
  /** Problems that make a voucher impossible to post. Checked again on the PC, whatever the dashboard said. */
  function voucherProblems(v) {
    const p = [];
    if (!v || typeof v !== 'object') return ['No voucher.'];
    if (v.register !== 'sales' && v.register !== 'outward') p.push('Only sales invoices and stock outward are allowed.');
    if (!DOC_RE.test(String(v.docNo || ''))) p.push('Bad PACT document number.');
    if (!/^\d{4}-\d\d-\d\d$/.test(String(v.date || ''))) p.push('Bad date.');
    for (const k of ['party', 'voucherType', 'approvedBy']) if (!v[k]) p.push('Missing ' + k + '.');
    if (v.entry !== 'inventory' && v.entry !== 'accounting') p.push('Entry type is not decided.');
    const lines = v.lines || [], leds = v.ledgers || [];
    if (!lines.length) p.push('No lines.');
    for (const l of lines) if (!l.ledger || !(l.amount > 0 || (l.free === true && l.amount === 0)) || (v.entry === 'inventory' && (!l.item || !(l.qty > 0) || !l.unit))) { p.push('A line is not complete.'); break; }
    const cr = r2(lines.reduce((s, l) => s + (+l.amount || 0), 0) + leds.reduce((s, l) => s + (+l.amount || 0), 0));
    const free = v.optional === true && !v.manual && v.total === 0 && !leds.length && lines.every(l => l.free === true);   // PACT has no price at all: quantities only, as Optional
    if (!(v.total > 0 || free) || Math.abs(cr - v.total) > 0.005) p.push('Debit and credit do not match (' + amt(v.total) + ' / ' + amt(cr) + ').');
    return p;
  }
  function voucherXml(v, opt) {
    opt = opt || {};
    const d = v.date.replace(/-/g, ''), x = [], inv = v.entry === 'inventory', view = inv ? 'Invoice Voucher View' : 'Accounting Voucher View';
    x.push('<VOUCHER VCHTYPE="' + esc(v.voucherType) + '" ACTION="Create" OBJVIEW="' + view + '"><DATE>' + d + '</DATE><EFFECTIVEDATE>' + d + '</EFFECTIVEDATE>');
    x.push('<VOUCHERTYPENAME>' + esc(v.voucherType) + '</VOUCHERTYPENAME>' + (v.number ? '<VOUCHERNUMBER>' + esc(v.number) + '</VOUCHERNUMBER>' : '') + '<REFERENCE>' + esc(v.docNo) + '</REFERENCE>');
    x.push('<PARTYLEDGERNAME>' + esc(v.party) + '</PARTYLEDGERNAME><PARTYNAME>' + esc(v.party) + '</PARTYNAME><BASICBASEPARTYNAME>' + esc(v.party) + '</BASICBASEPARTYNAME>');
    if (v.gstin) x.push('<PARTYGSTIN>' + esc(v.gstin) + '</PARTYGSTIN>');
    if (v.state) x.push('<STATENAME>' + esc(v.state) + '</STATENAME><PLACEOFSUPPLY>' + esc(v.state) + '</PLACEOFSUPPLY>');
    x.push('<NARRATION>' + esc(tagOf(v.register, v.docNo) + (v.testNote ? ' ' + v.testNote : '')) + '</NARRATION><PERSISTEDVIEW>' + view + '</PERSISTEDVIEW>');
    x.push(inv ? '<VCHENTRYMODE>Item Invoice</VCHENTRYMODE><ISINVOICE>Yes</ISINVOICE>' : '<ISINVOICE>No</ISINVOICE>');
    if (opt.optional) x.push('<ISOPTIONAL>Yes</ISOPTIONAL>');
    const L = inv ? 'LEDGERENTRIES.LIST' : 'ALLLEDGERENTRIES.LIST';
    x.push('<' + L + '><LEDGERNAME>' + esc(v.party) + '</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>' + amt(-v.total) + '</AMOUNT>' +
      (opt.bare ? '' : '<BILLALLOCATIONS.LIST><NAME>' + esc(v.docNo) + '</NAME><BILLTYPE>New Ref</BILLTYPE><AMOUNT>' + amt(-v.total) + '</AMOUNT></BILLALLOCATIONS.LIST>') + '</' + L + '>');
    if (!inv) {
      const by = new Map(); for (const l of v.lines) by.set(l.ledger, r2((by.get(l.ledger) || 0) + l.amount));
      for (const [n, a] of by) x.push('<' + L + '><LEDGERNAME>' + esc(n) + '</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>' + amt(a) + '</AMOUNT></' + L + '>');
    }
    for (const l of v.ledgers || []) x.push('<' + L + '><LEDGERNAME>' + esc(l.ledger) + '</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>' + amt(l.amount) + '</AMOUNT></' + L + '>');
    if (inv) for (const l of v.lines) {
      const q = ' ' + Math.round(l.qty * 10000) / 10000 + ' ' + esc(l.unit), a = amt(l.amount);
      x.push('<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>' + esc(l.item) + '</STOCKITEMNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>' + (opt.bare ? '' : '<RATE>' + Math.round(l.amount / l.qty * 1e6) / 1e6 + '/' + esc(l.unit) + '</RATE>') +
        '<AMOUNT>' + a + '</AMOUNT><ACTUALQTY>' + q + '</ACTUALQTY><BILLEDQTY>' + q + '</BILLEDQTY>' +
        '<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>' + esc(l.ledger) + '</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>' + a + '</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>');
    }
    x.push(udf('PACTDocNo', v.docNo) + udf('PACTKind', KIND[v.register]) + udf('PACTApprBy', v.approvedBy) + '</VOUCHER>');
    return x.join('');
  }
  const envelope = (inner, company) => '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>' +
    '<STATICVARIABLES><SVCURRENTCOMPANY>' + esc(company) + '</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">' + inner + '</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>';
  function importReply(xml) {
    const g = t => +(new RegExp('<' + t + '>\\s*(\\d+)').exec(xml || '') || [])[1] || 0;
    return { created: g('CREATED'), errors: g('ERRORS') + g('EXCEPTIONS'), understood: /<CREATED>/.test(xml || ''),
      raw: String(xml || '').replace(/\s+/g, ' ').slice(0, 600), lines: [...String(xml || '').matchAll(/<LINEERROR>([^<]*)<\/LINEERROR>/g)].map(m => unesc(m[1]).trim()) };
  }

  /** Does the voucher in Tally say the same as the invoice? '' = yes. */
  function differs(f, v) {
    const d = [];
    if (norm(f.party) !== norm(v.party)) d.push('party ' + f.party);
    if (f.date !== v.date) d.push('date ' + f.date);
    if (Math.abs(f.amount - v.total) > 0.005) d.push('amount ' + amt(f.amount));
    if (norm(f.type) !== norm(v.voucherType)) d.push('voucher type ' + f.type);
    if (v.entry === 'inventory' && f.items) {                       // every item with its quantity and value, not only the total
      const sum = (l, n, q) => { const m = {}; for (const x of l) { const k = norm(x[n]) + ' | ' + norm(x.unit); m[k] = m[k] || [0, 0]; m[k][0] += +x[q]; m[k][1] += +x.amount; } return m; };
      const a = sum(f.items, 'item', 'qty'), b = sum(v.lines, 'item', 'qty');
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!a[k] || !b[k] || Math.abs(a[k][0] - b[k][0]) > 0.0005 || Math.abs(a[k][1] - b[k][1]) > 0.005) d.push('item ' + k.split(' | ')[0]);
    }
    if (v.entry === 'inventory' && f.ledgers && f.ledgers.length) {   // GST, round-off: every ledger with its amount
      const a = {}, b = {}; for (const x of f.ledgers) a[norm(x.ledger)] = (a[norm(x.ledger)] || 0) + x.amount; for (const x of v.ledgers || []) b[norm(x.ledger)] = (b[norm(x.ledger)] || 0) + x.amount;
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (Math.abs((a[k] || 0) - (b[k] || 0)) > 0.005) d.push('ledger ' + k + ' ' + amt(a[k] || 0));
    }
    return d.join(', ');
  }
  /** Look only. -> {outcome: verified | failed (= not in Tally) | review, ...} */
  async function reconcile(send, company, v) {
    const f = await findDoc(send, company, v.register, v.docNo);
    if (f.marked.length > 1) return { outcome: 'review', message: f.marked.length + ' vouchers in Tally carry ' + v.docNo + '. Remove the extra one by hand after checking.', count: f.marked.length };
    if (f.marked.length === 1) {
      const d = differs(f.marked[0], v);
      return d ? { outcome: 'review', message: 'Tally has ' + v.docNo + ' but it is different: ' + d + '.', voucher: f.marked[0], count: 1 } : { outcome: 'verified', message: 'Found in Tally and matching.', voucher: f.marked[0], count: 1 };
    }
    if (f.sameNumber.length) return { outcome: 'review', message: 'Tally already has a voucher with number ' + v.docNo + ' that is not marked as from PACT.', voucher: f.sameNumber[0], count: 0 };
    if (f.cancelled.length) return { outcome: 'review', message: v.docNo + ' was posted before and then cancelled in Tally. A person must decide.', voucher: f.cancelled[0], count: 0 };
    return { outcome: 'failed', message: 'Not in Tally.', count: 0, absent: true };
  }

  /** The PC's own rules for writing. '' = allowed. They hold even if the dashboard is wrong. */
  /** The companies of Demo Tally: any with the word TEST, and the demo copy "Allsure PACT Import". Posting in test mode reaches only these. */
  /** "Edit & Approve" of the dashboard: only this company, and only as an Optional voucher. */
  const MANUAL_COMPANY = 'PACT Test Company';
  const isDemo = n => /\btest\b/i.test(n || '') || n === 'Allsure PACT Import';
  function writeBlock(cfg, companyGuid, docNo) {
    if (cfg.writeMode !== 'test' && cfg.writeMode !== 'live') return 'Posting is switched off on this PC (writeMode in config.json).';
    const testCo = /\btest\b/i.test(cfg.companyName || '');
    if (cfg.writeMode === 'test' && !isDemo(cfg.companyName)) return 'In test mode, posting is allowed only into a demo company (the word TEST in its name, or Allsure PACT Import).';
    if (!testCo && /^((FSIV|SOT)-TEST|MOCK-)/.test(docNo || '')) return 'A made-up test invoice can only go into a TEST company.';
    if (!cfg.companyGuid || cfg.companyGuid !== companyGuid) return 'This job is for another company.';
    return '';
  }
  /**
   * One voucher: check company -> look for it -> send once -> read it back. Never sends twice.
   * hooks.before() runs just before the send (the connector writes its journal there); hooks.otherImporter() -> true blocks.
   */
  async function importOne(send, cfg, params, hooks) {
    hooks = hooks || {};
    const v = params.voucher, stop = (m, extra) => Object.assign({ outcome: 'failed', message: m, sent: false }, extra || {});
    const no = writeBlock(cfg, params.companyGuid, v && v.docNo); if (no) return stop(no);
    if ((v.testNote || (v.lines || []).some(l => l.free)) && !isDemo(cfg.companyName)) return stop('This entry was prepared for a test. It can only go into a demo company.');
    if ((v.manual || v.optional) && (cfg.companyName !== MANUAL_COMPANY || v.optional !== true)) return stop('This voucher can only go into ' + MANUAL_COMPANY + ', as an Optional voucher.');
    const bad = voucherProblems(v); if (bad.length) return stop(bad.join(' '));
    if (hooks.otherImporter && await hooks.otherImporter()) return stop('The old PACT Import app is running on this PC (port 5070). Close it first, so that only one program can post.');
    const c = await check(send, { name: cfg.companyName, guid: cfg.companyGuid, port: cfg.tallyPort });
    if (!c.ok) return stop(c.message);
    if (c.company.booksFrom && v.date < c.company.booksFrom) return stop('The invoice date is before the books of this company begin.');
    const pre = await reconcile(send, cfg.companyName, v);
    if (!pre.absent) return Object.assign(pre, { sent: false, already: true });
    if (v.optional && v.entry === 'inventory' && v.lines.some(l => l.free)) {   // Tally drops lines without a value, without saying so, unless the voucher type allows them
      const t = blocks(await send(collection('PTVz', 'VoucherType', 'Name, UseZeroEntries', '', cfg.companyName)), 'VOUCHERTYPE').find(b => nameOf(b) === v.voucherType);
      if (!t || !/^yes$/i.test(tg(t, 'USEZEROENTRIES'))) return stop('Tally does not keep product lines of 0, because "Allow zero-valued transactions" is off in the voucher type "' + v.voucherType + '". Nothing was sent.');
    }
    const items = await ensureItems(send, cfg.companyName, v, c.company.booksFrom); if (items.stop) return stop(items.stop, { madeItems: items.made || (items.reread ? 1 : 0) });
    if (hooks.before) await hooks.before();
    let reply = null, lost = '';
    try { reply = importReply(await send(envelope(voucherXml(v, { optional: !!cfg.postAsOptional || v.optional === true }), cfg.companyName))); }
    catch (e) { lost = String((e && e.message) || e); }
    // whatever Tally answered, only what can be read back counts
    let post, tried = '';
    try { post = await reconcile(send, cfg.companyName, v); }
    catch (e) { return { outcome: 'unknown', message: 'The voucher was sent but Tally could not be read afterwards (' + String((e && e.message) || e) + '). Check Tally before trying again.', sent: true }; }
    // PACT has no price at all: Tally may refuse the first form. Only when it answered "not created" AND the voucher is not there, the leaner form is tried once.
    if (post.absent && v.optional && v.total === 0 && reply && reply.understood && !reply.created) {
      tried = reply.raw; lost = ''; reply = null;
      try { reply = importReply(await send(envelope(voucherXml(v, { optional: true, bare: true }), cfg.companyName))); } catch (e) { lost = String((e && e.message) || e); }
      try { post = await reconcile(send, cfg.companyName, v); } catch (e) { return { outcome: 'unknown', message: 'The voucher was sent but Tally could not be read afterwards (' + String((e && e.message) || e) + '). Check Tally before trying again.', sent: true }; }
    }
    if (!post.absent && v.optional && post.outcome === 'verified' && !post.voucher.optional) Object.assign(post, { outcome: 'review', message: 'Tally has ' + v.docNo + ', but not as an Optional voucher.' });
    if (!post.absent) return Object.assign(post, { sent: true, replyLost: !!lost, madeItems: items.made });
    if (reply && reply.understood && !reply.created) return { outcome: 'failed', message: 'Tally refused it: ' + (reply.lines.join(' | ') || (v.total === 0 ? 'it does not save a voucher in which every amount is 0' : 'no reason given')), sent: true, madeItems: items.made, answer: reply.raw, firstAnswer: tried || undefined };
    return { outcome: 'unknown', message: 'Tally gave no clear answer' + (lost ? ' (' + lost + ')' : '') + ' and the voucher is not there yet. Check again before trying again.', sent: true };
  }
  return { r2, norm, esc, tagOf, DOC_RE, collection, check, masters, pactItems, ensureItems, ledgers, vouchers, imports, books, isDemo, findDoc, reference, voucherProblems, voucherXml, envelope, importReply, differs, reconcile, writeBlock, importOne };
});
