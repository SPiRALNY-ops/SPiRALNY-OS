-- Leads v2, R3: automations. What HighLevel's workflows did (welcome emails, appointment reminders,
-- follow-ups), run by Spiral OS. Additive only, and safe to run more than once.

-- An automation: what starts it, and its published versions. Each is Off, Test (runs beside
-- HighLevel and records what it would send, sending nothing) or On.
create table if not exists spiral.automations (
  id          uuid primary key default gen_random_uuid(),
  key         text not null unique check (key ~ '^[a-z][a-z0-9_]{1,59}$'),
  name        text not null check (length(btrim(name)) between 1 and 120),
  description text not null default '',
  mode        text not null default 'off' check (mode in ('off', 'test', 'on')),
  mode_changed_at timestamptz not null default now(),
  mode_changed_by uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Every published version, kept: a run follows the version it started on to the end.
create table if not exists spiral.automation_versions (
  id           uuid primary key default gen_random_uuid(),
  automation_id uuid not null references spiral.automations (id) on delete cascade,
  number       integer not null check (number > 0),
  definition   jsonb not null,   -- trigger, exits, steps (lib/automations/definition.ts)
  program      jsonb not null,   -- the steps compiled to a list the runner walks
  published_at timestamptz not null default now(),
  published_by uuid,
  unique (automation_id, number)
);

-- What happened to a lead, for automations to start or stop on. Written in the same transaction
-- as the change itself. `starts` is false for anything an import or a sync did, so bringing
-- 1,500 people over from HighLevel (or a nightly sync) never starts an automation.
create table if not exists spiral.automation_events (
  id           bigserial primary key,
  type         text not null,
  person_id    uuid not null references spiral.people (id) on delete cascade,
  data         jsonb not null default '{}',
  at           timestamptz not null default now(),
  starts       boolean not null default true,
  actor_id     uuid,            -- the team member who did it, if anyone
  cause_run_id uuid,            -- the automation run whose step did it (never starts its own automation)
  depth        integer not null default 0 check (depth >= 0),
  processed_at timestamptz
);
create index if not exists automation_events_pending_idx on spiral.automation_events (id) where processed_at is null;
create index if not exists automation_events_person_idx on spiral.automation_events (person_id, at desc);

-- One person going through one automation. `subject_key` tells runs apart when the same automation
-- can run for one person more than once (one run per appointment).
create table if not exists spiral.automation_runs (
  id            uuid primary key default gen_random_uuid(),
  automation_id uuid not null references spiral.automations (id) on delete cascade,
  version_id    uuid not null references spiral.automation_versions (id),
  person_id     uuid not null references spiral.people (id) on delete cascade,
  subject_key   text not null default '',
  test          boolean not null default false,   -- a Test-mode run: records what it would send
  status        text not null default 'active' check (status in ('active', 'done', 'exited', 'failed', 'canceled')),
  pc            integer not null default 0,       -- the next step to run (an index into the program)
  next_run_at   timestamptz not null default now(),
  due_at        timestamptz,                      -- when the current wait was meant to end (for "too late")
  locked_until  timestamptz,
  attempts      integer not null default 0,
  context       jsonb not null default '{}',      -- what started it: the form, the plan, the appointment
  depth         integer not null default 0,
  event_id      bigint,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  exit_reason   text,
  error         text
);
create unique index if not exists automation_runs_one_active on spiral.automation_runs (automation_id, person_id, subject_key) where status = 'active';
create index if not exists automation_runs_due_idx on spiral.automation_runs (next_run_at) where status = 'active';
create index if not exists automation_runs_person_idx on spiral.automation_runs (person_id, started_at desc);

-- What each run did, step by step, in words ("Sent “Welcome to SPiRALNY”", "Waited until 9:00 AM").
create table if not exists spiral.automation_run_log (
  id         bigserial primary key,
  run_id     uuid not null references spiral.automation_runs (id) on delete cascade,
  at         timestamptz not null default now(),
  step_id    text,
  kind       text not null check (kind in ('started', 'step', 'waiting', 'sent', 'would_send', 'skipped', 'missed', 'exited', 'done', 'failed', 'canceled')),
  detail     text not null default '',
  message_id uuid
);
create index if not exists automation_run_log_run_idx on spiral.automation_run_log (run_id, at);

-- When info@ was last read for replies (spiral.sync_state 'gmail_import_at', written by the mail
-- import): a step that stops on a reply waits until that's fresh.

alter table spiral.lead_events drop constraint if exists lead_events_kind_check;
alter table spiral.lead_events add constraint lead_events_kind_check check (kind in (
  'created', 'stage', 'field', 'contact', 'note', 'note_edited', 'note_deleted',
  'task_added', 'task_done', 'task_reopened', 'task_deleted', 'assigned', 'removed', 'restored',
  'tag_added', 'tag_removed', 'opted_out', 'opted_in', 'message_canceled', 'imported',
  'automation_started', 'automation_ended'));

alter table spiral.automations         enable row level security;
alter table spiral.automation_versions enable row level security;
alter table spiral.automation_events   enable row level security;
alter table spiral.automation_runs     enable row level security;
alter table spiral.automation_run_log  enable row level security;

revoke all on all tables in schema spiral from anon, authenticated;
revoke all on all sequences in schema spiral from anon, authenticated;
