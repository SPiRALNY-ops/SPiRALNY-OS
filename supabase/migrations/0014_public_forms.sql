-- Leads v2 R4: Spiral OS's own forms. The website's contact form and the Welcome (onboarding)
-- forms HighLevel hosted, rebuilt: their definitions, what people sent, the single-use links
-- Welcome forms open from, and a per-address count that keeps bots from flooding them.
-- Re-runnable and additive.

create table if not exists spiral.forms (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  name        text not null,
  kind        text not null check (kind in ('contact', 'welcome', 'custom')),
  definition  jsonb not null,           -- lib/forms/definition.ts
  status      text not null default 'active' check (status in ('active', 'paused')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid                      -- no foreign key, like every actor column
);

-- What someone sent. Never a password (lib/forms/answers.ts leaves it out); the texting consent
-- is kept on its own with the exact words they agreed to, when, and from which page.
create table if not exists spiral.form_submissions (
  id          uuid primary key default gen_random_uuid(),
  form_id     uuid not null references spiral.forms (id) on delete cascade,
  person_id   uuid references spiral.people (id) on delete set null,
  form_name   text not null,            -- as it was called when sent
  answers     jsonb not null default '[]'::jsonb,
  sms_consent jsonb,                    -- {"agreed": true, "text": "...", "at": "..."}
  link_nonce  text unique,              -- the single-use Welcome link it was sent from
  page_url    text,
  created_at  timestamptz not null default now()
);
create index if not exists form_submissions_form_idx on spiral.form_submissions (form_id, created_at desc);
create index if not exists form_submissions_person_idx on spiral.form_submissions (person_id, created_at desc);

-- One row per attempt to send a form, keyed by a keyed hash of the sender's address (the address
-- itself is never stored). Old rows are cleared as new ones come in.
create table if not exists spiral.form_hits (
  key  text not null,
  at   timestamptz not null default now()
);
create index if not exists form_hits_key_idx on spiral.form_hits (key, at desc);

alter table spiral.forms        enable row level security;
alter table spiral.form_submissions enable row level security;
alter table spiral.form_hits    enable row level security;
revoke all on all tables in schema spiral from anon, authenticated;
revoke all on all sequences in schema spiral from anon, authenticated;
