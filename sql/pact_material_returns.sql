-- ============================================================================
-- Material Return to Store tab on the WIP page (owner 2026-12-08: "PACT material returns").
--
-- pact_material_returns : read-only copy of PACT BI report "List of Material Return to
--   Stores" (id 10210, vouchers MRT-…). One row per (voucher, product, stage) with qty and
--   value summed over the report's lines; lots = [{lot, qty}] (one report line per lot).
--   batch_label / bom tie a return to its job (PACT's Production Order is "-" on most lines).
--   Filled by pact-worker/reports_sync.py (kind mat_return); nothing here writes to PACT.
-- ============================================================================

create table if not exists public.pact_material_returns (
  doc_no           text    not null,          -- MRT-26-27/N
  doc_date         date    not null,
  product_code     text    not null,          -- RM… / RP… / FGO…
  stage            text    not null default '',
  product_name     text,
  units            text,
  qty              numeric not null,
  value            numeric,
  unit_price       numeric,
  lines            integer not null default 1,
  lots             jsonb,
  batch_label      text,                      -- "Batch 2" as typed in PACT
  batch_no         integer,
  bom              text,
  production_order text,
  warehouse        text,
  synced_at        timestamptz not null default now(),
  primary key (doc_no, product_code, stage)
);
create index if not exists pact_material_returns_date_idx on public.pact_material_returns (doc_date desc);
alter table public.pact_material_returns enable row level security;   -- service role only
