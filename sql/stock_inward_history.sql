-- Historical Stock Inward lines from PACT's "List Of Stock Inward Reports Detailed" (Excel export).
-- Run once in Supabase > SQL Editor, then load it with:
--   node scripts/import-stock-history.js "<file.xlsx>" --supabase     (needs SUPABASE_SERVICE_KEY)
-- Holds supplier prices: RLS is on with no policies, so only the server (service key) can read it.
create table if not exists public.stock_inward_history (
  doc_no text not null, line_no integer not null, doc_date date,
  vendor text, vendor_key text, vendor_gstin text,
  bill_no text, bill_key text, bill_date date,
  product_code text not null, product_name text, warehouse text, hsn text,
  unit_level text, unit text, qty numeric, rejected_qty numeric, base_qty numeric, rate numeric,
  batch_no text, mfg_date date, exp_date date,
  value numeric, taxable numeric, tax_pct numeric, sgst_amt numeric, cgst_amt numeric, igst_amt numeric,
  primary key (doc_no, line_no)
);
create index if not exists stock_inward_history_bill on public.stock_inward_history (vendor_key, bill_key);
alter table public.stock_inward_history enable row level security;
revoke all on public.stock_inward_history from anon, authenticated;

-- One row per vendor + product + HSN: what the bill matcher reads. rate is per base unit (L1).
create or replace view public.stock_inward_products with (security_invoker = on) as
select vendor_key, product_code, max(product_name) as name, hsn, count(*) as n, max(doc_date) as last_date,
       min(case when rate > 0 then rate end) as rate_min, max(rate) as rate_max, max(tax_pct) as gst
from public.stock_inward_history group by vendor_key, product_code, hsn;
revoke all on public.stock_inward_products from anon, authenticated;
