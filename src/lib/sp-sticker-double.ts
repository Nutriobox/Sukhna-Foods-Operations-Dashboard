/**
 * Secondary Packing: two identical stickers per carton (owner 2026-12-28: one on each side of the carton).
 * The challan and the PACT voucher keep the carton quantity; only the first sticker print of a posted Secondary
 * challan is doubled, here in the dashboard, when the screen asks for its print job. PACT, the robot and the
 * screen app are not changed. A reprint (ref SSP-<no>) prints exactly the number asked on the page.
 * No imports: the tests load this file as it is.
 */
export type DoubleJob = { ref?: string | null; size?: string | null; kind?: string | null };

/** Pure, tested. Is the switch on? On unless SP_STICKER_DOUBLE says off / 0 / no / false. */
export function doubleOn(v: string | undefined | null): boolean {
  return !/^(off|0|no|false)$/i.test(String(v ?? "").trim());
}

/** Pure, tested. Only the first print of a real Secondary challan (DASH-SP-<id>), big sticker. Never FG, WIP,
 *  slips, reprints (SSP-…) or the robot's test runs (DASH-SP-99… with 14 digits). */
export function isSpFirstPrint(j: DoubleJob): boolean {
  const ref = String(j.ref || "");
  return /^DASH-SP-\d{1,9}$/.test(ref) && String(j.size || "") === "big";
}

const ONE = "PRINT 1,1\r\n", TWO = "PRINT 1,2\r\n";

/** Pure, tested. A TSC sticker job where each sticker ends with "PRINT 1,1": every such line becomes "PRINT 1,2"
 *  (the printer then prints each sticker twice, one after the other). Returns null when the job is not understood
 *  (no such line, or a PRINT line of another shape): the caller then sends the job as PACT made it. */
export function doubleLabels(data: Uint8Array): { out: Uint8Array; labels: number } | null {
  const enc = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
  const one = enc(ONE), two = enc(TWO), word = enc("PRINT ");
  const at = (i: number, pat: number[]) => { for (let k = 0; k < pat.length; k++) if (data[i + k] !== pat[k]) return false; return true; };
  const hits: number[] = [];
  for (let i = 0; i + word.length <= data.length; i++) {
    if (i > 0 && data[i - 1] !== 10) continue;          // a command starts a line
    if (!at(i, word)) continue;
    if (!at(i, one)) return null;                        // another PRINT shape: not touched
    hits.push(i);
    i += one.length - 1;
  }
  if (!hits.length) return null;
  const out = data.slice();
  for (const i of hits) out.set(two, i);
  return { out, labels: hits.length };
}

/** Pure, tested. Where the doubled copy of a job file is kept. */
export function doubledPath(path: string): string {
  return String(path).replace(/\.prn$/i, "") + ".x2.prn";
}
