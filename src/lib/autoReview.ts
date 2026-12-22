/**
 * Second check for bill lines the purchase history could not settle (server only): the bill-reading AI picks the
 * PACT product from the list of products bought before. It is asked twice with the list in a different order, and
 * a product is used only when both answers are the same; anything else stays with the operator.
 */
import type { BillLine, HistoryRow } from "./historyMatch";

export type Ask = (prompt: string) => Promise<string>;

export const deepseekKey = () => process.env.DEEPSEEK_API_KEY || process.env.deepseekapikey || process.env.DEEPSEEK_KEY;

export const askDeepseek = (key: string): Ask => async (prompt) => {
  const r = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + key },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      model: process.env.DEEPSEEK_VISION_MODEL || "deepseek-flash", temperature: 0, max_tokens: 2000,
      thinking: { type: "disabled" }, response_format: { type: "json_object" }, messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return (await r.json())?.choices?.[0]?.message?.content || "";
};

const RULES =
  "You match lines of a supplier's bill to the buyer's own product list at an Indian food factory.\n" +
  "For each line give the code of the product that is the SAME article: same thing, same type or variety, same form.\n" +
  "Names differ in spelling, brand, language (dahi = curd, atta = flour) and pack size; that is fine for food and chemicals. " +
  "For boxes, containers, pouches, lids and labels the size or volume must be the same too.\n" +
  "Products marked 'this vendor' were bought from this supplier before and are more likely, but only if they are the same article.\n" +
  "If one line covers two articles that the list keeps separately (a container and its lid), give \"\". " +
  "If the article is not in the list, if two products fit equally well, or if it is a service, machine or spare part, give \"\". " +
  "A wrong code puts wrong stock in the books; \"\" only asks a person.\n" +
  'Return ONLY JSON: {"lines":[{"line":number,"article":"what the line is, in a few words","code":string}]} with one entry per line.\n';

/** The product code per line, or undefined. Never throws. */
export async function reviewLines(ask: Ask, rows: HistoryRow[], vendorKey: string, lines: BillLine[]): Promise<(string | undefined)[]> {
  if (!lines.length) return [];
  const products = new Map<string, { name: string; hsn: Set<string>; own: number }>();
  for (const r of rows) {
    const p = products.get(r.product_code) || { name: r.name, hsn: new Set<string>(), own: 0 };
    if (r.hsn) p.hsn.add(r.hsn);
    if (r.vendor_key === vendorKey) p.own += r.n;
    products.set(r.product_code, p);
  }
  const list = Array.from(products, ([code, p]) => `${code} | ${p.name}${p.hsn.size ? " | HSN " + Array.from(p.hsn).slice(0, 2).join(", ") : ""}${p.own ? " | this vendor" : ""}`);
  const own = list.filter((l) => l.endsWith("this vendor")), rest = list.filter((l) => !l.endsWith("this vendor"));
  const asked = lines.map((l, i) => JSON.stringify({ line: i + 1, name: l.name, hsn: l.hsn || "", qty: l.qty, unit: l.uom, price: l.price }));
  const read = async (order: string[]) => {
    const text = await ask(`${RULES}\nPRODUCT LIST\n${order.join("\n")}\n\nBILL LINES\n${asked.join("\n")}`);
    const out = JSON.parse((text.match(/\{[\s\S]*\}/) || ["{}"])[0]);
    const got = new Map<number, string>();
    for (const x of Array.isArray(out.lines) ? out.lines : []) got.set(Number(x?.line), String(x?.code || "").trim());
    return got;
  };
  try {
    const [a, b] = await Promise.all([read([...own, ...rest]), read([...rest].reverse().concat([...own].reverse()))]);
    return lines.map((_, i) => { const c = a.get(i + 1); return c && c === b.get(i + 1) && products.has(c) ? c : undefined; });
  } catch (e) {
    console.error("auto review:", String(e).slice(0, 160));
    return lines.map(() => undefined);
  }
}
