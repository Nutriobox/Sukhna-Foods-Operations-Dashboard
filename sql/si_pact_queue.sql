-- ============================================================================
-- si_pact_queue : Stock Inward bills to be posted in PACT by the Stock Inward robot
-- (owner 2026-12-16: "put data in web app and the web app posts the entry", the same way
-- WIP challans are posted, no Chrome extension). Run once in the Supabase SQL editor.
-- Safe to re-run. Nothing here touches PACT.
--
-- Life cycle (same as wip_pact_queue):
--   Stock Inward page "Confirm & Post in PACT" (/api/si-inbox)  -> 'pending'
--   Retry (failed row)                                          -> 'pending'
-- The robot (pact-worker/si_agent.js, loop run-si-local.bat on the PACT PC) takes ONE pending
-- row at a time:  pending -> processing -> done (pact_doc = STI-..) | failed (note = reason)
-- One row per bill (bill_id unique): a bill is never queued twice. A row left in 'processing'
-- for 15 min goes to 'failed' ("check PACT before Retry"), never back to pending by itself.
-- RLS on, no policies -> only the service key (API route, robot) can use it.
-- ============================================================================

create table if not exists public.si_pact_queue (
  id           bigserial   primary key,
  bill_id      bigint      not null,
  ref          text        not null,                 -- 'DASH-SI-<bill_id>'
  supplier     text,
  bill_no      text,
  job          jsonb       not null,                 -- what the robot types into PACT (see chrome-extension/pact-filler.js)
  status       text        not null default 'pending',
  pact_doc     text,                                 -- STI-26-27/2855
  attempts     integer     not null default 0,
  note         text,
  log          text,                                 -- last run's step log
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  constraint si_pact_queue_bill_uq   unique (bill_id),
  constraint si_pact_queue_ref_uq    unique (ref),
  constraint si_pact_queue_ref_ck    check (ref ~ '^DASH-SI-[0-9]+$'),
  constraint si_pact_queue_status_ck check (status in ('pending', 'processing', 'done', 'failed'))
);
create index if not exists si_pact_queue_status_idx on public.si_pact_queue (status, id);
alter table public.si_pact_queue enable row level security;

select (select count(*) from public.si_pact_queue) as si_queue_rows;

-- Robot heartbeat (owner 2026-12-16): one row, written every 10 s by si_agent.js --watch, so the
-- Stock Inward page can say "the robot PC is offline" instead of waiting silently.
create table if not exists public.si_robot_status (
  id       integer     primary key check (id = 1),
  seen_at  timestamptz not null default now(),
  host     text,
  running  integer     not null default 0,
  armed    boolean     not null default false
);
alter table public.si_robot_status enable row level security;
