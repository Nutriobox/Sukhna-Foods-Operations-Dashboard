-- ============================================================================
-- screen_servers + server column : which AWS robot box a factory screen belongs to
-- (owner 2026-12-23: "MIS Screen -> sukhna-dev-1-ls, Cold Section -> sukhna-dev-2-ls ... routing must be
-- based on the originating screen's unique device ID, not the transaction type").
--
-- STAGE 1 of 4: RECORD ONLY. Run once in the Supabase SQL editor. Safe to re-run. Additive: nothing is
-- dropped or rewritten, no existing row changes, and nothing here touches PACT.
--   * screen_servers                 : one row per paired screen (print_devices.id) -> its robot box
--   * fg_pact_queue.server (new)     : the box that must post this FG challan
--   * sp_pact_queue.server (new)     : the box that must post this Secondary Packing challan
-- The site fills `server` when a challan is saved (/api/fg-inbox, /api/sp-inbox) from the screen that
-- submitted it. A screen that is not listed here, or a plain browser, leaves it NULL.
-- No robot reads `server` yet: every robot keeps taking challans exactly as before.
-- WIP is not part of this (owner 2026-12-23 "Keep WIP as is"): wip_pact_queue is not touched.
-- RLS on, no policies -> only the service key (API routes, robots) can use the new table.
--
-- Undo (only if wanted; the column is harmless when unused):
--   alter table public.fg_pact_queue drop column if exists server;
--   alter table public.sp_pact_queue drop column if exists server;
--   drop table if exists public.screen_servers;
-- ============================================================================

create table if not exists public.screen_servers (
  device_id  uuid        primary key,                 -- print_devices.id of the screen
  server     text        not null check (server in ('sukhna-dev-1-ls', 'sukhna-dev-2-ls')),
  note       text,
  updated_at timestamptz not null default now()
);
alter table public.screen_servers enable row level security;

alter table public.fg_pact_queue add column if not exists server text;
alter table public.sp_pact_queue add column if not exists server text;

-- The two factory screens (their existing device ids; other devices are left out until the owner decides).
insert into public.screen_servers (device_id, server, note) values
  ('24cbff2b-5270-4c5c-91b2-4738b2671895', 'sukhna-dev-1-ls', 'MIS Screen (Packing Area), Android'),
  ('911d2096-2405-43e9-bc19-c84346ae85c7', 'sukhna-dev-2-ls', 'Cold Section, Android')
on conflict (device_id) do nothing;
