-- Slip IDs for slips issued BEFORE the Slip ID existed (owner 1 Jan 2027). PREVIEW: not run on the live database yet.
-- Run once, right after sql/slip_ids.sql and BEFORE the dashboard code that prints the ID goes live, so old slips get
-- the lower numbers of their own day, in the order they were issued.
-- It only reads the existing tables and adds rows to slip_ids / slip_id_counters: no slip is printed, no print request,
-- challan, queue row or PACT entry is made or changed. Running it again changes nothing (each slip keeps its ID).
--
-- A slip counts as issued when it printed or is waiting to print (failed / cancelled prints were never issued).
-- Issue time = when the receipt was posted (challan slips: the slip printed right after the post), else the first
-- print request of that slip. The dashboard uses the same times when it meets an old slip this file missed.
-- FG job-wise slips also sit in Storage files; they are in print_requests too, so they are covered here.

do $$
declare r record; n integer := 0;
begin
  for r in
    with slips as (
      -- WIP challan slips printed by the office print program before 25 Dec (wip_print_jobs)
      select 'WIP' kind, upper(j.ref) || '-SLIP' ref, q.finished_at at1, coalesce(j.printed_at, j.created_at) at2,
             q.job_name job, q.batch::text batch, q.qty::text qty, q.pact_doc receipt, q.entry_id
        from wip_print_jobs j left join wip_pact_queue q on q.entry_id = j.entry_id
       where j.printed_at is not null or j.status = 'printed'
      union all
      -- every WIP / FG slip sent to a screen since 22 Dec (print_requests)
      select upper(p.kind), upper(p.ref), coalesce(wq.finished_at, fq.finished_at), p.created_at,
             coalesce(wq.job_name, fq.job_name), coalesce(wq.batch, fq.batch)::text, coalesce(wq.qty, fq.qty)::text,
             coalesce(wq.pact_doc, fq.pact_doc), coalesce(wq.entry_id, fq.entry_id)
        from print_requests p
        left join wip_pact_queue wq on p.kind = 'wip' and upper(p.ref) = upper(wq.ref) || '-SLIP'
        left join fg_pact_queue  fq on p.kind = 'fg'  and upper(p.ref) = upper(fq.ref) || '-SLIP'
       where p.kind in ('wip', 'fg') and p.ref ilike '%-SLIP' and p.ref not ilike 'TEST-%'
         and p.status not in ('failed', 'cancelled')
      union all
      -- FG challan slips printed by the office FG print program (fg_print_jobs, before the robot printed slips)
      select 'FG', upper(j.ref) || '-SLIP', q.finished_at, coalesce(j.printed_at, j.created_at),
             q.job_name, q.batch::text, q.qty::text, q.pact_doc, q.entry_id
        from fg_print_jobs j left join fg_pact_queue q on q.entry_id = j.entry_id
       where (j.printed_at is not null or j.status = 'printed') and j.ref ilike 'DASH-FG-%'
    )
    select kind, ref, coalesce(min(at1), min(at2)) issued_at,
           max(job) job, max(batch) batch, max(qty) qty, max(receipt) receipt, max(entry_id) entry_id
      from slips
     where kind in ('WIP', 'FG')
     group by kind, ref
     order by 3, 1, 2
  loop
    perform public.slip_id_for(r.kind, r.ref, r.issued_at,
      jsonb_strip_nulls(jsonb_build_object('job', r.job, 'batch', case when r.batch is null then null else 'Batch ' || r.batch end,
        'qty', r.qty, 'receipt', r.receipt, 'entry_id', r.entry_id::text, 'source', 'backfill 2027-01')), true);
    n := n + 1;
  end loop;
  raise notice 'slip IDs given to % earlier slips', n;
end $$;

-- check: select kind, issue_day, count(*), min(slip_id), max(slip_id) from slip_ids group by 1, 2 order by 2, 1;
