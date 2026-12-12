-- ============================================================================
-- wip_print_jobs : print status of each WIP challan (owner 2026-12-12): after the WIP robot posts the
-- receipt in PACT, the WIP print program prints one slip through the printer in WIP Print settings.
-- Run once in the Supabase SQL editor. Safe to re-run. Nothing here touches PACT or wip_pact_queue.
--
--   * /api/wip-print (asked by the print program) -> one row per challan the robot posted after WIP
--     print was turned on, status 'pending'
--   * print program (pact-worker/wip-print/wip_print_agent.js) -> 'printed' | 'failed' (note = reason)
--   * Reprint on the WIP page (only for a posted challan) -> back to 'pending', reprints + 1
-- Printing NEVER changes wip_pact_queue: a print problem never posts again.
-- RLS on, no policies -> only the service key (API routes) can use it.
-- ============================================================================

create table if not exists public.wip_print_jobs (
  entry_id     bigint      primary key references public.wip_challan_entries(id),
  ref          text        not null,                 -- 'DASH-WIP-<entry_id>' (same as wip_pact_queue)
  status       text        not null default 'pending',
  note         text,
  attempts     integer     not null default 0,
  reprints     integer     not null default 0,
  printed_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint wip_print_jobs_ref_ck    check (ref ~ '^DASH-WIP-[0-9]+$'),
  constraint wip_print_jobs_status_ck check (status in ('pending', 'printed', 'failed'))
);
create index if not exists wip_print_jobs_status_idx on public.wip_print_jobs (status);
alter table public.wip_print_jobs enable row level security;

select (select count(*) from public.wip_print_jobs) as wip_print_rows;
