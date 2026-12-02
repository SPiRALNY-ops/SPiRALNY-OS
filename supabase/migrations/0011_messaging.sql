-- Leads v2, R1: sending and conversations (email through Spiral NY's Google Workspace as info@,
-- texts through Twilio), opt-outs, tags, custom fields, message templates and settings.
-- Additive only, and safe to run more than once.

-- People can now also come in by texting Spiral NY's number.
alter table spiral.people drop constraint if exists people_origin_check;
alter table spiral.people add constraint people_origin_check
  check (origin in ('website', 'lead_sheet', 'manual', 'highlevel', 'phone'));

-- Custom fields (spiral.custom_fields.key -> value): what doesn't fit a column of its own, like a bio
-- or social links. Edited one key at a time; a key changed by hand is listed in edited_fields as
-- 'fields.<key>' so imports never overwrite it.
alter table spiral.people add column if not exists fields jsonb not null default '{}';

alter table spiral.lead_events drop constraint if exists lead_events_kind_check;
alter table spiral.lead_events add constraint lead_events_kind_check check (kind in (
  'created', 'stage', 'field', 'contact', 'note', 'note_edited', 'note_deleted',
  'task_added', 'task_done', 'task_reopened', 'task_deleted', 'assigned', 'removed', 'restored',
  'tag_added', 'tag_removed', 'opted_out', 'opted_in', 'message_canceled'));

-- The team's own details for sending: the cell that gets text alerts, and an email signature.
alter table spiral.profiles add column if not exists cell_phone text;
alter table spiral.profiles add column if not exists text_alerts boolean not null default true;
alter table spiral.profiles add column if not exists email_signature text;
alter table spiral.profiles drop constraint if exists profiles_cell_phone_check;
alter table spiral.profiles add constraint profiles_cell_phone_check check (cell_phone ~ '^\+[1-9][0-9]{6,14}$');

-- Tags, as in HighLevel ("100% benefits", "spiralny agent"). Names are unique ignoring case.
create table if not exists spiral.tags (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 60 and name = btrim(name)),
  created_at timestamptz not null default now(),
  created_by uuid
);
create unique index if not exists tags_name_key on spiral.tags (lower(name));

create table if not exists spiral.person_tags (
  person_id uuid not null references spiral.people (id) on delete cascade,
  tag_id    uuid not null references spiral.tags (id) on delete cascade,
  added_at  timestamptz not null default now(),
  added_by  uuid,
  primary key (person_id, tag_id)
);
create index if not exists person_tags_tag_idx on spiral.person_tags (tag_id);

create table if not exists spiral.custom_fields (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label       text not null check (length(btrim(label)) between 1 and 60),
  kind        text not null check (kind in ('text', 'long_text', 'url', 'date', 'number', 'select')),
  options     text[] not null default '{}',
  position    integer not null default 0,
  created_at  timestamptz not null default now(),
  archived_at timestamptz
);
create unique index if not exists custom_fields_label_key on spiral.custom_fields (lower(label)) where archived_at is null;

-- Who must not get email, texts or calls. Keyed by the address itself (a lower-case email or an
-- E.164 phone), not the person: a STOP reply or an unsubscribe applies to that number or inbox
-- whoever it belongs to now. This is the one source of truth for "do not disturb".
create table if not exists spiral.suppressions (
  channel    text not null check (channel in ('email', 'sms', 'call')),
  address    text not null,
  reason     text not null check (reason in ('stop', 'unsubscribed', 'bounced', 'complaint', 'by_hand', 'imported')),
  detail     text,
  created_at timestamptz not null default now(),
  created_by uuid,
  primary key (channel, address),
  constraint suppressions_address_check check (
    (channel = 'email' and address = lower(address) and address ~ '^[^@\s]+@[^@\s]+$')
    or (channel in ('sms', 'call') and address ~ '^\+[1-9][0-9]{6,14}$'))
);

