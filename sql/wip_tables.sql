-- ============================================================================
-- Daily WIP entry screen — Supabase tables.
--
--   wip_sheet_cache : read-only cache of each day's items with Ideal WIP and
--                     per-batch Punched WIP, filled ONLY by the read-only PACT
--                     sheet sync on the PACT box (service key). The dashboard
--                     reads it through /api/wip-sheet and never writes to it.
--   wip_entries     : the Submit target. The user's Challan WIP entries, written
--                     ONLY by /api/wip-entries (service key). NEVER PACT.
--
-- NOT APPLIED AUTOMATICALLY. Review, then run in the Supabase SQL editor.
-- Nothing in the app creates or alters these tables.
-- ============================================================================

-- ---- Per-day sheet cache: one row per (date, item, batch) --------------------
create table if not exists public.wip_sheet_cache (
  production_date date    not null,
  item_code       text    not null,          -- PACT job/item code
  item_name       text,                       -- item name as shown in PACT
  ideal_wip       numeric,                     -- constant per item (same across its batches)
  batch           smallint not null,           -- 1..3
  punched_wip     numeric,                      -- produced/punched qty for this batch (from PACT)
  synced_at       timestamptz not null default now(),
  primary key (production_date, item_code, batch),
  constraint wip_sheet_cache_batch_ck check (batch between 1 and 3)
);

create index if not exists wip_sheet_cache_date_idx
  on public.wip_sheet_cache (production_date desc);

-- ---- Submit target: the user's Challan WIP entries ---------------------------
create table if not exists public.wip_entries (
  production_date date    not null,
  item_code       text    not null,
  item_name       text,
  batch           smallint not null,           -- 1..20 (Process Flow jobs can have 6-7 batches)
  challan_wip     numeric not null,
  entered_by      text,                         -- admin email (from the dashboard gate)
  entered_at      timestamptz not null default now(),
  primary key (production_date, item_code, batch),   -- re-submit updates in place (upsert target)
  constraint wip_entries_batch_ck check (batch between 1 and 20),
  constraint wip_entries_challan_ck check (challan_wip >= 0)
);

create index if not exists wip_entries_date_idx
  on public.wip_entries (production_date desc);

-- ---------------------------------------------------------------------------
-- Row-Level Security.
--   SELECT -> authenticated staff only (no anon).
--   writes -> service role only (the PACT sheet sync and /api/wip-entries,
--             both using the service key, which bypasses RLS). No write policy
--             is added, so anon/authenticated clients can never write.
-- ---------------------------------------------------------------------------
alter table public.wip_sheet_cache enable row level security;
alter table public.wip_entries     enable row level security;

drop policy if exists wip_sheet_cache_read on public.wip_sheet_cache;
create policy wip_sheet_cache_read
  on public.wip_sheet_cache for select
  to authenticated
  using (true);

drop policy if exists wip_entries_read on public.wip_entries;
create policy wip_entries_read
  on public.wip_entries for select
  to authenticated
  using (true);

-- NO insert/update/delete policies: only the service role (the sync and the
-- Submit route) can write, and it bypasses RLS.
