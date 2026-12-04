-- HighLevel sends the same picture address to every lead a bulk text or workflow email went to (the
-- flyer is uploaded once). The file is copied once (highlevel_file_queue, keyed by its address) and
-- attached to every message and form answer that carries it: one row here each. Re-runnable.
create table if not exists spiral.highlevel_file_targets (
  url          text not null references spiral.highlevel_file_queue (url) on delete cascade,
  target_type  text not null check (target_type in ('submission', 'message')),
  target_id    text not null,
  label        text not null default '',
  person_id    uuid references spiral.people (id) on delete cascade,
  primary key (url, target_type, target_id)
);
alter table spiral.highlevel_file_targets enable row level security;

-- Every place queued before this table: the queue's own target.
insert into spiral.highlevel_file_targets (url, target_type, target_id, label, person_id)
select url, target->>'type', target->>'id', coalesce(target->>'label', ''), person_id
  from spiral.highlevel_file_queue
 where target->>'type' in ('submission', 'message') and target->>'id' is not null
on conflict do nothing;

-- The HighLevel tags already put on the lead (lower case), so a tag the team took off stays off
-- until HighLevel adds it again. Contacts already brought over have had all of theirs.
alter table spiral.highlevel_contacts add column if not exists tags_applied text[];
update spiral.highlevel_contacts
   set tags_applied = array(select distinct lower(btrim(left(btrim(t), 60))) from unnest(tags) as t where btrim(t) <> '')
 where tags_applied is null and person_id is not null;

-- A contact HighLevel no longer has (deleted or merged: its notes answer 4xx) is marked, so the
-- change checks stop reading it (and counting it failed) every 10 minutes. Seen again in HighLevel's
-- contact list, the mark goes.
alter table spiral.highlevel_contacts add column if not exists gone_at timestamptz;
