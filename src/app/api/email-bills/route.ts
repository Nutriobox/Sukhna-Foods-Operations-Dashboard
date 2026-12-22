import { createClient } from "@supabase/supabase-js";
import { POST as extractBill } from "@/app/api/extract-bill/route";
import { SERVICE_KEY, SUPABASE_URL, json } from "@/lib/wip-entries";
import { pdfPageImage } from "@/lib/scanSections";
import { looksLikeBill, toBill } from "@/lib/emailBill";
import { matchSupplier } from "@/lib/suppliers";
import { keyOf } from "@/lib/historyMatch";
import { billToRow } from "@/lib/data";
import type { Bill } from "@/lib/types";

/**
 * Bills emailed by the scanner, sent here by the Gmail script (gmail/bill-mailer.gs). Header x-ingest-secret.
 *   { action: "upload", message, file }        -> { uploadUrl }: where to PUT the PDF
 *   { action: "read", message, file, page }    -> reads that page and saves it as a bill in the inbox
 *        { ok, pages, result: "saved" | "exists" | "not_a_bill", id? }
 * message = Gmail message id, file = attachment number. Asking again for a page already saved changes nothing.
 * Nothing is posted to PACT from here.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

const SECRET = process.env.INGEST_SECRET || "";
const KEY = SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

export async function POST(req: Request) {
  // A missing or sample secret would leave the address open to anyone.
  if (SECRET.length < 20 || /change|your|secret|example/i.test(SECRET)) return json({ ok: false, error: "Set INGEST_SECRET to a long random value on the server." }, 503);
  if (req.headers.get("x-ingest-secret") !== SECRET) return json({ ok: false, error: "unauthorized" }, 401);
  if (!SUPABASE_URL || !KEY) return json({ ok: false, error: "Supabase is not set up on the server." }, 503);

  const body = await req.json().catch(() => null);
  const file = Number(body?.file), page = Number(body?.page) || 1;
  if (!/^[A-Za-z0-9]{8,40}$/.test(body?.message || "") || !Number.isInteger(file) || file < 0 || file > 50) return json({ ok: false, error: "bad request" }, 400);

  const db = createClient(SUPABASE_URL, KEY, { auth: { persistSession: false } });
  const path = `bills/email_${body.message}_${file}.pdf`;

  if (body.action === "upload") {
    const { data, error } = await db.storage.from("scans").createSignedUploadUrl(path, { upsert: true });
    return error ? json({ ok: false, error: "upload: " + error.message }, 502) : json({ ok: true, uploadUrl: data.signedUrl });
  }
  if (body.action !== "read") return json({ ok: false, error: "bad request" }, 400);

  const fileUrl = db.storage.from("scans").getPublicUrl(path).data.publicUrl;
  const scanUrl = `${fileUrl}#page=${page}`;
  const { data: rows, error: readError } = await db.from("bills").select("id,vendor,vendor_gst,invoice,voided,scan_url").order("id", { ascending: false });
  if (readError) return json({ ok: false, error: "bills: " + readError.message }, 502);
  const saved = rows.find((r) => r.scan_url === scanUrl);

  if (saved) { // count the pages without reading the bill again
    try {
      const { pages } = await pdfPageImage(Buffer.from(await (await fetch(fileUrl)).arrayBuffer()).toString("base64"), page);
      return json({ ok: true, pages, result: "exists", id: saved.id });
    } catch { return json({ ok: false, error: "The PDF could not be opened." }); }
  }
  const res = await extractBill(new Request(req.url, { method: "POST", body: JSON.stringify({ fileUrl, page }) }));
  const x = await res.json();
  const pages = x.pages || 1;
  if (!x.ok) return json({ ok: false, pages, error: x.detail || x.reason });
  if (page > pages || !looksLikeBill(x.bill)) return json({ ok: true, pages, result: "not_a_bill" });

  const vendorKey = (gst: string, name: string) => keyOf(matchSupplier(gst || "", name || "").supplier?.name || name);
  const mine = vendorKey(x.bill.vendorGst, x.bill.vendor);
  const duplicates = [
    ...(x.history?.posted || []).slice(0, 3).map((p: { docNo: string }) => `already in PACT as ${p.docNo}`),
    ...rows.filter((r) => !r.voided && x.bill.invoice && keyOf(r.invoice) === keyOf(x.bill.invoice) && vendorKey(r.vendor_gst, r.vendor) === mine)
      .slice(0, 3).map((r) => `same invoice as bill ${r.id} in this inbox`),
  ];
  const bill = toBill(x.bill, x.history, x.warnings || [], duplicates, scanUrl);

  // insert, never upsert: a number taken meanwhile by someone at the form is an error here, and the next one is used.
  let id = (rows[0]?.id || 0) + 1;
  for (let i = 0; i < 10; i++, id++) {
    const { error } = await db.from("bills").insert(billToRow({ ...bill, id } as Bill));
    if (!error) return json({ ok: true, pages, result: "saved", id, duplicate: duplicates.length > 0 });
    if (error.code !== "23505") return json({ ok: false, pages, error: "save: " + error.message }, 502);
  }
  return json({ ok: false, pages, error: "save: no free bill number" }, 502);
}
