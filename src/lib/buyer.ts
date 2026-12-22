/** Our own name as bills print it: "Allsure", "All Sure", "ALL-SURE". */
export const isOurName = (name: string) => /\ball[\s-]*sure\b/i.test(name || "");

// Characters that look alike on a scan.
const fold = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/[IL]/g, "1").replace(/[OQD]/g, "0").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2").replace(/G/g, "6");
/** True when a GSTIN read from a scan is ours with only look-alike characters mixed up ("...A1Z1" for "...A1ZL"). */
export const isMisreadOf = (read: string, ours: string) => read !== ours && fold(read) === fold(ours);

/** The same GSTIN but for one or two characters. */
export const gstinsClose = (a: string, b: string) => a.length === 15 && b.length === 15 && Array.from(a).filter((c, i) => c !== b[i]).length <= 2;

/** "2026-12-09" and "2026-09-12". */
export const isDaySwap = (a: string, b: string) => !!a && a !== b && a === String(b).replace(/^(\d{4})-(\d\d)-(\d\d)$/, "$1-$3-$2");

/** A GSTIN's last character is a check digit, so most misreads can be detected. */
export function gstinValid(g: string): boolean {
  const s = String(g || "").toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(s)) return false;
  const A = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = A.indexOf(s[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return A[(36 - (sum % 36)) % 36] === s[14];
}

/** The vendor's GSTIN to keep: a valid one printed on the bill (firms have one per state), else the one PACT has. */
export const vendorGstin = (printed: string, inPact: string) => (gstinValid(printed) ? printed : inPact || printed);
