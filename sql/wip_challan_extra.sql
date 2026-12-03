-- Extra challans on batches already punched in PACT (owner 2026-12-03: "not lock any; if I add
-- extra then add on pending"). Run once in the Supabase SQL editor. Safe to re-run.
-- pact_qty = PACT punched total for that batch when the challan was entered (null when the batch
-- was not in PACT yet). The WIP / FG page adds challans WITH pact_qty on top of PACT's total.
alter table public.wip_challan_entries add column if not exists pact_qty numeric;
alter table public.wip_challan_entries drop constraint if exists wip_challan_entries_pact_ck;
alter table public.wip_challan_entries add constraint wip_challan_entries_pact_ck
  check (pact_qty is null or (pact_qty >= 0 and pact_qty < 100000000));
select count(*) filter (where pact_qty is not null) as extra_rows, count(*) as rows from public.wip_challan_entries;
