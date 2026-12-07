-- Stock Secondary Packing page (owner 2026-12-05): its challans are stored in the same
-- wip_challan_entries table with kind = 'sp'. Widens the kind check from ('wip','fg').
-- Safe to run more than once. Run in the Supabase SQL editor.
alter table public.wip_challan_entries drop constraint if exists wip_challan_entries_kind_ck;
alter table public.wip_challan_entries add constraint wip_challan_entries_kind_ck check (kind in ('wip','fg','sp'));