-- Every email, text (and later call) to or from a person, and the alerts sent to the team.
-- Outgoing messages move queued -> sending -> sent (-> delivered) | failed | unknown, or end as
-- held (sending switched off) or canceled (opted out, removed, too late). "sending" is written and
-- committed before the provider is called, so a crash can never send the same message twice: a
-- message left in "sending" is checked against Gmail or Twilio, and anything that can't be
-- confirmed becomes "unknown" for a person to decide.
create table if not exists spiral.messages (
  id                uuid primary key default gen_random_uuid(),
  person_id         uuid references spiral.people (id) on delete cascade,  -- null: an alert or a test
  channel           text not null check (channel in ('email', 'sms', 'call')),
  direction         text not null check (direction in ('out', 'in')),
  status            text not null check (status in (
                      'queued', 'sending', 'sent', 'delivered', 'failed', 'unknown', 'held', 'canceled', 'received')),
  purpose           text not null default 'conversation'
                      check (purpose in ('conversation', 'automated', 'marketing', 'alert', 'test')),
  from_address      text,
  to_address        text,
  from_name         text,
  subject           text,
  body_text         text,
  body_html         text,
  snippet           text,          -- the new part of the message, short, for lists
  thread_key        text,          -- Gmail threadId (email only)
  rfc_message_id    text,          -- Message-ID header: ours going out, theirs coming in
  in_reply_to       text,
  references_header text,
  provider          text check (provider in ('gmail', 'twilio', 'highlevel')),
  provider_id       text,          -- Gmail message id or Twilio SID
  provider_status   text,          -- the provider's own word for it (Twilio: delivered, undelivered...)
  sender_id         uuid,          -- the team member who sent it; null = Spiral OS (automations, alerts)
  automation_run_id uuid,
  automation_step   text,
  template_id       uuid,
  quiet_hours       text not null default 'defer' check (quiet_hours in ('defer', 'skip', 'ignore')),
  send_after        timestamptz not null default now(),
  max_late_at       timestamptz,   -- an automated message not sent by then is dropped, never sent late
  attempts          integer not null default 0,
  claimed_at        timestamptz,
  sent_at           timestamptz,
  delivered_at      timestamptz,
  read_at           timestamptz,   -- incoming: when someone on the team opened it
  read_by           uuid,
  is_auto_reply     boolean not null default false,
  error_code        text,
  error             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint messages_direction_status_check check ((direction = 'in') = (status = 'received'))
);
create unique index if not exists messages_provider_key on spiral.messages (provider, provider_id) where provider_id is not null;
create index if not exists messages_person_idx on spiral.messages (person_id, created_at desc);
create index if not exists messages_due_idx on spiral.messages (send_after) where status = 'queued';
create index if not exists messages_sending_idx on spiral.messages (claimed_at) where status = 'sending';
create index if not exists messages_out_idx on spiral.messages (channel, claimed_at) where direction = 'out';
create index if not exists messages_thread_idx on spiral.messages (thread_key) where thread_key is not null;
create index if not exists messages_rfc_idx on spiral.messages (rfc_message_id) where rfc_message_id is not null;
create index if not exists messages_unread_idx on spiral.messages (person_id) where direction = 'in' and read_at is null;

create table if not exists spiral.message_attachments (
  id           uuid primary key default gen_random_uuid(),
  message_id   uuid not null references spiral.messages (id) on delete cascade,
  filename     text not null,
  content_type text not null,
  size_bytes   integer not null check (size_bytes >= 0),
  storage_path text,   -- our own copy (files the team attached, texted photos)
  provider_ref text,   -- an incoming email's Gmail attachment id: read from Gmail when opened
  created_at   timestamptz not null default now(),
  check (storage_path is not null or provider_ref is not null)
);
create index if not exists message_attachments_message_idx on spiral.message_attachments (message_id);

-- Inbox: a conversation marked done stays done until they write again.
create table if not exists spiral.conversation_state (
  person_id uuid primary key references spiral.people (id) on delete cascade,
  done_at   timestamptz,
  done_by   uuid
);

create table if not exists spiral.message_templates (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) between 1 and 80),
  channel     text not null check (channel in ('email', 'sms')),
  subject     text,
  body        text not null check (length(body) between 1 and 200000),
  format      text not null default 'text' check (format in ('text', 'html')),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  updated_by  uuid,
  updated_at  timestamptz not null default now(),
  archived_at timestamptz,
  check (channel = 'email' or (format = 'text' and subject is null))
);
create unique index if not exists message_templates_name_key on spiral.message_templates (channel, lower(name)) where archived_at is null;

-- Settings the owner changes in Spiral OS (sending switched on per channel, quiet hours...).
create table if not exists spiral.settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

alter table spiral.tags                enable row level security;
alter table spiral.person_tags         enable row level security;
alter table spiral.custom_fields       enable row level security;
alter table spiral.suppressions        enable row level security;
alter table spiral.messages            enable row level security;
alter table spiral.message_attachments enable row level security;
alter table spiral.conversation_state  enable row level security;
alter table spiral.message_templates   enable row level security;
alter table spiral.settings            enable row level security;

revoke all on all tables in schema spiral from anon, authenticated;
revoke all on all sequences in schema spiral from anon, authenticated;
