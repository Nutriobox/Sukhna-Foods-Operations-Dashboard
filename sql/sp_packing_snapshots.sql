-- ============================================================================
-- sp_packing_snapshots : Secondary Packing's OWN data (owner 2026-12-14: "fetch from Supabase the
-- same way as PMR; new, separate tables"). Run once in the Supabase SQL editor. Safe to re-run.
-- Adds one table; changes no existing table, column or policy. Nothing here touches PACT.
--
-- Same idea as costing_snapshots for the PMR page: one row = one read of PACT's data for one
-- production date. `data` holds that date's carton jobs, one object per job + batch:
--   { job_code, job_name, batch, batch_no, issued, product_code, product_name, unit,
--     ideal, ideal_source, punched, pending, ssp: [{ doc, date, qty }] }
-- Written by /api/sp-sync (and by /api/sp-jobs when PACT's saved report changed), read by
-- /api/sp-jobs, which serves the newest row with status 'ok' per date. Only the newest 3 rows per
-- date are kept. status: 'ok' | 'failed' (error says why). source: which report copy it was built from.
-- RLS on, no policies -> only the service key (API routes) can use it.
--
-- To undo:  drop table if exists public.sp_packing_snapshots;
-- ============================================================================
create table if not exists public.sp_packing_snapshots (
  id              bigint generated always as identity primary key,
  production_date date        not null,
  synced_at       timestamptz not null default now(),
  status          text        not null default 'ok',
  row_count       integer     not null default 0,
  source          text        not null default '',
  error           text        not null default '',
  data            jsonb       not null default '[]'::jsonb,
  constraint sp_packing_snapshots_status_ck check (status in ('ok', 'failed'))
);
create index if not exists sp_packing_snapshots_date_time_idx
  on public.sp_packing_snapshots (production_date, synced_at desc);
alter table public.sp_packing_snapshots enable row level security;
select count(*) as sp_snapshot_rows from public.sp_packing_snapshots;
