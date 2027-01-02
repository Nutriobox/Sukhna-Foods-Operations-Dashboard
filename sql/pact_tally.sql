-- ============================================================================
-- PACT to Tally: Sales invoices (page /pact-to-tally). Run once in the Supabase SQL editor of the dashboard project.
-- Safe to re-run. ADDITIVE ONLY: seven new tables and their functions. No existing table, row or function is changed.
--
--   pact_tally_jobs       one row per source invoice AND destination company (unique key), from approval to result
--   pact_tally_audit      append-only history: who, when, which invoice, which company, result, error
--   pact_tally_settings   confirmed links (PACT party / item -> Tally name) and posting choices, per destination company
--   pact_tally_connector  the Windows connector's last heartbeat, and the Tally masters it read
--   pact_tally_config     one row: posting off / test / live, the one company allowed, hash of the connector key (never the key)
--   pact_tally_samples    made-up invoices for testing (numbers FSIV-TEST/...); they can only go to a TEST company
--   pact_tally_commands   the only things the connector can be asked to do (fixed list, no free text / XML)
--
-- RLS on, no policies, no grants to anon / authenticated -> only the service key (the dashboard's own API) can use them.
-- Undo: drop table public.pact_tally_config, public.pact_tally_samples, public.pact_tally_commands, public.pact_tally_connector, public.pact_tally_settings,
--                  public.pact_tally_audit, public.pact_tally_jobs cascade;
--       drop function public.pact_tally_approve(jsonb), public.pact_tally_submit(uuid,text,text,jsonb),
--                     public.pact_tally_next(text), public.pact_tally_finish(uuid,text,jsonb),
--                     public.pact_tally_reconcile(uuid,text,jsonb);
-- ============================================================================
create table if not exists public.pact_tally_jobs (
  id                uuid primary key default gen_random_uuid(),
  source_company    text not null,
  branch            text not null,
  financial_year    text not null,
  register          text not null,
  document_id       text not null,
  dest_company_guid text not null,
  dest_company      text not null,
  invoice_date      date not null,
  party             text not null,
  total             numeric not null,
  fingerprint       text not null,          -- what was reviewed: source invoice + mapping + company
  voucher           jsonb not null,         -- the proposed voucher (structured, never XML)
  status            text not null default 'approved',
  approved_by       text not null,
  approved_at       timestamptz not null default now(),
  submitted_by      text,
  submitted_at      timestamptz,
  attempts          integer not null default 0,
  tally_guid        text,
  tally_master_id   text,
  tally_voucher_no  text,
  error             text,
  updated_at        timestamptz not null default now(),
  constraint pact_tally_jobs_status_ck check (status in
    ('approved','changed','queued','posting','verified','failed','unknown','review')),
  constraint pact_tally_jobs_one_per_invoice unique
    (source_company, branch, financial_year, register, document_id, dest_company_guid)
);
create table if not exists public.pact_tally_audit (
  id           bigserial primary key,
  at           timestamptz not null default now(),
  actor        text not null,
  event        text not null,
  document_id  text,
  dest_company text,
  job_id       uuid,
  status       text,
  voucher_ref  text,
  error        text,
  detail       jsonb
);
create index if not exists pact_tally_audit_doc_idx on public.pact_tally_audit (document_id, id desc);
create table if not exists public.pact_tally_settings (
  dest_company_guid text not null,
  key        text not null,                 -- party:<code> | item:<code> | role:<name> | choice:<name> | reference
  value      jsonb not null,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  primary key (dest_company_guid, key)
);
create table if not exists public.pact_tally_connector (
  id         text primary key,
  seen_at    timestamptz not null default now(),
  state      jsonb not null,
  masters    jsonb,
  masters_at timestamptz,
  vouchers    jsonb,
  vouchers_at timestamptz
);
create table if not exists public.pact_tally_commands (
  id         uuid primary key default gen_random_uuid(),
  op         text not null check (op in ('check','masters','vouchers','reference','import','reconcile','imports','books')),
  job_id     uuid references public.pact_tally_jobs(id),
  params     jsonb not null default '{}'::jsonb,
  status     text not null default 'queued' check (status in ('queued','running','done','failed','expired')),
  asked_by   text not null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  result     jsonb
);
create index if not exists pact_tally_commands_open_idx on public.pact_tally_commands (status, created_at);
-- one open import / reconcile per invoice, whatever is clicked
create unique index if not exists pact_tally_commands_one_open on public.pact_tally_commands (job_id)
  where job_id is not null and status in ('queued','running');

create table if not exists public.pact_tally_config (
  id                 integer primary key default 1 check (id = 1),
  write_mode         text not null default 'off' check (write_mode in ('off','test','live')),
  company_guid       text,                  -- the only Tally company a voucher may go to
  company_name       text,
  connector_key_hash text,                  -- sha-256 of the key in config.json on the Tally PC
  approvers          text[] not null default '{}',
  updated_at         timestamptz not null default now()
);
insert into public.pact_tally_config (id) values (1) on conflict (id) do nothing;
create table if not exists public.pact_tally_samples (
  id          bigserial primary key,
  voucher_no  text not null unique check (voucher_no like 'FSIV-TEST/%'),
  received_at timestamptz not null default now(),
  raw         jsonb not null
);
alter table public.pact_tally_config enable row level security;
alter table public.pact_tally_samples enable row level security;
revoke all on public.pact_tally_config, public.pact_tally_samples from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname='anon') then
    revoke all on public.pact_tally_config, public.pact_tally_samples from anon, authenticated;
    grant all on public.pact_tally_config, public.pact_tally_samples to service_role;
  end if;
end $$;
alter table public.pact_tally_jobs enable row level security;
alter table public.pact_tally_audit enable row level security;
alter table public.pact_tally_settings enable row level security;
alter table public.pact_tally_connector enable row level security;
alter table public.pact_tally_commands enable row level security;
revoke all on public.pact_tally_jobs, public.pact_tally_audit, public.pact_tally_settings,
              public.pact_tally_connector, public.pact_tally_commands from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname='anon') then
    revoke all on public.pact_tally_jobs, public.pact_tally_audit, public.pact_tally_settings,
      public.pact_tally_connector, public.pact_tally_commands from anon, authenticated;
  end if;
end $$;

