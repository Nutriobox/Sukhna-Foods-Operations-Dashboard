-- ============================================================================
-- si_label_queue (owner 2026-12-16): "Print labels" requests for Stock Inward vouchers already in PACT.
-- PACT prints the barcode labels itself when Save & Barcode is pressed on a saved voucher, so the
-- Stock Inward robot (pact-worker/si_agent.js) loads the voucher in PACT web and presses Save & Barcode.
-- (New bills get their labels right after posting, in the same run; this table is for reprints.)
-- pending -> processing -> done | failed.  Run once in the Supabase SQL editor; safe to re-run.
-- ============================================================================
create table if not exists public.si_label_queue (
  id          bigserial   primary key,
  bill_id     bigint      not null,
  pact_doc    text        not null,                 -- STI-26-27/2864
  job         jsonb       not null,                 -- { mode:'labels', docNo, bill:{ billNo, supplierCode, items:[{code}] } }
  status      text        not null default 'pending',
  note        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz,
  constraint si_label_queue_status_ck check (status in ('pending', 'processing', 'done', 'failed'))
);
create index if not exists si_label_queue_status_idx on public.si_label_queue (status, id);
create index if not exists si_label_queue_bill_idx on public.si_label_queue (bill_id, id desc);
alter table public.si_label_queue enable row level security;

create or replace function public.si_robot_claim_labels(p_token text, p_max int)
returns table (id bigint, bill_id bigint, job jsonb)
language plpgsql security definer set search_path = public as $$
begin
  if not public.si_robot_ok(p_token) then raise exception 'bad robot token'; end if;
  update public.si_label_queue l set status = 'failed', finished_at = now(), updated_at = now(), note = 'robot stopped mid-way: check the printer, then press Print labels again'
   where l.status = 'processing' and l.started_at < now() - interval '10 minutes';
  return query
  with picked as (select l.id from public.si_label_queue l where l.status = 'pending' order by l.id
                  limit greatest(0, least(coalesce(p_max, 1), 20)) for update skip locked)
  update public.si_label_queue l set status = 'processing', started_at = now(), updated_at = now()
    from picked where l.id = picked.id
  returning l.id, l.bill_id, l.job;
end $$;

create or replace function public.si_robot_finish_labels(p_token text, p_id bigint, p_status text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.si_robot_ok(p_token) then raise exception 'bad robot token'; end if;
  if p_status not in ('done', 'failed') then raise exception 'bad status'; end if;
  update public.si_label_queue l set status = p_status, note = left(coalesce(p_note, ''), 400), finished_at = now(), updated_at = now()
   where l.id = p_id and l.status = 'processing';
end $$;
revoke all on function public.si_robot_claim_labels(text, int) from public;
revoke all on function public.si_robot_finish_labels(text, bigint, text, text) from public;
grant execute on function public.si_robot_claim_labels(text, int) to anon;
grant execute on function public.si_robot_finish_labels(text, bigint, text, text) to anon;

select count(*) as si_label_rows from public.si_label_queue;
