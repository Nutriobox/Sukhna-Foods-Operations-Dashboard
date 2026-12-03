-- ============================================================================
-- wip_challan_entries : Challan WIP entries made on the dashboard WIP page.
--
-- One row per challan (each lot entered as it is ready). Append-only: the page
-- adds rows through /api/wip-entries (service key) and reads them back so every
-- computer sees the same challans. Punched WIP (when not in PACT) = sum of qty
-- per (production_date, job_key, batch).
--
-- Owner decision 2026-12-03: anyone who can open the WIP page may add entries
-- (no login). The route only INSERTS validated rows; there is no edit/delete
-- path. Nothing here writes to PACT.
-- ============================================================================

create table if not exists public.wip_challan_entries (
  id              bigserial   primary key,
  production_date date        not null,
  job_key         text        not null,          -- PACT job code (or job name if no code)
  job_name        text,
  batch           smallint    not null,
  qty             numeric     not null,
  client_at       timestamptz,                   -- time on the computer that entered it
  created_at      timestamptz not null default now(),
  constraint wip_challan_entries_batch_ck check (batch between 1 and 50),
  constraint wip_challan_entries_qty_ck   check (qty > 0 and qty < 100000000),
  constraint wip_challan_entries_key_ck   check (length(job_key) between 1 and 300)
);

create index if not exists wip_challan_entries_date_idx
  on public.wip_challan_entries (production_date, job_key, batch, created_at);

-- RLS on with NO policies: only the service role (the API route) can read/write.
alter table public.wip_challan_entries enable row level security;

select count(*) as rows from public.wip_challan_entries;
