-- Online Bill Library (in the live database since 2026-12-28).
-- The index of the files in the Google Drive bills folder; server only. The originals stay in Drive.
create table if not exists public.bill_library_files (file_id text primary key, name text not null, path text not null default '', mime text not null, size bigint not null default 0, created_at timestamptz, modified_at timestamptz, walk bigint not null default 0, thumb text);
create table if not exists public.bill_library_state (id int primary key default 1 check (id=1), walk bigint not null default 0, todo jsonb, walked_at timestamptz, recent_at timestamptz, locked_until timestamptz not null default 'epoch');
alter table public.bill_library_files enable row level security;
alter table public.bill_library_state enable row level security;
revoke all on public.bill_library_files, public.bill_library_state from anon, authenticated;
grant all on public.bill_library_files, public.bill_library_state to service_role;
insert into public.bill_library_state(id) values (1) on conflict do nothing;
-- A Drive file (and page) becomes a bill only once, also when two people add it at the same moment.
create unique index if not exists bills_library_scan_once on public.bills (scan_url) where scan_url like '%/scans/bills/drive\_%';
