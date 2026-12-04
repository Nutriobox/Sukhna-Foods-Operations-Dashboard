-- wip_robot_settings : one row of switches for the WIP PACT robot (owner 2026-12-04).
--   show_window = true  -> the robot enters each challan in a visible Chrome window, and leaves the
--                          window open when PACT stops it, so the owner can see and fix the entry.
--   show_window = false -> the robot works in a window kept off-screen (no Chrome on screen).
-- Written by /api/wip-robot (WIP page switch), read by pact-worker/wip_agent.py before each challan.
-- Run once in the Supabase SQL editor.
create table if not exists public.wip_robot_settings (
  id          int primary key default 1,
  show_window boolean not null default false,
  updated_at  timestamptz not null default now(),
  updated_by  text,
  constraint wip_robot_settings_one_row check (id = 1)
);
insert into public.wip_robot_settings (id) values (1) on conflict (id) do nothing;
alter table public.wip_robot_settings enable row level security;   -- service key only (API + robot)
