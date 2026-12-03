-- ============================================================================
-- pact_wip_receipts : Punched WIP per Job + Batch, read-only from PACT.
--
-- Source: PACT BI report "List of Receipt From Production - WIP" (id 10207),
-- one row per RFP voucher line (Doc No RFP-26-27/N, Doc Date, Batch
-- Allocation, Stages, Production Order = the job name, Product Code WP...,
-- Qty). We store the SUM of Qty per (job, batch, stage, product): several RFP
-- vouchers for the same batch add up, like the dashboard's Challan entries.
--
-- The WIP page shows Punched WIP = this PACT total when present, otherwise the
-- running total of Challan entries made on the dashboard. Nothing here writes
-- to PACT.
-- ============================================================================

create table if not exists public.pact_wip_receipts (
  job_name       text    not null,          -- PACT Production Order (= Process Flow job name)
  batch_no       integer not null,          -- "Batch 2" -> 2
  stage          text    not null default 'Stage 1',
  product_code   text    not null,          -- WIP item (WP...)
  product_name   text,
  qty            numeric not null,          -- sum of RFP line Qty
  docs           integer not null default 1,-- number of RFP vouchers summed
  last_doc_date  date,
  entries        jsonb,                     -- each RFP voucher (= challan): [{doc, date, qty}], oldest first
  synced_at      timestamptz not null default now(),
  primary key (job_name, batch_no, stage, product_code)
);
alter table public.pact_wip_receipts add column if not exists entries jsonb;

create index if not exists pact_wip_receipts_job_idx on public.pact_wip_receipts (upper(job_name));

alter table public.pact_wip_receipts enable row level security;
drop policy if exists pact_wip_receipts_read on public.pact_wip_receipts;
create policy pact_wip_receipts_read on public.pact_wip_receipts for select to authenticated using (true);
-- No write policies: only the service role writes.
