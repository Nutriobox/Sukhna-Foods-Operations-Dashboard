-- ============================================================================
-- sp_pact_queue : Stock Secondary Packing challans to be saved in PACT by the Secondary Packing
-- robot (owner 2026-12-10: one Lightsail box + robot per module). Run once in the Supabase SQL
-- editor. Safe to re-run. Nothing here touches PACT.
--
-- Its OWN table, apart from wip_pact_queue and fg_pact_queue, so the WIP and FG robots never see
-- a Secondary Packing row. Same columns and life cycle as fg_pact_queue:
--   * Secondary Packing Submit & Print (/api/sp-inbox, switch SP_PACT_QUEUE=on) -> 'pending'
--   * Retry (failed row)                                                         -> 'pending'
-- The robot (pact-worker/fg-desktop/sp_desktop.py via fg_watch.py, module.txt = sp) takes one
-- pending row at a time:
--   pending -> processing -> done (pact_doc = PACT voucher number) | failed (note = reason)
-- ref 'DASH-SP-<entry_id>' is unique.
-- Secondary Packing challans made before the switch is on are not queued.
-- RLS on, no policies -> only the service key (API routes, robot) can use it.
-- ============================================================================

create table if not exists public.sp_pact_queue (
  id              bigserial   primary key,
  entry_id        bigint      not null references public.wip_challan_entries(id),
  ref             text        not null,               -- 'DASH-SP-<entry_id>'
  kind            text        not null default 'sp',
  production_date date        not null,
  job_key         text        not null,
  job_name        text,
  batch           smallint    not null,
  qty             numeric     not null,               -- wanted packing qty in PACT
  status          text        not null default 'pending',
  pact_doc        text,
  pact_qty        numeric,
  attempts        integer     not null default 0,
  note            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  constraint sp_pact_queue_ref_uq    unique (ref),
  constraint sp_pact_queue_entry_uq  unique (entry_id),
  constraint sp_pact_queue_kind_ck   check (kind = 'sp'),
  constraint sp_pact_queue_ref_ck    check (ref ~ '^DASH-SP-[0-9]+$'),
  constraint sp_pact_queue_status_ck check (status in ('pending', 'processing', 'done', 'failed')),
  constraint sp_pact_queue_qty_ck    check (qty > 0 and qty < 100000000)
);
create index if not exists sp_pact_queue_status_idx on public.sp_pact_queue (status, id);
create index if not exists sp_pact_queue_date_idx   on public.sp_pact_queue (production_date);
alter table public.sp_pact_queue enable row level security;

select (select count(*) from public.sp_pact_queue) as sp_queue_rows;