-- Approve: makes the one row, or re-approves it after a change / failure. Never touches one that is on its way or posted.
create or replace function public.pact_tally_approve(p jsonb) returns jsonb language plpgsql set search_path = public as $$
declare j pact_tally_jobs; ok boolean := false;
begin
  insert into pact_tally_jobs as t (source_company, branch, financial_year, register, document_id, dest_company_guid,
      dest_company, invoice_date, party, total, fingerprint, voucher, approved_by)
  values (p->>'source_company', p->>'branch', p->>'financial_year', p->>'register', p->>'document_id', p->>'dest_company_guid',
      p->>'dest_company', (p->>'invoice_date')::date, p->>'party', (p->>'total')::numeric, p->>'fingerprint', p->'voucher', p->>'actor')
  on conflict on constraint pact_tally_jobs_one_per_invoice do update
    set fingerprint = excluded.fingerprint, voucher = excluded.voucher, party = excluded.party, total = excluded.total,
        invoice_date = excluded.invoice_date, dest_company = excluded.dest_company, approved_by = excluded.approved_by,
        approved_at = now(), status = 'approved', error = null, updated_at = now()
    where t.status in ('approved','changed','failed')
  returning * into j;
  if j.id is not null then
    ok := true;
    insert into pact_tally_audit (actor, event, document_id, dest_company, job_id, status)
      values (p->>'actor', 'approved', j.document_id, j.dest_company, j.id, j.status);
  else
    select * into j from pact_tally_jobs t where t.source_company = p->>'source_company' and t.branch = p->>'branch'
      and t.financial_year = p->>'financial_year' and t.register = p->>'register' and t.document_id = p->>'document_id'
      and t.dest_company_guid = p->>'dest_company_guid';
  end if;
  return jsonb_build_object('ok', ok, 'job', to_jsonb(j));
end $$;

