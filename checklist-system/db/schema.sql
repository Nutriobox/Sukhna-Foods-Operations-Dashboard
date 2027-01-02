-- Checklist system: database structure (PostgreSQL 15+).
-- Draft for the Day 6 architecture. Not applied to any server.
-- Ids that a phone can create offline are uuid made on the device.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- people and places
create table sites (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique,
  name          text not null,
  parent_id     uuid references sites(id),
  kind          text not null default 'site' check (kind in ('company','region','branch','site','area')),
  lat           double precision,
  lon           double precision,
  radius_m      integer check (radius_m > 0),
  timezone      text not null default 'Asia/Kolkata',
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

create table users (
  id            uuid primary key default gen_random_uuid(),
  employee_code text unique,
  full_name     text not null,
  phone         text unique,
  email         text unique,
  designation   text,
  status        text not null default 'active' check (status in ('invited','active','inactive')),
  is_agent      boolean not null default false,          -- service accounts for Agents 1, 2, 3
  created_at    timestamptz not null default now(),
  check (phone is not null or email is not null or is_agent)
);

create table roles (
  id          uuid primary key default gen_random_uuid(),
  key         text not null unique,                       -- admin, template_manager, site_manager, executor, verifier_1, verifier_2, viewer
  name        text not null,
  is_system   boolean not null default false
);

create table permissions (
  key         text primary key,                           -- for example template.publish, run.fill, run.verify_1
  area        text not null,
  description text not null
);

create table role_permissions (
  role_id        uuid not null references roles(id) on delete cascade,
  permission_key text not null references permissions(key) on delete cascade,
  primary key (role_id, permission_key)
);

-- a role is held either everywhere (site_id null) or at one site and everything under it
create table user_roles (
  id       uuid primary key default gen_random_uuid(),
  user_id  uuid not null references users(id) on delete cascade,
  role_id  uuid not null references roles(id) on delete cascade,
  site_id  uuid references sites(id) on delete cascade
);
create unique index user_roles_once on user_roles (user_id, role_id, coalesce(site_id, '00000000-0000-0000-0000-000000000000'));

create table groups (
  id    uuid primary key default gen_random_uuid(),
  name  text not null unique
);
create table group_members (
  group_id uuid not null references groups(id) on delete cascade,
  user_id  uuid not null references users(id) on delete cascade,
  primary key (group_id, user_id)
);

-- ---------------------------------------------------------------- templates and versions
create table templates (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  title       text not null,
  category    text,
  status      text not null default 'active' check (status in ('active','archived')),
  created_by  uuid references users(id),
  created_at  timestamptz not null default now()
);

create table template_versions (
  id            uuid primary key default gen_random_uuid(),
  template_id   uuid not null references templates(id),
  version       integer not null check (version > 0),
  status        text not null default 'draft' check (status in ('draft','published','retired')),
  definition    jsonb not null,                           -- sections and questions, see docs/04-architecture.md
  settings      jsonb not null default '{}'::jsonb,       -- verification levels, separation of duties, scoring, evidence rules
  checksum      text,                                     -- sha256 of definition, set on publish
  change_note   text,
  created_by    uuid references users(id),
  created_at    timestamptz not null default now(),
  published_by  uuid references users(id),
  published_at  timestamptz,
  unique (template_id, version),
  check (status = 'draft' or (published_at is not null and checksum is not null))
);
create unique index one_published_version on template_versions (template_id) where status = 'published';

create table template_access (
  id          uuid primary key default gen_random_uuid(),
  template_id uuid not null references templates(id) on delete cascade,
  group_id    uuid references groups(id) on delete cascade,
  site_id     uuid references sites(id) on delete cascade,
  role_id     uuid references roles(id) on delete cascade,
  check (num_nonnulls(group_id, site_id, role_id) = 1)
);

-- ---------------------------------------------------------------- schedules
create table schedules (
  id                uuid primary key default gen_random_uuid(),
  template_id       uuid not null references templates(id),
  name              text not null,
  frequency         text not null check (frequency in ('hourly','daily','weekly','monthly','quarterly','anytime')),
  days_of_week      smallint[] not null default '{1,2,3,4,5,6,7}',
  interval_hours    smallint check (interval_hours between 1 and 12),
  window_start      time,
  window_end        time,
  start_date        date not null,
  end_date          date,
  cutoff_minutes    integer not null default 0 check (cutoff_minutes >= 0),   -- how long after the slot ends it can still be submitted
  camera_only       boolean not null default true,
  one_user_per_site boolean not null default true,
  lock_to_starter   boolean not null default true,
  allow_reassign    boolean not null default false,
  active            boolean not null default true,
  created_by        uuid references users(id),
  created_at        timestamptz not null default now(),
  check (end_date is null or end_date >= start_date),
  check (frequency <> 'hourly' or (interval_hours is not null and window_start is not null and window_end is not null))
);
create table schedule_sites (
  schedule_id uuid not null references schedules(id) on delete cascade,
  site_id     uuid not null references sites(id),
  primary key (schedule_id, site_id)
);
create table schedule_assignees (
  schedule_id uuid not null references schedules(id) on delete cascade,
  user_id     uuid not null references users(id),
  primary key (schedule_id, user_id)
);

-- ---------------------------------------------------------------- runs (one filled checklist) and answers
create table runs (
  id                  uuid primary key,                   -- made on the device, so offline work keeps its id
  schedule_id         uuid references schedules(id),
  template_version_id uuid not null references template_versions(id),
  site_id             uuid not null references sites(id),
  slot_start          timestamptz not null,
  slot_end            timestamptz not null,
  due_at              timestamptz,
  status              text not null default 'in_progress' check (status in
                        ('scheduled','in_progress','needs_information','submitted','returned',
                         'first_verified','verified','rejected','missed','cancelled')),
  executor_id         uuid references users(id),
  filled_by_kind      text not null default 'person' check (filled_by_kind in ('person','agent')),
  started_at          timestamptz,
  submitted_at        timestamptz,
  score_earned        numeric,
  score_possible      numeric,
  rev                 integer not null default 1,         -- goes up by one on every accepted change
  created_at          timestamptz not null default now(),
  check (slot_end > slot_start)
);
create unique index one_run_per_slot on runs (schedule_id, site_id, slot_start)
  where schedule_id is not null and status <> 'cancelled';
create index runs_site_time on runs (site_id, slot_start desc);
create index runs_status on runs (status);

create table answers (
  id           uuid primary key,
  run_id       uuid not null references runs(id) on delete cascade,
  question_id  text not null,                             -- id inside the template version's definition
  status       text not null check (status in ('answered','missing_evidence','hidden')),
  value        jsonb,
  comment      text,
  basis        text,                                      -- how the answer was reached (for agent-filled answers)
  answered_by  uuid references users(id),
  answered_at  timestamptz not null default now(),
  rev          integer not null default 1,
  unique (run_id, question_id),
  check ((status = 'answered') = (value is not null))
);

create table evidence (
  id           uuid primary key,
  site_id      uuid not null references sites(id),
  kind         text not null check (kind in ('photo','reading','observation','record','signature','file')),
  tag          text,                                      -- photo tag, metric name, record source
  value        jsonb,
  sha256       text,
  storage_key  text,                                      -- object storage path for photos and files
  from_camera  boolean,
  lat          double precision,
  lon          double precision,
  captured_at  timestamptz not null,
  captured_by  uuid references users(id),
  device_id    uuid,
  received_at  timestamptz not null default now(),
  check (kind not in ('photo','file','signature') or (sha256 is not null and storage_key is not null))
);
create index evidence_site_time on evidence (site_id, captured_at desc);
create index evidence_sha on evidence (sha256) where sha256 is not null;

create table answer_evidence (
  answer_id   uuid not null references answers(id) on delete cascade,
  evidence_id uuid not null references evidence(id),
  use_as      text not null default 'support' check (use_as in ('support','photo','closure')),
  primary key (answer_id, evidence_id, use_as)
);

-- ---------------------------------------------------------------- verification, discrepancies, actions
create table verifications (
  id            uuid primary key default gen_random_uuid(),
  run_id        uuid not null references runs(id) on delete cascade,
  level         smallint not null check (level in (1, 2)),
  attempt       smallint not null default 1,
  run_rev       integer not null,                         -- the run revision that was checked
  verifier_id   uuid not null references users(id),
  verifier_kind text not null check (verifier_kind in ('person','agent')),
  result        text not null check (result in ('passed','returned_for_correction','verified','rejected')),
  report        jsonb not null,
  created_at    timestamptz not null default now(),
  unique (run_id, level, attempt)
);

create table discrepancies (
  id              uuid primary key default gen_random_uuid(),
  verification_id uuid not null references verifications(id) on delete cascade,
  run_id          uuid not null references runs(id) on delete cascade,
  question_id     text,
  category        text not null,
  severity        text not null check (severity in ('blocking','warning')),
  message         text not null,
  expected        jsonb,
  found           jsonb,
  status          text not null default 'open' check (status in ('open','corrected','waived')),
  resolved_by     uuid references users(id),
  resolved_at     timestamptz,
  resolve_note    text,
  check (status = 'open' or (resolved_by is not null and resolved_at is not null))
);
create index discrepancies_open on discrepancies (run_id) where status = 'open';

create table actions (
  id           uuid primary key default gen_random_uuid(),
  run_id       uuid references runs(id),
  question_id  text,
  site_id      uuid not null references sites(id),
  title        text not null,
  details      text,
  priority     text not null default 'medium' check (priority in ('low','medium','high')),
  status       text not null default 'open' check (status in ('proposed','open','in_progress','done','verified','cancelled')),
  assignee_id  uuid references users(id),
  due_at       timestamptz,
  created_by   uuid references users(id),
  created_at   timestamptz not null default now(),
  closed_by    uuid references users(id),
  closed_at    timestamptz,
  closure_note text,
  check (status not in ('done','verified') or (closed_by is not null and closed_at is not null))
);
create index actions_open on actions (site_id, status) where status in ('open','in_progress');

-- ---------------------------------------------------------------- devices and sync
create table devices (
  id           uuid primary key,
  user_id      uuid references users(id),
  platform     text not null check (platform in ('android','web')),
  app_version  text,
  last_seen_at timestamptz
);

-- every change a device sends carries its own id, so sending it twice changes nothing
create table sync_mutations (
  id          uuid primary key,                           -- made on the device
  device_id   uuid not null references devices(id),
  user_id     uuid not null references users(id),
  entity      text not null check (entity in ('run','answer','evidence','action')),
  entity_id   uuid not null,
  op          text not null check (op in ('upsert','submit','delete')),
  base_rev    integer,
  payload     jsonb not null,
  client_at   timestamptz not null,
  received_at timestamptz not null default now(),
  outcome     text not null check (outcome in ('applied','rejected_conflict','rejected_rule'))
);

-- server change feed that devices pull from ("give me everything after number N")
create table change_feed (
  seq        bigserial primary key,
  entity     text not null,
  entity_id  uuid not null,
  site_id    uuid,
  changed_at timestamptz not null default now()
);
create index change_feed_site on change_feed (site_id, seq);

-- ---------------------------------------------------------------- audit (append only)
create table audit_log (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  actor_id   uuid references users(id),
  actor_kind text not null check (actor_kind in ('person','agent','system')),
  action     text not null,
  entity     text not null,
  entity_id  uuid,
  before     jsonb,
  after      jsonb
);

-- ---------------------------------------------------------------- rules the database itself enforces
create function forbid_change() returns trigger language plpgsql as $$
begin
  raise exception '% on % is not allowed', tg_op, tg_table_name;
end $$;

create trigger audit_log_append_only before update or delete on audit_log
  for each row execute function forbid_change();

-- a published or retired template version can never be edited; only its status may move published -> retired
create function protect_template_version() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'a published template version cannot be deleted'; end if;
    return old;
  end if;
  if old.status <> 'draft' then
    if new.definition is distinct from old.definition or new.settings is distinct from old.settings
       or new.version <> old.version or new.template_id <> old.template_id or new.checksum is distinct from old.checksum then
      raise exception 'a published template version cannot be edited; make a new version';
    end if;
    if not (old.status = 'published' and new.status in ('published','retired')) and new.status <> old.status then
      raise exception 'template version status cannot go from % to %', old.status, new.status;
    end if;
  end if;
  return new;
end $$;
create trigger template_version_guard before update or delete on template_versions
  for each row execute function protect_template_version();

-- a run can start only on a published version
create function run_needs_published_version() returns trigger language plpgsql as $$
begin
  if (select status from template_versions where id = new.template_version_id) <> 'published' then
    raise exception 'a run can start only on a published template version';
  end if;
  return new;
end $$;
create trigger run_version_guard before insert on runs
  for each row execute function run_needs_published_version();

-- answers can change only while the run is open for filling or returned for correction
create function answers_locked_after_submit() returns trigger language plpgsql as $$
declare st text;
begin
  select status into st from runs where id = coalesce(new.run_id, old.run_id);
  if st not in ('in_progress','needs_information','returned') then
    raise exception 'answers of a run in status % cannot be changed', st;
  end if;
  return coalesce(new, old);
end $$;
create trigger answers_guard before insert or update or delete on answers
  for each row execute function answers_locked_after_submit();

-- a person cannot verify a run they filled, and the two levels need two different verifiers
create function verification_separation() returns trigger language plpgsql as $$
begin
  if exists (select 1 from runs r where r.id = new.run_id and r.executor_id = new.verifier_id) then
    raise exception 'the executor of a run cannot verify it';
  end if;
  if exists (select 1 from verifications v where v.run_id = new.run_id and v.level <> new.level and v.verifier_id = new.verifier_id) then
    raise exception 'first and second verification must be done by different verifiers';
  end if;
  return new;
end $$;
create trigger verification_guard before insert on verifications
  for each row execute function verification_separation();
