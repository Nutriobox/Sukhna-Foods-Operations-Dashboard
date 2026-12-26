-- Production Tracking: one record per submitted challan line (owner 2026-12-26, "Task Pause, Resume, Screen
-- Lock and 5-Minute Timeout"). Additive only: two NEW tables, nothing existing is changed, no existing row is
-- touched. Safe to run more than once. Until it is run, the dashboard works exactly as before (the code falls
-- back to the old path when these tables are not there).
--
-- production_transactions
--   client_key   the key the screen makes once per challan line at Submit. The same key sent again (page opened
--                again, internet came back) returns the SAME saved challan: it is never saved a second time.
--   device_id    the screen that submitted it; server = the AWS server of that screen at Submit. Never changed.
--   entry_id     the challan in wip_challan_entries (DASH-WIP- / DASH-FG- / DASH-SP-<entry_id>).
--   submitted_at server clock at Submit: the 5-minute limit counts from here.
--   timed_out_at / timeout_reason   set once when the challan was not finished 5 minutes after Submit.
--   resolution   only MIS, with an email code: 'posted' (checked in PACT: it is there) or 'not_posted'
--                (checked in PACT: it is not there; Retry is allowed again).
--   watch_note   watch mode only: what would have been refused (nothing is refused in watch mode).
--
-- production_tx_codes: the email codes for that MIS step (only a keyed hash of a code is stored). It is the
-- audit log of who released what as well.
--
-- Rollback (removes only these two tables; challans and queues are not touched):
--   drop table if exists public.production_tx_codes; drop table if exists public.production_transactions;

create table if not exists public.production_transactions (
  id              bigint generated always as identity primary key,
  client_key      uuid        not null,
  module          text        not null,
  device_id       uuid,
  server          text,
  production_date date        not null,
  job_key         text        not null,
  job_name        text,
  batch           integer     not null,
  qty             numeric     not null,
  client_at       timestamptz,
  entry_id        bigint,
  ref             text,
  submitted_at    timestamptz not null default now(),
  timed_out_at    timestamptz,
  timeout_reason  text,
  resolution      text,
  resolved_at     timestamptz,
  resolved_doc    text,
  resolved_code   uuid,
  history         text,
  watch_note      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint production_transactions_key_uq    unique (client_key),
  constraint production_transactions_entry_uq  unique (entry_id),
  constraint production_transactions_module_ck check (module in ('wip', 'fg', 'sp')),
  constraint production_transactions_res_ck    check (resolution is null or resolution in ('posted', 'not_posted'))
);
create index if not exists production_transactions_day_idx    on public.production_transactions (module, production_date);
create index if not exists production_transactions_same_idx   on public.production_transactions (module, production_date, job_key, batch);
create index if not exists production_transactions_device_idx on public.production_transactions (device_id, submitted_at desc);
alter table public.production_transactions enable row level security;
revoke all on public.production_transactions from anon, authenticated;

create table if not exists public.production_tx_codes (
  id          uuid        primary key,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  module      text        not null,
  entry_id    bigint      not null,
  ref         text        not null,
  verdict     text        not null,                 -- posted | not_posted
  doc         text,                                 -- the PACT number MIS typed for "posted"
  device_id   text,                                 -- the screen the step was asked on
  screen      text,
  operator    text,
  bind        text        not null,                 -- one key for challan + verdict + PACT number + screen
  code_hash   text        not null,
  expires_at  timestamptz not null,
  attempts    integer     not null default 0,
  used_at     timestamptz,
  status      text        not null default 'sent',
  result      text,
  constraint production_tx_codes_verdict_ck check (verdict in ('posted', 'not_posted')),
  constraint production_tx_codes_status_ck  check (status in ('sent', 'approved', 'expired', 'blocked', 'replaced', 'mail_failed'))
);
create index if not exists production_tx_codes_bind_idx on public.production_tx_codes (bind, created_at desc);
create index if not exists production_tx_codes_at_idx   on public.production_tx_codes (created_at desc);
alter table public.production_tx_codes enable row level security;
revoke all on public.production_tx_codes from anon, authenticated;

select (select count(*) from public.production_transactions) as transactions,
       (select count(*) from public.production_tx_codes)     as codes;
