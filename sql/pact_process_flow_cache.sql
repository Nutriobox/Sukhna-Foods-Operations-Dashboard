-- ============================================================================
-- pact_process_flow_cache  —  read-only cache of the PACT "Process Flow Report"
-- (BI > List of Report > Process Flow Report, last 6 days) for the WIP page.
--
-- One row per (Job, Batch Allocation, Production Date). `issued` = the batch's
-- stage-1 input was issued from stores (any material line has an Issue No).
-- Filled ONLY by pact-worker/process_flow_sync.py with the SERVICE key; the
-- dashboard reads it via /api/wip-jobs and never writes to it.
--
-- NOT APPLIED AUTOMATICALLY. Review, then run in the Supabase SQL editor.
-- ============================================================================

create table if not exists public.pact_process_flow_cache (
  job_name        text not null,             -- PACT JOB, e.g. "ALFREDO SAUCE (20 PKT/BUNCH) 29-11-2026 1-batch"
  batch           text not null,             -- "Batch 1", "Batch 2", ...
  production_date date not null,
  issued          boolean not null default false,  -- Issue To Production (Yes/No)
  lines           integer,                   -- material lines seen for this batch
  synced_at       timestamptz not null default now(),
  primary key (job_name, batch, production_date)
);

create index if not exists pact_process_flow_cache_date_idx
  on public.pact_process_flow_cache (production_date desc);

alter table public.pact_process_flow_cache enable row level security;

drop policy if exists pact_process_flow_cache_read on public.pact_process_flow_cache;
create policy pact_process_flow_cache_read
  on public.pact_process_flow_cache for select
  to authenticated
  using (true);
