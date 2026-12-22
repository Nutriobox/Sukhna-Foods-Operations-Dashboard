// GST on freight, packing and other charges: bills print it inside the total tax, not beside the charge.
const RATES = [5, 12, 18, 28, 40];
/** The GST % that explains the part of the printed total the lines, charges and round-off do not. 0 when none does. */
export function chargeGstRate(charges: number, missing: number): number {
  if (!(charges > 0) || !(missing > 0.5)) return 0;
  const best = RATES.map((r) => ({ r, off: Math.abs((charges * r) / 100 - missing) })).sort((a, b) => a.off - b.off)[0];
  return best.off <= 0.6 ? best.r : 0;
}
