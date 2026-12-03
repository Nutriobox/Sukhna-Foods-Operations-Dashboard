-- ============================================================================
-- pact_bom_ideal : Ideal WIP per batch, read-only from the PACT BOM master.
--
-- Owner rule (2026-12-03): "Ideal is as per BOM". For each BOM, Ideal WIP for
-- one batch = the quantity of the Stage-1 output (the WIP item, WP...) in
-- PACT Bill Of Materials > Stages > Stage 1 > Outputs.
--   e.g. BOM000012 PIZZA BASE (150 GMS/4 PCS): WP0047 Pizza Base WIP = 100 Pcs.
--
-- Filled only by a read of PACT (GET Inventory/GetBOM). Nothing here writes to
-- PACT. The dashboard joins jobs to BOMs by name (job name minus the
-- " dd-mm-yyyy N-batch" suffix == BOM name, case/space-insensitive).
-- ============================================================================

create table if not exists public.pact_bom_ideal (
  bom_code     text primary key,          -- PACT BOM code (BOM000012 / B000085)
  bom_id       integer,                   -- PACT BOM NodeID
  bom_name     text not null,             -- BOM name as in PACT (matches the job's product name)
  batch_size   numeric,                   -- BOM "Batch size" (FPQty)
  wip_code     text,                      -- Stage-1 output product code (WP...)
  wip_name     text,
  ideal_qty    numeric not null,          -- Stage-1 output quantity = Ideal WIP per batch
  unit         text,
  synced_at    timestamptz not null default now()
);

create index if not exists pact_bom_ideal_name_idx on public.pact_bom_ideal (upper(bom_name));

alter table public.pact_bom_ideal enable row level security;
drop policy if exists pact_bom_ideal_read on public.pact_bom_ideal;
create policy pact_bom_ideal_read on public.pact_bom_ideal for select to authenticated using (true);
-- No write policies: only the service role writes.
