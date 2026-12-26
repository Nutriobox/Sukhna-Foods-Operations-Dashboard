-- ============================================================================
-- Sukhna Production Tracking: sign-in and screen passes (owner 2026-12-26, "Device-Based Access and Email
-- Authentication - Sukhna Production Tracking Only").
-- Run once in the Supabase SQL editor. Safe to re-run. ADDITIVE ONLY: five new tables. Nothing existing is
-- changed: no WIP / FG / Secondary / print table is altered, no row is touched.
--
--   production_people        : who may sign in by email, and with which role.
--   production_login_codes   : the 6-digit email code of a sign-in in progress (only a keyed hash is stored).
--   production_screen_codes  : a one-time 6-digit code an admin makes for ONE registered screen (keyed hash).
--   production_screen_passes : one row per screen that typed its code. The pass itself lives in the screen's
--                              cookie; this row is what "Remove" / "Cancel pass" switches off.
--   production_access_log    : sign-ins, and requests that were (or, in watch mode, would have been) refused.
--
-- RLS on, no policies, no grants -> only the service key (the dashboard's own API routes) can use these tables.
-- Nothing reads them until the dashboard code is live, and that code does nothing while PRODUCTION_AUTH_MODE
-- is not set.
--
-- Undo: drop table public.production_devices, public.production_screen_seen, public.production_access_log, public.production_screen_passes,
--                  public.production_screen_codes, public.production_login_codes, public.production_people;
-- ============================================================================

create table if not exists public.production_people (
  email         text        primary key,
  name          text,
  role          text        not null default 'viewer',
  is_active     boolean     not null default true,
  added_by      text,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz,
  constraint production_people_email_ck check (email = lower(email) and email like '%_@_%'),
  constraint production_people_role_ck  check (role in ('viewer', 'operator', 'supervisor', 'admin'))
);
alter table public.production_people enable row level security;

create table if not exists public.production_login_codes (
  email      text        primary key,
  code_hash  text        not null,
  expires_at timestamptz not null,
  attempts   integer     not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.production_login_codes enable row level security;

create table if not exists public.production_screen_codes (
  id         bigserial   primary key,
  code_hash  text        not null,
  device_id  uuid        not null references public.print_devices(id),
  made_by    text        not null,
  expires_at timestamptz not null,
  attempts   integer     not null default 0,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
alter table public.production_screen_codes enable row level security;

create table if not exists public.production_screen_passes (
  id         uuid        primary key default gen_random_uuid(),
  device_id  uuid        not null references public.print_devices(id),
  made_by    text        not null,
  created_at timestamptz not null default now(),
  last_seen  timestamptz,
  revoked_at timestamptz,
  revoked_by text
);
create index if not exists production_screen_passes_device_idx on public.production_screen_passes (device_id);
alter table public.production_screen_passes enable row level security;

create table if not exists public.production_access_log (
  id      bigserial   primary key,
  at      timestamptz not null default now(),
  mode    text,                    -- watch | admin | on
  event   text        not null,    -- would_block | blocked | sign_in | sign_out | screen_code | screen_pass | pass_cancelled | person_saved | removed
  reason  text,
  path    text,
  method  text,
  action  text,
  who     text,                    -- email, "screen <name>", or empty
  ip      text,
  agent   text,                    -- browser / app (shortened)
  device  text                     -- the screen id the page was opened with, when the request says it
);
create index if not exists production_access_log_at_idx on public.production_access_log (at desc);
alter table public.production_access_log enable row level security;

revoke all on public.production_people, public.production_login_codes, public.production_screen_codes,
              public.production_screen_passes, public.production_access_log from anon, authenticated;

-- Screens recognised by themselves (owner 2026-12-26: nothing is typed or changed on a screen).
-- From which internet address each screen's app last proved itself with its device token. Written by the gate
-- only while PRODUCTION_AUTH_MODE is watch / admin / on; a few rows per screen. No link to any other table.
create table if not exists public.production_screen_seen (
  device_id uuid        not null,                 -- print_devices.id
  ip        text        not null,                 -- IPv4 address, or the first four groups of an IPv6 one
  at        timestamptz not null default now(),
  primary key (device_id, ip)
);
alter table public.production_screen_seen enable row level security;
revoke all on public.production_screen_seen from anon, authenticated;

-- The first admin. Take away the two dashes, type the real email (small letters) and run this line once.
-- At least two admins are advised; the others can then be added on the admin page.
-- insert into public.production_people (email, name, role, added_by) values ('name@example.com', 'Name', 'admin', 'sql') on conflict (email) do nothing;

select (select count(*) from public.production_people)        as people,
       (select count(*) from public.production_screen_passes) as screen_passes,
       (select count(*) from public.production_access_log)    as log_rows;

-- Laptops and phones MIS allowed with a code (owner 2026-12-26, "Restricted Access - Sukhna Production Tracking").
-- One row per request for access. While the code is open the row holds only a keyed hash of it (never the code);
-- with the right code the row becomes an allowed device (authorized_at) and the hash is removed. MIS revokes a
-- device on the admin page (revoked_at). Open requests older than a day are deleted by the next request.
create table if not exists public.production_devices (
  id              uuid        primary key default gen_random_uuid(),
  who             text        not null,                    -- the name typed when asking
  label           text        not null,                    -- the device, as typed ("stores laptop")
  agent           text,                                    -- browser (shortened)
  ip              text,
  role            text        not null default 'operator',
  code_hash       text,                                    -- only while the code is open
  code_expires_at timestamptz,
  attempts        integer     not null default 0,
  remember        boolean     not null default false,
  created_at      timestamptz not null default now(),
  authorized_at   timestamptz,
  last_seen       timestamptz,
  expires_at      timestamptz,
  revoked_at      timestamptz,
  revoked_by      text,
  constraint production_devices_role_ck check (role in ('viewer', 'operator', 'supervisor', 'admin'))
);
create index if not exists production_devices_created_idx on public.production_devices (created_at desc);
alter table public.production_devices enable row level security;
revoke all on public.production_devices from anon, authenticated;
