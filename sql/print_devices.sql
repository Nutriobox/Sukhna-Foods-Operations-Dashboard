-- ============================================================================
-- Print devices + per-device print queue (owner 2026-12-18, phase 1 of "our own app on every screen":
-- "if 4 people on 4 websites at the same time it confuses which saved where ... we create an app for Windows
-- and an apk for Android ... the request joins the queue with sticker type + screen app name ... the file goes
-- to that screen ... it prints on whatever printer is connected to that screen").
-- Run once in the Supabase SQL editor. Safe to re-run. Additive only: three new tables and one new empty column
-- on fg_print_jobs. Nothing existing changes; WIP / SP tables are not touched.
--
--   print_device_codes : one-time pairing codes an admin makes on the dashboard (6 digits, 15 minutes).
--   print_devices      : one row per screen / laptop that ran our app and was paired. The app keeps a secret
--                        token; only its SHA-256 is stored here. It reports its printers every minute.
--   print_requests     : one print job for one device: the file (exact printer bytes) in Storage, then
--                        queued -> printed | failed (reported by the app). A job is only ever handed to its device.
--   fg_print_jobs.device_id : which device's page submitted the FG challan (null = submitted from a browser).
-- RLS on, no policies -> only the service key (API routes) can use these tables.
-- Undo: drop table public.print_requests, public.print_devices, public.print_device_codes;
--       alter table public.fg_print_jobs drop column device_id;
-- ============================================================================

create table if not exists public.print_device_codes (
  code        text        primary key,                       -- 6 digits
  name        text        not null,                          -- the device name it will get, e.g. "Lenovo laptop"
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now(),
  constraint print_device_codes_code_ck check (code ~ '^[0-9]{6}$')
);
alter table public.print_device_codes enable row level security;

create table if not exists public.print_devices (
  id          uuid        primary key default gen_random_uuid(),
  name        text        not null,
  kind        text        not null default 'windows',        -- windows | android
  token_hash  text        not null,                          -- sha256 hex of the app's secret token
  printers    jsonb       not null default '[]'::jsonb,      -- [{name, connected, detail}] from the app
  app_version text,
  last_seen   timestamptz,
  active      boolean     not null default true,
  paired_at   timestamptz not null default now(),
  constraint print_devices_kind_ck check (kind in ('windows', 'android')),
  constraint print_devices_hash_uq unique (token_hash)
);
alter table public.print_devices enable row level security;

create table if not exists public.print_requests (
  id          bigserial   primary key,
  device_id   uuid        not null references public.print_devices(id),
  kind        text        not null default 'fg',             -- fg (later: wip, sp)
  ref         text,                                          -- DASH-FG-<n>
  entry_id    bigint,
  size        text        not null default 'big',            -- big | small | slip
  file_path   text        not null,                          -- Storage fg-robot/<file_path>
  bytes       integer,
  copies      integer     not null default 1,
  status      text        not null default 'queued',
  note        text,
  attempts    integer     not null default 0,
  created_at  timestamptz not null default now(),
  printed_at  timestamptz,
  updated_at  timestamptz not null default now(),
  constraint print_requests_status_ck check (status in ('queued', 'sending', 'printed', 'failed', 'cancelled')),
  constraint print_requests_size_ck   check (size in ('big', 'small', 'slip')),
  constraint print_requests_kind_ck   check (kind in ('fg', 'wip', 'sp'))
);
create index if not exists print_requests_device_idx on public.print_requests (device_id, status, id);
alter table public.print_requests enable row level security;

alter table public.fg_print_jobs add column if not exists device_id uuid;

select (select count(*) from public.print_devices) as devices, (select count(*) from public.print_requests) as requests;
