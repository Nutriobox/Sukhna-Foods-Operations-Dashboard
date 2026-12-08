-- ============================================================================
-- Material Return to Store tab on the WIP page (owner 2026-12-08: "return to the dry store",
-- "Balance to return", "After Stock Production", "Hide packing items").
--
-- pact_dry_store_balance : per (job, item) issued from the Dry Store, over ALL batches of the job
--   (PACT often books one issue for several batches against one batch), worked out from PACT BI
--   "Process Flow Report" (10247) on every 30-minute read:
--     balance = issued (SIP issues) - used (ITP Stock Production) - excess returned
--   status  : not_produced (a batch has no Stock Production yet) | to_return | over_used | settled | unit_mismatch | no_issue
--   Packing items (labels, containers, film) are left out by the worker.
--   Filled by pact-worker/reports_sync.py with the process_flow read; nothing here writes to PACT.
-- ============================================================================

create table if not exists public.pact_dry_store_balance (
  job_name             text    not null,
  product_code         text    not null,
  production_date      date    not null,      -- earliest batch
  last_production_date date,
  batches              integer not null default 0,
  batches_produced     integer not null default 0,   -- batches with Stock Production (ITP) posted
  product_name     text,
  units            text,
  issued           numeric not null default 0,
  used             numeric not null default 0,
  excess           numeric not null default 0,
  balance          numeric not null default 0,
  produced         boolean not null default false,
  status           text    not null,
  issue_nos        jsonb,
  production_nos   jsonb,
  excess_nos       jsonb,
  synced_at        timestamptz not null default now(),
  primary key (job_name, product_code)
);
create index if not exists pact_dry_store_balance_date_idx on public.pact_dry_store_balance (production_date desc);
alter table public.pact_dry_store_balance enable row level security;   -- service role only
