-- "Sukhna Purchase Invoice" library (owner 2026-12-23). Applied in Supabase on 2026-12-23.
-- Stamp check of each scan, saved once by /api/verify-stamp (was kept per browser only). Server only.
create table if not exists public.bill_stamp_checks (
  scan_url text primary key, gate_no boolean not null, store_checked boolean not null,
  store_text text, checked_at timestamptz not null default now()
);
alter table public.bill_stamp_checks enable row level security;
revoke all on public.bill_stamp_checks from anon, authenticated;

-- One row per past PACT Stock Inward voucher, to spot a bill that is already in PACT.
create or replace view public.stock_inward_vouchers with (security_invoker = on) as
select doc_no, max(doc_date) as doc_date, max(vendor_key) as vendor_key, max(bill_no) as bill_no
from public.stock_inward_history group by doc_no;
revoke all on public.stock_inward_vouchers from anon, authenticated;
