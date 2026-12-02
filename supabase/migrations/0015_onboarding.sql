-- Leads v2 R4: onboarding. A sent Welcome form waits for someone on the team to approve it (each
-- Google account is a paid seat), then Spiral OS sets up what that form's plan gets: a Google
-- Workspace account and its group, a SPiRALNY Cloud (WordPress) login, and the emails. Each step
-- is recorded so a retry never makes anything twice. Re-runnable and additive.

create table if not exists spiral.onboardings (
  id              uuid primary key default gen_random_uuid(),
  person_id       uuid not null references spiral.people (id) on delete cascade,
  submission_id   uuid unique references spiral.form_submissions (id) on delete set null,
  form_slug       text not null,
  form_name       text not null,
  accounts        text[] not null default '{}',     -- what this plan gets: google, wordpress
  first_name      text not null,
  last_name       text not null,
  personal_email  text,
  phone           text,                             -- 10 digits, like people.phone
  bio             text,
  photo_file_id   uuid references spiral.files (id) on delete set null,
  -- The password's SHA-512 crypt hash, encrypted with APP_ENCRYPTION_KEY. Never the password.
  -- Cleared once Google has it, when the onboarding is declined, or after 30 days waiting.
  password_crypt  text,
  google_email    text,                             -- proposed, then the account made
  status          text not null default 'waiting'
                  check (status in ('waiting', 'approved', 'working', 'done', 'needs_attention', 'declined')),
  steps           jsonb not null default '{}'::jsonb,
  attempts        integer not null default 0,
  last_error      text,
  next_try_at     timestamptz,
  locked_until    timestamptz,
  approved_by     uuid,
  approved_at     timestamptz,
  declined_by     uuid,
  declined_at     timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists onboardings_status_idx on spiral.onboardings (status, next_try_at);
create index if not exists onboardings_person_idx on spiral.onboardings (person_id);

alter table spiral.lead_events drop constraint if exists lead_events_kind_check;
alter table spiral.lead_events add constraint lead_events_kind_check check (kind in (
  'created', 'stage', 'field', 'contact', 'note', 'note_edited', 'note_deleted',
  'task_added', 'task_done', 'task_reopened', 'task_deleted', 'assigned', 'removed', 'restored',
  'tag_added', 'tag_removed', 'opted_out', 'opted_in', 'message_canceled', 'imported',
  'automation_started', 'automation_ended', 'onboarding'));

alter table spiral.onboardings enable row level security;
revoke all on all tables in schema spiral from anon, authenticated;
revoke all on all sequences in schema spiral from anon, authenticated;
