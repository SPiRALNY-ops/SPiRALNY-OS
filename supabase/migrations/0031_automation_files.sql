-- Files an automation's emails carry (a new agent's agreement and W-9). The automation names each
-- file it uses (its definition's `files`, by a short key); the file itself is uploaded in the
-- builder and kept here, outside the definition, so the library's automations keep following the
-- code and a replaced file goes with every email that carries it from then on. A replaced file's
-- bytes are kept: emails already queued or sent still point at them. Re-runnable and additive.

create table if not exists spiral.automation_files (
  automation_id uuid not null references spiral.automations (id) on delete cascade,
  key           text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  file_id       uuid not null references spiral.files (id),
  updated_by    uuid,
  updated_at    timestamptz not null default now(),
  primary key (automation_id, key)
);

alter table spiral.automation_files enable row level security;
