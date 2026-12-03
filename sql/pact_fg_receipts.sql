-- ============================================================================
-- FG receipts page (owner 2026-12-03: "same as WIP").
--
-- pact_fg_receipts : Punched FG per Job + Batch, read-only from PACT BI report
--   "List of FG Receipt From Productions" (one row per FG Receipt from Production
--   voucher line). Summed per (job, batch, product); entries = each voucher
--   [{doc, date, qty}], oldest first. Nothing here writes to PACT.
--
-- pact_bom_ideal gains the BOM's LAST-stage output (the FG item) = Ideal FG.
-- wip_challan_entries gains kind ('wip' | 'fg') so FG challans entered on the
-- dashboard are kept apart from WIP challans.
-- Applied to Supabase 2026-12-03.
-- ============================================================================

create table if not exists public.pact_fg_receipts (
  job_name      text    not null,     -- PACT Production Order (= Process Flow job name)
  batch_no      integer not null,
  product_code  text    not null,     -- FG item (FG… / FGO…)
  product_name  text,
  qty           numeric not null,
  docs          integer not null default 1,
  last_doc_date date,
  entries       jsonb,
  synced_at     timestamptz not null default now(),
  primary key (job_name, batch_no, product_code)
);
create index if not exists pact_fg_receipts_job_idx on public.pact_fg_receipts (upper(job_name));
alter table public.pact_fg_receipts enable row level security;   -- service role only

alter table public.pact_bom_ideal add column if not exists fg_code text;
alter table public.pact_bom_ideal add column if not exists fg_name text;
alter table public.pact_bom_ideal add column if not exists fg_qty  numeric;   -- Ideal FG per batch
alter table public.pact_bom_ideal add column if not exists fg_unit text;

alter table public.wip_challan_entries add column if not exists kind text not null default 'wip';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'wip_challan_entries_kind_ck') then
    alter table public.wip_challan_entries add constraint wip_challan_entries_kind_ck check (kind in ('wip','fg'));
  end if;
end $$;
