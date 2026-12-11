-- ============================================================================
-- WIP robot handover (2026-12-11, pact-worker/fg-desktop/WIP-ROBOT-PLAN.md): which robot posts WIP
-- challans in PACT. Run once in the Supabase SQL editor. Safe to re-run. Nothing here touches PACT.
--
--   wip_robot_settings.poster = 'office' (default: the office PC robot, wip_agent.py, PACT web)
--                             | 'aws'    (the Lightsail desktop robot, fg_watch.py module wip)
--   A robot claims a wip_pact_queue row only while poster names it (and its own arm file exists).
--   wip_pact_queue.claimed_by = the robot that took the row ('office' | 'aws'), for the page and logs.
-- The office robot follows poster only once it runs the new wip_agent.py; until then delete ARM_WIP
-- on the office PC BEFORE setting poster = 'aws'.
-- ============================================================================
alter table public.wip_robot_settings add column if not exists poster text not null default 'office';
do $$ begin
  alter table public.wip_robot_settings add constraint wip_robot_settings_poster_ck check (poster in ('office', 'aws'));
exception when duplicate_object then null; end $$;

alter table public.wip_pact_queue add column if not exists claimed_by text;

select id, show_window, poster from public.wip_robot_settings;
