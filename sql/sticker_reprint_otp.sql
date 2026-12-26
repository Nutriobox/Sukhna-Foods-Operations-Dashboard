-- ============================================================================
-- Sukhna Production Tracking: email code (OTP) before a STICKER reprint (owner 2026-12-26, "Email OTP
-- Verification for Sticker Reprinting").
-- Run once in the Supabase SQL editor. Safe to re-run. ADDITIVE ONLY: one new table. Nothing existing is
-- changed: no WIP / FG / Secondary / print table is altered, no row is touched.
--
--   sticker_reprint_otps : one row per code that was asked. It is the code of a reprint in progress (only a keyed
--                          hash is stored, never the code) AND the reprint audit log: voucher, product, batch,
--                          quantity, screen, operator, status, date and time.
--
--   status : sent        the code was mailed and is not used yet (after expires_at: it ran out unused)
--            approved    the right code was typed and the reprint was sent to print (see "result")
--            expired     the code was typed after its 5 minutes
--            blocked     5 wrong codes were typed
--            replaced    a newer code was asked for the same reprint
--            mail_failed the mail could not be sent
--
-- RLS on, no policies, no grants -> only the service key (the dashboard's own API routes) can use this table.
-- Nothing reads it until the dashboard code is live, and that code does nothing while the Vercel setting
-- STICKER_REPRINT_OTP is not "on".
--
-- Undo: drop table public.sticker_reprint_otps;
-- ============================================================================

create table if not exists public.sticker_reprint_otps (
  id           uuid        primary key,
  created_at   timestamptz not null default now(),   -- when the code was asked
  updated_at   timestamptz not null default now(),
  kind         text        not null,                 -- fg_challan | fg_receipt | sp_voucher
  ref          text        not null,                 -- DASH-FG-840, FGRN-26-27/9302, SSP-26-27/4591
  doc          text,                                 -- the PACT number of a dashboard challan (its FGRN)
  product      text        not null,
  batch        text        not null,
  qty          numeric     not null,                 -- stickers asked
  device_id    text,                                 -- the screen that prints (empty: the robot's own route)
  print_screen text,                                 -- its name
  screen       text,                                 -- the screen the reprint was asked on
  operator     text,                                 -- the operator name set on that screen
  bind         text        not null,                 -- one key for voucher + product + batch + quantity + screen
  code_hash    text        not null,
  expires_at   timestamptz not null,
  attempts     integer     not null default 0,       -- wrong codes typed
  used_at      timestamptz,                          -- when the right code was used (approved)
  status       text        not null default 'sent',
  result       text,                                 -- what happened after approval
  constraint sticker_reprint_otps_kind_ck   check (kind in ('fg_challan', 'fg_receipt', 'sp_voucher')),
  constraint sticker_reprint_otps_status_ck check (status in ('sent', 'approved', 'expired', 'blocked', 'replaced', 'mail_failed'))
);
create index if not exists sticker_reprint_otps_bind_idx on public.sticker_reprint_otps (bind, created_at desc);
create index if not exists sticker_reprint_otps_at_idx   on public.sticker_reprint_otps (created_at desc);
alter table public.sticker_reprint_otps enable row level security;
revoke all on public.sticker_reprint_otps from anon, authenticated;

select count(*) as reprint_codes from public.sticker_reprint_otps;

-- The audit log, newest first (run this part alone whenever you want to see it):
-- select created_at at time zone 'Asia/Kolkata' as asked_at, status, ref, doc, product, batch, qty, screen, print_screen,
--        operator, attempts as wrong_codes, used_at at time zone 'Asia/Kolkata' as approved_at, result
--   from public.sticker_reprint_otps order by created_at desc limit 200;
