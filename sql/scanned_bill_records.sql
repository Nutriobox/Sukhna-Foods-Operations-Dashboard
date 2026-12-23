-- Scanned bills checked by hand against the paper and against PACT: the reference to compare bill reading with.
-- NOT the bill inbox (public.bills): nothing here is waiting to be posted to PACT.
-- Holds supplier prices: RLS is on with no policies, so only the server (service key) can read it.
create table if not exists public.scanned_bill_records (
  id bigint generated always as identity primary key,
  source_file text not null,
  pages integer[] not null,              -- pages of the PDF showing this bill
  scan_path text,                        -- file in the "scans" bucket
  doc_type text not null,                -- tax_invoice | delivery_order
  vendor text, vendor_gstin text,
  invoice text not null, invoice_date date not null,
  buyer text, buyer_gstin text,
  taxable numeric, gst_total numeric, grand_total numeric not null,
  items jsonb not null,                  -- [{ name, hsn, qty, uom, price, net, taxRate, pactCode, pactProduct }]
  gate_stamp boolean not null, store_checked_stamp boolean not null,
  pact_doc_no text,                      -- the PACT voucher that already holds this bill
  note text,
  created_at timestamptz not null default now(),
  unique (source_file, pages)
);
alter table public.scanned_bill_records enable row level security;
revoke all on public.scanned_bill_records from anon, authenticated;
