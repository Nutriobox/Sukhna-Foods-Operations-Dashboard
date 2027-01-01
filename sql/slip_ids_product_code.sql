-- Slip ID with the PACT product code + full details in the QR code (owner 1 Jan 2027, second request).
-- PREVIEW: not run on the live database yet. Run after sql/slip_ids.sql (already live). Additive only.
--
-- New slips:  <KIND>-<PRODUCT CODE>-<India issue day YYYYMMDD>-<running number, 6 digits>
--   WIP-WP0261-20270101-000047, FG-FG0356-20270101-000048
-- The running number is the same counter as before (one per kind per day), so it simply goes on.
-- Slips that already have an ID keep it (WIP-20270101-000047 stays as it is): the ID is looked up by the slip's print
-- reference first, exactly as before, and only a slip with no ID yet gets the new format.
-- The QR code text (Slip ID + product code, name, batch, quantity, date) is stored with the ID when it is first
-- issued and is never changed after that, so a reprint or a retry prints the same ID and the same QR code.
-- A slip whose product code is not known gets the old format (no code part) rather than a guessed code.
--
-- Rollback: drop function public.slip_issue(text, text, timestamptz, jsonb, text, text);
--           (the two new columns and the wider check can stay; the dashboard then falls back to slip_id_for)

alter table public.slip_ids drop constraint if exists slip_ids_slip_id_check;
alter table public.slip_ids add constraint slip_ids_slip_id_check
  check (slip_id ~ '^(WIP|FG)-([A-Z0-9]{2,16}-)?[0-9]{8}-[0-9]{6}$');
alter table public.slip_ids add column if not exists product_code text;
alter table public.slip_ids add column if not exists qr_text text;      -- null = the QR code is the ID alone (older slips)

-- The ID and QR text of one slip: the existing ones when the slip has an ID, else new ones.
-- p_code = PACT product code (letters / digits; anything else is dropped). p_qr_body = the lines that follow the
-- "Slip ID: ..." line in the QR code; used only when the ID is made here.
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
  perform pg_advisory_xact_lock(hashtext('slip_id:' || k));      -- the same lock as slip_id_for: one slip, one ID
  select slip_id, qr_text into sid, qr from slip_ids where source_key = k;
  if sid is null then
    code := regexp_replace(upper(coalesce(p_code, '')), '[^A-Z0-9]', '', 'g');
    if length(code) < 2 or length(code) > 16 then code := ''; end if;
    d := (coalesce(p_issued_at, now()) at time zone 'Asia/Kolkata')::date;
    insert into slip_id_counters as c (kind, issue_day, last_seq) values (p_kind, d, 1)
      on conflict (kind, issue_day) do update set last_seq = c.last_seq + 1
      returning last_seq into n;
    if n > 999999 then raise exception 'slip_issue: day full'; end if;
    sid := p_kind || '-' || case when code <> '' then code || '-' else '' end || to_char(d, 'YYYYMMDD') || '-' || lpad(n::text, 6, '0');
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
