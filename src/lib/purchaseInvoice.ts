/**
 * Status of a bill in the "Sukhna Purchase Invoice" library (owner 2026-12-23: "if the bill is ok it shows OK and if
 * not then Review or Pending"). Pure functions only; loading is in api/purchase-invoices.
 * Test: node --test tests/purchase-invoice.test.mjs
 */
export type LibStatus = "ok" | "review" | "pending" | "pact" | "void";
export type StampResult = { gateNo: boolean; storeChecked: boolean };
export type StatusInput = {
  voided: boolean;
  uploaded: boolean;                             // every line is in PACT
  pactDocs: string[];                            // vouchers it was posted in from this dashboard
  failed: { label: string; detail: string }[];   // checks 1-3 (validate.ts) that failed
  hasScan: boolean;
  stamp: StampResult | null;                     // null = not checked yet
  sameBills: { id: number; inPact: boolean }[];  // other bills here with the same vendor and invoice number
  alreadyInPact: string[];                       // PACT vouchers of the same vendor and invoice number
  posting: boolean;                              // waiting for, or being posted by, the PACT robot
};

export function libraryStatus(b: StatusInput): { status: LibStatus; reasons: string[] } {
  if (b.uploaded) return { status: "pact", reasons: b.pactDocs.length ? [`Posted in PACT as ${b.pactDocs.join(", ")}`] : ["Posted in PACT"] };
  if (b.voided) return { status: "void", reasons: ["Voided on the dashboard"] };
  if (b.posting) return { status: "pending", reasons: ["Being posted in PACT"] };
  const why = b.failed.map((f) => `${f.label}: ${f.detail}`);
  if (b.alreadyInPact.length) why.push(`Already in PACT as ${b.alreadyInPact.slice(0, 3).join(", ")}: posting it again would double the stock`);
  const posted = b.sameBills.filter((x) => x.inPact), open = b.sameBills.filter((x) => !x.inPact);
  if (posted.length && !b.alreadyInPact.length) why.push(`Same invoice was already posted from bill #${posted.map((x) => x.id).join(", #")}`);
  if (open.length) why.push(`Same invoice is also bill #${open.map((x) => x.id).join(", #")}: keep one and void the rest`);
  if (!b.hasScan) why.push("No scan attached, so the stamps cannot be checked");
  if (b.stamp && !b.stamp.gateNo) why.push("Gate No. stamp not found on the scan");
  if (b.stamp && !b.stamp.storeChecked) why.push("Store Checked stamp not found on the scan");
  if (why.length) return { status: "review", reasons: why };
  if (!b.stamp) return { status: "pending", reasons: ["Stamp check not done yet"] };
  return { status: "ok", reasons: ["All 5 checks passed"] };
}

const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "04-Jun-2026" -> "2026-06-04"; "" when unclear. */
export function isoDate(s: string): string {
  const m = /^(\d{1,2})-([A-Za-z]{3})[a-z]*-(\d{4})$/.exec(String(s || "").trim());
  const mo = m ? MON.indexOf(m[2].toLowerCase()) : -1;
  return m && mo >= 0 ? `${m[3]}-${String(mo + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}` : "";
}

/** A PACT voucher date that can belong to an invoice of this date: a loosely matched number is only trusted near it. */
export function nearInvoice(invoice: string, voucher: string): boolean {
  const d = (Date.parse(voucher) - Date.parse(invoice)) / 864e5;
  return Number.isFinite(d) && d >= -7 && d <= 45;
}
