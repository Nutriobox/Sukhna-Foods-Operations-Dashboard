-- ============================================================================
-- fg_pact_queue : FG challans to be saved in PACT as "FG Receipt from Production"
-- (owner 2026-12-07: "build FG queue"). Run once in the Supabase SQL editor.
-- Safe to re-run. Nothing here touches PACT.
--
-- Its OWN table, apart from wip_pact_queue, so the WIP robot on the office PC never sees an
-- FG row (owner: "WIP is completely fine, don't change it"). Same columns and life cycle:
--   * FG Submit & Print (/api/fg-inbox)  -> row created, status 'pending'
--   * Retry (failed row)                 -> status back to 'pending'
-- The FG robot (pact-worker/wip_agent.py with WIP_KIND=fg, AWS desktop sukhna-dev-desktop)
-- takes one pending row at a time:
--   pending -> processing -> done (pact_doc = FG receipt number) | failed (note = reason)
-- ref 'DASH-FG-<entry_id>' is unique and written into the PACT voucher narration.
-- FG challans made before this went live are not queued.
-- RLS on, no policies -> only the service key (API routes, robot) can use it.
-- ============================================================================

create table if not exists public.fg_pact_queue (
  id              bigserial   primary key,
  entry_id        bigint      not null references public.wip_challan_entries(id),
  ref             text        not null,               -- 'DASH-FG-<entry_id>'
  kind            text        not null default 'fg',
  production_date date        not null,
  job_key         text        not null,
  job_name        text,
  batch           smallint    not null,
  qty             numeric     not null,               -- wanted FG qty in PACT
  status          text        not null default 'pending',
  pact_doc        text,
  pact_qty        numeric,
  attempts        integer     not null default 0,
  note            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  constraint fg_pact_queue_ref_uq    unique (ref),
  constraint fg_pact_queue_entry_uq  unique (entry_id),
  constraint fg_pact_queue_kind_ck   check (kind = 'fg'),
  constraint fg_pact_queue_ref_ck    check (ref ~ '^DASH-FG-[0-9]+$'),
  constraint fg_pact_queue_status_ck check (status in ('pending', 'processing', 'done', 'failed')),
  constraint fg_pact_queue_qty_ck    check (qty > 0 and qty < 100000000)
);
create index if not exists fg_pact_queue_status_idx on public.fg_pact_queue (status, id);
create index if not exists fg_pact_queue_date_idx   on public.fg_pact_queue (production_date);
alter table public.fg_pact_queue enable row level security;

select (select count(*) from public.fg_pact_queue) as fg_queue_rows;
