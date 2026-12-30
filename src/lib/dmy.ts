/** DD/MM/YYYY on the screen, yyyy-mm-dd in the data. Test: tests/dmy.test.mjs */
export const toDmy = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? iso.split("-").reverse().join("/") : "");
/** "4/6/26", "04-06-2026", "04062026" -> "2026-06-04". "" when it is no date (31/02, month 13). Always day first. */
export function fromDmy(text: string): string {
  const m = /^\s*(\d{1,2})[/.\- ]+(\d{1,2})[/.\- ]+(\d{4}|\d{2})\s*$/.exec(text) || /^\s*(\d{2})(\d{2})(\d{4}|\d{2})\s*$/.exec(text);
  if (!m) return "";
  const y = m[3].length === 4 ? +m[3] : 2000 + +m[3], mo = +m[2], d = +m[1];
  if (y < 2015 || y > 2060 || mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return "";
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
/** Puts the slashes in while digits are typed; deleting and "4/6/26" stay as typed. */
export function typing(now: string, before: string): string {
  const t = now.replace(/[^\d/]/g, m => (/[.\- ]/.test(m) ? "/" : "")).slice(0, 10);
  return t.length > before.length && (/^\d{2}$/.test(t) || /^\d{1,2}\/\d{2}$/.test(t)) ? t + "/" : t;
}
