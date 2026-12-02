-- Leads v2 R5: calls through Spiral NY's Twilio number. A call is a message (channel 'call') like
-- the ones HighLevel brought over; its recording or voicemail is an attachment once Spiral OS has
-- its own copy. Twilio's recording sids are queued here so each is downloaded once and then
-- deleted from Twilio. Re-runnable and additive.

create table if not exists spiral.call_recordings (
  recording_sid  text primary key,                -- Twilio's RE… id
  message_id     uuid not null references spiral.messages (id) on delete cascade,
  kind           text not null check (kind in ('call', 'voicemail')),
  duration_secs  integer check (duration_secs >= 0),
  status         text not null default 'queued' check (status in ('queued', 'stored', 'failed')),
  attempts       integer not null default 0,
  last_error     text,
  next_try_at    timestamptz not null default now(),
  attachment_id  uuid references spiral.message_attachments (id) on delete set null,
  twilio_deleted boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists call_recordings_due_idx on spiral.call_recordings (next_try_at) where status = 'queued' or (status = 'stored' and not twilio_deleted);

-- Where a call is now (Twilio's word for the outbound bridge's first leg: ringing your cell).
alter table spiral.messages add column if not exists call_state text;

alter table spiral.call_recordings enable row level security;
revoke all on all tables in schema spiral from anon, authenticated;
revoke all on all sequences in schema spiral from anon, authenticated;
