-- Stock Inward validation switches (src/lib/siChecks.ts). A missing row means the check is on. Server only.
create table if not exists public.si_check_settings (
  key text primary key, enabled boolean not null default true, updated_at timestamptz not null default now()
);
alter table public.si_check_settings enable row level security;
revoke all on public.si_check_settings from anon, authenticated;
