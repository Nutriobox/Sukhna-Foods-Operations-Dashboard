-- Slip ID format DDMMYYYY-XXXXX (owner 2 Jan 2027): e.g. 01012027-00021, 02012027-00022.
-- No WIP / FG prefix and no product code in the ID. DDMMYYYY = India issue day; XXXXX = ONE running number shared by
-- WIP and FG slips on every screen (it does not start again each day), so no two slips can get the same ID.
-- Only slips that have no ID yet get the new form: an ID once given is kept for ever (reprints, retries).
-- The QR code text is unchanged apart from its "Slip ID:" line (product code, name, batch, quantity, date).
-- Run after sql/slip_ids.sql and sql/slip_ids_product_code.sql (both live). Additive: old IDs and tables untouched.
--
-- Rollback: run sql/slip_ids_product_code.sql again (puts slip_issue back to KIND-CODE-DDMMYYYY-NNNNNN);
--           the new table and the wider check can stay.

alter table public.slip_ids drop constraint if exists slip_ids_slip_id_check;
alter table public.slip_ids add constraint slip_ids_slip_id_check
  check (slip_id ~ '^(WIP|FG)-([A-Z0-9]{2,16}-)?[0-9]{8}-[0-9]{6}$' or slip_id ~ '^[0-9]{8}-[0-9]{5}$');

-- the old per-kind, per-day numbers and the new shared number live side by side, so (kind, day, number) is no longer
-- unique; the Slip ID itself (primary key) and the slip's key (source_key) still are: no two slips can share an ID.
alter table public.slip_ids drop constraint if exists slip_ids_kind_issue_day_seq_key;

-- the one shared running number (one row)
create table if not exists public.slip_id_global (
  id smallint primary key default 1 check (id = 1),
  last_seq integer not null default 0 check (last_seq between 0 and 99999)
);
insert into public.slip_id_global (id, last_seq) values (1, 0) on conflict (id) do nothing;
alter table public.slip_id_global enable row level security;

create or replace function public.slip_issue(p_kind text, p_ref text, p_issued_at timestamptz default null,
                                             p_details jsonb default '{}'::jsonb, p_code text default null, p_qr_body text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  k text; ref text; d date; n integer; sid text; code text; qr text; det jsonb := coalesce(p_details, '{}'::jsonb);
begin
  p_kind := upper(trim(coalesce(p_kind, '')));
  ref := upper(regexp_replace(trim(coalesce(p_ref, '')), '\s+', ' ', 'g'));
  if p_kind not in ('WIP', 'FG') or ref = '' or length(ref) > 200 then raise exception 'slip_issue: bad input'; end if;
  k := p_kind || ':' || ref;
  perform pg_advisory_xact_lock(hashtext('slip_id:' || k));      -- one slip, one ID (the same lock as before)
  select slip_id, qr_text into sid, qr from slip_ids where source_key = k;
  if sid is null then
    code := regexp_replace(upper(coalesce(p_code, '')), '[^A-Z0-9]', '', 'g');
    if length(code) < 2 or length(code) > 16 then code := ''; end if;
    d := (coalesce(p_issued_at, now()) at time zone 'Asia/Kolkata')::date;
    -- the shared running number: one row, locked while it is raised, so two screens never get the same number
    update slip_id_global set last_seq = last_seq + 1 where id = 1 returning last_seq into n;
    if n is null or n > 99999 then raise exception 'slip_issue: running number full'; end if;
    sid := to_char(d, 'DDMMYYYY') || '-' || lpad(n::text, 5, '0');
    if code <> '' and coalesce(trim(p_qr_body), '') <> '' and length(p_qr_body) <= 600 then
      qr := 'Slip ID: ' || sid || E'\n' || p_qr_body;
    end if;
    insert into slip_ids (slip_id, kind, issue_day, seq, source_key, print_ref, issued_at, product_code, qr_text)
      values (sid, p_kind, d, n, k, ref, coalesce(p_issued_at, now()), nullif(code, ''), qr);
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
  return jsonb_build_object('slip_id', sid, 'qr_text', qr);
end $$;

revoke all on function public.slip_issue(text, text, timestamptz, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.slip_issue(text, text, timestamptz, jsonb, text, text) to service_role;
