-- Newsletters: one email to many leads, written in Settings and sent from info@ through the same
-- outbox as every other email (the send gate, opt-outs, the daily limit), a few a minute so the
-- mailbox always keeps room for replies and automations. Each newsletter keeps who it was for
-- (taken when it starts) and which message went to each of them. An unsubscribe remembers the
-- message it came from, so a newsletter can say how many people it lost. Re-runnable and additive.

create table if not exists spiral.newsletters (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (length(btrim(name)) between 1 and 80),
  subject      text not null default '' check (length(subject) <= 200),
  body         text not null default '' check (length(body) <= 20000),
  -- {stages: [...], tags: [tag ids]}: who gets it (people on the board with an email, not opted out).
  audience     jsonb not null default '{"stages": ["new", "contacted", "thinking", "getting_license", "signed"], "tags": []}'::jsonb,
  status       text not null default 'draft' check (status in ('draft', 'scheduled', 'sending', 'sent', 'stopped', 'missed')),
  send_at      timestamptz,
  -- Why it stopped, was missed, or left people out, in words.
  note         text,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_by   uuid,
  updated_at   timestamptz not null default now(),
  scheduled_by uuid,
  started_at   timestamptz,
  finished_at  timestamptz,
  stopped_by   uuid
);
create index if not exists newsletters_due_idx on spiral.newsletters (send_at) where status in ('scheduled', 'sending');
create index if not exists newsletters_updated_idx on spiral.newsletters (updated_at desc);

create table if not exists spiral.newsletter_recipients (
  newsletter_id uuid not null references spiral.newsletters (id) on delete cascade,
  person_id     uuid not null references spiral.people (id) on delete cascade,
  email         text not null check (email = lower(email)),
  status        text not null default 'waiting' check (status in ('waiting', 'queued', 'skipped')),
  -- For 'skipped': opted_out, removed, email_changed, too_late, stopped, or the words of a fill problem.
  reason        text,
  message_id    uuid,
  queued_at     timestamptz,
  primary key (newsletter_id, person_id)
);
-- One email per address, even when two records share it.
create unique index if not exists newsletter_recipients_email_idx on spiral.newsletter_recipients (newsletter_id, email);
create index if not exists newsletter_recipients_waiting_idx on spiral.newsletter_recipients (newsletter_id) where status = 'waiting';
create index if not exists newsletter_recipients_person_idx on spiral.newsletter_recipients (person_id);
-- This minute's share: how many were handed to the outbox in the last minute.
create index if not exists newsletter_recipients_queued_idx on spiral.newsletter_recipients (queued_at) where status = 'queued';

alter table spiral.messages add column if not exists newsletter_id uuid;
create index if not exists messages_newsletter_idx on spiral.messages (newsletter_id) where newsletter_id is not null;
-- Replies to a newsletter are found by the message they answer.
create index if not exists messages_in_reply_to_idx on spiral.messages (in_reply_to) where in_reply_to is not null and direction = 'in';

alter table spiral.suppressions add column if not exists message_id uuid;
create index if not exists suppressions_message_idx on spiral.suppressions (message_id) where message_id is not null;

alter table spiral.newsletters enable row level security;
alter table spiral.newsletter_recipients enable row level security;
revoke all on all tables in schema spiral from anon, authenticated;
revoke all on all sequences in schema spiral from anon, authenticated;
