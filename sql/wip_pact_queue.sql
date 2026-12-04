-- ============================================================================
-- wip_pact_queue : WIP challans to be saved in PACT RevenU (owner 2026-12-04).
-- Run once in the Supabase SQL editor. Safe to re-run. Nothing here touches PACT.
--
-- One row per dashboard challan (wip_challan_entries.id). The row is the DESIRED state
-- of that challan in PACT ("Receipt From Production - WIP" voucher with this qty):
--   * Submit & Print (/api/wip-inbox)  -> row created, status 'pending'
--   * Edit qty on the page             -> qty changed, status back to 'pending'
--   * Retry (failed row)               -> status back to 'pending'
-- The robot (pact-worker/wip_agent.py, EC2) takes one pending row at a time:
--   pending -> processing -> done (pact_doc = RFP number) | failed (note = reason)
-- No duplicates: ref is unique (one row per challan), and it is written into the
-- PACT voucher, so before every save / on every retry the robot first searches PACT
-- for a voucher carrying the ref; if found it edits that voucher (or just marks done).
-- Challans made before this went live are not queued (owner: skip older challans).
-- RLS on, no policies -> only the service key (API routes, robot) can use it.
-- ============================================================================

alter table public.wip_challan_entries add column if not exists updated_at timestamptz;

create table if not exists public.wip_pact_queue (
  id              bigserial   primary key,
  entry_id        bigint      not null references public.wip_challan_entries(id),
  ref             text        not null,               -- 'DASH-WIP-<entry_id>', written into the PACT voucher
  kind            text        not null default 'wip',
  production_date date        not null,
  job_key         text        not null,               -- PACT job code
  job_name        text,                               -- PACT production order name
  batch           smallint    not null,
  qty             numeric     not null,               -- wanted qty in PACT
  status          text        not null default 'pending',
  pact_doc        text,                               -- RFP number once saved (e.g. RFP-26-27/10123)
  pact_qty        numeric,                            -- qty the robot last saved in PACT
  attempts        integer     not null default 0,
  note            text,                               -- last result / error, shown on the page
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  constraint wip_pact_queue_ref_uq    unique (ref),
  constraint wip_pact_queue_entry_uq  unique (entry_id),
  constraint wip_pact_queue_kind_ck   check (kind in ('wip')),
  constraint wip_pact_queue_status_ck check (status in ('pending', 'processing', 'done', 'failed')),
  constraint wip_pact_queue_qty_ck    check (qty > 0 and qty < 100000000)
);
create index if not exists wip_pact_queue_status_idx on public.wip_pact_queue (status, id);
create index if not exists wip_pact_queue_date_idx   on public.wip_pact_queue (production_date);
alter table public.wip_pact_queue enable row level security;

select (select count(*) from public.wip_pact_queue) as queue_rows;
