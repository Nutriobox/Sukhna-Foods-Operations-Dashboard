-- ============================================================================
-- Live PACT sync + batch locks for the WIP / FG page (owner decisions 2026-12-04).
-- Run once in the Supabase SQL editor. Safe to re-run. Nothing here touches PACT.
--
-- 1. pact_sync_requests : "Sync from PACT" button. The page (via /api/pact-sync) adds a
--    'queued' row; the EC2 worker checks every minute (run-reports-request.sh), reads the
--    three PACT reports read-only, and marks the request done / error.
-- 2. wip_batch_locks    : manual "Lock batch" on the WIP / FG page. Locks are final
--    (owner: no unlock). A batch is ALSO locked, without a row here, once a later batch
--    of the same job has an entry (worked out by /api/wip-entries).
-- 3. Storage bucket "pact-reports" (private): one folder per production date holding
--    the Process Flow report as CSV, e.g. 2026-12-03/process-flow.csv. The page gets a
--    short-lived download link from /api/pact-reports.
-- All tables: RLS on, no policies -> only the service key (API routes, worker) can use them.
-- ============================================================================

create table if not exists public.pact_sync_requests (
  id            bigserial   primary key,
  status        text        not null default 'queued',
  source        text,                                  -- 'wip-page' / 'fg-page'
  requested_at  timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  note          text,
  constraint pact_sync_requests_status_ck check (status in ('queued', 'running', 'done', 'error'))
);
create index if not exists pact_sync_requests_status_idx on public.pact_sync_requests (status, id);
alter table public.pact_sync_requests enable row level security;

create table if not exists public.wip_batch_locks (
  id              bigserial   primary key,
  kind            text        not null default 'wip',
  production_date date        not null,
  job_key         text        not null,
  job_name        text,
  batch           smallint    not null,
  client_at       timestamptz,
  locked_at       timestamptz not null default now(),
  constraint wip_batch_locks_kind_ck  check (kind in ('wip', 'fg')),
  constraint wip_batch_locks_batch_ck check (batch between 1 and 50),
  constraint wip_batch_locks_key_ck   check (length(job_key) between 1 and 300),
  constraint wip_batch_locks_uq unique (kind, production_date, job_key, batch)
);
alter table public.wip_batch_locks enable row level security;

insert into storage.buckets (id, name, public)
values ('pact-reports', 'pact-reports', false)
on conflict (id) do nothing;

select
  (select count(*) from public.pact_sync_requests) as sync_requests,
  (select count(*) from public.wip_batch_locks)    as batch_locks,
  (select count(*) from storage.buckets where id = 'pact-reports') as bucket;
