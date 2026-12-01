-- Leads v1: the board, the lead record, notes, tasks and history.
--
-- Leads shows people who came in through the website forms, were added by hand, or (later) were
-- imported from HighLevel. People known only from the old lead sheet stay hidden (origin =
-- 'lead_sheet'): Spiral NY doesn't use the sheet for leads any more. Safe to run more than once:
-- the backfill runs only the first time (when people.origin doesn't exist yet), so a re-run can
-- never undo the team's work on the board.

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'spiral' and table_name = 'people' and column_name = 'origin'
  ) then
    alter table spiral.people
      add column origin             text,
      add column plan               text check (plan in ('100%', '90%', 'Referral', 'Park Your License')),
      add column assigned_to        uuid,           -- a profiles.user_id (no foreign key: see lead_events)
      add column stage_changed_at   timestamptz,
      add column first_contacted_at timestamptz,
      add column last_contacted_at  timestamptz,
      add column edited_fields      text[] not null default '{}',  -- changed by hand; syncs never overwrite these
      add column removed_at         timestamptz,    -- removed from Leads (spam, tests); Undo clears it
      add column removed_by         uuid;

    -- How each person entered Spiral OS. Only the form and lead sheet syncs have created people so
    -- far, and a form entry is always stored with its person, so this is exact.
    update spiral.people p
       set origin = case when exists (
             select 1 from spiral.form_entries fe
              where fe.person_id = p.id and coalesce(lower(fe.email), '') not like '%@outreachify.io'
           ) then 'website' else 'lead_sheet' end;

    -- Plan from the form entries only (a completed sign-up beats an unfinished one, then the newest).
    -- The CASE is lib/plans.ts planCaseSql("e.plan"); a test keeps the two the same.
    update spiral.people p
       set plan = x.plan
      from (
        select distinct on (person_id) person_id, plan
          from (
            select fe.person_id, fe.entry_type, fe.received_at,
                   case
    when lower(btrim(e.plan)) ~ '^0*1(\.0+)?$' then '100%'
    when lower(btrim(e.plan)) ~ '^0*\.90*$' then '90%'
    when lower(btrim(e.plan)) ~ '100\s*%' then '100%'
    when lower(btrim(e.plan)) ~ '(^|[^0-9])90\s*%' then '90%'
    when strpos(lower(btrim(e.plan)), '100') > 0 then '100%'
    when strpos(lower(btrim(e.plan)), '90') > 0 then '90%'
    when strpos(lower(btrim(e.plan)), 'referral') > 0 then 'Referral'
    when strpos(lower(btrim(e.plan)), 'park') > 0 then 'Park Your License'
  end as plan
              from spiral.form_entries fe
              cross join lateral (select fe.plan) e
             where fe.person_id is not null
          ) entries
         where plan is not null
         order by person_id, (entry_type = 'complete') desc, received_at desc
      ) x
     where x.person_id = p.id;

    -- Stage from the form entries only: Signed after a completed sign-up, otherwise New. This
    -- also undoes the Signed the lead sheet used to set.
    update spiral.people p
       set stage = case when exists (
             select 1 from spiral.form_entries fe where fe.person_id = p.id and fe.entry_type = 'complete'
           ) then 'signed' else 'new' end;
    update spiral.people p
       set stage_changed_at = coalesce(
             case when p.stage = 'signed' then (
               select min(fe.received_at) from spiral.form_entries fe
                where fe.person_id = p.id and fe.entry_type = 'complete'
             ) end,
             p.first_seen_at);

    alter table spiral.people
      alter column origin set default 'website',
      alter column origin set not null,
      add constraint people_origin_check check (origin in ('website', 'lead_sheet', 'manual', 'highlevel')),
      alter column stage_changed_at set default now(),
      alter column stage_changed_at set not null;
  end if;
end $$;

-- The day Leads went live: "waiting for a first call" counts leads from then on (older New leads
-- may well have been called from HighLevel, which Spiral OS can't see yet).
insert into spiral.sync_state (key, value, updated_at)
values ('leads_live_at', now()::text, now())
on conflict (key) do nothing;

create index if not exists people_board_idx on spiral.people (stage, stage_changed_at desc)
  where removed_at is null and origin <> 'lead_sheet';

-- Everything that happened to a lead in Spiral OS: who did what, when. actor_id is the
-- profiles.user_id, or null for Spiral OS itself (a sync). No foreign key on purpose: the local
-- developer session has no profile row, and a removed login must not erase its history.
-- Form entries and Instantly emails are not copied here; the history reads them where they live.
create table if not exists spiral.lead_events (
  id        bigserial primary key,
  person_id uuid not null references spiral.people (id) on delete cascade,
  at        timestamptz not null default now(),
  actor_id  uuid,
  kind      text not null check (kind in (
              'created', 'stage', 'field', 'contact', 'note', 'note_edited', 'note_deleted',
              'task_added', 'task_done', 'task_reopened', 'task_deleted', 'assigned', 'removed', 'restored')),
  data      jsonb not null default '{}'
);
create index if not exists lead_events_person_idx on spiral.lead_events (person_id, at desc);

create table if not exists spiral.lead_notes (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references spiral.people (id) on delete cascade,
  body       text not null check (length(body) between 1 and 5000),
  author_id  uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists lead_notes_person_idx on spiral.lead_notes (person_id, created_at desc);

-- Follow-up tasks. due_on is a calendar day in New York (a date, not a time), so a task due
-- "today" never shows as due yesterday in the evening.
create table if not exists spiral.lead_tasks (
  id          uuid primary key default gen_random_uuid(),
  person_id   uuid not null references spiral.people (id) on delete cascade,
  title       text not null check (length(title) between 1 and 200),
  due_on      date,
  assigned_to uuid,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  done_at     timestamptz,
  done_by     uuid
);
create index if not exists lead_tasks_person_idx on spiral.lead_tasks (person_id);
create index if not exists lead_tasks_open_idx on spiral.lead_tasks (due_on) where done_at is null;

alter table spiral.lead_events enable row level security;
alter table spiral.lead_notes  enable row level security;
alter table spiral.lead_tasks  enable row level security;

revoke all on all tables in schema spiral from anon, authenticated;
revoke all on all sequences in schema spiral from anon, authenticated;
