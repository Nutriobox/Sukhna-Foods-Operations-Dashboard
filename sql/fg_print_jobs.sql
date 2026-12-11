-- ============================================================================
-- fg_print_jobs : print status of each FG challan (owner 2026-12-11): after the FG robot posts the
-- receipt in PACT, the print program prints the product stickers, then the receipt slip.
-- Run once in the Supabase SQL editor. Safe to re-run. Nothing here touches PACT.
--
--   * FG Submit & Print (/api/fg-inbox) -> one row per challan, status 'pending',
--     stickers = the "Stickers" box (null = use the challan qty)
--   * print program (pact-worker/fg-print/fg_print_agent.js, not installed yet) -> 'printed' | 'failed' (note = reason)
--   * Reprint (/api/fg-print, only once the receipt is posted) -> back to 'pending', reprints + 1
-- Printing NEVER changes fg_pact_queue: a print problem never posts again.
-- RLS on, no policies -> only the service key (API routes, print program) can use it.
-- ============================================================================

create table if not exists public.fg_print_jobs (
  entry_id     bigint      primary key references public.wip_challan_entries(id),
  ref          text        not null,                 -- 'DASH-FG-<entry_id>' (same as fg_pact_queue)
  stickers     integer,                              -- null = challan qty
  status       text        not null default 'pending',
  note         text,
  attempts     integer     not null default 0,
  reprints     integer     not null default 0,
  printed_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint fg_print_jobs_ref_ck      check (ref ~ '^DASH-FG-[0-9]+$'),
  constraint fg_print_jobs_status_ck   check (status in ('pending', 'printed', 'failed')),
  constraint fg_print_jobs_stickers_ck check (stickers is null or (stickers >= 1 and stickers <= 5000))
);
create index if not exists fg_print_jobs_status_idx on public.fg_print_jobs (status);
alter table public.fg_print_jobs enable row level security;

select (select count(*) from public.fg_print_jobs) as fg_print_rows;
