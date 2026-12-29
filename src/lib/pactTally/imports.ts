/** The vouchers that the PACT import made in Tally, as AllsurePACTImport.tdl shows them. Pure: tested in tests/pact-tally.test.mjs. Looking only. */
export const KINDS = ["Purchases", "Purchase Returns", "Sales", "Sales Returns", "Outward to Outlets"];
const TAG: Record<string, string> = { purchase: "Purchases", purchases: "Purchases", purchase_return: "Purchase Returns", sales: "Sales", sales_return: "Sales Returns", outward: "Outward to Outlets" };
export type Imported = { id: string; doc: string; kind: string; date: string; type: string; number: string; reference: string; party: string; optional: boolean; items: { item: string; qty: number; unit: string; rate: string; amount: number }[]; taxable: number; cgst: number; sgst: number; igst: number; gst: number; other: { ledger: string; amount: number }[]; amount: number; approvedBy: string; approvedAt: string | null; onDashboard: boolean; narration: string; test: boolean; balanced: boolean };
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** Like the TDL register: cancelled vouchers are left out. A voucher that two readings return is listed once. */
export function toImported(list: any[], jobs: Map<string, { status: string; approved_by: string; approved_at: string }>): Imported[] {
  const by = new Map<string, Imported>();
  for (const v of list) {
    if (v.cancelled) continue;
    const doc = v.udfDoc || v.tagDoc, j = jobs.get(doc), items = v.items || [], net = r2(items.reduce((s: number, i: any) => s + i.amount, 0)), led: { ledger: string; amount: number }[] = (v.ledgers || []).filter((l: any) => !(items.length && l.amount === net && /sale|purchase/i.test(l.ledger)));
    const tax = (re: RegExp) => r2(led.filter((l) => re.test(l.ledger)).reduce((s, l) => s + l.amount, 0)), cgst = tax(/\bcgst\b/i), sgst = tax(/\b(sgst|utgst)\b/i), igst = tax(/\bigst\b/i);
    by.set(v.guid || v.masterId, { id: v.guid || v.masterId, doc, kind: KINDS.find((k) => k.toLowerCase() === String(v.udfKind || "").toLowerCase()) || TAG[v.tagRegister] || v.udfKind || "Not marked", date: v.date, type: v.type, number: v.number, reference: v.reference || "", party: v.party, optional: !!v.optional, items,
      taxable: net, cgst, sgst, igst, gst: r2(cgst + sgst + igst), other: led.filter((l) => !/\b(cgst|sgst|utgst|igst)\b/i.test(l.ledger)), amount: v.amount, approvedBy: v.approvedBy || j?.approved_by || "", approvedAt: j?.approved_at || null, onDashboard: j?.status === "verified", narration: v.narration || "", test: /TEST|MOCK/i.test(doc), balanced: Math.abs(net + led.reduce((s, l) => s + l.amount, 0) - v.amount) < 0.011 });
  }
  return [...by.values()].sort((a, b) => (b.date + b.doc).localeCompare(a.date + a.doc, undefined, { numeric: true }));
}
