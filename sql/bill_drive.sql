-- Purchase bills copied as PDFs into the Google Drive folder "Sukhna Purchase" (drive/README.md). Server only.
create table if not exists public.bill_drive_files (
  bill_id bigint primary key, file_id text not null, name text not null, folder text not null, saved_at timestamptz not null default now()
);
-- The one Google script that may read the bills: its client id is remembered at its first call.
create table if not exists public.bill_drive_client (email text primary key, aud text not null, first_seen timestamptz not null default now());
alter table public.bill_drive_files enable row level security;
alter table public.bill_drive_client enable row level security;
revoke all on public.bill_drive_files, public.bill_drive_client from anon, authenticated;
