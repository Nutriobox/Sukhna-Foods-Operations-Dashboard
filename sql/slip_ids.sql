-- Unique Slip ID for every WIP and FG slip (owner 1 Jan 2027). PREVIEW: not run on the live database yet.
-- Additive only: two new tables and one function. Nothing existing is changed or deleted.
--
-- Slip ID = <KIND>-<IST issue day YYYYMMDD>-<running number of that kind on that day, 6 digits>
--   WIP-20270101-000001, FG-20270101-000001
-- One ID per slip, keyed by the slip's existing print reference (the print_requests ref):
--   WIP:DASH-WIP-1391-SLIP   (challan slip; every reprint / retry of it uses the same key, so the same ID)
--   WIP:RFP-26-27/10846-SLIP (slip of a WIP receipt entered in PACT)
--   FG:DASH-FG-1312-SLIP     (FG batch slip of a challan)
--   FG:FGRN-26-27/9447-SLIP  (slip of an FG receipt entered in PACT)
--   FG:FGJS-0A1B2C3D4E-3-SLIP (FG job-wise slip number 3 of a job)
-- The number is handed out by the database in one transaction (counter row lock + a lock per key), so two screens
-- can never get the same ID and one slip can never get two IDs.
--
-- Rollback: drop function public.slip_id_for(text, text, timestamptz, jsonb, boolean);
--           drop table public.slip_ids; drop table public.slip_id_counters;
-- (the dashboard prints slips without an ID when the function is not there, exactly as before)

create table if not exists public.slip_ids (
  slip_id     text primary key check (slip_id ~ '^(WIP|FG)-[0-9]{8}-[0-9]{6}$'),
  kind        text not null check (kind in ('WIP', 'FG')),
  issue_day   date not null,
  seq         integer not null check (seq between 1 and 999999),
  source_key  text not null unique,          -- KIND:PRINT-REF, upper case
  print_ref   text not null,                 -- the print_requests ref of the slip
  issued_at   timestamptz not null,
  product     text,
  job         text,
  batch       text,
  qty         text,
  uom         text,
  receipt     text,                          -- RFP / FGRN voucher(s)
  lots        text,
  entry_id    bigint,                        -- challan entry, when the slip is a challan's
  details     jsonb not null default '{}'::jsonb,
  backfilled  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (kind, issue_day, seq)
);
create index if not exists slip_ids_print_ref on public.slip_ids (print_ref);

create table if not exists public.slip_id_counters (
  kind      text not null check (kind in ('WIP', 'FG')),
  issue_day date not null,
  last_seq  integer not null,
  primary key (kind, issue_day)
);

alter table public.slip_ids enable row level security;          -- no policies: only the server (service key) reads / writes
alter table public.slip_id_counters enable row level security;

-- The ID of one slip: the existing one when the slip has one (reprint, retry, second screen), else a new one.
-- Details given later fill only what is still empty; the ID, its day and number never change.
create or replace function public.slip_id_for(p_kind text, p_ref text, p_issued_at timestamptz default null,
                                              p_details jsonb default '{}'::jsonb, p_backfill boolean default false)
returns text language plpgsql security definer set search_path = public as $$
declare
  k text; ref text; d date; n integer; sid text; det jsonb := coalesce(p_details, '{}'::jsonb);
begin
  p_kind := upper(trim(coalesce(p_kind, '')));
  ref := upper(regexp_replace(trim(coalesce(p_ref, '')), '\s+', ' ', 'g'));
  if p_kind not in ('WIP', 'FG') or ref = '' or length(ref) > 200 then raise exception 'slip_id_for: bad input'; end if;
  k := p_kind || ':' || ref;
  perform pg_advisory_xact_lock(hashtext('slip_id:' || k));
  select slip_id into sid from slip_ids where source_key = k;
  if sid is null then
    d := (coalesce(p_issued_at, now()) at time zone 'Asia/Kolkata')::date;
    insert into slip_id_counters as c (kind, issue_day, last_seq) values (p_kind, d, 1)
      on conflict (kind, issue_day) do update set last_seq = c.last_seq + 1
      returning last_seq into n;
    if n > 999999 then raise exception 'slip_id_for: day full'; end if;
    sid := p_kind || '-' || to_char(d, 'YYYYMMDD') || '-' || lpad(n::text, 6, '0');
    insert into slip_ids (slip_id, kind, issue_day, seq, source_key, print_ref, issued_at, backfilled)
      values (sid, p_kind, d, n, k, ref, coalesce(p_issued_at, now()), coalesce(p_backfill, false));
  end if;
  update slip_ids set
    product  = coalesce(nullif(product, ''),  nullif(det->>'product', '')),
    job      = coalesce(nullif(job, ''),      nullif(det->>'job', '')),
    batch    = coalesce(nullif(batch, ''),    nullif(det->>'batch', '')),
    qty      = coalesce(nullif(qty, ''),      nullif(det->>'qty', '')),
    uom      = coalesce(nullif(uom, ''),      nullif(det->>'uom', '')),
    receipt  = coalesce(nullif(receipt, ''),  nullif(det->>'receipt', '')),
    lots     = coalesce(nullif(lots, ''),     nullif(det->>'lots', '')),
    entry_id = coalesce(entry_id, case when (det->>'entry_id') ~ '^[0-9]{1,15}$' then (det->>'entry_id')::bigint end),
    details  = det || details,
    updated_at = now()
  where slip_id = sid and det <> '{}'::jsonb;
  return sid;
end $$;

revoke all on function public.slip_id_for(text, text, timestamptz, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.slip_id_for(text, text, timestamptz, jsonb, boolean) to service_role;
