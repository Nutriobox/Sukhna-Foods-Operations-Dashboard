-- ============================================================================
-- fg_print_jobs.small_stickers (owner 2026-12-17: on the FG page, next to the Challan FG qty, staff type how
-- many packs get the SMALL sticker; the rest get the BIG one. Retry and Reprint use the same split.)
-- Run once in the Supabase SQL editor. Safe to re-run. FG only: no WIP or SP table is touched.
--   Big   = PACT layout "FG Label"      (4 x 4 roll)
--   Small = PACT layout "Sticker_Small" (small roll, 2 across)
--   small_stickers null = all big (every challan before this). Big = challan qty - small_stickers.
-- Additive only. Undo: alter table public.fg_print_jobs drop column small_stickers;
-- (The earlier column sticker_layout from the pop-up idea is no longer used; it can stay or be dropped:
--  alter table public.fg_print_jobs drop column sticker_layout;)
-- ============================================================================

alter table public.fg_print_jobs add column if not exists small_stickers integer;

alter table public.fg_print_jobs drop constraint if exists fg_print_jobs_small_ck;
alter table public.fg_print_jobs add constraint fg_print_jobs_small_ck check (
  small_stickers is null or (small_stickers >= 1 and small_stickers <= 5000)
);

select count(*) as fg_print_rows, count(small_stickers) as with_small from public.fg_print_jobs;
