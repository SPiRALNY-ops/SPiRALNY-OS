-- Leads v2, R2: the HighLevel import. Spiral OS only reads from HighLevel; this keeps what it
-- reads. Additive only, and safe to run more than once.

-- Every HighLevel contact as last read: the archive, who came across to Leads and why, and the
-- opt-outs. Prospect lists (the Indeed and student imports) stay here, off the board. Never holds a
-- password: HighLevel's "Create your Password" field, and anything named like a password, is
-- dropped before anything is written (lib/highlevel/map.ts).
create table if not exists spiral.highlevel_contacts (
  contact_id    text primary key,
  person_id     uuid references spiral.people (id) on delete set null,
  full_name     text,
  email         text,
  phone         text,                         -- as HighLevel has it (E.164)
  tags          text[] not null default '{}',
  source        text,
  state         text,                         -- their address's state, as typed
  assigned_user text,                         -- the HighLevel user they're assigned to
  opted_out     text[] not null default '{}', -- channels HighLevel won't contact them on: email, sms, call
  date_added    timestamptz,
  date_updated  timestamptz,
  last_activity timestamptz,
  fields        jsonb not null default '{}',  -- custom fields by their HighLevel name
  reasons       text[] not null default '{}', -- why they come across (empty: archive only)
  facts         jsonb not null default '{}',  -- what HighLevel shows happened (forms, meetings, messages)
  imported_at   timestamptz,                  -- first brought over to Leads
  synced_at     timestamptz,                  -- their messages, notes and appointments last copied
  read_at       timestamptz not null default now()
);
create index if not exists highlevel_contacts_person_idx on spiral.highlevel_contacts (person_id) where person_id is not null;
create index if not exists highlevel_contacts_pending_idx on spiral.highlevel_contacts (contact_id) where cardinality(reasons) > 0;

-- One row per import or change check, for Settings ("Last checked 4 minutes ago").
create table if not exists spiral.highlevel_runs (
  id           bigserial primary key,
  kind         text not null check (kind in ('preview', 'import', 'changes')),
  status       text not null default 'running' check (status in ('running', 'done', 'error', 'paused')),
  phase        text,
  cursor       jsonb,                          -- where the current phase is, so a later slice resumes
  progress     jsonb not null default '{}',    -- { done, total } of the current phase
  counts       jsonb not null default '{}',
  error        text,
  started_by   uuid,
  started_at   timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  finished_at  timestamptz
);
create index if not exists highlevel_runs_started_idx on spiral.highlevel_runs (started_at desc);
create unique index if not exists highlevel_runs_one_running on spiral.highlevel_runs ((true)) where status = 'running';

-- Files HighLevel holds that are still to be copied (a form's photo upload, a texted picture).
create table if not exists spiral.highlevel_file_queue (
  url        text primary key,
  person_id  uuid references spiral.people (id) on delete cascade,
  target     jsonb not null,           -- { type: 'submission' | 'message', id, label }
  copied_at  timestamptz,
  file_id    uuid,
  error      text,
  attempts   integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists highlevel_file_queue_pending_idx on spiral.highlevel_file_queue (created_at) where copied_at is null;

-- Forms filled in HighLevel (Contact, Welcome...): the answers in the form's order, never a
-- password; uploads point at our own copy in spiral.files.
create table if not exists spiral.highlevel_submissions (
  id           text primary key,
  person_id    uuid references spiral.people (id) on delete cascade,
  contact_id   text,
  form_id      text,
  form_name    text,
  submitted_at timestamptz not null,
  answers      jsonb not null default '[]'     -- [{ label, value }] or [{ label, file: { id, name } }]
);
create index if not exists highlevel_submissions_person_idx on spiral.highlevel_submissions (person_id, submitted_at desc);

-- Appointments: copied from HighLevel's calendars now; Marcel's Google Calendar adds its own later.
create table if not exists spiral.appointments (
  id          uuid primary key default gen_random_uuid(),
  person_id   uuid not null references spiral.people (id) on delete cascade,
  source      text not null check (source in ('highlevel', 'google')),
  external_id text not null,
  calendar    text,
  title       text,
  starts_at   timestamptz not null,
  ends_at     timestamptz,
  status      text not null check (status in ('booked', 'confirmed', 'showed', 'no_show', 'canceled')),
  location    text,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (source, external_id)
);
create index if not exists appointments_person_idx on spiral.appointments (person_id, starts_at desc);
create index if not exists appointments_upcoming_idx on spiral.appointments (starts_at) where status in ('booked', 'confirmed');

-- Files kept on a lead (a professional photo from a Welcome form, an upload). The bytes live in
-- storage (lib/storage), this is the record. One copy per source file.
create table if not exists spiral.files (
  id           uuid primary key default gen_random_uuid(),
  person_id    uuid references spiral.people (id) on delete cascade,
  storage_path text not null unique,
  filename     text not null,
  content_type text not null,
  size_bytes   integer not null check (size_bytes >= 0),
  sha256       text not null,
  source       text not null check (source in ('highlevel', 'upload')),
  source_ref   text,          -- HighLevel's document id or address it was copied from
  label        text,          -- where it came from, in words ("Upload your Professional Photo")
  created_at   timestamptz not null default now()
);
create unique index if not exists files_source_key on spiral.files (source, source_ref) where source_ref is not null;
create index if not exists files_person_idx on spiral.files (person_id);

-- Notes written in HighLevel come across as notes, by their author's name; nobody can edit them
-- here unless that author has a Spiral OS login. Long HighLevel notes are kept whole.
alter table spiral.lead_notes add column if not exists source text;
alter table spiral.lead_notes add column if not exists external_id text;
alter table spiral.lead_notes add column if not exists author_name text;
alter table spiral.lead_notes drop constraint if exists lead_notes_source_check;
alter table spiral.lead_notes add constraint lead_notes_source_check check (source in ('highlevel'));
alter table spiral.lead_notes drop constraint if exists lead_notes_body_check;
alter table spiral.lead_notes add constraint lead_notes_body_check
  check (length(body) between 1 and 5000 or (source is not null and length(body) between 1 and 100000));
create unique index if not exists lead_notes_external_key on spiral.lead_notes (source, external_id) where external_id is not null;

-- Calls (copied from HighLevel now; Twilio Voice later) and messages copied from HighLevel.
alter table spiral.messages add column if not exists call_seconds integer check (call_seconds >= 0);
alter table spiral.messages add column if not exists call_result text
  check (call_result in ('answered', 'no_answer', 'busy', 'voicemail', 'failed', 'canceled'));
alter table spiral.messages add column if not exists imported_at timestamptz;

alter table spiral.lead_events drop constraint if exists lead_events_kind_check;
alter table spiral.lead_events add constraint lead_events_kind_check check (kind in (
  'created', 'stage', 'field', 'contact', 'note', 'note_edited', 'note_deleted',
  'task_added', 'task_done', 'task_reopened', 'task_deleted', 'assigned', 'removed', 'restored',
  'tag_added', 'tag_removed', 'opted_out', 'opted_in', 'message_canceled', 'imported'));

alter table spiral.highlevel_contacts    enable row level security;
alter table spiral.highlevel_runs        enable row level security;
alter table spiral.highlevel_file_queue  enable row level security;
alter table spiral.highlevel_submissions enable row level security;
alter table spiral.appointments          enable row level security;
alter table spiral.files                 enable row level security;

revoke all on all tables in schema spiral from anon, authenticated;
revoke all on all sequences in schema spiral from anon, authenticated;
