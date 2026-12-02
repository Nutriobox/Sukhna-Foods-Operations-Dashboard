-- ============================================================================
-- pact_jobs_cache  —  read-only cache of the PACT "Jobs" list for the WIP page.
--
-- Filled ONLY by the read-only sync on the PACT box (pact-worker/jobs_sync.py),
-- which uses the Supabase SERVICE key. The dashboard reads it through an
-- auth-gated API route and never writes to it.
--
-- NOT APPLIED AUTOMATICALLY. Review, then run in the Supabase SQL editor.
-- Nothing in the app creates or alters these tables.
-- ============================================================================

-- The cached job rows. One row per PACT job (child), with its parent
-- Production Order code so the WIP list can group by date like the Jobs screen.
create table if not exists public.pact_jobs_cache (
  job_code        text primary key,         -- PACT job code (e.g. the A00xxxx child row)
  order_code      text,                      -- parent Production Order / date-folder code (optional)
  name            text,                      -- job name as shown in PACT
  production_date date,                      -- the job's production date
  synced_at       timestamptz not null default now()
);

create index if not exists pact_jobs_cache_date_idx
  on public.pact_jobs_cache (production_date desc);

-- Audit log: one row per sync attempt, incl. skips. Lets the page show an
-- honest "last synced at" and lets you see when a run was skipped (lock busy).
create table if not exists public.pact_jobs_sync_runs (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  status      text not null,                 -- 'ok' | 'skipped_lock' | 'error'
  row_count   integer,
  note        text
);

create index if not exists pact_jobs_sync_runs_started_idx
  on public.pact_jobs_sync_runs (started_at desc);

-- ---------------------------------------------------------------------------
-- Row-Level Security: real job data is internal-only.
--   * SELECT  -> authenticated staff only (NO anon).
--   * writes  -> service role only (the sync). The service key bypasses RLS,
--                so we add no write policy; clients can never write.
-- ---------------------------------------------------------------------------
alter table public.pact_jobs_cache     enable row level security;
alter table public.pact_jobs_sync_runs enable row level security;

-- Authenticated users may read the cache. (Tighten to a staff role/claim if you
-- add one; the dashboard API gate is the primary control either way.)
drop policy if exists pact_jobs_cache_read on public.pact_jobs_cache;
create policy pact_jobs_cache_read
  on public.pact_jobs_cache for select
  to authenticated
  using (true);

drop policy if exists pact_jobs_sync_runs_read on public.pact_jobs_sync_runs;
create policy pact_jobs_sync_runs_read
  on public.pact_jobs_sync_runs for select
  to authenticated
  using (true);

-- NO insert/update/delete policies: only the service role (the sync) can write,
-- and it bypasses RLS. Anon and authenticated clients cannot write.
