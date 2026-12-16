-- ============================================================================
-- Stock Inward robot functions (owner 2026-12-16). The robot PC never holds the Supabase service
-- key: it calls these functions with the public anon key plus its own robot token. Only the
-- token's SHA-256 is stored (si_robot_keys). Run once in the Supabase SQL editor; safe to re-run.
-- ============================================================================
create table if not exists public.si_robot_keys (
  key_hash   text primary key,
  label      text,
  created_at timestamptz not null default now()
);
alter table public.si_robot_keys enable row level security;   -- no policies: not readable with anon

create or replace function public.si_robot_ok(p_token text) returns boolean
language sql security definer set search_path = public as $$
  select exists (select 1 from public.si_robot_keys where key_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex'));
$$;

-- heartbeat
create or replace function public.si_robot_beat(p_token text, p_host text, p_running int, p_armed boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.si_robot_ok(p_token) then raise exception 'bad robot token'; end if;
  insert into public.si_robot_status (id, seen_at, host, running, armed) values (1, now(), p_host, coalesce(p_running, 0), coalesce(p_armed, false))
  on conflict (id) do update set seen_at = now(), host = excluded.host, running = excluded.running, armed = excluded.armed;
end $$;

-- take up to p_max pending bills (pending -> processing); rows stuck in processing > 15 min -> failed
create or replace function public.si_robot_claim(p_token text, p_max int)
returns table (id bigint, bill_id bigint, job jsonb, attempts int)
language plpgsql security definer set search_path = public as $$
begin
  if not public.si_robot_ok(p_token) then raise exception 'bad robot token'; end if;
  update public.si_pact_queue q set status = 'failed', finished_at = now(), updated_at = now(),
         note = 'robot stopped mid-way: check PACT for this bill before pressing Retry'
   where q.status = 'processing' and q.started_at < now() - interval '15 minutes';
  return query
  with picked as (
    select q.id from public.si_pact_queue q where q.status = 'pending'
     order by q.id limit greatest(0, least(coalesce(p_max, 1), 20)) for update skip locked
  )
  update public.si_pact_queue q set status = 'processing', started_at = now(), updated_at = now(), attempts = q.attempts + 1
    from picked where q.id = picked.id
  returning q.id, q.bill_id, q.job, q.attempts;
end $$;

-- result of one bill; 'done' also marks the dashboard bill uploaded with its PACT voucher number
create or replace function public.si_robot_finish(p_token text, p_id bigint, p_status text, p_note text, p_doc text, p_log text)
returns void language plpgsql security definer set search_path = public as $$
declare v_bill bigint;
begin
  if not public.si_robot_ok(p_token) then raise exception 'bad robot token'; end if;
  if p_status not in ('done', 'failed') then raise exception 'bad status'; end if;
  update public.si_pact_queue q set status = p_status, note = left(coalesce(p_note, ''), 400), pact_doc = nullif(p_doc, ''),
         log = left(coalesce(p_log, ''), 4000), finished_at = now(), updated_at = now()
   where q.id = p_id and q.status = 'processing'
  returning q.bill_id into v_bill;
  if v_bill is not null and p_status = 'done' then
    update public.bills b set voided = true,
           items = (select jsonb_agg(case when coalesce(p_doc, '') = '' then e || jsonb_build_object('uploaded', true)
                                          else e || jsonb_build_object('uploaded', true, 'pactDocNo', p_doc) end)
                      from jsonb_array_elements(b.items::jsonb) e)
     where b.id = v_bill;
  end if;
end $$;

revoke all on function public.si_robot_ok(text) from public, anon, authenticated;
revoke all on function public.si_robot_beat(text, text, int, boolean) from public;
revoke all on function public.si_robot_claim(text, int) from public;
revoke all on function public.si_robot_finish(text, bigint, text, text, text, text) from public;
grant execute on function public.si_robot_beat(text, text, int, boolean) to anon;
grant execute on function public.si_robot_claim(text, int) to anon;
grant execute on function public.si_robot_finish(text, bigint, text, text, text, text) to anon;

-- the robot token (the token itself is only in pact-worker\.env.local on the robot PC):
-- insert into public.si_robot_keys (key_hash, label) values (encode(sha256(convert_to('<token>', 'UTF8')), 'hex'), 'robot PC');

-- 2026-12-16 (stickers): the robot also reports each line's PACT batch (number, mfg, exp), kept on the
-- queue row and on the dashboard bill's items (pactBatch / pactMfg / pactExp), so the Stock Inward page
-- can print the 50 x 50 stickers in the user's own Chrome (like the WIP page prints its slip).
alter table public.si_pact_queue add column if not exists batches jsonb;
create or replace function public.si_robot_finish(p_token text, p_id bigint, p_status text, p_note text, p_doc text, p_log text, p_batches jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_bill bigint;
begin
  if not public.si_robot_ok(p_token) then raise exception 'bad robot token'; end if;
  if p_status not in ('done', 'failed') then raise exception 'bad status'; end if;
  update public.si_pact_queue q set status = p_status, note = left(coalesce(p_note, ''), 400), pact_doc = nullif(p_doc, ''),
         log = left(coalesce(p_log, ''), 4000), batches = p_batches, finished_at = now(), updated_at = now()
   where q.id = p_id and q.status = 'processing'
  returning q.bill_id into v_bill;
  if v_bill is not null and p_status = 'done' then
    update public.bills b set voided = true,
           items = (select jsonb_agg(
                      e || jsonb_build_object('uploaded', true)
                        || case when coalesce(p_doc, '') = '' then '{}'::jsonb else jsonb_build_object('pactDocNo', p_doc) end
                        || coalesce((select jsonb_build_object('pactBatch', x->>'batch', 'pactMfg', x->>'mfg', 'pactExp', x->>'exp')
                                       from jsonb_array_elements(coalesce(p_batches, '[]'::jsonb)) x
                                      where (x->>'line')::int = n.ord limit 1), '{}'::jsonb)
                      order by n.ord)
                      from jsonb_array_elements(b.items::jsonb) with ordinality as n(e, ord))
     where b.id = v_bill;
  end if;
end $$;
revoke all on function public.si_robot_finish(text, bigint, text, text, text, text, jsonb) from public;
grant execute on function public.si_robot_finish(text, bigint, text, text, text, text, jsonb) to anon;
