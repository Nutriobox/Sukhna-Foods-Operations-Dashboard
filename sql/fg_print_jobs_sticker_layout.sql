-- ============================================================================
-- fg_print_jobs.sticker_layout (owner 2026-12-17: "On Submit and Print, ask me which sticker I want in a
-- pop-up, then print that sticker. Save the choice with the challan so Retry and Reprint use it.")
-- Run once in the Supabase SQL editor. Safe to re-run. FG only: no WIP or SP table is touched.
--
-- PACT's own sticker layouts (FG receipt -> Barcode -> Print -> "Print Layout"):
--   AllSure Label, FG Label, Manufacture For, Small Label, Sticker_Small.
-- null = FG Label (every challan made before this, and any challan where nothing was picked).
-- Additive only: one new empty column; existing rows and the print program are unchanged.
-- Undo: alter table public.fg_print_jobs drop column sticker_layout;
-- ============================================================================

alter table public.fg_print_jobs add column if not exists sticker_layout text;

alter table public.fg_print_jobs drop constraint if exists fg_print_jobs_layout_ck;
alter table public.fg_print_jobs add constraint fg_print_jobs_layout_ck check (
  sticker_layout is null
  or sticker_layout in ('AllSure Label', 'FG Label', 'Manufacture For', 'Small Label', 'Sticker_Small')
);

select count(*) as fg_print_rows, count(sticker_layout) as with_layout from public.fg_print_jobs;
