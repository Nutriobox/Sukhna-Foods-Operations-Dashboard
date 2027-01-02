-- Outlet Stock Receiving & Scanning (owner 2 Jan 2027): its own scanned lines. Same columns as sales_order_lines; nothing that exists is changed.
create table if not exists public.outlet_scan_lines (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  product_code text not null, product_name text, hsn text, warehouse text, sales_unit_level text, unit text,
  quantity numeric not null default 1, unit_price text, sales_rate text, gst_tax_type text,
  batch_number text, mfg_date text, expiry_date text, source text, so_number text, vendor text
);
create index if not exists outlet_scan_lines_created_idx on public.outlet_scan_lines (created_at);
create unique index if not exists outlet_scan_lines_so_code_batch_uidx on public.outlet_scan_lines (coalesce(so_number, ''), product_code, coalesce(batch_number, ''));
-- Read and written by the server only (/api/outlet-scan, service key): row level security on, no policy.
alter table public.outlet_scan_lines enable row level security;
revoke all on public.outlet_scan_lines from anon, authenticated;
