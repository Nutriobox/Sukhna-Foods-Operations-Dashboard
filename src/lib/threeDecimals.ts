// "30.000 kgs" is 30 kg, but is sometimes read as 30000. The line's own amount shows it: 30 x 240 = 7200.
// Only weights and volumes: pieces can really be priced per thousand (30000 pcs at 240 per 1000 = 7200).
export function lostDecimal(qty: number, uom: string, price: number | null, net: number | null): boolean {
  if (!/^(kgs?|kilo(gram)?s?|l|lt|ltrs?|lit(er|re)s?)\.?$/i.test(uom.trim())) return false;
  if (!(qty >= 1000) || !price || !net || price < 0 || net < 0) return false;
  return Math.abs((qty / 1000) * price - net) <= Math.max(1, net * 0.01);
}