-- Send: only one caller can move approved -> queued, so a double click makes one command.
create or replace function public.pact_tally_submit(p_job uuid, p_actor text, p_fingerprint text, p_params jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare j pact_tally_jobs; c uuid;
begin
  update pact_tally_jobs set status = 'queued', submitted_by = p_actor, submitted_at = now(), attempts = attempts + 1, updated_at = now()
    where id = p_job and status = 'approved' and fingerprint = p_fingerprint returning * into j;
  if j.id is null then
    select * into j from pact_tally_jobs where id = p_job;
    return jsonb_build_object('ok', false, 'job', to_jsonb(j));
  end if;
  insert into pact_tally_commands (op, job_id, params, asked_by)
    values ('import', j.id, coalesce(p_params,'{}'::jsonb) || jsonb_build_object('voucher', j.voucher, 'companyGuid', j.dest_company_guid), p_actor)
    returning id into c;
  insert into pact_tally_audit (actor, event, document_id, dest_company, job_id, status)
    values (p_actor, 'sent to connector', j.document_id, j.dest_company, j.id, 'queued');
  return jsonb_build_object('ok', true, 'job', to_jsonb(j), 'command', c);
end $$;

-- The connector takes one command. An import that has waited over 5 minutes is dropped, not run late.
-- A 'running' import is never handed out again: it goes to 'unknown' and must be reconciled first.
create or replace function public.pact_tally_next(p_connector text) returns jsonb language plpgsql set search_path = public as $$
declare c pact_tally_commands; x record;
begin
  for x in update pact_tally_commands set status = 'expired', finished_at = now()
      where status = 'queued' and created_at < now() - interval '5 minutes' returning job_id, op loop
    if x.op = 'import' then
      update pact_tally_jobs set status = 'failed', error = 'The connector did not pick it up within 5 minutes. Nothing was sent to Tally.', updated_at = now()
        where id = x.job_id and status = 'queued';
      insert into pact_tally_audit (actor, event, document_id, dest_company, job_id, status, error)
        select 'system', 'expired, not sent', document_id, dest_company, id, status, error from pact_tally_jobs where id = x.job_id;
    end if;
  end loop;
  for x in update pact_tally_commands set status = 'failed', finished_at = now()
      where status = 'running' and started_at < now() - interval '10 minutes' returning job_id, op loop
    if x.op = 'import' then
      update pact_tally_jobs set status = 'unknown', error = 'No result came back from the connector. Check Tally before trying again.', updated_at = now()
        where id = x.job_id and status = 'posting';
      insert into pact_tally_audit (actor, event, document_id, dest_company, job_id, status, error)
        select 'system', 'result lost', document_id, dest_company, id, status, error from pact_tally_jobs where id = x.job_id;
    end if;
  end loop;
  update pact_tally_commands set status = 'running', started_at = now()
    where id = (select id from pact_tally_commands where status = 'queued' order by created_at limit 1 for update skip locked)
    returning * into c;
  if c.id is null then return null; end if;
  if c.op = 'import' then
    update pact_tally_jobs set status = 'posting', updated_at = now() where id = c.job_id and status = 'queued';
  end if;
  return jsonb_build_object('id', c.id, 'op', c.op, 'params', c.params);
end $$;

-- Result of a command. outcome (import / reconcile): verified | failed | unknown | review
create or replace function public.pact_tally_finish(p_command uuid, p_connector text, p_result jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare c pact_tally_commands; o text := p_result->>'outcome'; j pact_tally_jobs;
begin
  select * into c from pact_tally_commands where id = p_command for update;
  if c.id is null then return jsonb_build_object('ok', false); end if;
  if c.status = 'done' then return jsonb_build_object('ok', true, 'repeat', true); end if;  -- same result sent twice
  update pact_tally_commands set status = 'done', finished_at = now(), result = p_result where id = c.id;
  if c.op in ('import','reconcile') then
    if o is null or o not in ('verified','failed','unknown','review') then o := 'unknown'; end if;
    update pact_tally_jobs set status = o, tally_guid = coalesce(p_result#>>'{voucher,guid}', tally_guid),
        tally_master_id = coalesce(p_result#>>'{voucher,masterId}', tally_master_id),
        tally_voucher_no = coalesce(p_result#>>'{voucher,number}', tally_voucher_no),
        error = case when o = 'verified' then null else left(coalesce(p_result->>'message','No reason given.'), 1000) end, updated_at = now()
      where id = c.job_id and status in ('queued','posting','unknown','review','failed') returning * into j;
    if j.id is not null then
      insert into pact_tally_audit (actor, event, document_id, dest_company, job_id, status, voucher_ref, error, detail)
        values (c.asked_by, case c.op when 'reconcile' then 'checked in Tally' else 'Tally result' end, j.document_id, j.dest_company,
          j.id, j.status, j.tally_voucher_no, j.error, p_result - 'raw');
    end if;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Ask Tally whether a job with an unclear result is there. This never posts anything.
create or replace function public.pact_tally_reconcile(p_job uuid, p_actor text, p_params jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare j pact_tally_jobs; c uuid;
begin
  select * into j from pact_tally_jobs where id = p_job and status in ('unknown','review');
  if j.id is null then return jsonb_build_object('ok', false); end if;
  insert into pact_tally_commands (op, job_id, params, asked_by)
    values ('reconcile', j.id, coalesce(p_params,'{}'::jsonb) || jsonb_build_object('voucher', j.voucher, 'companyGuid', j.dest_company_guid), p_actor)
    on conflict do nothing returning id into c;
  return jsonb_build_object('ok', c is not null, 'command', c);
end $$;

revoke all on function public.pact_tally_approve(jsonb), public.pact_tally_submit(uuid,text,text,jsonb), public.pact_tally_next(text),
  public.pact_tally_finish(uuid,text,jsonb), public.pact_tally_reconcile(uuid,text,jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname='service_role') then
    grant all on public.pact_tally_jobs, public.pact_tally_audit, public.pact_tally_settings, public.pact_tally_connector, public.pact_tally_commands to service_role;
    grant usage, select on sequence public.pact_tally_audit_id_seq to service_role;
    grant execute on function public.pact_tally_approve(jsonb), public.pact_tally_submit(uuid,text,text,jsonb), public.pact_tally_next(text),
      public.pact_tally_finish(uuid,text,jsonb), public.pact_tally_reconcile(uuid,text,jsonb) to service_role;
    revoke all on function public.pact_tally_approve(jsonb), public.pact_tally_submit(uuid,text,text,jsonb), public.pact_tally_next(text),
      public.pact_tally_finish(uuid,text,jsonb), public.pact_tally_reconcile(uuid,text,jsonb) from anon, authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Older sales invoices, only to look at: PACT's posted list (detail_fsi_snapshot) with its product lines (invoice_lines).
-- Both are kept by the existing sync; this only reads them. PACT's own feed, with prices and GST, starts on 27 Oct 2026.
create or replace function public.pact_tally_past(p_from text, p_to text, p_doc text default null) returns jsonb language sql stable set search_path = public as $$
  with l as (select r->>0 id, r->>1 party, left(r->>2, 10) d, nullif(r->>3, '')::int n
               from detail_fsi_snapshot, jsonb_array_elements(rows::jsonb) r
              where detail_fsi_snapshot.id = 1 and left(r->>2, 10) between p_from and p_to and (p_doc is null or r->>0 = p_doc)),
  g as (select l.id, x->>0 name, count(*) lines, sum((x->>1)::numeric) qty
          from l join invoice_lines i on i.kind = 'b2b' and i.doc_no = l.id, jsonb_array_elements(i.lines) x group by 1, 2),
  a as (select id, count(*) products, sum(lines) got,
               jsonb_agg(jsonb_build_object('name', name, 'lines', lines, 'qty', qty) order by lines desc, name) items from g group by 1)
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'party', l.party, 'date', l.d, 'sourceLines', l.n, 'products', coalesce(a.products, 0), 'got', coalesce(a.got, 0), 'items', coalesce(a.items, '[]'::jsonb)) order by l.d, l.id), '[]'::jsonb)
    from l left join a on a.id = l.id;
$$;
revoke all on function public.pact_tally_past(text, text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.pact_tally_past(text, text, text) from anon, authenticated;
    grant execute on function public.pact_tally_past(text, text, text) to service_role;
  end if;
end $$;

-- Dispatches older than the existing sync has (it started on 21 Sep 2026), read once from the same PACT report by .github/workflows/pact-old-outward.yml.
-- Kept apart, so that the Purchase tab and the dispatch report stay as they are.
create table if not exists public.pact_tally_old_outward (like public.pact_stock_outlet_outward including all);
alter table public.pact_tally_old_outward enable row level security;
revoke all on public.pact_tally_old_outward from anon, authenticated;
grant all on public.pact_tally_old_outward to service_role;
-- Stock Outward vouchers from PACT's own outward report (pact_stock_outlet_outward, filled by the existing sync). Read only.
create or replace function public.pact_tally_outward(p_from text, p_to text, p_doc text default null) returns jsonb language sql stable set search_path = public as $$
  with l as (select doc_no, doc_date::text d, coalesce(nullif(outlet_name, ''), transfer_location) party, product_name name, coalesce(rm_code, '') code, coalesce(unit, '') unit, outlet_qty qty, coalesce(batch_no, '') batch, id
               from (select * from pact_stock_outlet_outward union all select o.* from pact_tally_old_outward o where not exists (select 1 from pact_stock_outlet_outward n where n.doc_no = o.doc_no)) a
              where (p_doc is null and doc_date between p_from::date and p_to::date) or doc_no = p_doc),
  g as (select doc_no, name, unit, sum(qty) qty, min(id) i from l group by 1, 2, 3),
  p as (select doc_no, count(*) products, jsonb_agg(jsonb_build_object('name', name, 'qty', qty, 'unit', unit) order by i) items from g group by 1)
  select jsonb_build_object('last', (select max(scraped_at) from pact_stock_outlet_outward), 'first', (select min(d)::text from (select min(doc_date) d from pact_stock_outlet_outward union all select min(doc_date) from pact_tally_old_outward) f),
    'docs', coalesce((select jsonb_agg(x) from (select l.doc_no id, max(l.d) date, max(l.party) party, count(*) lines, p.products, p.items from l join p using (doc_no) group by l.doc_no, p.products, p.items) x), '[]'::jsonb));
$$;
revoke all on function public.pact_tally_outward(text, text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.pact_tally_outward(text, text, text) from anon, authenticated;
    grant execute on function public.pact_tally_outward(text, text, text) to service_role;
  end if;
end $$;

-- The same vouchers for the list: number, date and outlet only
create or replace function public.pact_tally_outward_list(p_from text, p_to text) returns jsonb language sql stable set search_path = public as $$
  with n as (select doc_no id, max(doc_date)::text date, max(coalesce(nullif(outlet_name, ''), transfer_location)) party from pact_stock_outlet_outward where doc_date between p_from::date and p_to::date group by 1),
  o as (select doc_no id, max(doc_date)::text date, max(coalesce(nullif(outlet_name, ''), transfer_location)) party from pact_tally_old_outward where doc_date between p_from::date and p_to::date group by 1)
  select jsonb_build_object('last', (select max(scraped_at) from pact_stock_outlet_outward), 'docs', coalesce((select jsonb_agg(x) from (select * from n union all select * from o where not exists (select 1 from pact_stock_outlet_outward s where s.doc_no = o.id)) x), '[]'::jsonb));
$$;
revoke all on function public.pact_tally_outward_list(text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.pact_tally_outward_list(text, text) from anon, authenticated;
    grant execute on function public.pact_tally_outward_list(text, text) to service_role;
  end if;
end $$;

-- 'imports' = read the vouchers the PACT import made in Tally (looks only)
alter table public.pact_tally_commands drop constraint if exists pact_tally_commands_op_check;
alter table public.pact_tally_commands add constraint pact_tally_commands_op_check check (op in ('check','masters','vouchers','reference','import','reconcile','imports','books'));

-- Sales / purchase / note vouchers of the demo company, month by month, only to compare them with PACT. Replaced by every new reading.
create table if not exists public.pact_tally_books (
  company_guid text not null, month text not null, command uuid not null, part int not null, rows jsonb not null, read_at timestamptz not null default now(),
  primary key (company_guid, month, command, part));
alter table public.pact_tally_books enable row level security;
revoke all on public.pact_tally_books from anon, authenticated;
do $$ begin if exists (select 1 from pg_roles where rolname='service_role') then grant all on public.pact_tally_books to service_role; end if; end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Automatic posting (owner, 30 Dec 2026). One row. `since`: only invoices dated on or after this day are posted by itself, never older ones.
-- edu: this Tally runs in Educational mode, which accepts only the 1st, 2nd and 31st. claim(): one run at a time, whoever asks.
create table if not exists public.pact_tally_auto (
  id          integer primary key default 1 check (id = 1),
  enabled     boolean not null default false,
  since       date not null default ((now() at time zone 'Asia/Kolkata')::date),
  edu         boolean not null default true,
  changed_by  text,
  changed_at  timestamptz not null default now(),
  lease_until timestamptz,
  last_run    timestamptz,
  last_result text,
  state       jsonb not null default '{}'::jsonb
);
insert into public.pact_tally_auto (id) values (1) on conflict (id) do nothing;
alter table public.pact_tally_auto enable row level security;
revoke all on public.pact_tally_auto from public;
create or replace function public.pact_tally_auto_claim() returns jsonb language plpgsql set search_path = public as $$
declare a pact_tally_auto;
begin
  update pact_tally_auto set lease_until = now() + interval '90 seconds' where id = 1 and enabled and (lease_until is null or lease_until < now()) returning * into a;
  return case when a.id is null then null else to_jsonb(a) end;
end $$;
revoke all on function public.pact_tally_auto_claim() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on public.pact_tally_auto from anon, authenticated;
    revoke all on function public.pact_tally_auto_claim() from anon, authenticated;
    grant all on public.pact_tally_auto to service_role;
    grant execute on function public.pact_tally_auto_claim() to service_role;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Ledger mapping (owner, 30 Dec 2026): PACT parties and the Tally ledger each belongs to. A person's choice stays in pact_tally_settings (party:<key>);
-- pact_tally_parties is the result of the last synchronisation and can always be made again. Nothing here writes to Tally or PACT.
alter table public.pact_tally_commands drop constraint if exists pact_tally_commands_op_check;
alter table public.pact_tally_commands add constraint pact_tally_commands_op_check check (op in ('check','masters','vouchers','reference','import','reconcile','imports','books','ledgers'));
-- Licence and bank lines printed at the foot of the Sales Invoice. The values are set in the database only: this repository is public.
alter table public.pact_tally_config add column if not exists invoice_footer text[] not null default '{}';
alter table public.pact_tally_config add column if not exists ledger_sync_at time not null default '04:00';   -- India time, every day
create table if not exists public.pact_tally_parties (
  company_guid text not null,
  key          text not null,                 -- party:<PACT code>, or party:<name> when PACT sends no code
  name         text not null,
  gstin        text not null default '',
  pan          text not null default '',
  kinds        text[] not null default '{}',  -- customer | vendor | outlet
  aliases      text[] not null default '{}',  -- other keys PACT uses for the same party
  status       text not null check (status in ('matched','review','unmatched')),
  confirmed    boolean not null default false,
  ledger       text not null default '',
  ledger_guid  text not null default '',
  ledger_gstin text not null default '',
  how          text not null default '',
  reason       text not null default '',
  hint         text not null default '',
  run          uuid not null,
  synced_at    timestamptz not null default now(),
  primary key (company_guid, key)
);
-- one ledger belongs to one party. The only exception is the same business entered twice in PACT (same GSTIN), confirmed by a person.
create unique index if not exists pact_tally_parties_one_ledger on public.pact_tally_parties (company_guid, ledger_guid) where status = 'matched' and ledger_guid <> '' and not confirmed;
create table if not exists public.pact_tally_ledger_syncs (
  id           uuid primary key default gen_random_uuid(),
  company_guid text not null,
  kind         text not null check (kind in ('automatic','manual')),
  slot         date,                          -- the day whose 4:00 AM run this is
  asked_by     text not null,
  status       text not null default 'waiting' check (status in ('waiting','running','done')),
  command_id   uuid,
  tries        integer not null default 0,
  error        text,
  asked_at     timestamptz not null default now(),
  next_try     timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  counts       jsonb
);
create unique index if not exists pact_tally_ledger_syncs_open on public.pact_tally_ledger_syncs (company_guid) where status <> 'done';
create unique index if not exists pact_tally_ledger_syncs_slot on public.pact_tally_ledger_syncs (company_guid, slot) where slot is not null;
create table if not exists public.pact_tally_ledger_base (company_guid text primary key, ledgers jsonb not null, feed_id bigint not null default 0, read_at timestamptz not null);   -- read_at: the last good reading, also when nothing changed
alter table public.pact_tally_ledger_base add column if not exists changes jsonb;   -- what was different in Tally the last time something was
alter table public.pact_tally_parties enable row level security;
alter table public.pact_tally_ledger_syncs enable row level security;
alter table public.pact_tally_ledger_base enable row level security;

/* Called at every sign of life of the connector (about every 5 seconds) and by the 4:00 AM cron: makes today's run when it is due, starts what is
   waiting, and puts a lost run back in the queue. The open-run index allows one at a time. p_ok = Tally answers with the right company. */
create or replace function public.pact_tally_ledger_tick(p_guid text, p_ok boolean, p_error text) returns void language plpgsql set search_path = public as $$
declare t time; due date; s pact_tally_ledger_syncs; c pact_tally_commands;
begin
  select ledger_sync_at into t from pact_tally_config where id = 1 and company_guid = p_guid;
  if t is null then return; end if;
  due := ((now() at time zone 'Asia/Kolkata') - t)::date;
  if not exists (select 1 from pact_tally_ledger_syncs where company_guid = p_guid and slot >= due) then
    update pact_tally_ledger_syncs set slot = due where company_guid = p_guid and status = 'waiting';     -- yesterday's run that never got through becomes today's
    if not found then
      insert into pact_tally_ledger_syncs (company_guid, kind, slot, asked_by) values (p_guid, 'automatic', due, '4:00 AM schedule') on conflict do nothing;
    end if;
  end if;
  select * into s from pact_tally_ledger_syncs where company_guid = p_guid and status <> 'done' for update skip locked;
  if s.id is null then return; end if;
  if s.status = 'running' then
    select * into c from pact_tally_commands where id = s.command_id;
    if c.id is null or c.status in ('failed','expired') or (c.status = 'done' and c.finished_at < now() - interval '2 minutes') or s.started_at < now() - interval '12 minutes' then
      update pact_tally_ledger_syncs set status = 'waiting', error = 'The connector did not finish the reading. It is tried again.', next_try = now() + interval '1 minute' where id = s.id;
    end if;
    return;
  end if;
  if not p_ok then
    update pact_tally_ledger_syncs set error = left(p_error, 500), next_try = now() where id = s.id and (error is distinct from left(p_error, 500) or next_try > now());
    return;
  end if;
  if s.next_try > now() then return; end if;
  insert into pact_tally_commands (op, params, asked_by) values ('ledgers', jsonb_build_object('sync', s.id), s.asked_by) returning * into c;
  update pact_tally_ledger_syncs set status = 'running', command_id = c.id, started_at = now(), tries = tries + 1 where id = s.id;
end $$;
/* "Sync from Tally". Pressed twice, or while the 4:00 AM run is open: the same run, started at once. */
create or replace function public.pact_tally_ledger_ask(p_guid text, p_actor text) returns jsonb language plpgsql set search_path = public as $$
declare s pact_tally_ledger_syncs;
begin
  insert into pact_tally_ledger_syncs (company_guid, kind, asked_by) values (p_guid, 'manual', p_actor) on conflict do nothing returning * into s;
  if s.id is not null then return jsonb_build_object('id', s.id, 'already', false); end if;
  update pact_tally_ledger_syncs set next_try = now() where company_guid = p_guid and status = 'waiting';
  select * into s from pact_tally_ledger_syncs where company_guid = p_guid and status <> 'done';
  return jsonb_build_object('id', s.id, 'already', true);
end $$;
/* Vendors of the older purchase history (names and GSTIN only). */
create or replace function public.pact_tally_old_vendors() returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (select distinct trim(vendor) as name, upper(trim(coalesce(vendor_gstin, ''))) as gstin from stock_inward_history where coalesce(trim(vendor), '') <> '') x $$;
revoke all on public.pact_tally_parties, public.pact_tally_ledger_syncs, public.pact_tally_ledger_base from public;
revoke all on function public.pact_tally_ledger_tick(text, boolean, text), public.pact_tally_ledger_ask(text, text), public.pact_tally_old_vendors() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on public.pact_tally_parties, public.pact_tally_ledger_syncs, public.pact_tally_ledger_base from anon, authenticated;
    revoke all on function public.pact_tally_ledger_tick(text, boolean, text), public.pact_tally_ledger_ask(text, text), public.pact_tally_old_vendors() from anon, authenticated;
    grant all on public.pact_tally_parties, public.pact_tally_ledger_syncs, public.pact_tally_ledger_base to service_role;
    grant execute on function public.pact_tally_ledger_tick(text, boolean, text), public.pact_tally_ledger_ask(text, text), public.pact_tally_old_vendors() to service_role;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- One current record per PACT document (owner, 30 Dec 2026). PACT sends a document many times; src/lib/pactTally/hits.ts joins the messages.
create table if not exists public.pact_tally_records (
  company        text not null,
  financial_year text not null,
  document_id    text not null,
  register       text not null check (register in ('sales','outward','order')),
  branch         text not null default '',
  doc_date       date,
  party_code     text not null default '',
  party_name     text not null default '',
  hits           integer not null default 0,
  log            jsonb not null default '[]'::jsonb,    -- every message: id, time, lines, what it changed
  first_at       timestamptz not null,
  last_at        timestamptz not null,                  -- the message of the current copy
  raw            jsonb not null,                        -- the current copy
  alt            jsonb,                                 -- the other possible copy while in doubt
  mode           text not null,
  doubt          text not null default '',
  sig            text not null default '',              -- quantities, to compare with sales orders
  content_key    text not null,
  updated_at     timestamptz not null default now(),
  primary key (company, financial_year, register, document_id)
);
create index if not exists pact_tally_records_date_idx on public.pact_tally_records (register, doc_date);
create index if not exists pact_tally_records_doc_idx on public.pact_tally_records (document_id);
create table if not exists public.pact_tally_feed (id text primary key, last_id bigint not null default 0, at timestamptz not null default now());
insert into public.pact_tally_feed (id) values ('pact'), ('test') on conflict do nothing;
-- made-up messages for end-to-end tests. Read only while the Tally company is a TEST company.
create table if not exists public.pact_tally_test_hits (
  id bigserial primary key, event text not null, voucher_no text not null check (voucher_no ~ '^(FSIV|SOT|FSOD)-TEST/'), received_at timestamptz not null default now(), raw jsonb not null
);
alter table public.pact_tally_records enable row level security;
alter table public.pact_tally_feed enable row level security;
alter table public.pact_tally_test_hits enable row level security;
/* After a correction: compare the voucher in Tally with the new content. Only looks; a voucher is never made here. */
create or replace function public.pact_tally_recheck(p_job uuid, p_actor text, p_voucher jsonb) returns jsonb language plpgsql set search_path = public as $$
declare j pact_tally_jobs; c uuid;
begin
  update pact_tally_jobs set status = 'review', voucher = p_voucher, error = 'PACT sent a correction after this voucher was posted. Tally is being compared with it.', updated_at = now()
    where id = p_job and status in ('verified','review') returning * into j;
  if j.id is null then return jsonb_build_object('ok', false); end if;
  insert into pact_tally_commands (op, job_id, params, asked_by) values ('reconcile', j.id, jsonb_build_object('voucher', p_voucher, 'companyGuid', j.dest_company_guid), p_actor)
    on conflict do nothing returning id into c;
  insert into pact_tally_audit (actor, event, document_id, dest_company, job_id, status, voucher_ref, error)
    values (p_actor, 'correction from PACT, not posted again', j.document_id, j.dest_company, j.id, 'review', j.tally_voucher_no, j.error);
  return jsonb_build_object('ok', c is not null);
end $$;
revoke all on public.pact_tally_records, public.pact_tally_feed, public.pact_tally_test_hits from public;
revoke all on function public.pact_tally_recheck(uuid, text, jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on public.pact_tally_records, public.pact_tally_feed, public.pact_tally_test_hits from anon, authenticated;
    revoke all on function public.pact_tally_recheck(uuid, text, jsonb) from anon, authenticated;
    grant all on public.pact_tally_records, public.pact_tally_feed, public.pact_tally_test_hits to service_role;
    grant usage, select on sequence public.pact_tally_test_hits_id_seq to service_role;
    grant execute on function public.pact_tally_recheck(uuid, text, jsonb) to service_role;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Auto-match (owner, 30 Dec 2026): one outlet under two PACT names may share its ledger; what was compared; one writer at a time.
alter table public.pact_tally_parties add column if not exists outlet text not null default '';
alter table public.pact_tally_parties add column if not exists evidence text[] not null default '{}';
drop index if exists public.pact_tally_parties_one_ledger;
create unique index pact_tally_parties_one_ledger on public.pact_tally_parties (company_guid, ledger_guid) where status = 'matched' and ledger_guid <> '' and not confirmed and outlet = '';
insert into public.pact_tally_feed (id) values ('mapping'), ('parties') on conflict do nothing;
create table if not exists public.pact_tally_map_locks (company_guid text primary key, by uuid, until timestamptz not null);
alter table public.pact_tally_map_locks enable row level security;
create or replace function public.pact_tally_map_lock(p_guid text, p_by uuid) returns boolean language plpgsql set search_path = public as $$
begin
  insert into pact_tally_map_locks as t values (p_guid, p_by, now() + interval '60 seconds') on conflict (company_guid) do update set by = excluded.by, until = excluded.until where t.until < now();
  return found;
end $$;
create or replace function public.pact_tally_map_unlock(p_guid text, p_by uuid) returns void language sql set search_path = public as $$ update pact_tally_map_locks set until = now() - interval '1 second' where company_guid = p_guid and by = p_by $$;
revoke all on public.pact_tally_map_locks from public;
revoke all on function public.pact_tally_map_lock(text, uuid), public.pact_tally_map_unlock(text, uuid) from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'service_role') then
  revoke all on public.pact_tally_map_locks from anon, authenticated; revoke all on function public.pact_tally_map_lock(text, uuid), public.pact_tally_map_unlock(text, uuid) from anon, authenticated;
  grant all on public.pact_tally_map_locks to service_role; grant execute on function public.pact_tally_map_lock(text, uuid), public.pact_tally_map_unlock(text, uuid) to service_role;
end if; end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Daily automation (owner, 30 Dec 2026): one run a day, step after step (src/lib/pactTally/daily.ts), and what the 5-minute watch saw.
create table if not exists public.pact_tally_daily (
  id          uuid primary key default gen_random_uuid(),
  day         date not null,
  kind        text not null default 'scheduled' check (kind in ('scheduled','test')),
  status      text not null default 'running' check (status in ('running','done','warning','failed','missed')),
  steps       jsonb not null default '[]'::jsonb,
  before      jsonb,
  report      jsonb,
  browser     jsonb,                              -- result of the Playwright check on the Tally PC
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  lease_until timestamptz not null default '2000-01-01'
);
create unique index if not exists pact_tally_daily_one_a_day on public.pact_tally_daily (day) where kind = 'scheduled';
create unique index if not exists pact_tally_daily_one_open on public.pact_tally_daily ((true)) where status = 'running';
create table if not exists public.pact_tally_watch (
  id bigserial primary key, at timestamptz not null default now(), item text not null, ok boolean not null, message text not null default ''
);
create index if not exists pact_tally_watch_item_idx on public.pact_tally_watch (item, id desc);
alter table public.pact_tally_daily enable row level security;
alter table public.pact_tally_watch enable row level security;
revoke all on public.pact_tally_daily, public.pact_tally_watch from public;
insert into public.pact_tally_feed (id) values ('watch') on conflict do nothing;
do $$ begin if exists (select 1 from pg_roles where rolname = 'service_role') then
  revoke all on public.pact_tally_daily, public.pact_tally_watch from anon, authenticated;
  grant all on public.pact_tally_daily, public.pact_tally_watch to service_role; grant usage, select on sequence public.pact_tally_watch_id_seq to service_role;
end if; end $$;

-- HSN of PACT products for the printed Stock Outward (31 Dec 2026). PACT's dispatch message has no HSN. '-' = PACT itself prints '-'. Used by the View page only.
create table if not exists public.pact_tally_hsn (code text primary key, name_key text not null, hsn text not null check (hsn ~ '^(-|\d{3,8})$'), source text not null, updated_at timestamptz not null default now());
create index if not exists pact_tally_hsn_name on public.pact_tally_hsn (name_key);
alter table public.pact_tally_hsn enable row level security;
revoke all on public.pact_tally_hsn from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on public.pact_tally_hsn from anon, authenticated; grant all on public.pact_tally_hsn to service_role; end if; end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Older documents, looked at in small batches, only for a TEST company (owner, 1 Jan 2027). Nothing here is used for a real company.
-- Switch on: update pact_tally_auto set history_from = '2026-04-01' where id = 1;   off: set it to null.
alter table public.pact_tally_auto add column if not exists history_from date;
create table if not exists public.pact_tally_history (
  document_id text primary key, register text not null check (register in ('sales','outward')), doc_date date not null, party text not null default '',
  total numeric, status text not null default 'new' check (status in ('new','pending','ready','sent','posted')), why jsonb not null default '[]'::jsonb,
  checked_at timestamptz, next_at timestamptz not null default now());
create index if not exists pact_tally_history_next on public.pact_tally_history (next_at, doc_date desc);
create table if not exists public.pact_tally_codes (name_key text not null, code text not null, primary key (name_key, code));
alter table public.pact_tally_history enable row level security;
alter table public.pact_tally_codes enable row level security;
create or replace function public.pact_tally_code_list() returns jsonb language sql stable set search_path = public as $$
  with a as (select name_key n, code from pact_tally_codes union select name_key, code from pact_tally_hsn where code <> ''
    union select lower(btrim(regexp_replace(i->>'name', '\s+', ' ', 'g'))), btrim(i->>'code') from pact_tally_records, jsonb_array_elements(raw->'items') i where register in ('sales','outward') and branch <> 'TEST' and btrim(coalesce(i->>'code','')) <> '')
  select coalesce(jsonb_object_agg(n, c), '{}'::jsonb) from (select n, min(code) c from a where n <> '' group by n having count(distinct code) = 1) x;
$$;
create or replace function public.pact_tally_outward_heads(p_ids text[]) returns jsonb language sql stable set search_path = public as $$
  with a as (select * from pact_stock_outlet_outward where doc_no = any(p_ids) union all select o.* from pact_tally_old_outward o where o.doc_no = any(p_ids) and not exists (select 1 from pact_stock_outlet_outward n where n.doc_no = o.doc_no))
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (select doc_no id, max(doc_date)::text date, count(distinct doc_date) dates, sum(coalesce(outlet_qty,0)) qty, max(coalesce(nullif(outlet_name,''),transfer_location)) party from a group by 1) x;
$$;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on public.pact_tally_history, public.pact_tally_codes from public, anon, authenticated;
    revoke all on function public.pact_tally_code_list() from public, anon, authenticated;
    revoke all on function public.pact_tally_outward_heads(text[]) from public, anon, authenticated;
    grant all on public.pact_tally_history, public.pact_tally_codes to service_role;
    grant execute on function public.pact_tally_code_list() to service_role;
    grant execute on function public.pact_tally_outward_heads(text[]) to service_role;
  end if;
end $$;
insert into public.pact_tally_history (document_id, register, doc_date, party)
  select id, 'outward', d, p from (select doc_no id, max(doc_date) d, max(coalesce(nullif(outlet_name,''),transfer_location)) p from (select * from pact_stock_outlet_outward union all select * from pact_tally_old_outward) a group by 1) x where d < (select since from pact_tally_auto where id = 1) on conflict do nothing;
insert into public.pact_tally_history (document_id, register, doc_date, party)
  select r->>0, 'sales', left(r->>2,10)::date, r->>1 from detail_fsi_snapshot, jsonb_array_elements(rows::jsonb) r where id = 1 and left(r->>2,10) >= '2026-10-27' and left(r->>2,10)::date < (select since from pact_tally_auto where id = 1) on conflict do nothing;

-- 2 Jan 2027: what PACT left out of a dispatch, from PACT's own other records (src/lib/pactTally/recover.ts)
create table if not exists public.pact_tally_sources(name text primary key, kind text not null, period text, rows integer, data jsonb, read_at timestamptz not null default now());
alter table public.pact_tally_sources enable row level security; revoke all on public.pact_tally_sources from anon, authenticated;
create table if not exists public.pact_tally_batch_costs(code text not null, batch_key text not null, rate numeric not null, doc_no text not null, doc_date text, source text not null, primary key(code,batch_key,doc_no));
alter table public.pact_tally_batch_costs enable row level security; revoke all on public.pact_tally_batch_costs from anon, authenticated;
create or replace function public.pact_tally_recovery() returns jsonb language sql stable security definer set search_path=public as $$
 select jsonb_build_object(
  'costs',(select coalesce(jsonb_object_agg(k,v),'{}') from (select code||'|'||batch_key k, jsonb_build_array(max(rate),min(doc_no)) v from pact_tally_batch_costs group by code,batch_key having count(distinct rate)=1) c),
  'units',(select coalesce(jsonb_object_agg(code,jsonb_build_array(nm,u)),'{}') from (
     select r->>0 code, max(r->>1) nm, (array_agg(jsonb_build_array(r->2,r->3,r->4,r->5,r->6)))[1] u from (select data::jsonb d from costing_snapshots where report='pm' and status='ok' order by id desc limit 1) s, jsonb_array_elements(d) with ordinality x(r,o)
     where o>1 and coalesce(r->>0,'')<>'' group by 1 having count(distinct jsonb_build_array(r->2,r->3,r->4,r->5,r->6))=1) p))
$$;
revoke all on function public.pact_tally_recovery() from public, anon, authenticated; grant execute on function public.pact_tally_recovery() to service_role;

-- 2 Jan 2027: sales invoices before 27 Oct 2026, from PACT's own "Detail Factory Sales Invoices" report (scripts/read-pact-report.js, READ_KEEP=sales)
create table if not exists public.pact_tally_old_sales(doc_no text primary key, doc_date date not null, party text, raw jsonb not null, report jsonb, source text not null, read_at timestamptz not null);
alter table public.pact_tally_old_sales enable row level security; revoke all on public.pact_tally_old_sales from anon, authenticated;
-- ---------------------------------------------------------------------------------------------------------------------
-- "Edit & Approve" (owner, 2 Jan 2027): one row for every manual approval, never changed or deleted afterwards. The result stays with the command and the job.
create table if not exists public.pact_tally_manual (
  id                uuid primary key default gen_random_uuid(),
  job_id            uuid not null references public.pact_tally_jobs(id),
  command_id        uuid not null references public.pact_tally_commands(id),
  register          text not null,
  document_id       text not null,
  dest_company_guid text not null,
  dest_company      text not null,
  approved_by       text not null,
  approved_at       timestamptz not null default now(),
  reason            text not null check (length(btrim(reason)) >= 5),
  original          jsonb not null,         -- what PACT sent
  edited            jsonb not null,         -- what was approved
  changes           jsonb not null,
  overridden        jsonb not null          -- what the automatic checks had said
);
create index if not exists pact_tally_manual_doc_idx on public.pact_tally_manual (dest_company_guid, register, document_id, approved_at desc);
alter table public.pact_tally_manual enable row level security;
revoke all on public.pact_tally_manual from public;
create or replace function public.pact_tally_manual_keep() returns trigger language plpgsql set search_path = public as $$
begin raise exception 'The approval history cannot be changed.'; end $$;
drop trigger if exists pact_tally_manual_keep on public.pact_tally_manual;
create trigger pact_tally_manual_keep before update or delete on public.pact_tally_manual for each row execute function public.pact_tally_manual_keep();

-- Approve and send in one step, so that neither a second click nor the automatic posting can come between. ok = false: there is a voucher, or one is on its way.
-- p.gone = the server has just read Tally and the earlier manual voucher is not there any more.
create or replace function public.pact_tally_manual_push(p jsonb) returns jsonb language plpgsql set search_path = public as $$
declare j pact_tally_jobs; c uuid; m uuid;
begin
  perform pg_advisory_xact_lock(hashtext('pact_tally ' || (p->>'dest_company_guid') || (p->>'document_id')));
  if coalesce(p#>>'{voucher,optional}', '') <> 'true' or coalesce(p#>>'{voucher,manual}', '') <> 'true' then raise exception 'Only an optional voucher.'; end if;
  if not exists (select 1 from pact_tally_config where id = 1 and write_mode = 'test' and company_guid = p->>'dest_company_guid' and company_name = p->>'dest_company') then raise exception 'This company is not allowed.'; end if;
  select * into j from pact_tally_jobs t where t.dest_company_guid = p->>'dest_company_guid' and t.register = p->>'register' and t.document_id = p->>'document_id'
    and not (t.status in ('approved','changed','failed') or (t.status = 'verified' and coalesce(p->>'gone', '') = 'true' and coalesce(t.voucher->>'manual', '') = 'true')) limit 1;
  if j.id is not null then return jsonb_build_object('ok', false, 'job', to_jsonb(j)); end if;
  insert into pact_tally_jobs as t (source_company, branch, financial_year, register, document_id, dest_company_guid, dest_company, invoice_date, party, total, fingerprint, voucher, approved_by, status, submitted_by, submitted_at, attempts)
  values (p->>'source_company', p->>'branch', p->>'financial_year', p->>'register', p->>'document_id', p->>'dest_company_guid', p->>'dest_company', (p->>'invoice_date')::date, p->>'party', (p->>'total')::numeric,
      p->>'fingerprint', p->'voucher', p->>'actor', 'queued', p->>'actor', now(), 1)
  on conflict on constraint pact_tally_jobs_one_per_invoice do update
    set fingerprint = excluded.fingerprint, voucher = excluded.voucher, party = excluded.party, total = excluded.total, invoice_date = excluded.invoice_date, dest_company = excluded.dest_company,
        approved_by = excluded.approved_by, approved_at = now(), status = 'queued', submitted_by = excluded.submitted_by, submitted_at = now(), attempts = t.attempts + 1,
        tally_guid = null, tally_master_id = null, tally_voucher_no = null, error = null, updated_at = now()
  returning * into j;
  insert into pact_tally_commands (op, job_id, params, asked_by) values ('import', j.id, jsonb_build_object('voucher', j.voucher, 'companyGuid', j.dest_company_guid), p->>'actor') returning id into c;
  insert into pact_tally_manual (job_id, command_id, register, document_id, dest_company_guid, dest_company, approved_by, reason, original, edited, changes, overridden)
    values (j.id, c, j.register, j.document_id, j.dest_company_guid, j.dest_company, p->>'actor', p->>'reason', p->'original', p->'edited', p->'changes', p->'overridden') returning id into m;
  insert into pact_tally_audit (actor, event, document_id, dest_company, job_id, status, detail)
    values (p->>'actor', 'manually approved, sent as Optional', j.document_id, j.dest_company, j.id, 'queued', jsonb_build_object('manual', m, 'reason', p->>'reason'));
  return jsonb_build_object('ok', true, 'job', to_jsonb(j), 'manual', m);
end $$;

-- The approvals of one document with what came of each (p_doc), or the last one of every document of a register for the list (p_doc null).
create or replace function public.pact_tally_manual_list(p_guid text, p_register text, p_doc text default null) returns jsonb language sql stable set search_path = public as $$
  with m as (select m.*, row_number() over (partition by m.document_id order by m.approved_at desc) k from pact_tally_manual m where m.dest_company_guid = p_guid and m.register = p_register and (p_doc is null or m.document_id = p_doc))
  select coalesce(jsonb_agg(jsonb_build_object('doc', m.document_id, 'by', m.approved_by, 'at', m.approved_at, 'reason', m.reason, 'last', m.k = 1, 'command', c.status,
      'status', case when m.k = 1 then j.status else coalesce(c.result->>'outcome', c.status) end, 'error', case when m.k = 1 then j.error else c.result->>'message' end, 'updated', coalesce(case when m.k = 1 then j.updated_at end, c.finished_at),
      'voucher', coalesce(case when m.k = 1 then j.tally_voucher_no end, c.result#>>'{voucher,number}'), 'type', c.result#>>'{voucher,type}', 'optional', c.result#>'{voucher,optional}', 'date', j.invoice_date, 'total', m.edited->'total')
      || case when p_doc is null then '{}'::jsonb else jsonb_build_object('changes', m.changes, 'overridden', m.overridden, 'original', m.original, 'edited', m.edited) end order by m.approved_at desc), '[]'::jsonb)
    from m join pact_tally_jobs j on j.id = m.job_id left join pact_tally_commands c on c.id = m.command_id where p_doc is not null or m.k = 1;
$$;
revoke all on function public.pact_tally_manual_push(jsonb), public.pact_tally_manual_list(text, text, text), public.pact_tally_manual_keep() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on public.pact_tally_manual from anon, authenticated; grant select, insert on public.pact_tally_manual to service_role;
    revoke all on function public.pact_tally_manual_push(jsonb), public.pact_tally_manual_list(text, text, text), public.pact_tally_manual_keep() from anon, authenticated;
    grant execute on function public.pact_tally_manual_push(jsonb), public.pact_tally_manual_list(text, text, text) to service_role;
  end if;
end $$;
